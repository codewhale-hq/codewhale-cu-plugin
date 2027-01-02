import { Worker, MessageChannel } from "node:worker_threads";
import { currentSignal, throwIfAborted, wait, withSignal } from "./exec.mjs";
import { READ_ONLY_TOOLS } from "./tools.mjs";
import {
  lookupCachedTargetMeta,
  pollCheck,
  pollFindFields,
  sameApp,
  STALE_RECOVERY_TIMEOUT_MS,
  validateCheckSpec,
  validateFindSelector,
} from "./batch-engine.mjs";

export const MAX_SCRIPT_BYTES = 65_536;
export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
export const MAX_SCRIPT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_CALLS = 100;
export const MAX_SCRIPT_CALLS = 500;
const MAX_LOG_LINES = 100;
const MAX_LOG_UNITS = 500;
const MAX_TRACE_ENTRIES = 50;
const CALL_SETTLE_MS = 2_000;
const HANDLE_INPUT_TOOLS = new Set(["type", "key", "click", "pointer", "scroll"]);

const WORKER_URL = new URL("./script-worker.mjs", import.meta.url);
const DISALLOWED_SCRIPT_TOOLS = new Set([
  "run_script", "trajectory_replay", "ui_live_frame", "ui_control", "kill_app",
]);

function summarizeTargetForTrace(toolName, args) {
  if (!args || typeof args !== "object") return undefined;
  const t = args.target;
  if (typeof t === "string") return t.slice(0, 80);
  if (t && typeof t === "object" && !Array.isArray(t)) {
    if (t.type === "coordinate" && Number.isFinite(t.x) && Number.isFinite(t.y)) return `(${t.x},${t.y})`;
    if (t.state_id && Number.isSafeInteger(t.index)) return `${t.state_id}:${t.index}`;
  }
  if (toolName === "open_application") {
    const label = args.name ?? args.bundle_id ?? (args.pid != null ? `pid:${args.pid}` : null);
    if (label) return String(label).slice(0, 80);
  }
  if (toolName === "invoke_menu" && Array.isArray(args.path)) {
    return args.path.map((p) => String(p)).join(" > ").slice(0, 80);
  }
  return undefined;
}

function summarizeFindForTrace(selector, matched) {
  if (matched) {
    const label = matched.label ? ` "${String(matched.label).slice(0, 60)}"` : "";
    return `[${matched.index}] ${matched.role ?? "Element"}${label}`;
  }
  const parts = [];
  if (selector?.role) parts.push(`role=${selector.role}`);
  if (selector?.query ?? selector?.name) parts.push(`query="${String(selector.query ?? selector.name).slice(0, 40)}"`);
  return parts.length ? parts.join(" ") : undefined;
}

const namesElement = (target) => typeof target === "string" || target?.type === "element";

export function isRunScriptDisabled(env = process.env) {
  return String(env.CODEWHALE_CU_DISABLE_RUN_SCRIPT ?? "").trim() === "1";
}

export function validateRunScriptArgs(args, ServerError) {
  if (isRunScriptDisabled()) {
    throw new ServerError("script_disabled", "run_script is disabled by operator policy (CODEWHALE_CU_DISABLE_RUN_SCRIPT=1)");
  }
  if (typeof args?.code !== "string" || !args.code.trim()) {
    throw new ServerError("bad_args", "run_script requires a non-empty code string");
  }
  if (Buffer.byteLength(args.code, "utf8") > MAX_SCRIPT_BYTES) {
    throw new ServerError("bad_args", `run_script code exceeds ${MAX_SCRIPT_BYTES} byte cap`);
  }
  let timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS;
  if (args.timeout_ms !== undefined) {
    if (!Number.isSafeInteger(args.timeout_ms) || args.timeout_ms < 100 || args.timeout_ms > MAX_SCRIPT_TIMEOUT_MS) {
      throw new ServerError("bad_args", `timeout_ms must be an integer 100..${MAX_SCRIPT_TIMEOUT_MS}`);
    }
    timeoutMs = args.timeout_ms;
  }
  let maxCalls = DEFAULT_MAX_CALLS;
  if (args.max_calls !== undefined) {
    if (!Number.isSafeInteger(args.max_calls) || args.max_calls < 1 || args.max_calls > MAX_SCRIPT_CALLS) {
      throw new ServerError("bad_args", `max_calls must be an integer 1..${MAX_SCRIPT_CALLS}`);
    }
    maxCalls = args.max_calls;
  }
  return { code: args.code, timeoutMs, maxCalls };
}

export async function executeRunScript(computer, args, switched, ctx) {
  const {
    callTool, filterElements, appStates, TOOL_NAMES, GRANT,
    resolveTool, validateToolArgs, isConsentDecision, needsUserDecision, isStrict,
    fail, receipt, cancelledCode, ServerError, childSignal, boundApp,
  } = ctx;

  let validated;
  try {
    validated = validateRunScriptArgs(args, ServerError);
  } catch (error) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify(fail(computer, error.code ?? "bad_args", error.message, {
          tool: "run_script", switched, calls_count: 0, action_sent: false, outcome_unknown: false,
        })),
      }],
      isError: true,
    };
  }

  const { code, timeoutMs, maxCalls } = validated;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const signal = currentSignal();
  const host = childSignal(signal);
  const calls = new Map();
  const { port1, port2 } = new MessageChannel();

  const logs = [];
  let logTotal = 0;
  let clippedLines = 0;
  const trace = [];
  let traceSeq = 0;
  let traceTruncated = false;
  const pushTrace = (entry) => {
    traceSeq += 1;
    if (trace.length < MAX_TRACE_ENTRIES) trace.push({ step: traceSeq, ...entry });
    else traceTruncated = true;
  };
  const activeRecordingIds = new Set();
  let openedApp = null;
  let callCount = 0;
  let actionSent = false;
  let outcomeUnknown = false;
  let worker = null;
  let settled = false;
  let timer = null;
  let onAbort = null;

  const postReply = (payload) => {
    if (settled) return;
    try { port1.postMessage(JSON.stringify(payload)); } catch {}
  };

  const callsSettled = async (ms) => {
    if (!calls.size) return true;
    let limit;
    const done = await Promise.race([
      Promise.allSettled([...calls.keys()]).then(() => true),
      new Promise((resolve) => { limit = setTimeout(() => resolve(false), Math.max(0, ms)); }),
    ]);
    clearTimeout(limit);
    return done;
  };

  try {
    let outcome = await new Promise((resolve) => {
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (onAbort) signal?.removeEventListener("abort", onAbort);
        resolve(result);
      };

      onAbort = () => {
        worker?.terminate().catch(() => {});
        finish({ ok: false, error: { code: cancelledCode(), message: "run_script cancelled" } });
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      worker = new Worker(WORKER_URL, {
        workerData: { code, port: port2, maxLogUnits: MAX_LOG_UNITS },
        transferList: [port2],
        resourceLimits: {
          maxOldGenerationSizeMb: 32,
          maxYoungGenerationSizeMb: 8,
        },
      });

      timer = setTimeout(() => {
        worker?.terminate().catch(() => {});
        finish({ ok: false, error: { code: "script_timeout", message: `run_script timed out after ${timeoutMs}ms` } });
      }, timeoutMs);
      timer.unref?.();

      worker.on("error", (err) => {
        finish({ ok: false, error: { code: err?.code === "ERR_WORKER_OUT_OF_MEMORY" ? "script_oom" : "script_error", message: String(err?.message ?? err) } });
      });

      worker.on("exit", (exitCode) => {
        if (!settled) {
          finish({ ok: false, error: { code: "script_terminated", message: `run_script worker exited unexpectedly (code ${exitCode})` } });
        }
      });

      port1.on("message", (raw) => {
        if (settled) return;
        let msg;
        try { msg = JSON.parse(typeof raw === "string" ? raw : String(raw)); } catch { return; }
        const handled = withSignal(host.signal, () => answer(msg));
        if (msg.op !== "call") return;
        calls.set(handled, String(msg.payload?.tool ?? ""));
        handled.finally(() => calls.delete(handled));
      });

      const answer = async (msg) => {
        if (msg.op === "log") {
          logTotal++;
          if (logs.length >= MAX_LOG_LINES) return;
          const text = String(msg.text ?? "");
          let end = MAX_LOG_UNITS;
          if (text.length > end) {
            clippedLines++;
            const last = text.charCodeAt(end - 1);
            if (last >= 0xd800 && last <= 0xdbff) end--;
          }
          logs.push(text.slice(0, end));
          return;
        }

        if (msg.op === "done") {
          if (msg.ok) {
            let value = null;
            try { value = JSON.parse(msg.valueJson ?? "null"); } catch { value = null; }
            finish({ ok: true, value });
          } else {
            finish({ ok: false, error: msg.error ?? { code: "script_error", message: "script failed" } });
          }
          return;
        }

        if (msg.op === "sleep") {
          const t0 = Date.now();
          const reqMs = Math.max(0, Math.min(30_000, Number(msg.payload?.ms) || 0));
          const remaining = Math.max(0, deadline - Date.now());
          const clamped = Math.min(reqMs, remaining);
          try {
            if (clamped > 0) await wait(clamped);
            pushTrace({ tool: "sleep", ok: true, elapsed_ms: Date.now() - t0 });
            postReply({ id: msg.id, ok: true, value: { slept_ms: clamped } });
          } catch (err) {
            const errCode = err?.code ?? "cancelled";
            pushTrace({ tool: "sleep", ok: false, elapsed_ms: Date.now() - t0, error_code: errCode });
            postReply({ id: msg.id, ok: false, error: { code: errCode, message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "find") {
          const t0 = Date.now();
          if (callCount >= maxCalls) {
            pushTrace({ tool: "find", ok: false, elapsed_ms: 0, error_code: "max_calls_exceeded" });
            postReply({ id: msg.id, ok: false, error: { code: "max_calls_exceeded", message: `run_script exceeded max_calls (${maxCalls})` } });
            return;
          }
          callCount += 1;
          const rawPayload = msg.payload && typeof msg.payload === "object" && !Array.isArray(msg.payload) ? msg.payload : {};
          const { toolName: findToolName, ...rawSelector } = rawPayload;
          try {
            if (GRANT && !GRANT.has("get_app_state")) {
              throw new ServerError("not_granted", `"get_app_state" is outside this session's capability grant`);
            }
            const selector = validateFindSelector(rawSelector, "cu.find", computer, validateToolArgs, ServerError);
            const found = await pollFindFields({ target: selector }, {
              computer, callTool, filterElements, appStates, fail, deadline,
              toolName: typeof findToolName === "string" ? findToolName : null,
            });
            if (found.ok) {
              const targetSummary = summarizeFindForTrace(selector, found.matchedElements.target);
              pushTrace({ tool: "find", ok: true, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}) });
              postReply({ id: msg.id, ok: true, value: found.matchedElements.target });
            } else {
              const errCode = found.body?.error?.code ?? "element_not_found";
              const targetSummary = summarizeFindForTrace(selector, null);
              pushTrace({ tool: "find", ok: false, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}), error_code: errCode });
              postReply({ id: msg.id, ok: false, error: found.body?.error ?? { code: "element_not_found", message: "element not found" } });
            }
          } catch (err) {
            const errCode = err?.code ?? "find_failed";
            const targetSummary = summarizeFindForTrace(rawSelector, null);
            pushTrace({ tool: "find", ok: false, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}), error_code: errCode });
            postReply({ id: msg.id, ok: false, error: { code: errCode, message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "waitFor") {
          const t0 = Date.now();
          if (callCount >= maxCalls) {
            pushTrace({ tool: "waitFor", ok: false, elapsed_ms: 0, error_code: "max_calls_exceeded" });
            postReply({ id: msg.id, ok: false, error: { code: "max_calls_exceeded", message: `run_script exceeded max_calls (${maxCalls})` } });
            return;
          }
          callCount += 1;
          try {
            if (GRANT && !GRANT.has("get_app_state")) {
              throw new ServerError("not_granted", `"get_app_state" is outside this session's capability grant`);
            }
            const check = validateCheckSpec(msg.payload ?? {}, "cu.waitFor", computer, validateToolArgs, ServerError);
            const res = await pollCheck(check, { computer, callTool, deadline, phase: "wait_for" });
            const targetSummary = summarizeFindForTrace(check, null);
            if (res.ok) {
              pushTrace({ tool: "waitFor", ok: true, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}) });
              postReply({ id: msg.id, ok: true, value: res });
            } else {
              const errCode = res.code ?? "condition_not_met";
              pushTrace({ tool: "waitFor", ok: false, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}), error_code: errCode });
              postReply({ id: msg.id, ok: false, error: { code: errCode, message: res.message } });
            }
          } catch (err) {
            const errCode = err?.code ?? "wait_failed";
            pushTrace({ tool: "waitFor", ok: false, elapsed_ms: Date.now() - t0, error_code: errCode });
            postReply({ id: msg.id, ok: false, error: { code: errCode, message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "call") {
          const t0 = Date.now();
          const toolName = String(msg.payload?.tool ?? "");
          if (callCount >= maxCalls) {
            pushTrace({ tool: toolName || "call", ok: false, elapsed_ms: 0, error_code: "max_calls_exceeded" });
            postReply({ id: msg.id, ok: false, error: { code: "max_calls_exceeded", message: `run_script exceeded max_calls (${maxCalls})` } });
            return;
          }
          const toolArgs = msg.payload?.args && typeof msg.payload.args === "object" && !Array.isArray(msg.payload.args)
            ? { ...msg.payload.args }
            : {};
          const targetSummary = summarizeTargetForTrace(toolName, toolArgs);
          try {
            throwIfAborted();
            if (!TOOL_NAMES.has(toolName)) throw new ServerError("unknown_tool", `unknown tool "${toolName}"`);
            if (toolArgs.computer !== undefined && toolArgs.computer !== computer.id) {
              throw new ServerError("bad_args", "run_script cannot switch computers inside a script");
            }
            const resolved = resolveTool(toolName, toolArgs);
            if (resolved.args.computer !== undefined && resolved.args.computer !== computer.id) {
              throw new ServerError("bad_args", "run_script cannot select another computer through an alias");
            }
            if (DISALLOWED_SCRIPT_TOOLS.has(resolved.name)) {
              throw new ServerError("bad_args", `run_script cannot invoke "${resolved.name}"`);
            }
            if (isConsentDecision(toolName, toolArgs)) {
              throw new ServerError("bad_args", "consent decisions cannot be called inside run_script");
            }
            if (isStrict() && needsUserDecision(toolName, toolArgs)) {
              throw new ServerError("consent_needs_user", `${toolName} needs the user's own approval as its own call, not inside run_script`);
            }
            const handleApp = msg.payload?.app;
            const bound = handleApp ? openedApp ?? boundApp(computer.id) : null;
            if (bound && HANDLE_INPUT_TOOLS.has(toolName) && !namesElement(toolArgs.target) && !sameApp(handleApp, bound)) {
              throw new ServerError("handle_not_bound", `this cu.app handle is for ${handleApp.name ?? handleApp.bundle_id ?? `pid ${handleApp.pid}`}, but input now goes to ${bound.name ?? bound.bundle_id ?? `pid ${bound.pid}`}; nothing was sent. Call cu.app again for the first app, or pass an element as target.`);
            }
            const cachedMeta = lookupCachedTargetMeta(toolArgs.target, computer.id, appStates);
            callCount += 1;
            const dispatchArgs = {
              ...toolArgs,
              computer: computer.id,
              ...(toolArgs.post_action_wait === undefined ? { _step_pacing: "batched" } : {}),
            };
            let res = await callTool({ name: toolName, arguments: dispatchArgs });
            let body = JSON.parse(res.content[0].text);
            if ((res.isError || body?.ok === false)
              && body?.error?.code === "element_stale"
              && body.action_sent !== true
              && body.outcome_unknown !== true
              && cachedMeta
              && (!GRANT || GRANT.has("get_app_state"))
              && callCount < maxCalls) {
              const recovered = await pollFindFields({
                target: {
                  role: cachedMeta.role,
                  query: cachedMeta.label,
                  exact: true,
                  ...(cachedMeta.app_ref ? { app_ref: cachedMeta.app_ref } : {}),
                  ...(cachedMeta.window_id !== undefined ? { window_id: cachedMeta.window_id } : {}),
                  timeout_ms: STALE_RECOVERY_TIMEOUT_MS,
                },
              }, { computer, callTool, filterElements, appStates, fail, deadline, toolName: resolved.name });
              if (recovered.ok && recovered.resolvedTargets?.target) {
                callCount += 1;
                res = await callTool({ name: toolName, arguments: { ...dispatchArgs, target: recovered.resolvedTargets.target } });
                body = JSON.parse(res.content[0].text);
                if (!res.isError && body?.ok !== false) body.stale_ref_recovered = true;
              }
            }
            if (body?.action_sent === true) actionSent = true;
            if (body?.outcome_unknown === true) outcomeUnknown = true;
            if (resolved.name === "open_application" && !res.isError && body?.ok !== false) {
              openedApp = body?.resolved ? null : { pid: resolved.args.pid, bundle_id: resolved.args.bundle_id, name: resolved.args.name };
            }
            if (resolved.name === "recording_start" && !res.isError && body?.ok !== false && body?.id) {
              activeRecordingIds.add(body.id);
            } else if (resolved.name === "recording_stop" && resolved.args?.id) {
              activeRecordingIds.delete(resolved.args.id);
            }
            if (res.isError || body?.ok === false) {
              const errCode = body?.error?.code ?? "tool_error";
              pushTrace({ tool: toolName, ok: false, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}), error_code: errCode });
              postReply({ id: msg.id, ok: false, error: body?.error ?? { code: "tool_error", message: `${toolName} failed` } });
            } else {
              pushTrace({ tool: toolName, ok: true, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}) });
              postReply({ id: msg.id, ok: true, value: body });
            }
          } catch (err) {
            const errCode = err?.code ?? "tool_error";
            pushTrace({ tool: toolName || "call", ok: false, elapsed_ms: Date.now() - t0, ...(targetSummary ? { target: targetSummary } : {}), error_code: errCode });
            postReply({ id: msg.id, ok: false, error: { code: errCode, message: String(err?.message ?? err) } });
          }
        }
      };
    });

    if (outcome.ok || !["script_timeout", cancelledCode()].includes(outcome.error?.code)) {
      if (!await callsSettled(deadline - Date.now()) && outcome.ok) {
        outcome = { ok: false, error: { code: "script_timeout", message: `run_script returned, but a call it did not await was still running after ${timeoutMs}ms` } };
      }
    }
    host.abort();
    let unsettled = false;
    if (!await callsSettled(CALL_SETTLE_MS)) {
      unsettled = [...calls.values()].some((tool) => !READ_ONLY_TOOLS.has(tool));
      if (unsettled) outcomeUnknown = true;
    }
    if (signal?.aborted && outcome.ok) outcome = { ok: false, error: { code: cancelledCode(), message: "run_script cancelled" } };

    const elapsedMs = Date.now() - startedAt;
    const logFields = logTotal ? {
      logs,
      logs_total: logTotal,
      logs_omitted: logTotal - logs.length,
      logs_clipped: clippedLines,
      logs_truncated: logTotal > logs.length || clippedLines > 0,
    } : {};
    if (outcome.ok) {
      return {
        content: [{
          type: "text",
          text: JSON.stringify(receipt(computer, {
            ok: true,
            tool: "run_script",
            switched,
            result: outcome.value,
            calls_count: callCount,
            elapsed_ms: elapsedMs,
            action_sent: actionSent || (unsettled ? null : false),
            outcome_unknown: outcomeUnknown,
            trace,
            ...(traceTruncated ? { trace_truncated: true } : {}),
            ...logFields,
          })),
        }],
      };
    }
    return {
      content: [{
        type: "text",
        text: JSON.stringify(fail(computer, outcome.error?.code ?? "script_error", outcome.error?.message ?? "run_script failed", {
          tool: "run_script",
          switched,
          calls_count: callCount,
          elapsed_ms: elapsedMs,
          action_sent: actionSent || (unsettled ? null : false),
          outcome_unknown: outcomeUnknown,
          trace,
          ...(traceTruncated ? { trace_truncated: true } : {}),
          ...logFields,
        })),
      }],
      isError: true,
    };
  } finally {
    settled = true;
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    host.release();
    try { port1.close(); } catch {}
    if (worker) {
      await worker.terminate().catch(() => {});
    }
    for (const recId of [...activeRecordingIds]) {
      activeRecordingIds.delete(recId);
      await withSignal(null, () => callTool({ name: "recording_stop", arguments: { id: recId, computer: computer.id } })).catch(() => {});
    }
  }
}

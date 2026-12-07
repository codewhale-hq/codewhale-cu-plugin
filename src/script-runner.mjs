import { Worker, MessageChannel } from "node:worker_threads";
import { currentSignal, throwIfAborted, wait, withSignal } from "./exec.mjs";
import { pollCheck, pollFindFields, validateCheckSpec, validateFindSelector } from "./batch-engine.mjs";

export const MAX_SCRIPT_BYTES = 65_536;
export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;
export const MAX_SCRIPT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_CALLS = 100;
export const MAX_SCRIPT_CALLS = 500;
const MAX_LOG_LINES = 100;

const WORKER_URL = new URL("./script-worker.mjs", import.meta.url);
const DISALLOWED_SCRIPT_TOOLS = new Set([
  "run_script", "trajectory_replay", "ui_live_frame", "ui_control",
]);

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
    fail, receipt, cancelledCode, ServerError,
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
  const { port1, port2 } = new MessageChannel();

  const logs = [];
  const activeRecordingIds = new Set();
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

  try {
    const outcome = await new Promise((resolve) => {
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
        workerData: { code, port: port2 },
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

      port1.on("message", async (raw) => {
        if (settled) return;
        let msg;
        try { msg = JSON.parse(typeof raw === "string" ? raw : String(raw)); } catch { return; }

        if (msg.op === "log") {
          if (logs.length < MAX_LOG_LINES) logs.push(String(msg.text ?? "").slice(0, 500));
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
          const reqMs = Math.max(0, Math.min(30_000, Number(msg.payload?.ms) || 0));
          const remaining = Math.max(0, deadline - Date.now());
          const clamped = Math.min(reqMs, remaining);
          try {
            if (clamped > 0) await wait(clamped);
            postReply({ id: msg.id, ok: true, value: { slept_ms: clamped } });
          } catch (err) {
            postReply({ id: msg.id, ok: false, error: { code: err?.code ?? "cancelled", message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "find") {
          if (callCount >= maxCalls) {
            postReply({ id: msg.id, ok: false, error: { code: "max_calls_exceeded", message: `run_script exceeded max_calls (${maxCalls})` } });
            return;
          }
          callCount += 1;
          try {
            if (GRANT && !GRANT.has("get_app_state")) {
              throw new ServerError("not_granted", `"get_app_state" is outside this session's capability grant`);
            }
            const selector = validateFindSelector(msg.payload ?? {}, "cu.find", computer, validateToolArgs, ServerError);
            const found = await pollFindFields({ target: selector }, {
              computer, callTool, filterElements, appStates, fail, deadline,
            });
            if (found.ok) {
              postReply({ id: msg.id, ok: true, value: found.matchedElements.target });
            } else {
              postReply({ id: msg.id, ok: false, error: found.body?.error ?? { code: "element_not_found", message: "element not found" } });
            }
          } catch (err) {
            postReply({ id: msg.id, ok: false, error: { code: err?.code ?? "find_failed", message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "waitFor") {
          if (callCount >= maxCalls) {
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
            if (res.ok) {
              postReply({ id: msg.id, ok: true, value: res });
            } else {
              postReply({ id: msg.id, ok: false, error: { code: res.code ?? "condition_not_met", message: res.message } });
            }
          } catch (err) {
            postReply({ id: msg.id, ok: false, error: { code: err?.code ?? "wait_failed", message: String(err?.message ?? err) } });
          }
          return;
        }

        if (msg.op === "call") {
          if (callCount >= maxCalls) {
            postReply({ id: msg.id, ok: false, error: { code: "max_calls_exceeded", message: `run_script exceeded max_calls (${maxCalls})` } });
            return;
          }
          const toolName = String(msg.payload?.tool ?? "");
          const toolArgs = msg.payload?.args && typeof msg.payload.args === "object" && !Array.isArray(msg.payload.args)
            ? { ...msg.payload.args }
            : {};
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
            callCount += 1;
            const dispatchArgs = {
              ...toolArgs,
              computer: computer.id,
              ...(toolArgs.post_action_wait === undefined ? { _step_pacing: "batched" } : {}),
            };
            const res = await callTool({ name: toolName, arguments: dispatchArgs });
            const body = JSON.parse(res.content[0].text);
            if (body?.action_sent === true) actionSent = true;
            if (body?.outcome_unknown === true) outcomeUnknown = true;
            if (resolved.name === "recording_start" && !res.isError && body?.ok !== false && body?.id) {
              activeRecordingIds.add(body.id);
            } else if (resolved.name === "recording_stop" && resolved.args?.id) {
              activeRecordingIds.delete(resolved.args.id);
            }
            if (res.isError || body?.ok === false) {
              postReply({ id: msg.id, ok: false, error: body?.error ?? { code: "tool_error", message: `${toolName} failed` } });
            } else {
              postReply({ id: msg.id, ok: true, value: body });
            }
          } catch (err) {
            postReply({ id: msg.id, ok: false, error: { code: err?.code ?? "tool_error", message: String(err?.message ?? err) } });
          }
        }
      });
    });

    const elapsedMs = Date.now() - startedAt;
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
            action_sent: actionSent,
            outcome_unknown: outcomeUnknown,
            ...(logs.length ? { logs } : {}),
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
          action_sent: actionSent,
          outcome_unknown: outcomeUnknown,
          ...(logs.length ? { logs } : {}),
        })),
      }],
      isError: true,
    };
  } finally {
    settled = true;
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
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

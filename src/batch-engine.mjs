import { isDeepStrictEqual } from "node:util";
import { throwIfAborted, wait } from "./exec.mjs";
import { elementRefTarget } from "./tools.mjs";

export const MAX_BATCH_STEPS = 64;
export const MAX_BATCH_WALL_MS = 60_000;
export const MAX_DELAY_MS = 2_000;
export const DEFAULT_FIND_TIMEOUT_MS = 3_000;
export const MAX_FIND_TIMEOUT_MS = 10_000;
export const STALE_RECOVERY_TIMEOUT_MS = 1_500;
export const MAX_EXPECT_CHECKS = 4;

const SHORTHAND_ACTIONS = ["click", "type", "pointer", "key"];
const FIND_KEYS = new Set(["query", "role", "exact", "interactive", "app_ref", "window_id", "timeout_ms", "nth"]);
const CHECK_KEYS = new Set([
  "query", "role", "text", "gone", "value", "value_contains",
  "enabled", "focused", "exact", "interactive", "app_ref", "window_id",
  "timeout_ms", "state", "timeout",
]);
const FATAL_POLL_CODES = new Set([
  "cancelled", "control_stopped", "session_paused", "computer_route_changed",
  "app_upgrade_required", "not_granted", "app_denied", "consent_required",
  "consent_pending", "sharing_stopped", "screen_locked",
]);

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function validateCheckSpec(spec, label, computer, validateToolArgs, ServerError) {
  if (!isPlainObject(spec)) throw new ServerError("bad_args", `${label} must be an object`);
  for (const key of Object.keys(spec)) {
    if (!CHECK_KEYS.has(key)) throw new ServerError("bad_args", `${label} does not accept "${key}"`);
  }
  const hasPred = ["query", "role", "text", "value", "value_contains", "enabled", "focused"].some((k) => spec[k] !== undefined);
  if (!hasPred) throw new ServerError("bad_args", `${label} needs at least one condition (query, role, text, value, value_contains, enabled, or focused)`);
  if (spec.query !== undefined && (typeof spec.query !== "string" || !spec.query.trim())) throw new ServerError("bad_args", `${label} query must be a non-empty string`);
  if (spec.role !== undefined && (typeof spec.role !== "string" || !spec.role.trim())) throw new ServerError("bad_args", `${label} role must be a non-empty string`);
  if (spec.text !== undefined && (typeof spec.text !== "string" || !spec.text.trim())) throw new ServerError("bad_args", `${label} text must be a non-empty string`);
  if (spec.value !== undefined && typeof spec.value !== "string") throw new ServerError("bad_args", `${label} value must be a string`);
  if (spec.value_contains !== undefined && typeof spec.value_contains !== "string") throw new ServerError("bad_args", `${label} value_contains must be a string`);
  for (const bk of ["gone", "enabled", "focused", "exact", "interactive"]) {
    if (spec[bk] !== undefined && typeof spec[bk] !== "boolean") throw new ServerError("bad_args", `${label} ${bk} must be boolean`);
  }
  if (spec.state !== undefined && spec.state !== "present" && spec.state !== "absent") {
    throw new ServerError("bad_args", `${label} state must be "present" or "absent"`);
  }
  let timeoutMs = DEFAULT_FIND_TIMEOUT_MS;
  if (spec.timeout_ms !== undefined) {
    if (!Number.isFinite(spec.timeout_ms) || spec.timeout_ms < 0 || spec.timeout_ms > 15_000) {
      throw new ServerError("bad_args", `${label} timeout_ms must be 0..15000`);
    }
    timeoutMs = spec.timeout_ms;
  } else if (spec.timeout !== undefined) {
    if (!Number.isFinite(spec.timeout) || spec.timeout < 0 || spec.timeout > 15) {
      throw new ServerError("bad_args", `${label} timeout must be 0..15 seconds`);
    }
    timeoutMs = spec.timeout * 1000;
  }
  const scope = {};
  if (spec.app_ref !== undefined) scope.app_ref = spec.app_ref;
  if (spec.window_id !== undefined) scope.window_id = spec.window_id;
  if (Object.keys(scope).length) validateToolArgs(computer, "get_app_state", scope);
  return {
    ...spec,
    gone: spec.gone === true || spec.state === "absent",
    timeout_ms: timeoutMs,
  };
}

export function validateFindSelector(selector, label, computer, validateToolArgs, ServerError) {
  if (!isPlainObject(selector)) throw new ServerError("bad_args", `${label} must be a selector object`);
  for (const key of Object.keys(selector)) {
    if (!FIND_KEYS.has(key)) {
      throw new ServerError("bad_args", `${label} needs a nonempty query and/or exact role, with optional exact/interactive/app_ref/window_id/timeout_ms/nth`);
    }
  }
  if ((selector.query !== undefined && (typeof selector.query !== "string" || !selector.query.trim()))
    || (selector.role !== undefined && (typeof selector.role !== "string" || !selector.role.trim()))
    || (!selector.query && !selector.role)) {
    throw new ServerError("bad_args", `${label} needs a nonempty query and/or exact role, with optional exact/interactive/app_ref/window_id/timeout_ms/nth`);
  }
  if (selector.timeout_ms !== undefined && (!Number.isFinite(selector.timeout_ms) || selector.timeout_ms < 0 || selector.timeout_ms > MAX_FIND_TIMEOUT_MS)) {
    throw new ServerError("bad_args", `${label} timeout_ms must be 0..${MAX_FIND_TIMEOUT_MS}`);
  }
  if (selector.nth !== undefined && (!Number.isSafeInteger(selector.nth) || selector.nth < 0)) {
    throw new ServerError("bad_args", `${label} nth must be a non-negative integer`);
  }
  const stateCheck = {};
  for (const k of ["query", "role", "exact", "interactive", "app_ref", "window_id"]) {
    if (selector[k] !== undefined) stateCheck[k] = selector[k];
  }
  validateToolArgs(computer, "get_app_state", stateCheck);
  return selector;
}

function validateBatchFinds(find, resolvedName, resolvedArgs, computer, index, TOOLS, validateToolArgs, ServerError) {
  if (find === undefined) return {};
  if (!isPlainObject(find)) throw new ServerError("bad_args", `step ${index} find must be a selector or target-field map`);
  const isDirectSelector = ["query", "role", "exact", "interactive", "nth", "timeout_ms"].some((k) => Object.hasOwn(find, k));
  const fields = isDirectSelector ? { target: find } : find;
  if (!Object.keys(fields).length) throw new ServerError("bad_args", `step ${index} find is empty`);
  const toolDef = TOOLS.find((tool) => tool.name === resolvedName);
  let scope;
  for (const [field, selector] of Object.entries(fields)) {
    if (!["target", "from_target", "to"].includes(field) || !toolDef?.inputSchema?.properties?.[field] || resolvedArgs[field] !== undefined) {
      throw new ServerError("bad_args", `step ${index} find cannot replace or supply ${field}`);
    }
    validateFindSelector(selector, `step ${index} find`, computer, validateToolArgs, ServerError);
    const current = { app_ref: selector.app_ref, window_id: selector.window_id };
    if (scope && !isDeepStrictEqual(scope, current)) {
      throw new ServerError("bad_args", `step ${index} named targets must share an app/window scope`);
    }
    scope = current;
  }
  return fields;
}

export function validateBatchPlan(args, ctx) {
  const {
    computer, TOOL_NAMES, TOOLS, REQUIRED_ARGS, GRANT,
    resolveTool, validateToolArgs, isConsentDecision, needsUserDecision, isStrict, ServerError,
  } = ctx;
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > MAX_BATCH_STEPS) {
    throw new ServerError("bad_args", `run_actions needs 1..${MAX_BATCH_STEPS} steps`);
  }
  let delayMs = 0;
  if (args.delay_ms !== undefined) {
    if (!Number.isFinite(args.delay_ms) || args.delay_ms < 0 || args.delay_ms > MAX_DELAY_MS) {
      throw new ServerError("bad_args", `delay_ms must be 0..${MAX_DELAY_MS}`);
    }
    delayMs = args.delay_ms;
  }
  const steps = args.steps.map((rawStep, i) => {
    if (!isPlainObject(rawStep)) throw new ServerError("bad_args", `step ${i} needs a tool name`);
    const shorthands = SHORTHAND_ACTIONS.filter((k) => Object.hasOwn(rawStep, k));
    let tool = null;
    let input = {};
    let rawFind;
    let rawPreWait;
    let rawExpect;
    if (rawStep.tool !== undefined) {
      if (typeof rawStep.tool !== "string") throw new ServerError("bad_args", `step ${i} needs a tool name`);
      if (shorthands.length) throw new ServerError("bad_args", `step ${i} cannot combine tool with shorthand action`);
      if (Object.keys(rawStep).some((k) => !["tool", "arguments", "args", "find", "wait_for", "expect"].includes(k))) {
        throw new ServerError("bad_args", `step ${i} accepts tool, arguments (or args), find, wait_for, and expect`);
      }
      if (rawStep.arguments !== undefined && rawStep.args !== undefined) {
        throw new ServerError("bad_args", `step ${i} cannot use both arguments and args`);
      }
      tool = rawStep.tool;
      input = rawStep.arguments !== undefined ? rawStep.arguments : rawStep.args !== undefined ? rawStep.args : {};
      rawFind = rawStep.find;
      rawPreWait = rawStep.wait_for;
      rawExpect = rawStep.expect;
    } else if (shorthands.length > 0) {
      if (shorthands.length > 1) throw new ServerError("bad_args", `step ${i} may specify at most one shorthand action`);
      const actionKey = shorthands[0];
      if (Object.keys(rawStep).some((k) => ![actionKey, "find", "wait_for", "expect"].includes(k))) {
        throw new ServerError("bad_args", `step ${i} shorthand accepts ${actionKey}, find, wait_for, and expect`);
      }
      const body = rawStep[actionKey];
      if (!isPlainObject(body)) throw new ServerError("bad_args", `step ${i} ${actionKey} must be an object`);
      tool = actionKey;
      if (Object.hasOwn(body, "find")) {
        if (rawStep.find !== undefined) throw new ServerError("bad_args", `step ${i} cannot specify find both inside and beside ${actionKey}`);
        const { find: innerFind, ...rest } = body;
        rawFind = innerFind;
        input = rest;
      } else {
        rawFind = rawStep.find;
        input = { ...body };
      }
      rawPreWait = rawStep.wait_for;
      rawExpect = rawStep.expect;
    } else if (rawStep.wait_for !== undefined || rawStep.expect !== undefined) {
      if (Object.keys(rawStep).some((k) => !["wait_for", "expect"].includes(k))) {
        throw new ServerError("bad_args", `step ${i} check-only step accepts wait_for and expect`);
      }
      rawPreWait = rawStep.wait_for;
      rawExpect = rawStep.expect;
    } else {
      throw new ServerError("bad_args", `step ${i} needs a tool name`);
    }

    const preWait = rawPreWait !== undefined ? validateCheckSpec(rawPreWait, `step ${i} wait_for`, computer, validateToolArgs, ServerError) : null;
    let expects = [];
    if (rawExpect !== undefined) {
      const list = Array.isArray(rawExpect) ? rawExpect : [rawExpect];
      if (list.length < 1 || list.length > MAX_EXPECT_CHECKS) {
        throw new ServerError("bad_args", `step ${i} expect accepts 1..${MAX_EXPECT_CHECKS} checks`);
      }
      expects = list.map((spec, idx) => validateCheckSpec(spec, `step ${i} expect[${idx}]`, computer, validateToolArgs, ServerError));
    }

    if (tool === null) {
      if (GRANT && !GRANT.has("get_app_state")) {
        throw new ServerError("not_granted", `step ${i} check requires get_app_state, which is outside this session's capability grant`);
      }
      return { tool: null, arguments: {}, finds: {}, preWait, expects };
    }

    if (!isPlainObject(input)) throw new ServerError("bad_args", `step ${i} arguments must be an object`);
    if (input.computer !== undefined && input.computer !== computer.id) {
      throw new ServerError("bad_args", `step ${i} cannot switch computers inside a batch`);
    }
    if (!TOOL_NAMES.has(tool)) throw new ServerError("unknown_tool", `unknown tool "${tool}"`);
    const resolved = resolveTool(tool, input);
    if (resolved.args.computer !== undefined && resolved.args.computer !== computer.id) {
      throw new ServerError("bad_args", `step ${i} cannot select another computer through an alias`);
    }
    validateToolArgs(computer, resolved.name, resolved.args);
    if (["run_actions", "run_script", "trajectory_replay", "ui_live_frame", "ui_control"].includes(resolved.name)) {
      throw new ServerError("bad_args", "run_actions cannot nest, run scripts, replay, or invoke app-only UI tools");
    }
    if (isConsentDecision(tool, input)) {
      throw new ServerError("bad_args", "consent decisions cannot be a run_actions step — record each one as its own consent call after the user answers");
    }
    if (isStrict() && needsUserDecision(tool, input)) {
      throw new ServerError("consent_needs_user", `${tool} needs the user's own approval as its own call, not a run_actions step`);
    }
    if (GRANT && !GRANT.has(tool) && !GRANT.has(resolved.name)) {
      throw new ServerError("not_granted", `step ${i} is outside this session's capability grant`);
    }
    const finds = validateBatchFinds(rawFind, resolved.name, resolved.args, computer, i, TOOLS, validateToolArgs, ServerError);
    if ((preWait || expects.length || Object.keys(finds).length) && GRANT && !GRANT.has("get_app_state")) {
      throw new ServerError("not_granted", `step ${i} observation check is outside this session's capability grant`);
    }
    for (const field of REQUIRED_ARGS.get(resolved.name) ?? []) {
      if (resolved.args[field] == null && !Object.hasOwn(finds, field)) {
        throw new ServerError("bad_args", `step ${i} ${tool} requires "${field}"`);
      }
    }
    return { tool, resolvedName: resolved.name, arguments: input, finds, preWait, expects };
  });
  return { steps, delayMs };
}

function matchesLocator(el, check) {
  if (check.role && el.role !== check.role) return false;
  if (check.query) {
    const q = String(check.query).trim().toLowerCase();
    if (check.exact) {
      if (![el.label, el.title, el.value].some((v) => v != null && String(v).trim().toLowerCase() === q)) return false;
    } else {
      if (![el.label, el.title, el.value, el.role, el.subrole].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    }
  }
  if (check.text) {
    const t = String(check.text).trim().toLowerCase();
    if (check.exact) {
      if (![el.label, el.title, el.value, el.description].some((v) => v != null && String(v).trim().toLowerCase() === t)) return false;
    } else {
      if (![el.label, el.title, el.value, el.description].some((v) => String(v ?? "").toLowerCase().includes(t))) return false;
    }
  }
  return true;
}

function matchesAttrs(el, check) {
  if (check.value !== undefined && String(el.value ?? "") !== String(check.value)) return false;
  if (check.value_contains !== undefined && !String(el.value ?? "").includes(String(check.value_contains))) return false;
  if (check.enabled !== undefined && (el.enabled !== false) !== check.enabled) return false;
  if (check.focused !== undefined && Boolean(el.focused) !== check.focused) return false;
  return true;
}

export async function pollCheck(check, { computer, callTool, deadline, phase = "wait_for" }) {
  const effectiveDeadline = Math.min(deadline ?? Infinity, Date.now() + (check.timeout_ms ?? DEFAULT_FIND_TIMEOUT_MS));
  let polls = 0;
  let lastCandidates = [];
  let lastError = null;
  for (;;) {
    throwIfAborted();
    polls += 1;
    const obsArgs = {
      ...(check.app_ref !== undefined ? { app_ref: check.app_ref } : {}),
      ...(check.window_id !== undefined ? { window_id: check.window_id } : {}),
      ...(check.interactive === true ? { interactive: true } : {}),
      detail: "summary",
      limit: 200,
      ephemeral: true,
      computer: computer.id,
    };
    const res = await callTool({ name: "get_app_state", arguments: obsArgs });
    const body = JSON.parse(res.content[0].text);
    if (res.isError || body.ok === false) {
      const code = body?.error?.code;
      if (FATAL_POLL_CODES.has(code)) {
        return { ok: false, phase, code, message: body?.error?.message ?? "observation failed", candidates: lastCandidates, polls };
      }
      if (check.gone && (body?.found === false || /application not found/i.test(body?.error?.message ?? ""))) {
        return { ok: true, phase, polls, matched_count: 0 };
      }
      lastError = body?.error ?? { code: "observe_failed", message: "observation failed" };
    } else {
      lastError = null;
      const elements = Array.isArray(body.elements) ? body.elements : [];
      const locatorHits = elements.filter((el) => matchesLocator(el, check));
      const fullHits = locatorHits.filter((el) => matchesAttrs(el, check));
      lastCandidates = (locatorHits.length ? locatorHits : elements).slice(0, 5).map((el) => ({
        index: el.index,
        role: el.role,
        ...(el.label ? { label: el.label } : {}),
        ...(el.value !== undefined && el.value !== "" ? { value: el.value } : {}),
        ...(el.focused === true ? { focused: true } : {}),
        ...(el.enabled === false ? { enabled: false } : {}),
      }));
      if (check.gone) {
        if (!body.tree_truncated && fullHits.length === 0) {
          return { ok: true, phase, polls, matched_count: 0 };
        }
      } else if (fullHits.length > 0) {
        return { ok: true, phase, polls, matched_count: fullHits.length };
      }
    }
    const remaining = effectiveDeadline - Date.now();
    if (remaining <= 0) {
      return {
        ok: false,
        phase,
        code: lastError?.code ?? "condition_not_met",
        message: lastError?.message ?? `${phase} condition was not met within ${check.timeout_ms ?? DEFAULT_FIND_TIMEOUT_MS}ms`,
        candidates: lastCandidates,
        polls,
      };
    }
    await wait(Math.min(150, Math.max(10, remaining)));
  }
}

export async function pollFindFields(finds, { computer, callTool, filterElements, appStates, fail, deadline }) {
  const entries = Object.entries(finds);
  const multiple = entries.length > 1;
  const firstSel = entries[0][1];
  const maxTimeout = Math.max(...entries.map(([, s]) => s.timeout_ms ?? DEFAULT_FIND_TIMEOUT_MS));
  const effectiveDeadline = Math.min(deadline ?? Infinity, Date.now() + maxTimeout);
  let lastFailure = null;
  for (;;) {
    throwIfAborted();
    const lookup = multiple
      ? { app_ref: firstSel.app_ref, window_id: firstSel.window_id, detail: "full", limit: 200 }
      : {
          app_ref: firstSel.app_ref,
          window_id: firstSel.window_id,
          query: firstSel.query,
          role: firstSel.role,
          ...(firstSel.exact ? { exact: true } : {}),
          ...(firstSel.interactive ? { interactive: true } : {}),
          detail: "compact",
          limit: 50,
        };
    const found = await callTool({ name: "get_app_state", arguments: { ...lookup, computer: computer.id } });
    const state = JSON.parse(found.content[0].text);
    if (found.isError || state.ok === false) {
      const code = state?.error?.code;
      if (FATAL_POLL_CODES.has(code) || Date.now() >= effectiveDeadline) {
        return { ok: false, phase: "find", body: state };
      }
      lastFailure = state;
      await wait(Math.min(150, Math.max(10, effectiveDeadline - Date.now())));
      continue;
    }
    const cached = appStates.get(state.state_id);
    const resolvedTargets = {};
    const matchedElements = {};
    let retryableMiss = null;
    let hardFailure = null;

    for (const [field, query] of entries) {
      if (!cached || cached.computerId !== computer.id) {
        hardFailure = fail(computer, "observation_incomplete", "Named lookup cannot prove uniqueness in an incomplete observation. Narrow the app/window or observe and select a target explicitly.", { phase: "find", target_field: field, candidates: [], matched: 0 });
        break;
      }
      const allFiltered = filterElements(cached.elements, {
        detail: multiple ? "full" : "summary",
        query: query.query,
        role: query.role,
        exact: query.exact === true,
        interactive: query.interactive === true,
        limit: null,
        offset: 0,
        compact: false,
      });
      const allHits = allFiltered.elements;
      const candidates = allHits.slice(0, 5).map((el) => ({
        index: el.index,
        role: el.role,
        ...(el.label ? { label: el.label } : {}),
        ...(el.value !== undefined && el.value !== "" ? { value: el.value } : {}),
        ref: `${state.state_id}:${el.index}`,
      }));

      if (allHits.length <= 1 && state.tree_truncated && query.nth === undefined) {
        hardFailure = fail(computer, "observation_incomplete", "Named lookup cannot prove uniqueness in an incomplete observation. Narrow the app/window or observe and select a target explicitly.", { phase: "find", target_field: field, candidates, matched: allHits.length });
        break;
      }

      if (query.nth !== undefined) {
        if (query.nth < allHits.length) {
          const picked = allHits[query.nth];
          resolvedTargets[field] = { type: "element", state_id: state.state_id, index: picked.index };
          matchedElements[field] = { ...picked, ref: `${state.state_id}:${picked.index}` };
          continue;
        }
        retryableMiss = fail(computer, "element_not_found", `Named batch target index ${query.nth} was not found (matched ${allHits.length}).`, { phase: "find", target_field: field, candidates, matched: allHits.length });
        break;
      }

      if (allHits.length === 1) {
        const picked = allHits[0];
        resolvedTargets[field] = { type: "element", state_id: state.state_id, index: picked.index };
        matchedElements[field] = { ...picked, ref: `${state.state_id}:${picked.index}` };
        continue;
      }

      if (allHits.length > 1) {
        if (query.query && !query.exact) {
          const qLower = query.query.trim().toLowerCase();
          const exactHits = allHits.filter((el) => [el.label, el.title].some((v) => v != null && String(v).trim().toLowerCase() === qLower));
          if (exactHits.length === 1) {
            const picked = exactHits[0];
            resolvedTargets[field] = { type: "element", state_id: state.state_id, index: picked.index };
            matchedElements[field] = { ...picked, ref: `${state.state_id}:${picked.index}` };
            continue;
          }
        }
        hardFailure = fail(computer, "element_ambiguous", "Named batch target must match exactly one element. Narrow query/role or observe the app before acting.", { phase: "find", target_field: field, candidates, matched: allHits.length });
        break;
      }

      retryableMiss = fail(computer, "element_not_found", "Named batch target must match exactly one element. Narrow query/role or observe the app before acting.", { phase: "find", target_field: field, candidates, matched: 0 });
      break;
    }

    if (hardFailure) return { ok: false, phase: "find", body: hardFailure };
    if (!retryableMiss) return { ok: true, resolvedTargets, matchedElements, state_id: state.state_id };
    lastFailure = retryableMiss;
    const remaining = effectiveDeadline - Date.now();
    if (remaining <= 0) return { ok: false, phase: "find", body: lastFailure };
    await wait(Math.min(150, Math.max(10, remaining)));
  }
}

function lookupCachedTargetMeta(target, computerId, appStates) {
  let parsed = null;
  if (typeof target === "string") parsed = elementRefTarget(target);
  else if (isPlainObject(target) && target.type === "element" && target.state_id && Number.isSafeInteger(target.index)) {
    parsed = { state_id: target.state_id, index: target.index };
  }
  if (!parsed) return null;
  const st = appStates.get(parsed.state_id);
  if (!st || st.computerId !== computerId) return null;
  const el = st.elements.find((e, idx) => (e.index ?? idx) === parsed.index);
  if (!el || !el.role || typeof el.label !== "string" || !el.label.trim()) return null;
  return {
    role: el.role,
    label: el.label,
    app_ref: st.app_ref,
    window_id: Number.isInteger(el.windowIndex) && el.windowIndex >= 0 ? el.windowIndex : undefined,
  };
}

const batchInputSent = (body) => body?.action_sent === true || body?.steps?.some((step) => batchInputSent(step.receipt ?? step)) === true;

function compactStepReceipt(body) {
  if (!body || typeof body !== "object") return body;
  const out = { ...body };
  delete out.computer;
  delete out.ts;
  if (out.switched === false) delete out.switched;
  return out;
}

export async function executeBatch(computer, args, switched, ctx) {
  const {
    callTool, filterElements, appStates, parseObserveOption, prepareArgs,
    fail, receipt, cancelledCode, GRANT,
  } = ctx;
  let plan, observe = null;
  try {
    plan = validateBatchPlan(args, { ...ctx, computer });
    if (args.observe !== undefined && args.observe !== false) {
      observe = parseObserveOption(computer, args.observe, { defaultSince: true });
      await prepareArgs(computer, "get_app_state", observe, null, {});
    }
  } catch (error) {
    return {
      content: [{
        type: "text",
        text: JSON.stringify(fail(computer, error.code ?? "bad_args", error.message, {
          tool: "run_actions", switched, plan_valid: false, steps: [], completed_steps: 0, attempted_steps: 0, action_sent: false, outcome_unknown: false,
        })),
      }],
      isError: true,
    };
  }

  const { steps, delayMs } = plan;
  const batchDeadline = Date.now() + MAX_BATCH_WALL_MS;
  const results = [];
  let sawNewWindows = false;

  const summary = () => ({
    tool: "run_actions",
    switched,
    steps: results,
    completed_steps: results.filter((step) => step.ok).length,
    attempted_steps: results.length,
    action_sent: results.some((step) => batchInputSent(step.receipt))
      ? true
      : results.some((step) => step.receipt.outcome_unknown)
        ? null
        : false,
    outcome_unknown: results.some((step) => step.receipt.outcome_unknown === true),
  });

  const maybeObserveModalOnFailure = async () => {
    if (!sawNewWindows) return null;
    if (GRANT && !GRANT.has("get_app_state")) return null;
    try {
      const res = await callTool({
        name: "get_app_state",
        arguments: { detail: "compact", limit: 20, interactive: true, computer: computer.id },
      });
      const obs = JSON.parse(res.content[0].text);
      return !res.isError && obs.ok !== false ? obs : null;
    } catch {
      return null;
    }
  };

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (Date.now() >= batchDeadline) {
      const timeoutBody = fail(computer, "batch_timeout", `run_actions exceeded ${MAX_BATCH_WALL_MS}ms wall-time cap before step ${i}`, { phase: "action" });
      results.push({ tool: step.tool ?? "check", ok: false, phase: "action", receipt: compactStepReceipt(timeoutBody) });
      const modalObs = await maybeObserveModalOnFailure();
      return {
        content: [{
          type: "text",
          text: JSON.stringify(fail(computer, "batch_timeout", timeoutBody.error.message, {
            ...summary(), stopped_at: i, phase: "action", ...(modalObs ? { observation: modalObs, modal_dialog_detected: true } : {}),
          })),
        }],
        isError: true,
      };
    }

    if (i > 0 && delayMs > 0) {
      await wait(Math.min(delayMs, Math.max(0, batchDeadline - Date.now())));
    }

    let body = null;
    let isError = false;
    let failPhase = "action";

    try {
      throwIfAborted();

      if (step.preWait) {
        const pre = await pollCheck(step.preWait, { computer, callTool, deadline: batchDeadline, phase: "wait_for" });
        if (!pre.ok) {
          failPhase = "wait_for";
          body = fail(computer, pre.code ?? "condition_not_met", pre.message, { phase: "wait_for", candidates: pre.candidates, polls: pre.polls });
          isError = true;
        }
      }

      const input = { ...step.arguments, computer: computer.id };
      if (!body && step.tool !== null && Object.keys(step.finds).length) {
        const found = await pollFindFields(step.finds, { computer, callTool, filterElements, appStates, fail, deadline: batchDeadline });
        if (!found.ok) {
          failPhase = "find";
          body = found.body;
          isError = true;
        } else {
          Object.assign(input, found.resolvedTargets);
        }
      }

      if (!body && step.tool !== null) {
        const isFinal = i === steps.length - 1;
        const stepPacing = isFinal ? "single" : "batched";
        const cachedMeta = lookupCachedTargetMeta(input.target, computer.id, appStates);
        let result = await callTool({ name: step.tool, arguments: { ...input, _step_pacing: stepPacing } });
        body = JSON.parse(result.content[0].text);
        isError = result.isError;

        if ((isError || body.ok === false)
          && body?.error?.code === "element_stale"
          && body.action_sent !== true
          && body.outcome_unknown !== true
          && cachedMeta) {
          const recovered = await pollFindFields({
            target: {
              role: cachedMeta.role,
              query: cachedMeta.label,
              exact: true,
              ...(cachedMeta.app_ref ? { app_ref: cachedMeta.app_ref } : {}),
              ...(cachedMeta.window_id !== undefined ? { window_id: cachedMeta.window_id } : {}),
              timeout_ms: STALE_RECOVERY_TIMEOUT_MS,
            },
          }, { computer, callTool, filterElements, appStates, fail, deadline: batchDeadline });
          if (recovered.ok && recovered.resolvedTargets?.target) {
            result = await callTool({ name: step.tool, arguments: { ...input, target: recovered.resolvedTargets.target, _step_pacing: stepPacing } });
            body = JSON.parse(result.content[0].text);
            isError = result.isError;
            if (!isError && body.ok !== false) body.stale_ref_recovered = true;
          }
        }

        if (body?.window_changes?.new_windows?.length > 0) sawNewWindows = true;
        if (result.content.some((block) => block.type === "image")) {
          body.image_omitted ??= { reason: "batch_receipt_only", note: "The capture file and raster receipt are available. Call the capture tool directly when the model needs the image." };
        }
      } else if (!body && step.tool === null) {
        body = receipt(computer, { ok: true, tool: "check", checked: true });
      }

      const actionFailed = isError || body.ok === false || (step.tool === "wait_for" && body.matched !== true);
      if (!actionFailed && step.expects.length) {
        for (let ei = 0; ei < step.expects.length; ei += 1) {
          const chk = await pollCheck(step.expects[ei], { computer, callTool, deadline: batchDeadline, phase: "expect" });
          if (!chk.ok) {
            failPhase = "expect";
            const actionSentHere = body?.action_sent === true;
            body = fail(computer, chk.code ?? "condition_not_met", chk.message, {
              phase: "expect",
              expect_index: ei,
              candidates: chk.candidates,
              polls: chk.polls,
              ...(actionSentHere ? { action_sent: true } : {}),
            });
            isError = true;
            break;
          }
        }
      }
    } catch (err) {
      body = fail(computer, err.code === "cancelled" ? cancelledCode() : err.code ?? "step_failed", err.message, { phase: failPhase });
      isError = true;
    }

    const failed = isError || body.ok === false || (step.tool === "wait_for" && body.matched !== true);
    results.push({
      tool: step.tool ?? "check",
      ok: !failed,
      ...(failed ? { phase: failPhase } : {}),
      receipt: compactStepReceipt(body),
    });
    if (failed) {
      const modalObs = await maybeObserveModalOnFailure();
      return {
        content: [{
          type: "text",
          text: JSON.stringify(fail(computer, body.error?.code ?? "condition_not_met", body.error?.message ?? "Batch wait condition was not met", {
            ...summary(),
            stopped_at: i,
            phase: failPhase,
            ...(body.candidates ? { candidates: body.candidates } : {}),
            ...(modalObs ? { observation: modalObs, modal_dialog_detected: true } : {}),
          })),
        }],
        isError: true,
      };
    }
  }

  let observation;
  if (observe) {
    const result = await callTool({ name: "get_app_state", arguments: observe });
    observation = JSON.parse(result.content[0].text);
    if (result.isError || observation.ok === false) {
      return {
        content: [{
          type: "text",
          text: JSON.stringify(fail(computer, observation.error?.code ?? "observe_failed", observation.error?.message ?? "Final observation failed; completed steps must not be replayed", { ...summary(), observation })),
        }],
        isError: true,
      };
    }
  }
  return { content: [{ type: "text", text: JSON.stringify(receipt(computer, { ok: true, ...summary(), ...(observation ? { observation } : {}) })) }] };
}

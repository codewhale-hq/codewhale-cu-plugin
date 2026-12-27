import { isDeepStrictEqual } from "node:util";
import { currentSignal, throwIfAborted, wait, withSignal } from "./exec.mjs";
import { elementRefTarget, SHORTHAND_ACTIONS, MERGED_EXPANSION } from "./tools.mjs";
import { normalizeAppName } from "./consent.mjs";
import { roleMatches } from "./observation-format.mjs";
import { usablePoint } from "./geometry.mjs";

export const MAX_BATCH_STEPS = 64;
export const MAX_BATCH_WALL_MS = 60_000;
export const MAX_DELAY_MS = 2_000;
export const DEFAULT_FIND_TIMEOUT_MS = 3_000;
export const MAX_FIND_TIMEOUT_MS = 10_000;
export const STALE_RECOVERY_TIMEOUT_MS = 1_500;
export const MAX_EXPECT_CHECKS = 4;

const FIND_KEYS = new Set(["query", "name", "role", "exact", "interactive", "app_ref", "window_id", "root_ref", "timeout_ms", "nth"]);
const EDITABLE_FIND_ROLES = new Set([
  "AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXSecureTextField",
  "text", "entry", "password text", "spin button", "combo box",
  "Edit", "Document", "ComboBox",
]);
const PASSIVE_FIND_ROLES = new Set([
  "AXStaticText", "AXGroup", "AXGenericElement", "AXUnknown", "AXHeading", "AXImage",
  "AXScrollArea", "AXSplitGroup", "AXWebArea", "AXWindow", "AXLayoutArea",
  "label", "panel", "filler", "frame", "scroll pane", "document web", "section", "heading", "image",
  "Text", "Pane", "Group", "Window", "Image",
]);
const CLICKABLE_FIND_ROLES = new Set([
  "AXButton", "AXMenuItem", "AXMenuBarItem", "AXMenuButton", "AXPopUpButton",
  "AXCheckBox", "AXRadioButton", "AXSwitch", "AXLink", "AXTab", "AXRow", "AXCell",
  "AXDisclosureTriangle", "AXSlider", "AXIncrementor",
  "push button", "toggle button", "check box", "radio button", "menu item",
  "check menu item", "radio menu item", "link", "page tab", "list item", "tree item", "table cell",
  "Button", "MenuItem", "CheckBox", "RadioButton", "Hyperlink", "TabItem", "ListItem", "TreeItem",
]);
const EDIT_FIND_TOOLS = new Set(["type", "set_value", "select_text"]);
const CLICK_FIND_TOOLS = new Set(["click", ...MERGED_EXPANSION.click, "perform_action"]);
const CHECK_KEYS = new Set([
  "query", "name", "role", "text", "active_cell", "gone", "value", "value_contains",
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

// Validate syntax only. A preceding step may create the raster or observation.
function validClickTarget(target) {
  if (typeof target === "string") return elementRefTarget(target) !== null;
  if (!isPlainObject(target)) return false;
  if (target.type === "element") {
    return Number.isSafeInteger(target.index) && target.index >= 0 &&
      (target.state_id === undefined || (typeof target.state_id === "string" && target.state_id.length > 0));
  }
  if (target.type !== "coordinate" || !usablePoint(target)) return false;
  if (target.space === "screen") return target.raster_id === undefined;
  return (target.space === undefined || target.space === "raster") && target.x >= 0 && target.y >= 0 &&
    (target.raster_id === undefined || (typeof target.raster_id === "string" && target.raster_id.length > 0 && target.raster_id.length <= 128));
}

function actionCompatibleHits(hits, toolName) {
  if (!toolName) return hits;
  if (EDIT_FIND_TOOLS.has(toolName)) {
    return hits.filter((el) => EDITABLE_FIND_ROLES.has(el.role));
  }
  if (CLICK_FIND_TOOLS.has(toolName)) {
    return hits.filter((el) => {
      if (PASSIVE_FIND_ROLES.has(el.role)) return false;
      if (CLICKABLE_FIND_ROLES.has(el.role)) return true;
      return Array.isArray(el.actions) && el.actions.some((a) => ["AXPress", "AXPick", "AXConfirm", "click", "press", "activate", "Invoke"].includes(a));
    });
  }
  return hits;
}

function withDefaultScope(obj, defaultScope) {
  if (!defaultScope || !isPlainObject(obj)) return obj;
  const out = { ...obj };
  if (out.app_ref === undefined && defaultScope.app_ref !== undefined) out.app_ref = defaultScope.app_ref;
  if (out.window_id === undefined && defaultScope.window_id !== undefined) out.window_id = defaultScope.window_id;
  return out;
}

export function validateCheckSpec(spec, label, computer, validateToolArgs, ServerError) {
  if (!isPlainObject(spec)) throw new ServerError("bad_args", `${label} must be an object`);
  for (const key of Object.keys(spec)) {
    if (!CHECK_KEYS.has(key)) throw new ServerError("bad_args", `${label} does not accept "${key}"`);
  }
  if (spec.query !== undefined && spec.name !== undefined) {
    throw new ServerError("bad_args", `${label} uses query for text and app_ref.name for the application. Omit top-level name when query is present.`);
  }
  const normalizedQuery = spec.query !== undefined ? spec.query : spec.name;
  if (spec.active_cell !== undefined) {
    if (typeof spec.active_cell !== "string" || !/^[a-z]{1,3}[1-9][0-9]{0,6}$/i.test(spec.active_cell) ||
        Object.keys(spec).some(k => !["active_cell", "window_id", "app_ref", "timeout_ms", "timeout"].includes(k))) {
      throw new ServerError("bad_args", `${label} active_cell needs a single A1 address as its only condition`);
    }
  }
  const hasPred = spec.active_cell !== undefined || normalizedQuery !== undefined || ["role", "text", "value", "value_contains", "enabled", "focused"].some((k) => spec[k] !== undefined);
  if (!hasPred) throw new ServerError("bad_args", `${label} needs at least one condition (query, name, role, text, value, value_contains, enabled, or focused)`);
  if (normalizedQuery !== undefined && (typeof normalizedQuery !== "string" || !normalizedQuery.trim())) throw new ServerError("bad_args", `${label} query must be a non-empty string`);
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
  const { name: _name, ...restSpec } = spec;
  return {
    ...restSpec,
    ...(normalizedQuery !== undefined ? { query: normalizedQuery } : {}),
    gone: spec.gone === true || spec.state === "absent",
    timeout_ms: timeoutMs,
  };
}

export function validateFindSelector(selector, label, computer, validateToolArgs, ServerError) {
  if (!isPlainObject(selector)) throw new ServerError("bad_args", `${label} must be a selector object`);
  for (const key of Object.keys(selector)) {
    if (!FIND_KEYS.has(key)) {
      throw new ServerError("bad_args", `${label} needs a nonempty query/name and/or role, with optional exact/interactive/app_ref/window_id/root_ref/timeout_ms/nth`);
    }
  }
  if (selector.query !== undefined && selector.name !== undefined) {
    throw new ServerError("bad_args", `${label} uses query for text and app_ref.name for the application. Omit top-level name when query is present.`);
  }
  const normalizedQuery = selector.query !== undefined ? selector.query : selector.name;
  if ((normalizedQuery !== undefined && (typeof normalizedQuery !== "string" || !normalizedQuery.trim()))
    || (selector.role !== undefined && (typeof selector.role !== "string" || !selector.role.trim()))
    || (!normalizedQuery && !selector.role)) {
    throw new ServerError("bad_args", `${label} needs a nonempty query/name and/or role, with optional exact/interactive/app_ref/window_id/root_ref/timeout_ms/nth`);
  }
  if (selector.timeout_ms !== undefined && (!Number.isFinite(selector.timeout_ms) || selector.timeout_ms < 0 || selector.timeout_ms > MAX_FIND_TIMEOUT_MS)) {
    throw new ServerError("bad_args", `${label} timeout_ms must be 0..${MAX_FIND_TIMEOUT_MS}`);
  }
  if (selector.nth !== undefined && (!Number.isSafeInteger(selector.nth) || selector.nth < 0)) {
    throw new ServerError("bad_args", `${label} nth must be a non-negative integer`);
  }
  const { name: _name, ...restSelector } = selector;
  const normalized = {
    ...restSelector,
    ...(normalizedQuery !== undefined ? { query: normalizedQuery } : {}),
  };
  const stateCheck = {};
  for (const k of ["query", "role", "exact", "interactive", "app_ref", "window_id", "root_ref"]) {
    if (normalized[k] !== undefined) stateCheck[k] = normalized[k];
  }
  validateToolArgs(computer, "get_app_state", stateCheck);
  return normalized;
}

function validateBatchFinds(find, resolvedName, resolvedArgs, computer, index, TOOLS, validateToolArgs, ServerError, defaultScope = null) {
  if (find === undefined) return {};
  if (!isPlainObject(find)) throw new ServerError("bad_args", `step ${index} find must be a selector or target-field map`);
  const isDirectSelector = ["query", "name", "role", "exact", "interactive", "nth", "timeout_ms", "root_ref"].some((k) => Object.hasOwn(find, k));
  const fields = isDirectSelector ? { target: find } : find;
  if (!Object.keys(fields).length) throw new ServerError("bad_args", `step ${index} find is empty`);
  const toolDef = TOOLS.find((tool) => tool.name === resolvedName);
  let scope;
  const normalizedFields = {};
  for (const [field, rawSelector] of Object.entries(fields)) {
    if (!["target", "from_target", "to"].includes(field) || !toolDef?.inputSchema?.properties?.[field] || resolvedArgs[field] !== undefined) {
      throw new ServerError("bad_args", `step ${index} find cannot replace or supply ${field}`);
    }
    const scoped = withDefaultScope(rawSelector, defaultScope);
    const selector = validateFindSelector(scoped, `step ${index} find`, computer, validateToolArgs, ServerError);
    const current = { app_ref: selector.app_ref, window_id: selector.window_id, root_ref: selector.root_ref };
    if (scope && !isDeepStrictEqual(scope, current)) {
      throw new ServerError("bad_args", `step ${index} named targets must share an app/window scope`);
    }
    scope = current;
    normalizedFields[field] = selector;
  }
  return normalizedFields;
}

export function validateBatchPlan(args, ctx) {
  const {
    computer, TOOL_NAMES, TOOLS, REQUIRED_ARGS, GRANT,
    resolveTool, validateToolArgs, isConsentDecision, needsUserDecision, isStrict, ServerError,
  } = ctx;
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > MAX_BATCH_STEPS) {
    throw new ServerError("bad_args", `run_actions needs 1..${MAX_BATCH_STEPS} steps`);
  }
  if (args.timeout_ms !== undefined && (!Number.isInteger(args.timeout_ms) || args.timeout_ms < 1 || args.timeout_ms > MAX_BATCH_WALL_MS)) {
    throw new ServerError("bad_args", `timeout_ms must be 1..${MAX_BATCH_WALL_MS}`);
  }
  let delayMs = 0;
  if (args.delay_ms !== undefined) {
    if (!Number.isFinite(args.delay_ms) || args.delay_ms < 0 || args.delay_ms > MAX_DELAY_MS) {
      throw new ServerError("bad_args", `delay_ms must be 0..${MAX_DELAY_MS}`);
    }
    delayMs = args.delay_ms;
  }
  const defaultScope = {};
  if (args.app_ref !== undefined) {
    if (!isPlainObject(args.app_ref)) throw new ServerError("bad_args", "app_ref must be an object");
    defaultScope.app_ref = args.app_ref;
  }
  if (args.window_id !== undefined) defaultScope.window_id = args.window_id;
  if (Object.keys(defaultScope).length) {
    validateToolArgs(computer, "get_app_state", defaultScope);
  }
  const hasDefaultScope = Object.keys(defaultScope).length > 0;
  const steps = args.steps.map((rawStep, i) => {
    if (!isPlainObject(rawStep)) throw new ServerError("bad_args", `step ${i} needs a tool name`);
    const { tool: explicit, args: short, arguments: long, find: outer, wait_for: rawPreWait, expect: rawExpect, ...actions } = rawStep;
    const keys = Object.keys(actions);
    const shorthand = keys[0];
    if (keys.length > 1 || keys.length && (explicit !== undefined || !SHORTHAND_ACTIONS.includes(shorthand))) {
      throw new ServerError("bad_args", `step ${i} needs one action, either tool with args or a single shorthand`);
    }
    if (short !== undefined && long !== undefined) throw new ServerError("bad_args", `step ${i} cannot use both arguments and args`);
    if (explicit === undefined && (short !== undefined || long !== undefined)) {
      throw new ServerError("bad_args", `step ${i} needs a tool name for args`);
    }
    const checkOnly = !keys.length && explicit === undefined && outer === undefined && (rawPreWait !== undefined || rawExpect !== undefined);
    const tool = checkOnly ? null : keys.length ? shorthand : explicit;
    if (!checkOnly && typeof tool !== "string") throw new ServerError("bad_args", `step ${i} needs a tool name`);
    const body = keys.length ? actions[shorthand] : long !== undefined ? long : short !== undefined ? short : {};
    if (!isPlainObject(body)) throw new ServerError("bad_args", `step ${i} arguments must be an object`);

    // Normalize once. All spellings share the same selector validation, grant
    // checks and dispatch path, including the check-only form.
    const { find: inner, ...input } = body;
    if (outer !== undefined && inner !== undefined) throw new ServerError("bad_args", `step ${i} specifies find twice`);
    let rawFind = outer !== undefined ? outer : inner;
    if (keys.length && rawFind === undefined && input.target === undefined && ["name", "query", "role"].some(k => Object.hasOwn(input, k))) {
      rawFind = {};
      for (const k of FIND_KEYS) {
        if (!Object.hasOwn(input, k)) continue;
        rawFind[k] = input[k];
        delete input[k];
      }
    }
    const preWait = rawPreWait !== undefined
      ? validateCheckSpec(hasDefaultScope ? withDefaultScope(rawPreWait, defaultScope) : rawPreWait, `step ${i} wait_for`, computer, validateToolArgs, ServerError)
      : null;
    let expects = [];
    if (rawExpect !== undefined) {
      const list = Array.isArray(rawExpect) ? rawExpect : [rawExpect];
      if (list.length < 1 || list.length > MAX_EXPECT_CHECKS) {
        throw new ServerError("bad_args", `step ${i} expect accepts 1..${MAX_EXPECT_CHECKS} checks`);
      }
      expects = list.map((spec, idx) => validateCheckSpec(hasDefaultScope ? withDefaultScope(spec, defaultScope) : spec, `step ${i} expect[${idx}]`, computer, validateToolArgs, ServerError));
    }

    if (tool === null) {
      if (GRANT && !GRANT.has("get_app_state")) {
        throw new ServerError("not_granted", `step ${i} check requires get_app_state, which is outside this session's capability grant`);
      }
      return { tool: null, arguments: {}, finds: {}, preWait, expects };
    }

    if (input.computer !== undefined && input.computer !== computer.id) {
      throw new ServerError("bad_args", `step ${i} cannot switch computers inside a batch`);
    }
    if (!TOOL_NAMES.has(tool)) throw new ServerError("unknown_tool", `unknown tool "${tool}"`);
    const resolved = resolveTool(tool, input);
    if (resolved.args.computer !== undefined && resolved.args.computer !== computer.id) {
      throw new ServerError("bad_args", `step ${i} cannot select another computer through an alias`);
    }
    const toolDef = TOOLS.find((t) => t.name === resolved.name);
    const stepInput = { ...input };
    if (hasDefaultScope && toolDef?.inputSchema?.properties) {
      if (defaultScope.app_ref !== undefined && toolDef.inputSchema.properties.app_ref && stepInput.app_ref === undefined && resolved.args.app_ref === undefined) {
        stepInput.app_ref = defaultScope.app_ref;
        resolved.args.app_ref = defaultScope.app_ref;
      }
      // Opening another application never inherits the previous window. Activation by ID is explicit.
      if (resolved.name !== "open_application" && defaultScope.window_id !== undefined && toolDef.inputSchema.properties.window_id && stepInput.window_id === undefined && resolved.args.window_id === undefined) {
        if (!(resolved.name === "screenshot" && (stepInput.display !== undefined || stepInput.region !== undefined))) {
          stepInput.window_id = defaultScope.window_id;
          resolved.args.window_id = defaultScope.window_id;
        }
      }
    }
    validateToolArgs(computer, resolved.name, resolved.args);
    if (["run_actions", "run_script", "trajectory_replay", "ui_live_frame", "ui_control"].includes(resolved.name)) {
      throw new ServerError("bad_args", "run_actions cannot nest, run scripts, replay, or invoke app-only UI tools");
    }
    if (isConsentDecision(tool, stepInput)) {
      throw new ServerError("bad_args", "consent decisions cannot be a run_actions step — record each one as its own consent call after the user answers");
    }
    if (isStrict() && needsUserDecision(tool, stepInput)) {
      throw new ServerError("consent_needs_user", `${tool} needs the user's own approval as its own call, not a run_actions step`);
    }
    if (GRANT && !GRANT.has(tool) && !GRANT.has(resolved.name)) {
      throw new ServerError("not_granted", `step ${i} is outside this session's capability grant`);
    }
    const finds = validateBatchFinds(rawFind, resolved.name, resolved.args, computer, i, TOOLS, validateToolArgs, ServerError, hasDefaultScope ? defaultScope : null);
    if ((preWait || expects.length || Object.keys(finds).length) && GRANT && !GRANT.has("get_app_state")) {
      throw new ServerError("not_granted", `step ${i} observation check is outside this session's capability grant`);
    }
    for (const field of REQUIRED_ARGS.get(resolved.name) ?? []) {
      if (resolved.args[field] == null && !Object.hasOwn(finds, field)) {
        throw new ServerError("bad_args", `step ${i} ${tool} requires "${field}"`);
      }
    }
    if (MERGED_EXPANSION.click.includes(resolved.name) && !finds.target && !validClickTarget(resolved.args.target)) {
      throw new ServerError("bad_args", `step ${i} ${tool} needs a returned element ref, an element index or a coordinate target with x and y`);
    }
    const guarded = EDIT_FIND_TOOLS.has(resolved.name) && !preWait?.gone && Boolean(preWait?.active_cell || preWait?.focused);
    if (guarded && resolved.args.target?.type === "coordinate") {
      throw new ServerError("bad_args", `step ${i} cannot click a coordinate to establish guarded focus. Use an element ref or omit target.`);
    }
    return { tool, resolvedName: resolved.name, arguments: stepInput, finds, preWait, expects, guarded };
  });
  return { steps, delayMs, defaultScope: hasDefaultScope ? defaultScope : null };
}

export function observationBudget(deadline) {
  const left = deadline - Date.now();
  return left < 6000 ? { timeout_ms: Math.max(1500, Math.round(left)) } : {};
}

function matchesLocator(el, check) {
  if (check.role && !roleMatches(el.role, check.role)) return false;
  if (check.query) {
    const q = String(check.query).trim().toLowerCase();
    if (check.exact) {
      if (![el.label, el.title, el.value, el.description, el.identifier, el.help, check.role ? el.text : null].some((v) => v != null && String(v).trim().toLowerCase() === q)) return false;
    } else {
      if (![el.label, el.title, el.value, el.description, el.identifier, el.help, el.role, el.subrole, check.role ? el.text : null].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    }
  }
  if (check.text) {
    const t = String(check.text).trim().toLowerCase();
    if (check.exact) {
      if (![el.label, el.title, el.value, el.description, check.role ? el.text : null].some((v) => v != null && String(v).trim().toLowerCase() === t)) return false;
    } else {
      if (![el.label, el.title, el.value, el.description, check.role ? el.text : null].some((v) => String(v ?? "").toLowerCase().includes(t))) return false;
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

// A ref addresses a native control, not its position in a filtered response.
// Compare its live identity even when another field has an identical label.
function sameDestination(el, target) {
  if (!target) return true;
  if (target.role !== el.role || target.label !== el.label || (target.windowIndex ?? 0) !== (el.windowIndex ?? 0)) return false;
  if (target.runtime_id) return isDeepStrictEqual(el.runtime_id, target.runtime_id) && isDeepStrictEqual(el.window_runtime_id, target.window_runtime_id);
  return Array.isArray(target.path) && isDeepStrictEqual(el.path, target.path);
}

export async function pollCheck(check, { computer, callTool, deadline, phase = "wait_for", edit }) {
  const target = edit?.target;
  const field = edit && !check.active_cell;
  if (target) {
    if ((target.app_ref && check.app_ref && !sameApp(target.app_ref, check.app_ref)) ||
        (check.window_id != null && target.window_id != null && target.window_id !== check.window_id)) {
      return { ok: false, phase, message: "The edit and its condition name different destinations.", polls: 0 };
    }
    check = withDefaultScope(check, target);
  }
  const effectiveDeadline = Math.min(deadline ?? Infinity, Date.now() + (check.timeout_ms ?? DEFAULT_FIND_TIMEOUT_MS));
  let polls = 0;
  let lastCandidates = [];
  let lastError = null;
  let offset = 0;
  for (;;) {
    throwIfAborted();
    polls += 1;
    // Filtering by the expected field would hide competing focused controls.
    const obsQuery = !field && (check.query || check.text)?.trim();
    const obsRole = !field && check.role?.trim();
    const obsArgs = {
      ...(check.app_ref !== undefined ? { app_ref: check.app_ref } : {}),
      ...(check.window_id !== undefined ? { window_id: check.window_id } : {}),
      ...(obsQuery ? { query: obsQuery } : {}),
      ...(obsRole ? { role: obsRole } : {}),
      ...(obsQuery && check.exact === true ? { exact: true } : {}),
      ...(field || check.interactive === true ? { interactive: true } : {}),
      detail: target ? "full" : "summary",
      ...(check.active_cell ? { cell_range: check.active_cell, limit: target ? 2 : 1 } : { limit: 200 }),
      ...(offset ? { offset } : {}),
      ephemeral: true,
      ...(check.timeout_ms === DEFAULT_FIND_TIMEOUT_MS ? {} : observationBudget(effectiveDeadline)),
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
      if (check.active_cell) {
        // A cell appearing in the viewport says nothing about keyboard focus.
        const actual = body.active_cell ?? null;
        const matches = typeof actual === "string" && actual.toUpperCase() === check.active_cell.toUpperCase() &&
          (!body.selection_range || body.selection_range === actual);
        if (matches && (!target || (elements.length === 1 && sameDestination(elements[0], target) &&
            elements[0].role === "table cell" && elements[0].label?.toUpperCase() === actual.toUpperCase()))) {
          return { ok: true, phase, polls, matched_count: 1 };
        }
        lastCandidates = [{ active_cell: actual, selection_range: body.selection_range ?? null }];
        lastError = { code: "condition_not_met", message: matches ? "The selected cell does not match the edit target." :
          `Expected active cell ${check.active_cell}, observed ${body.selection_range || actual || "unknown"}` };
      } else if (field) {
        const focused = elements.filter(el => el.focused === true);
        const [el] = focused;
        if (!body.truncated && !body.tree_truncated && focused.length === 1 && el.enabled !== false &&
            EDITABLE_FIND_ROLES.has(el.role) && matchesLocator(el, check) && matchesAttrs(el, check) && sameDestination(el, target)) {
          return { ok: true, phase, polls, matched_count: 1 };
        }
        lastCandidates = focused.slice(0, 5).map(({ role, label }) => ({ role, label, focused: true }));
        lastError = { code: "condition_not_met", message: "Could not verify a single focused field matching the edit." };
      } else {
        const locatorHits = elements.filter((el) => matchesLocator(el, check));
        const fullHits = locatorHits.filter((el) => matchesAttrs(el, check));
        lastCandidates = (locatorHits.length ? locatorHits : elements).slice(0, 5).map((el) => ({
          index: el.index,
          role: el.role,
          ...(el.label ? { label: el.label } : {}),
          ...(el.text ? { text: el.text } : {}),
          ...(el.value !== undefined && el.value !== "" ? { value: el.value } : {}),
          ...(el.focused === true ? { focused: true } : {}),
          ...(el.enabled === false ? { enabled: false } : {}),
        }));
        if (check.gone) {
          if (!body.tree_truncated && !body.truncated && fullHits.length === 0) {
            return { ok: true, phase, polls, matched_count: 0 };
          }
        } else if (fullHits.length > 0) {
          return { ok: true, phase, polls, matched_count: fullHits.length };
        } else if (body.truncated === true && elements.length > 0) {
          offset += elements.length;
          if (Date.now() < effectiveDeadline) continue;
        }
      }
    }
    offset = 0;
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
    await wait(Math.min(80, Math.max(10, remaining)));
  }
}

export async function pollFindFields(finds, { computer, callTool, filterElements, appStates, fail, deadline, toolName = null }) {
  const entries = Object.entries(finds);
  const multiple = entries.length > 1;
  const firstSel = entries[0][1];
  const maxTimeout = Math.max(...entries.map(([, s]) => s.timeout_ms ?? DEFAULT_FIND_TIMEOUT_MS));
  const effectiveDeadline = Math.min(deadline ?? Infinity, Date.now() + maxTimeout);
  let lastFailure = null;
  for (;;) {
    throwIfAborted();
    const budget = maxTimeout === DEFAULT_FIND_TIMEOUT_MS ? {} : observationBudget(effectiveDeadline);
    const lookup = multiple
      ? {
          app_ref: firstSel.app_ref,
          window_id: firstSel.window_id,
          ...(firstSel.root_ref !== undefined ? { root_ref: firstSel.root_ref } : {}),
          detail: "full",
          limit: 200,
          ...budget,
        }
      : {
          app_ref: firstSel.app_ref,
          window_id: firstSel.window_id,
          ...(firstSel.root_ref !== undefined ? { root_ref: firstSel.root_ref } : {}),
          query: firstSel.query,
          role: firstSel.role,
          ...(firstSel.exact ? { exact: true } : {}),
          ...(firstSel.interactive ? { interactive: true } : {}),
          detail: "compact",
          limit: 50,
          ...budget,
        };
    const found = await callTool({ name: "get_app_state", arguments: { ...lookup, computer: computer.id } });
    const state = JSON.parse(found.content[0].text);
    if (found.isError || state.ok === false) {
      const code = state?.error?.code;
      if (FATAL_POLL_CODES.has(code) || Date.now() >= effectiveDeadline) {
        return { ok: false, phase: "find", body: state };
      }
      lastFailure = state;
      await wait(Math.min(80, Math.max(10, effectiveDeadline - Date.now())));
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
        innerNames: true,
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
        ...(el.text ? { text: el.text } : {}),
        ...(el.value !== undefined && el.value !== "" ? { value: el.value } : {}),
        ref: `${state.state_id}:${el.index}`,
      }));

      const hasQuery = typeof query.query === "string" && query.query.trim().length > 0;
      if (allHits.length === 0 && state.tree_truncated && query.nth === undefined) {
        retryableMiss = fail(computer, "observation_incomplete", "Named lookup matched 0 elements in a truncated observation. Narrow query/role, pass root_ref/window_id, or observe explicitly.", { phase: "find", target_field: field, candidates, matched: 0 });
        break;
      }
      if (allHits.length === 1 && state.tree_truncated && query.nth === undefined && !hasQuery) {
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
        let pool = allHits;
        if (query.query && !query.exact) {
          const qLower = query.query.trim().toLowerCase();
          const exactHits = allHits.filter((el) => [el.label, el.title].some((v) => v != null && String(v).trim().toLowerCase() === qLower));
          if (exactHits.length === 1) {
            const picked = exactHits[0];
            resolvedTargets[field] = { type: "element", state_id: state.state_id, index: picked.index };
            matchedElements[field] = { ...picked, ref: `${state.state_id}:${picked.index}` };
            continue;
          }
          if (exactHits.length > 1) pool = exactHits;
        }
        const compat = actionCompatibleHits(pool, toolName);
        if (compat.length === 1) {
          const picked = compat[0];
          resolvedTargets[field] = { type: "element", state_id: state.state_id, index: picked.index };
          matchedElements[field] = { ...picked, ref: `${state.state_id}:${picked.index}` };
          continue;
        }
        hardFailure = fail(computer, "element_ambiguous", "Named batch target must match exactly one element. Narrow query/role or observe the app before acting.", { phase: "find", target_field: field, candidates, matched: allHits.length });
        break;
      }

      retryableMiss = fail(computer, "element_not_found", "No element matched this query/role. Observe the app to see its controls, or drop the role. Items further down a long list may have no name until you scroll to them.", { phase: "find", target_field: field, candidates, matched: 0 });
      break;
    }

    if (hardFailure) return { ok: false, phase: "find", body: hardFailure };
    if (!retryableMiss) return { ok: true, resolvedTargets, matchedElements, state_id: state.state_id };
    lastFailure = retryableMiss;
    const remaining = effectiveDeadline - Date.now();
    if (remaining <= 0) return { ok: false, phase: "find", body: lastFailure };
    await wait(Math.min(80, Math.max(10, remaining)));
  }
}

export function lookupCachedTargetMeta(target, computerId, appStates) {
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
  if (st.partial || st.windowPin) return null;
  const label = el.label.trim().toLowerCase();
  const twins = st.elements.filter((other) => other.role === el.role
    && [other.label, other.title, other.value, other.description, other.identifier, other.help].some((v) => v != null && String(v).trim().toLowerCase() === label));
  if (twins.length > 1) return null;
  return {
    role: el.role,
    label: el.label,
    app_ref: st.app_ref,
    window_id: Number.isInteger(el.windowIndex) && el.windowIndex >= 0 ? el.windowIndex : undefined,
  };
}

const batchInputSent = (body) => body?.action_sent === true || body?.steps?.some((step) => batchInputSent(step.receipt ?? step)) === true;

const sentSoFar = (body) => ({
  ...(batchInputSent(body) ? { action_sent: true } : {}),
  ...(body?.outcome_unknown === true ? { outcome_unknown: true } : {}),
});

function compactStepReceipt(body) {
  if (!body || typeof body !== "object") return body;
  const out = { ...body };
  delete out.computer;
  delete out.ts;
  if (out.switched === false) delete out.switched;
  return out;
}

export function sameApp(ref, bound) {
  if (Number.isInteger(ref.pid) && Number.isInteger(bound.pid)) return ref.pid === bound.pid;
  if (ref.bundle_id && bound.bundle_id) {
    return String(ref.bundle_id).trim().toLowerCase() === String(bound.bundle_id).trim().toLowerCase();
  }
  const name = normalizeAppName(ref.name);
  return name !== "" && name.toLowerCase() === normalizeAppName(bound.name).toLowerCase();
}

const KEYBOARD_TOOLS = new Set(["type", "key", "hold_key"]);

/**
 * Keys without a target go to the open application, or to whatever window is
 * in front when none is open. A batch that names an app must not type into
 * another one, so say why nothing can be sent, or return null when it can.
 */
async function misdirectedKeys(computer, scope, { boundApp, resolveAppIdentity }) {
  const bound = boundApp(computer.id);
  const { app_ref: ref } = scope;
  const label = (app) => app.name ?? app.bundle_id ?? `pid ${app.pid}`;
  if (scope.window_id != null && bound?.x11_window && Number(bound.x11_window) !== scope.window_id) {
    return "The batch names a different window. Activate and observe the target before sending keys.";
  }
  if (bound && (!ref || sameApp(ref, bound))) return null;
  // Resolve aliases only when the request doesn't contradict a known ID.
  // A lookup by name must never override a different explicit process.
  if (bound && !(ref.pid != null && bound.pid != null) && !(ref.bundle_id && bound.bundle_id)) {
    const named = await resolveAppIdentity(computer, ref);
    if (named && sameApp(named, bound)) return null;
  }
  const where = bound ? `keys now go to ${label(bound)}` : "no application is open for input, so keys would go to whatever window is in front";
  return `this batch names ${ref ? label(ref) : `window ${scope.window_id}`}, but ${where}; nothing was sent for this step. Call open_application for that app first, or pass an element as target.`;
}

export async function executeBatch(computer, args, switched, ctx) {
  const {
    parseObserveOption, prepareArgs, fail,
  } = ctx;
  let plan, observe = null;
  try {
    plan = validateBatchPlan(args, { ...ctx, computer });
    if (args.observe !== undefined && args.observe !== false) {
      observe = parseObserveOption(computer, args.observe, { defaultSince: true, checkGrant: true });
      if (plan.defaultScope) {
        if (observe.app_ref === undefined && plan.defaultScope.app_ref !== undefined) observe.app_ref = plan.defaultScope.app_ref;
        if (observe.window_id === undefined && plan.defaultScope.window_id !== undefined) observe.window_id = plan.defaultScope.window_id;
      }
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

  const now = Date.now();
  const localDeadline = now + (args.timeout_ms ?? MAX_BATCH_WALL_MS);
  const deadline = Math.min(localDeadline, ctx.callerDeadline ?? Infinity);
  const budget = Math.max(0, deadline - now);
  const child = ctx.childSignal?.(currentSignal());
  let timedOut = false;
  const timer = child && setTimeout(() => { timedOut = true; child.abort(); }, budget);
  const expired = () => timedOut || Date.now() >= deadline;
  try {
    const run = () => runPlan(computer, plan, switched, ctx, observe, deadline, expired);
    return await (child ? withSignal(child.signal, run) : run());
  } finally {
    clearTimeout(timer);
    child?.release();
  }
}

async function runPlan(computer, plan, switched, ctx, observe, batchDeadline, expired) {
  const { filterElements, appStates, fail, receipt, cancelledCode, GRANT } = ctx;
  const { steps, delayMs } = plan;
  const caller = batchDeadline === ctx.callerDeadline;
  const timeoutCode = caller ? "caller_timeout" : "batch_timeout";
  const timeoutMessage = (caller ? "Caller" : "Batch") + " time expired. Inspect completed_steps and the current state before continuing. Do not replay uncertain input.";
  function checkTime() {
    if (expired()) throw Object.assign(new Error(timeoutMessage), { code: timeoutCode });
    throwIfAborted();
  }
  // Polling, stale-target recovery and the final observation share the same deadline.
  function callTool(request) {
    checkTime();
    return ctx.callTool(request);
  }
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
    if (!sawNewWindows || expired()) return null;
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
    let attempted = false;
    let body = null;
    let isError = false;
    let failPhase = "action";

    try {
      checkTime();
      if (i > 0 && delayMs > 0) {
        if (Date.now() + delayMs >= batchDeadline) throw Object.assign(new Error(timeoutMessage), { code: timeoutCode });
        await wait(delayMs);
      }
      checkTime();

      const checkBefore = async edit => {
        failPhase = "wait_for";
        const pre = await pollCheck(step.preWait, { computer, callTool, deadline: batchDeadline, edit });
        if (!pre.ok) throw Object.assign(new Error(pre.message), {
          code: pre.code ?? "condition_not_met",
          extra: { phase: failPhase, candidates: pre.candidates, polls: pre.polls, action_sent: false },
        });
        checkTime();
        failPhase = "action";
      };
      if (step.preWait && !step.guarded) await checkBefore();

      const input = { ...step.arguments, computer: computer.id };
      if (!body && step.tool !== null && Object.keys(step.finds).length) {
        failPhase = "find";
        const found = await pollFindFields(step.finds, { computer, callTool, filterElements, appStates, fail, deadline: batchDeadline, toolName: step.resolvedName ?? step.tool });
        if (!found.ok) {
          body = found.body;
          isError = true;
        } else {
          failPhase = "action";
          Object.assign(input, found.resolvedTargets);
        }
      }

      const scope = step.guarded && (step.preWait.app_ref || step.preWait.window_id != null) ? step.preWait : plan.defaultScope;
      if (!body && scope && KEYBOARD_TOOLS.has(step.resolvedName) && input.target == null) {
        checkTime();
        const refusal = await misdirectedKeys(computer, scope, ctx);
        if (refusal) {
          body = fail(computer, "app_not_bound", refusal, { phase: "action", action_sent: false });
          isError = true;
        }
      }

      if (!body && step.tool !== null) {
        const isFinal = i === steps.length - 1;
        const stepPacing = isFinal ? "single" : "batched";
        const cachedMeta = lookupCachedTargetMeta(input.target, computer.id, appStates);
        const dispatch = async args => {
          checkTime();
          const request = { name: step.tool, arguments: { ...args, _step_pacing: stepPacing } };
          // Run after live target resolution on every attempt, including retries.
          if (step.guarded && !ctx.callGuardedEdit) await checkBefore(args);
          attempted = true;
          return step.guarded && ctx.callGuardedEdit ? ctx.callGuardedEdit(request, checkBefore) : callTool(request);
        };
        let result = await dispatch(input);
        body = JSON.parse(result.content[0].text);
        isError = result.isError;

        if ((isError || body.ok === false)
          && body?.error?.code === "element_stale"
          && body.action_sent !== true
          && body.outcome_unknown !== true
          && cachedMeta) {
          checkTime();
          const recovered = await pollFindFields({
            target: {
              role: cachedMeta.role,
              query: cachedMeta.label,
              exact: true,
              ...(cachedMeta.app_ref ? { app_ref: cachedMeta.app_ref } : {}),
              ...(cachedMeta.window_id !== undefined ? { window_id: cachedMeta.window_id } : {}),
              timeout_ms: STALE_RECOVERY_TIMEOUT_MS,
            },
          }, { computer, callTool, filterElements, appStates, fail, deadline: batchDeadline, toolName: step.resolvedName ?? step.tool });
          if (recovered.ok && recovered.resolvedTargets?.target) {
            result = await dispatch({ ...input, target: recovered.resolvedTargets.target });
            body = JSON.parse(result.content[0].text);
            isError = result.isError;
            if (!isError && body.ok !== false) body.stale_ref_recovered = true;
          }
        }

        if (expired() && (body?.error?.code === "cancelled" || body?.error?.code === timeoutCode)) {
          body.error = { code: timeoutCode, message: timeoutMessage };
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
          failPhase = "expect";
          const chk = await pollCheck(step.expects[ei], { computer, callTool, deadline: batchDeadline, phase: "expect" });
          if (!chk.ok) {
            const sent = sentSoFar(body);
            body = fail(computer, chk.code ?? "condition_not_met", chk.message, {
              phase: "expect",
              expect_index: ei,
              candidates: chk.candidates,
              polls: chk.polls,
              ...sent,
            });
            isError = true;
            break;
          }
        }
      }
    } catch (err) {
      const timedOut = err.code === timeoutCode || expired();
      const code = timedOut ? timeoutCode : err.code === "cancelled" ? cancelledCode() : err.code ?? "step_failed";
      const unknown = attempted && !body && err.requestDispatched !== false && ctx.mayDeliverInput?.(step.resolvedName ?? step.tool) !== false;
      body = fail(computer, code, timedOut ? timeoutMessage : err.message, {
        phase: failPhase, ...(failPhase === "wait_for" ? err.extra : {}), ...(unknown ? { outcome_unknown: true } : { action_sent: false }), ...sentSoFar(body),
      });
      isError = true;
    }

    const failed = isError || body.ok === false || (step.tool === "wait_for" && body.matched !== true);
    if (attempted || body.error?.code !== timeoutCode || step.tool === null && body.checked) results.push({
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

  if (expired()) {
    return {
      content: [{ type: "text", text: JSON.stringify(fail(computer, timeoutCode, timeoutMessage, {
        ...summary(), phase: observe ? "observe" : "action",
      })) }],
      isError: true,
    };
  }
  let observation;
  if (observe) {
    try {
      const result = await callTool({ name: "get_app_state", arguments: observe });
      observation = JSON.parse(result.content[0].text);
      if (!result.isError && observation.ok !== false) checkTime();
    } catch (err) {
      observation = fail(computer, err.code ?? "observe_failed", err.message);
    }
    if (observation.ok === false || observation.error) {
      if (expired()) observation = fail(computer, timeoutCode, timeoutMessage);
      return {
        content: [{
          type: "text",
          text: JSON.stringify(fail(computer, observation.error?.code ?? "observe_failed", observation.error?.message ?? "Final observation failed; completed steps must not be replayed", { ...summary(), phase: "observe", observation })),
        }],
        isError: true,
      };
    }
  }
  return { content: [{ type: "text", text: JSON.stringify(receipt(computer, { ok: true, ...summary(), ...(observation ? { observation } : {}) })) }] };
}

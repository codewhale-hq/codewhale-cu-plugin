// codewhale-cu tool schemas — single source of truth for tools/list.
// Every action/observation tool accepts an optional `computer` id; supplying it
// switches the active computer first (switch-by-use is the default model).
const computerParam = { type: "string" };

const strategyParam = {
  enum: ["auto", "a11y", "event", "app"],
  description: "macOS click mode: auto (default), a11y, app (window fallback), or event.",
};

export const ELEMENT_REF_PATTERN = "^(s-[0-9a-f]{16}-[1-9][0-9]*):(0|[1-9][0-9]*)$";
const elementRefPattern = new RegExp(ELEMENT_REF_PATTERN);

export function elementRefTarget(value) {
  const match = typeof value === "string" && value.length <= 128 ? elementRefPattern.exec(value) : null;
  if (!match || !Number.isSafeInteger(Number(match[2]))) return null;
  return { type: "element", state_id: match[1], index: Number(match[2]) };
}

const elementTargetSchema = {
  type: "string",
  pattern: ELEMENT_REF_PATTERN,
  maxLength: 128,
};

const targetSchema = {
  oneOf: [
    elementTargetSchema,
    {
      type: "object",
      required: ["type", "x", "y"],
      properties: {
        type: { const: "coordinate" },
        x: { type: "integer" },
        y: { type: "integer" },
        raster_id: { type: "string", minLength: 1, maxLength: 128 },
        space: { enum: ["raster", "screen"] },
      },
      additionalProperties: false,
    },
  ],
};

const postActionWaitParam = {
  enum: ["default", "none"],
};

const appRefSchema = {
  type: "object",
  properties: { pid: { type: "integer" }, name: { type: "string" }, bundle_id: { type: "string" } },
  additionalProperties: false,
};
const computerInput = { type: "object", properties: { computer: computerParam }, additionalProperties: false };
const targetInput = { type: "object", required: ["target"], properties: { target: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false };
const recordingIdInput = { type: "object", required: ["id"], properties: { id: { type: "string" }, computer: computerParam }, additionalProperties: false };

const batchSelector = {
  type: "object",
  anyOf: ["query", "role"].map(requiredKey => ({ required: [requiredKey] })),
  properties: {
    query: { type: "string", minLength: 1 },
    role: { type: "string", minLength: 1 },
    exact: { type: "boolean" },
    interactive: { type: "boolean" },
    nth: { type: "integer", minimum: 0 },
    timeout_ms: { type: "integer", minimum: 0, maximum: 10000 },
    app_ref: appRefSchema,
    window_id: { type: "integer", minimum: 0 },
    root_ref: { type: "string", pattern: ELEMENT_REF_PATTERN },
  },
  additionalProperties: false,
};

const batchCheck = {
  type: "object",
  properties: {
    query: { type: "string", minLength: 1 },
    role: { type: "string", minLength: 1 },
    text: { type: "string", minLength: 1 },
    active_cell: { type: "string", description: "Require a single focused Calc address, e.g. C2." },
    gone: { type: "boolean" },
    value: { type: "string" },
    value_contains: { type: "string" },
    enabled: { type: "boolean" },
    focused: { type: "boolean" },
    timeout_ms: { type: "integer", minimum: 0, maximum: 15000 },
  },
  additionalProperties: false,
};

export const UI_VIEWPORT_URI = "ui://codewhale-cu/viewport.html";
const VIEWPORT_INLINE_META = {
  ui: { resourceUri: UI_VIEWPORT_URI },
  "ui/resourceUri": UI_VIEWPORT_URI,
};
const VIEWPORT_PANE_META = {
  ...VIEWPORT_INLINE_META,
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "Computer Use" }],
  },
};
const APP_ONLY_META = {
  ui: { visibility: ["app"] },
};

// One action map drives discovery, dispatch and capability grants.
const ACTION_WIRES = {
  pointer: { move: "mouse_move", down: "left_mouse_down", up: "left_mouse_up" },
  clipboard: { read: "read_clipboard", write: "write_clipboard" },
  recording: { start: "recording_start", stop: "recording_stop", status: "recording_status", list: "recording_list" },
  computer: {
    list: "computer_list", switch: "computer_switch", register: "computer_register",
    spawn: "computer_spawn", remove: "computer_remove",
  },
  consent: { status: "consent_status", allow: "consent_allow", deny: "consent_deny", revoke: "consent_revoke" },
  browser: {
    start: "browser_start", status: "browser_status", navigate: "browser_navigate",
    snapshot: "browser_snapshot", click: "browser_click", type: "browser_type",
    key: "browser_key", scroll: "browser_scroll", wait: "browser_wait",
    screenshot: "browser_screenshot", stop: "browser_stop",
  },
  trajectory: { start: "trajectory_start", stop: "trajectory_stop", status: "trajectory_status", replay: "trajectory_replay" },
};

// Keep the action choice in sync with preflight. A check can accompany an
// action, or stand alone. A sibling find can supply an otherwise missing target.
const required = (key) => ({ required: [key] });
const batchTarget = { type: ["string", "object"] };
const batchClickTarget = {
  oneOf: [...targetSchema.oneOf, {
    type: "object",
    required: ["type", "index"],
    properties: {
      type: { const: "element" },
      index: { type: "integer", minimum: 0 },
      state_id: { type: "string", minLength: 1 },
    },
  }],
};
const textStep = { type: "object", properties: { text: { type: "string" } }, ...required("text") };
const shorthands = {
  focus: { type: "object" }, wait: { type: "object" }, scroll: { type: "object" },
  get_value: { type: "object" }, set_value: { type: "object" },
  select_text: { type: "object" }, perform_action: { type: "object" },
  click: { type: "object", properties: { target: batchTarget, name: { type: "string" }, role: { type: "string" }, query: { type: "string" } } },
  drag: { type: "object", properties: { from_target: batchTarget, to: batchTarget } },
  type: textStep,
  pointer: { type: "object", properties: { action: { enum: Object.keys(ACTION_WIRES.pointer) } }, ...required("action") },
  key: { ...textStep, properties: { ...textStep.properties, repeat: { type: "integer", minimum: 1, maximum: 100 } } },
};
export const SHORTHAND_ACTIONS = Object.keys(shorthands);

export function batchDescription(grant = null) {
  const can = name => !grant || grant.has(name);
  const example = can("key") ? ' or {"key":{"text":"right","repeat":3}}. Keys confirm delivery only' : "";
  const checks = !can("get_app_state") ? "" : can("type")
    ? ' Guard edits with {"wait_for":{"active_cell":"C2"},"type":{"text":"7"}} or focused:true and a field query. Use observe to verify.'
    : " Use find, wait_for, expect and observe.";
  return `Batch 1..64 steps using tool and args${example}.${checks} On failure check completed_steps and action_sent.`;
}

export function batchStepSchema(names, { selector = batchSelector, observation } = {}) {
  const canRead = names.includes("get_app_state");
  const available = SHORTHAND_ACTIONS.filter((name) => names.includes(name));
  // Some hosts turn a bare object into an empty list of fields. Show common
  // arguments while leaving the individual tool's other fields available.
  const args = { type: "object", properties: { target: batchTarget, text: { type: "string" }, action: { type: "string" } }, additionalProperties: true };
  const rules = [];
  if (canRead && observation) {
    rules.push({
      if: { ...required("tool"), properties: { tool: { const: "get_app_state" } } },
      then: { patternProperties: { "^(args|arguments)$": observation } },
    });
  }
  for (const [field, tools] of Object.entries({ text: ["key", "type"], target: ["click"], action: ["pointer"] })) {
    const enabled = tools.filter((tool) => names.includes(tool));
    if (!enabled.length) continue;
    const constraint = field === "target" && canRead ? { anyOf: [required(field), required("find")] } : required(field);
    const choices = [{ anyOf: [required("args"), required("arguments")], patternProperties: { "^(args|arguments)$": constraint } }];
    if (field === "target" && canRead) choices.push(required("find"));
    rules.push({
      if: { ...required("tool"), properties: { tool: { enum: enabled } } },
      then: { anyOf: choices },
    });
  }
  if (available.includes("click")) {
    // A missing tool means shorthand. Share this constraint across all three
    // spellings without applying it to unrelated tools with a target field.
    rules.push({
      if: { properties: { tool: { const: "click" } } },
      then: { patternProperties: { "^(click|args|arguments)$": { properties: { target: batchClickTarget } } } },
    });
  }
  if (canRead && available.includes("click")) {
    rules.push({ anyOf: [required("find"), { properties: { click: { anyOf: ["target", "name", "role", "query", "find"].map(required) } } }] });
  }
  const actions = Object.fromEntries(available.map((name) => [name, shorthands[name]]));
  if (!canRead && actions.click) actions.click = { type: "object", properties: { target: batchTarget }, ...required("target") };
  const variants = ["tool", ...available].map(required);
  if (canRead) variants.push({ minProperties: 1, properties: { wait_for: {}, expect: {} }, additionalProperties: false });
  const checks = canRead ? {
    find: { oneOf: [selector, { type: "object", minProperties: 1, properties: { target: { type: "object" }, from_target: { type: "object" }, to: { type: "object" } }, additionalProperties: false }] },
    wait_for: batchCheck,
    expect: { oneOf: [{ type: "object" }, { type: "array", minItems: 1, maxItems: 4, items: { type: "object" } }] },
  } : {};
  return {
    type: "object",
    properties: {
      tool: { type: "string", enum: names },
      args, arguments: { type: "object" },
      ...checks,
      ...actions,
    },
    oneOf: variants,
    not: { required: ["args", "arguments"] },
    dependentRequired: { args: ["tool"], arguments: ["tool"] },
    ...(rules.length ? { allOf: rules } : {}),
    additionalProperties: false,
  };
}

export const TOOLS = [
  { name: "preview", description: "Open the viewport. enabled toggles the Mac floating panel.", _meta: VIEWPORT_PANE_META, inputSchema: { type: "object", properties: { enabled: { type: "boolean" }, computer: computerParam }, additionalProperties: false } },
  // ---- computers (switching is a default) ----
  {
    name: "computer", description: "Manage local/SSH/HDC or disposable Docker desktops. Any tool switches by computer ID.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { enum: Object.keys(ACTION_WIRES.computer) }, id: { type: "string", description: "Short id (letters, digits, dot, dash)." }, transport: { enum: ["local", "ssh", "hdc", "docker"] }, label: { type: "string" }, image: { type: "string", description: "spawn/docker image (default: bundled Linux desktop)." }, host: { type: "string" }, port: { type: "integer" }, user: { type: "string" }, knownHosts: { type: "string", description: "ssh: path to trusted host-key file." }, target: { type: "string", description: "hdc: device key (omit if only one)." }, installAgent: { type: "boolean", description: "ssh: push agent on first use (default true)." } }, additionalProperties: false },
  },
  {
    name: "computer_list",
    description: "List registered computers (local, ssh, docker, harmony/hdc) and which one is active. Every other tool acts on the active computer unless given `computer`.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "computer_switch",
    description: "Switch the active computer. Subsequent tools act on it by default.",
    inputSchema: { type: "object", required: ["computer"], properties: { computer: { type: "string", description: "Registered computer id (see computer_list)" } }, additionalProperties: false },
  },
  {
    name: "computer_register",
    description: "Register or update a computer. transport=local (this machine), ssh (runs the bundled remote agent over ssh; agent is pushed automatically), hdc (HarmonyOS device via hdc).",
    inputSchema: {
      type: "object",
      required: ["computer", "transport"],
      properties: {
        computer: { type: "string", description: "Short id for the computer (letters, digits, dot, dash)" },
        transport: { enum: ["local", "ssh", "hdc"] },
        label: { type: "string" },
        host: { type: "string", description: "ssh: hostname" },
        port: { type: "integer", description: "ssh: port (default 22)" },
        user: { type: "string", description: "ssh: user" },
        knownHosts: { type: "string", description: "ssh: absolute path to the existing trusted host-key file" },
        target: { type: "string", description: "hdc: target key (omit for the only connected device)" },
        installAgent: { type: "boolean", description: "ssh: push the remote agent before first use (default true)" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "computer_spawn",
    description: "Spawn a task-owned disposable computer. transport=docker provisions an isolated Linux desktop container registered under `computer`; every other tool works on it unchanged. The spawned computer is destroyed by computer_remove or when the session ends, and stops when its lifetime ends (six hours by default; the receipt says). Prefer it over local when the task does not need the user's own session.",
    inputSchema: {
      type: "object",
      required: ["computer", "transport"],
      properties: {
        computer: { type: "string", description: "Short id for the spawned computer (letters, digits, dot, dash)" },
        transport: { enum: ["docker"] },
        image: { type: "string", description: "docker image (default the plugin's Linux desktop image)" },
        label: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "computer_remove",
    description: "Remove a registered computer. 'local' cannot be removed.",
    inputSchema: { type: "object", required: ["computer"], properties: { computer: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "consent",
    description: "Manage app consent. Standard permits unblocked apps. Confirm purchases only after user approval.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { enum: Object.keys(ACTION_WIRES.consent) },
        app: { type: "string", description: "Name, bundle_id, or pid:<n>." },
        name: { type: "string" }, bundle_id: { type: "string" }, pid: { type: "integer" },
        scope: { enum: ["app", "foreground"] },
        remember: { type: "boolean" },
        confirm: { type: "string", description: "Token from confirmation_required." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "consent_status",
    description: "List recorded app-consent decisions for a computer (persisted and this session's) plus the foreground decision.",
    inputSchema: computerInput,
  },
  {
    name: "consent_allow",
    description: "Record an allow decision: app (name/bundle_id/pid/app string) or scope:'foreground'. remember:true persists it.",
    inputSchema: { type: "object", properties: { computer: computerParam, app: { type: "string" }, name: { type: "string" }, bundle_id: { type: "string" }, pid: { type: "integer" }, scope: { enum: ["app", "foreground"] }, remember: { type: "boolean" }, confirm: { type: "string", description: "Token from a confirmation_required refusal, recorded only after the user approved that exact action." } }, additionalProperties: false },
  },
  {
    name: "consent_deny",
    description: "Record a deny decision: app (name/bundle_id/pid/app string) or scope:'foreground'. remember:true persists it.",
    inputSchema: { type: "object", properties: { computer: computerParam, app: { type: "string" }, name: { type: "string" }, bundle_id: { type: "string" }, pid: { type: "integer" }, scope: { enum: ["app", "foreground"] }, remember: { type: "boolean" } }, additionalProperties: false },
  },
  {
    name: "consent_revoke",
    description: "Remove recorded decisions for an app or scope:'foreground' (session and persisted).",
    inputSchema: { type: "object", properties: { computer: computerParam, app: { type: "string" }, name: { type: "string" }, bundle_id: { type: "string" }, pid: { type: "integer" }, scope: { enum: ["app", "foreground"] } }, additionalProperties: false },
  },
  // ---- observe & resolve ----
  {
    name: "request_access",
    description: "Probe permissions and capabilities of a computer.",
    inputSchema: computerInput,
  },
  {
    name: "list_displays",
    description: "List displays/panels with geometry and pixel scale.",
    inputSchema: computerInput,
  },
  {
    name: "switch_display",
    description: "Set active display index for screenshots/recordings.",
    inputSchema: { type: "object", required: ["index"], properties: { index: { type: "integer", minimum: 1 }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "list_apps",
    description: "List apps. all includes helpers. installed scans Applications.",
    inputSchema: { type: "object", properties: { all: { type: "boolean" }, installed: { type: "boolean" }, query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200 }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "list_windows",
    description: "List window IDs. Mac defaults to bound or frontmost app.",
    inputSchema: {
      type: "object",
      properties: {
        app_ref: appRefSchema,
        query: { type: "string" },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "wait_for",
    description: "Wait for controls to appear or disappear. Returns fresh refs.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Literal text. Select apps via app_ref.name." },
        role: { type: "string" },
        exact: { type: "boolean" },
        state: { enum: ["present", "absent"], default: "present" },
        timeout: { type: "number", minimum: 0.5, maximum: 60 },
        interval: { type: "integer", minimum: 100, maximum: 5000 },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        app_ref: appRefSchema,
        window_id: { type: "integer" },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_app_state",
    description: "Read controls, text and refs. Narrow with query, role, limit or since.",
    inputSchema: {
      type: "object",
      properties: {
        app_ref: appRefSchema,
        window_id: { type: "integer" },
        cell_range: { type: "string", description: "Visible Calc cells, e.g. C2:E8 (Linux, up to 1024). Omitted cells are unknown." },
        include_formatting: { type: "boolean", description: "Include bounded text formatting ranges on Linux." },
        detail: { enum: ["summary", "compact", "full"], default: "summary" },
        format: { enum: ["json", "markdown"], default: "json" },
        since: { type: "string", minLength: 1, maxLength: 128, description: "Diff against a state_id or 'latest'." },
        query: { type: "string", description: "Literal text. Select apps via app_ref.name." },
        exact: { type: "boolean" },
        role: { type: "string" },
        interactive: { type: "boolean", description: "Actionable/focused controls only." },
        root_ref: { type: "string", pattern: ELEMENT_REF_PATTERN, description: "Subtree root ref." },
        parent_ref: { type: "string", pattern: ELEMENT_REF_PATTERN, description: "Alias of root_ref." },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        offset: { type: "integer", minimum: 0 },
        include_ocr: { type: "boolean", default: false },
        ocr_region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[x,y,w,h] screen pts." },
        include_screenshot: { type: "boolean", default: false },
        max_dimension: { type: "integer", minimum: 256, maximum: 8192 },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "screenshot",
    description: "Capture window, display, or region; returns raster_id and geometry.",
    inputSchema: {
      type: "object",
      properties: {
        app_ref: appRefSchema,
        window_id: { type: "integer", minimum: 0, description: "Window index (0 = main standard window)." },
        display: { type: ["integer", "string"] },
        region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[x,y,w,h] screen pts." },
        max_dimension: { type: "integer", minimum: 256, maximum: 8192, description: "Max edge px (default 1568)." },
        path: { type: "string", description: "Inside ~/.codewhale-cu/recordings (omit recommended)." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "zoom",
    description: "Crop screenshot/zoom; returns child raster_id (parallel ok).",
    inputSchema: {
      type: "object",
      required: ["region"],
      properties: {
        raster_id: { type: "string", minLength: 1, maxLength: 128 },
        region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[x,y,w,h] raster px." },
        path: { type: "string", description: "Inside ~/.codewhale-cu/recordings (omit recommended)." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "cursor_position",
    description: "Read the current pointer position in screen points.",
    inputSchema: computerInput,
  },
  {
    name: "list_sessions",
    description: "List local session owners, modes, targets and held inputs.",
    inputSchema: computerInput,
  },
  {
    name: "kill_app",
    description: "Quit a running app by exact name, bundle_id, or pid (force:true force-quits). Refuses ambiguous matches and the helper.",
    inputSchema: { type: "object", properties: { name: { type: "string" }, bundle_id: { type: "string" }, pid: { type: "integer" }, force: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser",
    description: "Control a separate Chromium instance via CDP.",
    inputSchema: {
      type: "object", required: ["action"],
      properties: {
        action: { enum: Object.keys(ACTION_WIRES.browser) },
        url: { type: "string" },
        tab: { type: "string" },
        selector: { type: "string" },
        point: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false, description: "Page-viewport px." },
        text: { type: "string" },
        enter: { type: "boolean" },
        clear: { type: "boolean" },
        key: { type: "string" },
        direction: { enum: ["up", "down", "left", "right"] },
        amount: { type: "integer", minimum: 1, maximum: 50 },
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        include_text: { type: "boolean" },
        state: { enum: ["present", "absent"] },
        timeout: { type: "number", minimum: 0.5, maximum: 30 },
        full: { type: "boolean" },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_start",
    description: "Launch or reuse the self-owned Chromium profile and open this session's tab.",
    inputSchema: { type: "object", properties: { url: { type: "string" }, tab: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_status",
    description: "Read the browser session: running, tabs, and active tab.",
    inputSchema: computerInput,
  },
  {
    name: "browser_navigate",
    description: "Navigate this session's tab to an http(s) or about:blank URL.",
    inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_snapshot",
    description: "Read interactive page elements with unique CSS selectors and visible text.",
    inputSchema: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 }, include_text: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_click",
    description: "Click a CSS selector or page-viewport point.",
    inputSchema: { type: "object", properties: { selector: { type: "string" }, point: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_type",
    description: "Insert text (optional selector focus, clear, and Enter).",
    inputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" }, selector: { type: "string" }, enter: { type: "boolean" }, clear: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_key",
    description: "Press a key or chord in the active browser tab.",
    inputSchema: { type: "object", required: ["key"], properties: { key: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_scroll",
    description: "Scroll the page or a selector by mouseWheel.",
    inputSchema: { type: "object", properties: { direction: { enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 50 }, selector: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_wait",
    description: "Wait until a CSS selector or text is present or absent.",
    inputSchema: { type: "object", properties: { selector: { type: "string" }, query: { type: "string" }, state: { enum: ["present", "absent"] }, timeout: { type: "number", minimum: 0.5, maximum: 30 }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_screenshot",
    description: "Capture the page viewport (or full page) as PNG.",
    inputSchema: { type: "object", properties: { full: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "browser_stop",
    description: "Close this session's tab (or detach in attach mode).",
    inputSchema: computerInput,
  },
  {
    name: "trajectory",
    description: "Record local calls with entered text redacted. Review dry_run before replay.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { enum: Object.keys(ACTION_WIRES.trajectory) }, id: { type: "string" }, dry_run: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "trajectory_start",
    description: "Start recording this session's tool calls to a local JSONL.",
    inputSchema: computerInput,
  },
  {
    name: "trajectory_stop",
    description: "Stop recording and report the file and turn count.",
    inputSchema: computerInput,
  },
  {
    name: "trajectory_status",
    description: "Report whether a trajectory is recording, the file, and recent trajectories.",
    inputSchema: computerInput,
  },
  {
    name: "trajectory_replay",
    description: "Review dry_run's not_replayable indices before replay. Saved capture pins, redacted text and consent decisions cannot replay. Other steps re-enter the normal pipeline and stop at the first refusal.",
    inputSchema: { type: "object", properties: { id: { type: "string" }, dry_run: { type: "boolean" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "set_window_frame",
    description: "Move or resize window `window_id` to {x,y,w,h} screen points; returns before/after readback and `verified`.",
    inputSchema: { type: "object", required: ["window_id", "frame"], properties: { app_ref: appRefSchema, window_id: { type: "integer", minimum: 0 }, frame: { type: "object", properties: { x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" } }, required: ["x", "y", "w", "h"], additionalProperties: false }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "open_application",
    description: "Bind an app in the isolated container (launching if needed — never launch GUI apps to automate via shell open -a/electron/npm start). Pass observe:true to bind and observe in one call.",
    _meta: VIEWPORT_INLINE_META,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" }, bundle_id: { type: "string" }, url: { type: "string", description: "URL or file:/// (local absolute path on macOS)." },
        pid: { type: "integer", description: "Exact PID (overrides name/bundle_id; never launches)." },
        window_id: { type: "integer", minimum: 2, description: "X11 only. Activate an existing list_windows ID with name and activate:true. Never launches." },
        activate: { type: "boolean", description: "Bring to foreground (default false = background)." },
        observe: { oneOf: [{ type: "boolean" }, { type: "object" }], description: "Observe app after binding (true = compact limit 20, or get_app_state args)." },
        post_action_wait: postActionWaitParam,
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  // ---- pointer ----
  {
    name: "click", description: "Click element ref or raster coordinate: button left/right/middle, clicks 1..3 (left only).",
    inputSchema: { type: "object", required: ["target"], properties: { target: targetSchema, button: { enum: ["left", "right", "middle"], default: "left" }, clicks: { type: "integer", minimum: 1, maximum: 3, default: 1 }, strategy: strategyParam, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "pointer", description: "Move, press or release. Foreground HID requires activate:true.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { enum: Object.keys(ACTION_WIRES.pointer) }, target: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "left_click", description: "Left-click a coordinate (pixels in the latest raster or screen points) or an element ref. Uses background accessibility/window clicks by default without taking over the user's cursor; foreground HID requires activate:true.",
    inputSchema: { type: "object", required: ["target"], properties: { target: targetSchema, strategy: strategyParam, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "double_click", description: "Double-click a target.",
    inputSchema: targetInput,
  },
  {
    name: "triple_click", description: "Triple-click a target (e.g. select a paragraph).",
    inputSchema: targetInput,
  },
  {
    name: "right_click", description: "Right-click a target (context menu).",
    inputSchema: targetInput,
  },
  {
    name: "middle_click", description: "Middle-click a target.",
    inputSchema: targetInput,
  },
  {
    name: "mouse_move", description: "Move the pointer without clicking (hover).",
    inputSchema: targetInput,
  },
  {
    name: "left_click_drag", description: "Drag with from_target and to. Use live element refs or {type:\"coordinate\",x,y,space:\"screen\"} for accessibility bounds.",
    inputSchema: { type: "object", required: ["from_target", "to"], properties: { from_target: targetSchema, to: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "left_mouse_down", description: "Press and hold the left button at a target. Release with left_mouse_up.",
    inputSchema: targetInput,
  },
  {
    name: "left_mouse_up", description: "Release the left button pressed by left_mouse_down.",
    inputSchema: { type: "object", properties: { target: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "scroll", description: "Scroll up/down/left/right at a target (prefer an observed scroll-area element).",
    inputSchema: { type: "object", required: ["target"], properties: { target: targetSchema, direction: { enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 100 }, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  // ---- text & keyboard ----
  {
    name: "type", description: "Insert at selection or target. Newlines send Return. Use set_value to replace.",
    inputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" }, delivery: { enum: ["auto", "events"], description: "auto (default) or macOS window-routed events." }, press_enter: { type: "boolean", description: "Press Return after typing." }, target: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "key", description: "Press a key or chord (cmd+c on Mac, ctrl+c on Linux/Win). duration holds it.",
    inputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" }, repeat: { type: "integer", minimum: 1, maximum: 100 }, duration: { type: "number", minimum: 0.05, maximum: 30, description: "Hold seconds (incompatible with repeat/target)." }, target: targetSchema, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "hold_key", description: "Hold a key for `duration` seconds (0.05..30).",
    inputSchema: { type: "object", required: ["text", "duration"], properties: { text: { type: "string" }, duration: { type: "number", minimum: 0.05, maximum: 30 }, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "set_value", description: "Replace an element's full value and report readback `verified`. Element targets only.",
    inputSchema: { type: "object", required: ["target", "value"], properties: { target: elementTargetSchema, value: { type: "string" }, direct: { type: "boolean", description: "One accessibility write, even in Demo Mode." }, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "focus", description: "Focus an observed element through accessibility.",
    inputSchema: targetInput,
  },
  {
    name: "get_value", description: "Read the live accessibility value of an element.",
    inputSchema: { type: "object", required: ["target"], properties: { target: targetSchema, include_formatting: { type: "boolean", description: "Linux text styles" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "find_elements", description: "Search the latest get_app_state (or take a fresh one) for elements matching query/role without returning the full dump.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        role: { type: "string" },
        state_id: { type: "string", description: "Reuse a previous observation; omit to observe now." },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        app_ref: appRefSchema,
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_actions", description: batchDescription(),
    inputSchema: {
      type: "object",
      required: ["steps"],
      properties: {
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 64,
          // Filled from the final visible tool list below.
        },
        timeout_ms: { type: "integer", minimum: 1, maximum: 60000, description: "Batch budget. Reserve time for the reply." },
        delay_ms: { type: "integer", minimum: 0, maximum: 2000 },
        app_ref: appRefSchema,
        window_id: { type: "integer", minimum: 0 },
        observe: { oneOf: [{ type: "boolean" }, { type: "object" }], description: "Read the result in this call. Use true for a compact page or pass get_app_state arguments." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_script", description: "Run sandboxed async JS with cu.* under the same permissions.",
    inputSchema: {
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", minLength: 1, maxLength: 65536 },
        timeout_ms: { type: "integer", minimum: 100, maximum: 120000 },
        max_calls: { type: "integer", minimum: 1, maximum: 500 },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "select_text", description: "Select [start, length] in an element ref ([0,0] places caret at start).",
    inputSchema: { type: "object", required: ["target", "text_range"], properties: { target: elementTargetSchema, text_range: { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 }, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "perform_action", description: "Invoke an advertised accessibility action on an element ref (e.g. AXPress, Invoke).",
    inputSchema: { type: "object", required: ["target", "action"], properties: { target: elementTargetSchema, action: { type: "string" }, post_action_wait: postActionWaitParam, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "invoke_menu", description: "Invoke a menu path like [\"File\",\"New\"] on Mac or Windows.",
    inputSchema: {
      type: "object", required: ["path"],
      properties: {
        path: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "Menu titles from menu bar inward." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  // ---- clipboard / runtime ----
  {
    name: "clipboard", description: "Read or write the system clipboard as UTF-8 text (user's real clipboard).",
    inputSchema: { type: "object", required: ["action"], properties: { action: { enum: Object.keys(ACTION_WIRES.clipboard) }, text: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "read_clipboard", description: "Read the system clipboard as UTF-8 text.",
    inputSchema: computerInput,
  },
  {
    name: "write_clipboard", description: "Write UTF-8 text to the system clipboard.",
    inputSchema: { type: "object", required: ["text"], properties: { text: { type: "string" }, computer: computerParam }, additionalProperties: false },
  },
  // ---- recording ----
  {
    name: "recording", description: "Screen recording: start|stop|status|list.",
    inputSchema: { type: "object", required: ["action"], properties: { action: { enum: Object.keys(ACTION_WIRES.recording) }, id: { type: "string" }, display: { type: "integer" }, fps: { type: "number" }, scale: { type: "number" }, region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4 }, app_ref: appRefSchema, window_id: { type: "integer" }, durationSec: { type: "number" }, intervalMs: { type: "integer" }, computer: computerParam }, additionalProperties: false },
  },
  {
    name: "recording_start",
    description: "Start screen recording on a computer (mp4/mov). Darwin: ScreenCaptureKit via the native helper (timed or until recording_stop; honors region, no recorder overlay, stops on session exit). Pass app_ref to record only the selected app's window rect — captured at start and not tracked across moves. Linux (X11): ffmpeg x11grab, owned by this server and finished by recording_stop or session close; honors region and app_ref (window frame at start). Windows: unavailable; use screenshots. HarmonyOS: snapshot-series muxed with ffmpeg.",
    inputSchema: {
      type: "object",
      properties: {
        display: { type: ["integer", "string"] },
        fps: { type: "integer", minimum: 1, maximum: 60, description: "Frames per second (1-60, default 30)" },
        scale: { type: "number", minimum: 1, maximum: 2, description: "macOS pixel scale (1 or 2; Demo Mode defaults to native Retina display scale)" },
        region: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "[x, y, w, h] in screen points" },
        app_ref: { ...appRefSchema, description: "macOS only: record the rect this app's window occupies at start. Omission follows the app selected by open_application." },
        window_id: { type: "integer", description: "macOS only: zero-based window index within the app; requires or implies app_ref." },
        durationSec: { type: "number", minimum: 1, maximum: 7200, description: "macOS only: auto-stop after N seconds" },
        intervalMs: { type: "integer", minimum: 150, maximum: 5000, description: "harmony snapshot-series frame interval" },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "recording_stop",
    description: "Stop a running recording and finalize the file.",
    inputSchema: recordingIdInput,
  },
  {
    name: "recording_status",
    description: "Status of one recording (running, bytes so far).",
    inputSchema: recordingIdInput,
  },
  {
    name: "recording_list",
    description: "List recordings and screenshots saved on a computer.",
    inputSchema: computerInput,
  },
  // ---- programmatic interface ----
  {
    name: "app_script",
    description: "Local Mac AppleScript or JXA. App blocklist and Automation permissions apply.",
    inputSchema: {
      type: "object", required: ["script"],
      properties: {
        script: { type: "string", minLength: 1 },
        language: { enum: ["applescript", "javascript"] },
        timeout: { type: "number", minimum: 1, maximum: 120, description: "Seconds (default 30)." },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  // ---- kill switch ----
  {
    name: "stop_computer_control",
    description: "Kill switch: refuse all further computer-use actions for the rest of the session. Read-only probes stay available.",
    inputSchema: { type: "object", properties: { reason: { type: "string" } }, additionalProperties: false },
  },
  {
    name: "wait",
    description: "Pause before the next observation (0..30s). Use after actions that animate or load.",
    inputSchema: { type: "object", properties: { seconds: { type: "number", minimum: 0, maximum: 30 } }, additionalProperties: false },
  },
  {
    name: "ui_live_frame",
    description: "Read-only live frame and container status for the Computer Use MCP App viewport.",
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        max_dimension: { type: "integer", minimum: 256, maximum: 1280 },
        if_none_match: { type: "string", maxLength: 128 },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
  {
    name: "ui_control",
    description: "User-initiated viewport controls (focus, unpark, park, pause, resume, or stop) for the Computer Use MCP App.",
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { enum: ["unpark", "focus", "park", "pause", "resume", "stop"] },
        computer: computerParam,
      },
      additionalProperties: false,
    },
  },
];

const dragTool = TOOLS.findIndex(tool => tool.name === "left_click_drag");
TOOLS.splice(dragTool, 0, { ...TOOLS[dragTool], name: "drag" });

export const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

/** Required argument names per tool, straight from each inputSchema. */
export const REQUIRED_ARGS = new Map(TOOLS.map((t) => [t.name, t.inputSchema.required ?? []]));

/** Tools whose target must be an observed element — a coordinate reaches the
 *  backend unresolvable and fails opaquely, so refuse it at the boundary. */
export const ELEMENT_ONLY_TARGET = new Set(["set_value", "select_text", "perform_action"]);

/** Tools that never touch a computer (available even after kill switch). */
export const READ_ONLY_TOOLS = new Set([
  "computer_list", "stop_computer_control", "wait", "request_access", "recording_list", "recording_status",
  "find_elements", "get_value", "list_sessions", "browser_status", "browser_snapshot", "browser_wait", "trajectory_status", "trajectory_start", "trajectory_stop",
  "consent_status", "ui_live_frame",
]);

/** Explicit runner allow-list, independent of the public tool catalog. */
export const REMOTE_TOOLS = new Set([
  "preview", "probe", "list_displays", "switch_display", "list_apps", "list_sessions", "list_windows",
  "open_application", "kill_app", "set_window_frame", "get_app_state", "resolve_element", "screenshot", "zoom",
  "browser_start", "browser_status", "browser_navigate", "browser_snapshot", "browser_click", "browser_type", "browser_key", "browser_scroll", "browser_wait", "browser_screenshot", "browser_stop",
  "left_click", "double_click", "triple_click", "right_click", "middle_click",
  "mouse_move", "left_click_drag", "left_mouse_down", "left_mouse_up", "scroll",
  "type", "key", "hold_key", "set_value", "focus", "get_value", "select_text", "perform_action", "invoke_menu",
  "read_clipboard", "write_clipboard", "cursor_position", "input_owner", "focused_control", "browser_control",
  "recordingStart", "recordingStop", "recordingStatus", "recordingList",
  "app_script",
]);

/** Map public tool name -> backend method name. */
export const BACKEND_METHOD = Object.fromEntries(
  TOOLS.filter((t) => !["computer_list", "computer_switch", "computer_register", "computer_spawn", "computer_remove", "consent_status", "consent_allow", "consent_deny", "consent_revoke", "stop_computer_control", "wait", "wait_for", "find_elements", "run_actions", "run_script", "trajectory_start", "trajectory_stop", "trajectory_status", "trajectory_replay", "ui_live_frame", "ui_control"].includes(t.name))
    .map((t) => [t.name, {
      request_access: "probe",
      recording_start: "recordingStart",
      recording_stop: "recordingStop",
      recording_status: "recordingStatus",
      recording_list: "recordingList",
    }[t.name] ?? t.name]),
);

/**
 * Wire-name expansion for merged tools, used by capability grants: naming a
 * merged tool admits every action it can dispatch to.
 */
export const MERGED_EXPANSION = {
  click: ["left_click", "double_click", "triple_click", "right_click", "middle_click"],
  drag: ["left_click_drag"],
  key: ["key", "hold_key"],
  ...Object.fromEntries(Object.entries(ACTION_WIRES).map(([name, actions]) => [name, Object.values(actions)])),
};

/**
 * Parse CODEWHALE_CU_GRANT — "read-only", or a comma list of tool names —
 * into a wire-name set. The grant is fixed when the server starts (there is
 * no tool that can widen it) and it is enforced twice: here, so the model
 * never sees or reaches an ungranted tool, and at the app daemon, so a
 * narrowed server cannot smuggle one through. Returns null when unset.
 */
export function parseGrant(value) {
  if (value == null || (typeof value === "string" && !value.trim())) return null;
  const out = new Set();
  for (const raw of String(value).split(",")) {
    const name = raw.trim();
    if (!name) continue;
    if (name === "read-only") { for (const tool of OBSERVATION_TOOLS) out.add(tool); continue; }
    if (MERGED_EXPANSION[name]) { for (const tool of MERGED_EXPANSION[name]) out.add(tool); continue; }
    out.add(name);
  }
  return out.size ? out : null;
}

// ---------- MCP tool annotations ----------
// Host-facing hints for approval and sandbox policy (MCP spec `annotations`).
// Hints describe the tool's design; they are not runtime gates. Observation
// tools read local state; `openWorld` is true when a tool acts on applications
// or computers outside this process; `destructive` marks tools that change what
// the user sees or holds (input, clipboard, registrations).
const READ_ONLY_ANNOTATION = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const INPUT_ANNOTATION = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true };
const TOOL_ANNOTATIONS = {
  // Observation — reads only.
  request_access: READ_ONLY_ANNOTATION, computer_list: READ_ONLY_ANNOTATION, list_displays: READ_ONLY_ANNOTATION,
  list_apps: READ_ONLY_ANNOTATION, list_windows: READ_ONLY_ANNOTATION, wait_for: READ_ONLY_ANNOTATION,
  list_sessions: READ_ONLY_ANNOTATION,
  kill_app: INPUT_ANNOTATION,
  set_window_frame: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  get_app_state: READ_ONLY_ANNOTATION, find_elements: READ_ONLY_ANNOTATION, get_value: READ_ONLY_ANNOTATION,
  screenshot: READ_ONLY_ANNOTATION, zoom: READ_ONLY_ANNOTATION, cursor_position: READ_ONLY_ANNOTATION,
  read_clipboard: READ_ONLY_ANNOTATION, recording_list: READ_ONLY_ANNOTATION, recording_status: READ_ONLY_ANNOTATION,
  wait: READ_ONLY_ANNOTATION,
  // Session controls — local state, not the user's apps.
  preview: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  stop_computer_control: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  switch_display: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  recording_start: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  recording_stop: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // Computer registry — touches other machines.
  computer_switch: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  computer_register: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  computer_spawn: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  computer_remove: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // Consent — the user's own decision record, not an action on apps.
  consent: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  consent_status: READ_ONLY_ANNOTATION,
  consent_allow: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  consent_deny: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  consent_revoke: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  open_application: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  // Input — changes what the user sees.
  left_click: INPUT_ANNOTATION, double_click: INPUT_ANNOTATION, triple_click: INPUT_ANNOTATION,
  right_click: INPUT_ANNOTATION, middle_click: INPUT_ANNOTATION, left_click_drag: INPUT_ANNOTATION,
  left_mouse_down: INPUT_ANNOTATION, left_mouse_up: INPUT_ANNOTATION,
  type: INPUT_ANNOTATION, key: INPUT_ANNOTATION, hold_key: INPUT_ANNOTATION, invoke_menu: INPUT_ANNOTATION,
  perform_action: INPUT_ANNOTATION, run_actions: INPUT_ANNOTATION, run_script: INPUT_ANNOTATION,
  // Scripting — acts on apps through their own dictionaries, not through input.
  app_script: INPUT_ANNOTATION,
  mouse_move: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  scroll: INPUT_ANNOTATION,
  set_value: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  focus: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  select_text: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  write_clipboard: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  // Merged surface (aliases keep the wire names above callable).
  click: INPUT_ANNOTATION,
  drag: INPUT_ANNOTATION,
  pointer: INPUT_ANNOTATION,
  browser: INPUT_ANNOTATION,
  trajectory: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  trajectory_status: READ_ONLY_ANNOTATION,
  trajectory_start: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  trajectory_stop: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  trajectory_replay: INPUT_ANNOTATION,
  browser_status: READ_ONLY_ANNOTATION,
  browser_snapshot: READ_ONLY_ANNOTATION,
  browser_wait: READ_ONLY_ANNOTATION,
  browser_screenshot: READ_ONLY_ANNOTATION,
  browser_start: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  browser_stop: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  browser_navigate: INPUT_ANNOTATION,
  browser_click: INPUT_ANNOTATION,
  browser_type: INPUT_ANNOTATION,
  browser_key: INPUT_ANNOTATION,
  browser_scroll: INPUT_ANNOTATION,
  clipboard: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  recording: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  computer: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  ui_live_frame: READ_ONLY_ANNOTATION,
  ui_control: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};
for (const tool of TOOLS) {
  tool.annotations = TOOL_ANNOTATIONS[tool.name] ?? INPUT_ANNOTATION;
}

/**
 * Tools that only observe, straight from their annotations. This is the
 * "read-only" capability grant — distinct from READ_ONLY_TOOLS (the smaller
 * post-kill-switch set that also drives the safety valve).
 */
export const OBSERVATION_TOOLS = new Set(TOOLS.filter((t) => t.annotations.readOnlyHint === true).map((t) => t.name));

/**
 * Tools refused with `computer_busy_human_driving` while a person holds the
 * control lease (src/lease.mjs). Derived fail-closed: every tool that is not
 * an observation and acts on the world is gated unless it is listed here as
 * session bookkeeping. run_actions, run_script and trajectory_replay are gated
 * per step (they re-enter callTool); browser_stop only detaches in attach mode.
 */
const LEASE_EXEMPT = new Set([
  "computer", "computer_switch", "computer_register", "computer_spawn", "computer_remove",
  "trajectory_replay", "run_actions", "run_script", "browser_stop",
]);
export const LEASE_GATED_TOOLS = new Set(TOOLS.filter((t) =>
  !OBSERVATION_TOOLS.has(t.name) && !READ_ONLY_TOOLS.has(t.name) && !LEASE_EXEMPT.has(t.name)
  && (t.annotations.openWorldHint === true || t.annotations.destructiveHint === true)).map((t) => t.name));

/**
 * Merged-away names. They stay callable as aliases (receipts, pinned hosts and
 * existing tests keep working) but never appear in tools/list — the advertised
 * surface is what costs every session context.
 */
// find_elements has its own cached lookup. key is both a parent and a wire.
const HIDDEN_FROM_LIST = new Set(["find_elements", ...Object.values(MERGED_EXPANSION).flat()]);
for (const parent of Object.keys(MERGED_EXPANSION)) HIDDEN_FROM_LIST.delete(parent);
for (const tool of TOOLS) {
  if (HIDDEN_FROM_LIST.has(tool.name)) tool.hidden = true;
}
const batchNames = TOOLS
  .filter(tool => !tool.hidden && !(Array.isArray(tool._meta?.ui?.visibility) && !tool._meta.ui.visibility.includes("model")) && !["run_actions", "run_script", "app_script", "consent"].includes(tool.name)).map(tool => tool.name);
TOOLS.find(tool => tool.name === "run_actions").inputSchema.properties.steps.items = batchStepSchema(batchNames);


const linuxAppRef = {
  type: "object", required: ["name"], properties: {
    name: { type: "string", pattern: "^.*\\S.*$", description: "Full accessibility or application name." },
  }, additionalProperties: false,
};

// Discovery is a projection. Keep TOOLS intact for server-side validation and
// wire aliases, including calls from a host with a cached list.
export function listedTools({ grant, scriptsDisabled, platform, hasRemotes }) {
  const visible = TOOLS.filter(t => !t.hidden && !(t.name === "run_script" && scriptsDisabled));
  if (!grant) return visible;
  const tools = structuredClone(visible.filter(t =>
    ["stop_computer_control", "ui_control"].includes(t.name) ||
    (t.name === "ui_live_frame" && ["screenshot", "zoom", "open_application", "preview"].some(g => grant.has(g))) ||
    grant.has(t.name) || MERGED_EXPANSION[t.name]?.some(wire => grant.has(wire))));
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  // Any tool can switch to a registered computer. A host may also register
  // one later without requesting a fresh list, so keep the union in that case.
  const linuxOnly = platform === "linux" && !hasRemotes && !grant.has("computer_register") && !grant.has("computer_spawn");
  const state = byName.get("get_app_state");
  if (state && !grant.has("screenshot")) {
    delete state.inputSchema.properties.include_screenshot;
    delete state.inputSchema.properties.max_dimension;
    state.description += " Accessibility text only.";
  }
  let selector = batchSelector;
  if (linuxOnly) {
    selector = structuredClone(batchSelector);
    selector.properties.app_ref = linuxAppRef;
    const xid = { type: "integer", minimum: 2, description: "Exact X11 window_id from an observation. Also supply app_ref.name." };
    selector.properties.window_id = xid;
    for (const { name, inputSchema: { properties } } of tools) {
      if (properties.app_ref) properties.app_ref = linuxAppRef;
      if (["get_app_state", "wait_for", "run_actions"].includes(name)) properties.window_id = xid;
      else if (properties.app_ref && name !== "set_window_frame") delete properties.window_id;
      if (name === "get_app_state") {
        delete properties.include_ocr;
        delete properties.ocr_region;
      }
      if (name === "click") properties.strategy = { enum: ["auto", "event"] };
      if (name === "type") delete properties.delivery;
      if (name === "open_application") delete properties.pid;
    }
    if (state) state.description += " Omit app_ref for the focused app. Otherwise use app_ref.name. Omit interactive to read static text.";
    const key = byName.get("key");
    if (key) key.description = "Press a Linux key or chord such as ctrl+c. Prefer shortcuts when pointer input is unavailable.";
  }
  // Keep the same field list for nested reads without repeating the entire
  // get_app_state schema in both observations and the explicit step syntax.
  const observation = state && (linuxOnly || !grant.has("screenshot")) ? {
    type: "object",
    propertyNames: { enum: Object.keys(state.inputSchema.properties) },
    ...(linuxOnly ? { properties: { app_ref: linuxAppRef } } : {}),
  } : null;
  const batch = byName.get("run_actions");
  if (batch) {
    const steps = batch.inputSchema.properties.steps;
    steps.items = batchStepSchema(batchNames.filter(name => byName.has(name)), { selector, observation });
    batch.description = batchDescription(grant);
  }
  for (const tool of [batch, byName.get("open_application")]) {
    if (!tool) continue;
    const props = tool.inputSchema.properties;
    if (!state) {
      props.observe = { const: false };
      if (tool.name === "open_application") tool.description = "Bind an app, launching it if needed. Never shell-launch GUI apps.";
    } else if (observation) {
      props.observe.oneOf = [{ type: "boolean" }, observation];
    }
  }
  return tools;
}

const DRAG_ENDS = { from: "from_target", to_target: "to" };

function withDragEnds(args) {
  const out = { ...args };
  for (const [given, field] of Object.entries(DRAG_ENDS)) {
    if (out[given] === undefined) continue;
    if (out[field] === undefined) out[field] = out[given];
    else if (JSON.stringify(out[field]) !== JSON.stringify(out[given])) throw Object.assign(new Error(`drag got both ${given} and ${field} with different values; send one`), { code: "bad_args" });
    delete out[given];
  }
  return out;
}

const badArgs = (message) => Object.assign(new Error(message), { code: "bad_args" });

/**
 * Expand a merged, advertised tool into the wire tool it dispatches to.
 * Runs before every gate in the dispatcher (required args, kill switch,
 * routing), so a merged call can never bypass one; validation that the wire
 * schema cannot express (which action, what each action needs) lives here and
 * fails as bad_args with the requested name. Unknown names pass through
 * unchanged — the alias surface is the rest of TOOLS.
 */
export function resolveTool(name, args = {}) {
  if (["drag", "left_click_drag"].includes(name) && args && typeof args === "object") args = withDragEnds(args);
  switch (name) {
    case "drag": return { name: "left_click_drag", args };
    case "click": {
      const button = args.button ?? "left";
      const clicks = args.clicks ?? 1;
      const rest = { ...args };
      delete rest.button;
      delete rest.clicks;
      const wire = button === "left" && clicks === 1 ? "left_click"
        : button === "left" && clicks === 2 ? "double_click"
        : button === "left" && clicks === 3 ? "triple_click"
        : button === "right" && clicks === 1 ? "right_click"
        : button === "middle" && clicks === 1 ? "middle_click"
        : null;
      if (!wire) throw badArgs(`click supports left with 1-3 clicks, right x1 or middle x1 (got ${JSON.stringify(button)} x${clicks})`);
      if (button !== "left") delete rest.strategy; // strategy is an a11y-left-click concept
      return { name: wire, args: rest };
    }
    case "key": {
      if (args.duration == null) return { name, args };
      const { duration, repeat, target, ...rest } = args;
      if (repeat != null || target != null) throw badArgs("key with duration holds the key — repeat and target cannot be combined with it");
      if (!Number.isFinite(duration) || duration < 0.05 || duration > 30) throw badArgs("duration must be 0.05..30 seconds");
      return { name: "hold_key", args: { ...rest, duration } };
    }
  }
  if (!Object.hasOwn(ACTION_WIRES, name)) return { name, args };
  const { action, ...rest } = args;
  const actions = ACTION_WIRES[name];
  if (typeof action !== "string" || !Object.hasOwn(actions, action)) {
    const choices = Object.keys(actions).map(a => name === "pointer" || name === "clipboard" ? JSON.stringify(a) : a);
    const last = choices.pop();
    throw badArgs(`${name} action must be ${choices.join(", ")} or ${last} (got ${JSON.stringify(action)})`);
  }
  const wire = actions[action];
  switch (name) {
    case "clipboard":
      if (action === "read") return { name: wire, args: { computer: rest.computer } };
      if (typeof rest.text !== "string") throw badArgs('clipboard action "write" requires text');
      return { name: wire, args: { text: rest.text, computer: rest.computer } };
    case "recording":
      if ((action === "stop" || action === "status") && rest.id == null) throw badArgs(`recording action "${action}" requires id`);
      break;
    case "computer":
      if (action === "list") return { name: wire, args: {} };
      if (rest.id == null) throw badArgs(`computer action "${action}" requires id`);
      rest.computer = rest.id;
      delete rest.id;
      break;
    case "consent": {
      if (action === "status") return { name: wire, args: { computer: rest.computer } };
      const foreground = rest.scope === "foreground";
      const confirming = action === "allow" && typeof rest.confirm === "string";
      if (!foreground && !confirming && rest.app == null && rest.name == null && rest.bundle_id == null && rest.pid == null) {
        throw badArgs(`consent action "${action}" needs an app (name, bundle_id, pid or app string) — or scope:"foreground" for the shared-pointer decision`);
      }
      break;
    }
    case "browser":
      validateBrowserAction(action, rest);
      break;
  }
  return { name: wire, args: rest };
}

function validateBrowserAction(action, rest) {
  switch (action) {
    case "start":
      if (rest.url != null && typeof rest.url !== "string") throw badArgs("browser start url must be a string");
      break;
    case "navigate":
      if (typeof rest.url !== "string" || !rest.url.trim()) throw badArgs('browser action "navigate" requires url');
      break;
    case "click": {
      const hasSelector = typeof rest.selector === "string" && rest.selector.trim();
      const hasPoint = rest.point != null && Number.isFinite(rest.point?.x) && Number.isFinite(rest.point?.y);
      if (hasSelector && hasPoint) throw badArgs('browser action "click" takes selector or point, not both — pick one target');
      if (!hasSelector && !hasPoint) throw badArgs('browser action "click" needs selector (CSS) or point {x,y}');
      if (!hasSelector) delete rest.selector;
      if (!hasPoint) delete rest.point;
      break;
    }
    case "type":
      if (typeof rest.text !== "string" || !rest.text.length) throw badArgs('browser action "type" requires text');
      break;
    case "key":
      if (typeof rest.key !== "string" || !rest.key.trim()) throw badArgs('browser action "key" requires key');
      break;
    case "scroll":
      if (rest.direction != null && !["up", "down", "left", "right"].includes(rest.direction)) throw badArgs('browser action "scroll" direction must be up, down, left or right');
      break;
    case "wait": {
      const hasSel = typeof rest.selector === "string" && rest.selector.trim();
      const hasQ = typeof rest.query === "string" && rest.query.trim();
      if (!hasSel && !hasQ) throw badArgs('browser action "wait" requires selector or query');
      break;
    }
  }
}

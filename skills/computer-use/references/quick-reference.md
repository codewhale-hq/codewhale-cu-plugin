# Quick reference

Every tool takes an optional `computer` id (sticky switch). Every action
receipt is JSON: `ok`, plus what was sent. Verify effects by observing.

Interface order per step: the host's own shell/files/APIs → `app_script`
→ `browser` (CDP) → accessibility elements → pixels. Click only what has
no better interface.

## Compose the workflow

### Batched sequences: `run_actions`

Use `run_actions {steps, app_ref?, window_id?, delay_ms?, observe?, computer?}` for
1–64 known related steps (60 s wall-time cap → `batch_timeout`). Top-level
`app_ref` and `window_id` inherit into step tools (where supported and omitted
on the step, except `screenshot` with `display`/`region`), `find`, `wait_for`,
`expect`, and final `observe`.

Choose one action format per step. Attach `wait_for` before an action or `expect` after it. You can also use a step with just these checks.

- Put the action name in `tool` and its fields in `args` or `arguments`, e.g. `{"tool":"key","args":{"text":"tab"}}`.
- The shorthand forms are `click`, `type`, `pointer` and `key`, e.g. `{"click":{"name":"Continue","role":"button"}}`.
- A click needs a target or a selector. Typing and keystrokes require `text`. A pointer step requires `action`.
- Selectors, checks and final observations require `get_app_state`. If the session lacks that grant, the batch stops before sending input.

Step resolution and checks:
- `find`: single selector `{query|name, role?, exact?, interactive?, nth?, timeout_ms? (0..10000, default 3000), app_ref?, window_id?, root_ref?}` or target-field map `{target?, from_target?, to?}` sharing an app/window/root scope (for drags, resolves both ends from one observation). Multi-hit tie-breaking prefers an exact case-insensitive label/title match, then action-compatible roles (editable for `type`/`set_value`/`select_text`, clickable for `click`/`perform_action`). Ambiguity or staleness stops input.
- `wait_for` (pre-step) and `expect` (1–4 post-step checks): `{query|name?, role?, text?, gone?, state? ("present"|"absent"), value?, value_contains?, enabled?, focused?, exact?, interactive?, app_ref?, window_id?, timeout_ms? (0..15000) | timeout? (0..15)}`.
- `delay_ms` (0..2000): optional inter-step pause (prefer condition-driven `wait_for`/`expect` over fixed delays).
- Auto-recovery: a single `element_stale` failure before input is sent automatically re-resolves by exact role + label (1.5 s cap) and sets `stale_ref_recovered: true`, but only when exactly one control has that role and label; otherwise it stays `element_stale`. If new windows appeared before a failure, `modal_dialog_detected: true` and a compact `observation` are attached.
- `observe`: `true` adds a fresh final state defaulting to `since:"latest"` for the same app/window/view (narrower intervening reads preserve that diff baseline); pass an object (e.g. `{since:"latest", format:"markdown", interactive:true}`) to customize it.
- Receipts report `completed_steps`, `attempted_steps`, `stopped_at`, `phase`, `action_sent`, and `outcome_unknown` — failure never authorizes replaying earlier input. Inline images from captures inside a batch are omitted (`image_omitted`); call `screenshot`, `zoom`, or `get_app_state {include_screenshot:true}` directly for visual decisions.

### Branching & loops: `run_script`

Use `run_script {code, timeout_ms? (100..120000, default 30000), max_calls? (1..500, default 100), computer?}` for loops, branches, readbacks, and multi-step orchestration inside a sandboxed `worker_threads` + `vm` isolate (no `process`, `require`, `fetch`, `Buffer`, timers, `WebAssembly`, `eval`, or dynamic `import`; disable via `CODEWHALE_CU_DISABLE_RUN_SCRIPT=1` → `script_disabled`).

- **Bound app handle (`cu.app`):** `const app = await cu.app(nameOrOpts, opts?)` opens/binds the app and returns a frozen handle exposing `app.ref`, `app.opened`, and auto-scoped methods:
  `state(opts?)`, `find(selector)`, `waitFor(selector)`, `click(target, opts?)`, `doubleClick(target, opts?)`, `rightClick(target, opts?)`, `hover(target, opts?)`, `type(textOrOpts, opts?)`, `key(keyOrOpts, opts?)`, `scroll(targetOrOpts, direction?, amount?)`, `setValue(target, value, opts?)`, `getValue(target, opts?)`, `screenshot(opts?)`, and `menu(path, opts?)`.
- **Top-level `cu.*`:** `cu.open`, `cu.app`, `cu.state`, `cu.screenshot`, `cu.find`, `cu.waitFor`, `cu.click`, `cu.hover`, `cu.type`, `cu.key`, `cu.scroll`, `cu.setValue`, `cu.getValue`, `cu.sleep(ms)`, `cu.call(tool, args?)`, `cu.log(...items)`, and `cu.record(async (started) => ..., opts?)` (starts recording and guarantees `recording stop` in `finally`, returning `{recording, result}`).
- **One app at a time:** a handle works while its app is the open one. After `cu.app(...)` for another app, the older handle is refused with `handle_not_bound`; call `cu.app(...)` again to go back.
- **Await every call.** A call still running when the script ends is waited for (2 s) and reported; `outcome_unknown: true` means one may still have reached the app.
- **Target shorthand:** `target` accepts an opaque ref string, a plain label string (auto-resolved via `find`), `{ref}`, a selector object `{query|name, role?, ...}`, or `{x, y, raster_id?, space?}`.
- **Reliability & safety:** Calls enforce all normal permission, blocklist, and confirmation gates; code is redacted in trajectories. `kill_app`, `run_script`, `trajectory_replay`, `ui_live_frame`, `ui_control`, consent decisions, and switching computers are forbidden inside scripts. Actions default to batched pacing unless `post_action_wait` is passed, recover once from pre-input `element_stale` (`stale_ref_recovered: true`), and auto-stop any active recordings if the script throws or times out.
- **Receipt:** Returns `result`, `calls_count`, `elapsed_ms`, `action_sent`, `outcome_unknown`, `trace` (up to 50 `{step, tool, ok, elapsed_ms, target?, error_code?}` entries; `trace_truncated: true` if capped), and `logs` (up to 100 lines).

After two single actions, the response may include a `hint` to check the expected change. Stop when the goal is verified. The hint recommends only batching or scripting tools available in this session. Keep approval decisions as direct calls and stop on denials, cancellation or unknown input delivery.

## Observe, act, verify (full loop)

1. `list_apps` finds running apps; `installed:true` finds cold-launch targets. Bind the app once with `open_application {name, observe:true}` (never shell-launch GUI apps). Pass `computer` when switching machines and read the receipt's identity.
2. Observe with `get_app_state {format:"markdown", interactive:true}` for compact trees and opaque element `ref`s. Pair `include_screenshot:true` (+ `max_dimension`) when you need both AX refs and pixels in 1 turn. Repeat the same view with `since:"latest"` (or a `state_id`) for identity-keyed `+`/`~`/`-` diffs; `resync_required:true` supplies a new baseline. Use `root_ref` to expand a subtree and `query`/`role`/`limit` to narrow. Re-observe shallow/loading trees.
3. Prefer returned refs, `set_value`, or `focus` then `type`/`key`. Pass `post_action_wait:"none"` between fast steps synchronized with `wait_for`/`expect` rather than blind sleeps. On Linux, keys go to the active window and are refused while a menu is open; observe before typing, and send `key escape` to close a menu. Newlines and `press_enter` send Return.
4. Use screenshots/zoom (or paired `include_screenshot:true`) when the tree cannot answer the task. Coordinates are pixels in the returned raster unless explicitly `space:"screen"`. Pass its `raster_id` in every raster coordinate target and as the parent of `zoom`; use the zoom's new ID for child-image points. OCR targets already carry it. `raster_stale` means observe again; never drop the ID to retry. A pin checks capture identity, not a changed UI.
5. Verify checkpoints with fresh state, `expect`, or `get_value`; a sent action is not proof of success. When `set_value` returns `verified:false`, click/focus the control and use `type`, then verify with `get_value`.

## Observe

- `request_access` — permissions + capabilities; use for setup diagnostics or unknown readiness.
- `list_apps {all?, installed?, query?, limit?}` — running apps by default; `all:true` includes helpers, `installed:true` lists launchable apps, and `query`/`limit` filter by name/bundle_id.
- `list_windows {app_ref?, query?}` — windows with indices for `window_id`, optionally filtered by title.
- `get_app_state {app_ref?, window_id?, detail?, format?, since?, query?, exact?, role?, interactive?, root_ref?, parent_ref?, limit?, offset?, include_ocr?, ocr_region?, include_screenshot?, max_dimension?}` — elements + `state_id` and per-element `ref`s:
  - `format: "markdown"` returns compact `tree_markdown` (collapsing passive wrappers, surfacing `id=<AXIdentifier>`, `help="..."`, `actions=[AXShowAlternateUI]`, and appending a partial-tree footer when truncated); `"json"` is default.
  - `since: state_id | "latest"` returns identity-keyed diffs matching `(windowIndex, role, label)` + semantic signature (`tree_diff` with `+`/`~`/`-` lines in markdown mode, plus `removed_indices` and `reindexed` counts when indices shifted).
  - `include_screenshot: true` (+ `max_dimension` 256..8192, default 1568) captures AX state and window screenshot in parallel in 1 turn, returning inline image + `screenshot` + top-level `raster_id` (requires `screenshot` grant).
  - `interactive: true` keeps actionable, editable, focused, and `AXShowAlternateUI`/`AXShowDefaultUI` controls; `exact: true` matches `query` exactly; `root_ref` (`parent_ref` alias) expands one subtree.
  - `query` (and the `name` alias in `find`/`wait_for`/`expect`/`cu.*`) matches `label`, `title`, `value`, `identifier` (`AXIdentifier`), and `help` (`AXHelp`).
  - `role` accepts native roles or normalized cross-platform aliases: `button`, `textfield`/`input`/`edit`/`entry`, `textarea`/`document`, `menuitem`, `dropdown`/`popupbutton`/`combobox`, `tab`/`pagetab`/`tabitem`, `checkbox`, `radiobutton`, `link`/`hyperlink`, `statictext`/`text`/`label`, `slider`.
  - Truncated trees include `role_counts` and `focused_element` (if off-page). Default summary/compact views omit empty layout groups and report `omitted_containers`.
- `wait_for {query|role, exact?, state?, timeout?, interval?, limit?, app_ref?, window_id?}` — poll until UI appears (`present`) or disappears (`absent`).
- `screenshot {app_ref?|region?|display?, window_id?, max_dimension?, path?}` — raster geometry and `raster_id` (pass `window_id` from `list_windows` on multi-window apps or after `window_not_capturable`; default `max_dimension` is `1568`; omit `path` unless writing inside `~/.codewhale-cu/recordings`).
- `zoom {region, raster_id, path?}` — crop that parent; returns a new child `raster_id` (parallel crops of the same generation keep sibling IDs valid).
- `get_value {target}` — read an element's live value.
- `cursor_position` — hardware pointer in screen points.
- `list_sessions` — live sessions with bound targets, modes, and held pointers.
- `clipboard {action:"read"}` — user clipboard text (ask before reading if unsure).

## Act

For raster points use `target:{type:"coordinate",x,y,raster_id}` from the image
you observed. OCR targets include the ID. A new capture or app binding retires
the previous raster generation; `raster_stale` / `no_raster` means observe again.
Never remove the pin to retry. Absolute `space:"screen"` points cannot carry a
raster ID. Browser viewport points use the browser's separate contract.

Action tools (`open_application`, `click`, `pointer`, `drag`, `scroll`, `type`,
`key`, `set_value`, `focus`, `select_text`, `perform_action`) accept
`post_action_wait?: "default" | "none"` — pass `"none"` between fast steps when
waiting on explicit UI conditions (`wait_for`/`expect`).

- `click {target, button?, clicks?, strategy?, post_action_wait?}` — left (1–3 clicks), right, or middle.
- `type {text, target?, delivery?, press_enter?, post_action_wait?}` — Unicode-safe; verifies by readback where possible (`text_verified` preserved with `press_enter`). On macOS, `delivery:"events"` uses the confirmed window key-event route; never switch delivery mode to replay uncertain input.
- `key {text, repeat?|duration?, target?, post_action_wait?}` — chords like `cmd+s` (macOS) / `ctrl+s` (Linux/Win); `duration` holds the key (0.05..30 s).
- `set_value {target, value, direct?, post_action_wait?}` — semantic full-field replacement with readback `verified`; `direct:true` skips Demo Mode typing. Strict mode refuses `value_not_verified` and stops batches; standard mode attaches a `hint` to click/focus and `type` instead when `verified:false`.
- `run_actions {steps, app_ref?, window_id?, delay_ms?, observe?}` — 1–64 steps with scope inheritance, shorthand actions, polling `find`, `wait_for`/`expect`, and optional final `observe`.
- `run_script {code, timeout_ms?, max_calls?}` — sandboxed async JS with `cu.*` / `cu.app(...)` and per-call timing `trace`.
- `select_text {target, text_range, post_action_wait?}` · `focus {target, post_action_wait?}`
- `perform_action {target, action, post_action_wait?}` — invoke an advertised accessibility action (e.g. `AXPress`, `Invoke`, or `AXShowAlternateUI` to reveal hover-only controls).
- `scroll {target, direction, amount?, post_action_wait?}` · `drag {from_target, to, post_action_wait?}` (`from` and `to_target` also work)
- `invoke_menu {path:["File","New"]}` — app-level/menu-only commands on macOS and Windows; `menu_item_not_found` lists up to 20 available titles at that level. Capitals and a final `...` in titles do not matter. For document Save prefer `key {text:"cmd+s", target}` (`ctrl+s` on Windows) with an observed window ref.
- `pointer {action, target?, post_action_wait?}` — `move`/`down`/`up` primitives (background window-routed by default; foreground HID requires `open_application {activate:true}`).
- `app_script {script, language?, timeout?}` — macOS local only: AppleScript (default) or JXA via `osascript`. Respects the app blocklist and Automation permissions (`automation_denied`). Strict mode (`CODEWHALE_CU_APPROVAL=strict` or `CODEWHALE_CU_APP_SCRIPT=apps`) enables exact-script approval and lexical restrictions.

## Apps & computers

- `open_application {name|bundle_id|pid, url?, activate?, observe?, post_action_wait?}` — bind the target app in background `"window"` container mode by default (launching if needed; opt into virtual display with `CODEWHALE_CU_CONTAINER=virtual`; never shell-launch GUI apps). `observe:true` or a `get_app_state` object observes in one round-trip. With the screenshot grant, `observe:{include_screenshot:true}` returns the image inline and its ID in `observation.raster_id`. A missing app returns `app_not_found`.
- `list_apps {installed:true}` — installed catalog (openable apps, running or not, one subdirectory deep).
- `kill_app {name|bundle_id|pid, force?}` — quit an app (forbidden inside `run_script`); refuses ambiguous matches (pass `pid`) and the helper. Linux closes the window first (`still_running` if refused; `force:true` sends SIGKILL).
- `set_window_frame {app_ref?, window_id, frame:{x,y,w,h}}` — move/resize one window across macOS, Windows, and Linux (X11/Wayland); returns before/after readback and `verified`.
- `preview {}` / `preview {enabled}` — `preview {}` opens the live MCP App container viewport pane; `enabled:true|false` toggles the optional macOS floating panel.
- `computer {action, id?, ...}` — `list` | `switch` | `register` | **`spawn`** | `remove`. `spawn {id, transport:"docker", image?}` provisions a task-owned disposable Linux desktop (destroyed on `remove` or session end).
- `recording {action, id?, display?, fps?, scale?, region?, app_ref?, window_id?, durationSec?, intervalMs?}` — `start` | `stop` | `status` | `list` (macOS ScreenCaptureKit 1–60 fps + Retina `scale`, Linux X11 ffmpeg, HarmonyOS snapshot mux; Windows unavailable). `stop` writes `<id>.turns.json` with `turns_count`, `dead_air_ms`, and `fast_forward_plan`.

## Browser (CDP)

- `browser {action:"start", url?}` — self-owned Chromium profile + this session's tab; the user's own browser is never touched.
- `browser {action:"navigate", url}` — `http(s)` or `about:blank`; waits for load (`verified`).
- `browser {action:"snapshot", query?, limit?, include_text?}` — visible interactive elements (with unique CSS selectors, labels, values, `href`s) and page text without taking a screenshot.
- `browser {action:"click", selector | point}` — CSS selector's box center (runs pre-click viewport and `document.elementFromPoint` occlusion checks, refusing `outside_viewport` or `covered` with `covered_by` before clicking) or page-viewport pixels from a browser screenshot.
- `browser {action:"type", text, selector?, enter?, clear?}` — inserts Unicode text, optional focus selector, `clear:true` to replace, and Enter.
- `browser {action:"key", key}` — key or chord (e.g. `Escape`, `Enter`, `Tab`, `cmd+a`).
- `browser {action:"scroll", direction?, amount?, selector?}` — scroll page or selector via `mouseWheel`.
- `browser {action:"wait", selector?, query?, state?, timeout?}` — wait until selector or text is `present` or `absent`.
- `browser {action:"screenshot", full?}` — page PNG (inline image); viewport is the click-point space.
- `browser {action:"status"}` · `browser {action:"stop"}` — tabs/active tab; close this session's tab.

## Session & recovery receipts

- Standard approval mode (`approval:"standard"`, default on all platforms) admits every non-denied app with no per-app or trust prompt. Set `CODEWHALE_CU_APPROVAL=strict` for per-app prompts, exact-script approval, and background-only refusals.
- `consent {action:"status"|"allow"|"deny"|"revoke", ...}` — inspect exclusions, block an app (`deny`), or confirm one payment/purchase token (`allow` + `confirm:"<token>"`) only after user approval.
- `trajectory {action:"start"|"stop"|"status"|"replay", id?, dry_run?}` — record to local owner-only JSONL (entered text and `run_script` code redacted). Review `dry_run`'s `not_replayable` steps first; saved capture pins, redacted text, and consent decisions cannot replay.
- `stop_computer_control {reason?}` — kill switch; input for this session ends.
- Capability grant (`CODEWHALE_CU_GRANT="read-only"` or comma tool list) restricts tools and `next_call` suggestions (`not_granted`).

Key receipt fields:
- `hint` & `next_call: {tool, arguments}`: structured recovery guidance attached to recoverable errors (omitted when `action_sent`, `outcome_unknown`, `request_dispatched`, or a policy/stop refusal applies, and filtered by `CODEWHALE_CU_GRANT`).
- `current_state_id`: latest valid observation ID attached to `unknown_state` / `element_stale` refusals when available.
- `yield_ms`: time waited for a gap in hardware input before taking a shared surface; a deny never carries `action_sent`.

## Recipes

Fast form fill + diff verify (`run_actions`):
```json
{
  "app_ref": { "name": "TextEdit" },
  "steps": [
    { "type": { "text": "Quarterly summary", "post_action_wait": "none" }, "find": { "role": "textarea" } },
    { "click": { "post_action_wait": "none" }, "find": { "name": "Save", "role": "button" }, "expect": { "text": "Saved", "timeout_ms": 3000 } }
  ],
  "observe": { "since": "latest", "format": "markdown", "interactive": true }
}
```

Branching workflow with bound handle (`run_script`):
```js
const app = await cu.app("Notes");
const search = await app.find({ role: "textfield", name: "Search" });
await app.setValue(search.ref, "Roadmap");
const readback = await app.getValue(search.ref);
if (!String(readback.value ?? "").includes("Roadmap")) {
  await app.click(search.ref);
  await app.type("Roadmap", { press_enter: true });
}
await app.waitFor({ query: "Q4 Roadmap", timeout_ms: 4000 });
return await app.state({ format: "markdown", interactive: true, since: "latest" });
```

Close a window without borrowing focus:
1. Click the window's close-button element (`role:"button"`), or send `key {text:"cmd+w", target}` on an observed window ref.
2. `list_windows` → confirm window is gone.

Fill and submit a web form (CDP, no pixels):
1. `browser {action:"start", url:"https://example.com"}`
2. `browser {action:"type", selector:"#email", text:"alice"}`
3. `browser {action:"click", selector:"button[type=submit]"}`
4. Verify with `browser {action:"status"}` or `browser {action:"snapshot"}`.

> Background document commands depend on the app's key window. Use an observed
> document target with `key` for Save, and its close-button element for Close.
> Never retry a disabled menu unchanged. `open_application` retires the previous
> app's indices; always re-observe after switching apps.

> Per-action wire names (`left_click`, `read_clipboard`, `recording_start`,
> `computer_list`, `hold_key`, …) remain callable as aliases; `tools/list`
> advertises the merged set above.

# Quick reference

Every tool takes an optional `computer` id (sticky switch). Every action
receipt is JSON: `ok`, plus what was sent. Verify effects by observing.

Interface order per step: the host's own shell/files/APIs → `app_script`
→ `browser` (CDP) → accessibility elements → pixels. Click only what has
no better interface.

## Compose the workflow

Use the host's existing composition runtime for loops, branches, repeated rows or values passed between tools. In Codewhale this is `execute_tools`: `await tools.call(name, args)` returns `{content, metadata, truncated}`. Discover schemas inside that program when needed, check `truncated` before parsing, and return only the task result and required receipts. Use the exact discovered names. Keep consent decisions, app-script approval and other interactive approvals as their own direct calls. Stop on denials, cancellation or unknown input delivery; catching an exception never grants a retry or a broader route.

For fixed sequences use `run_actions`, retaining each step's normal guards. Its final observation defaults to `since:"latest"` for the same app/window/view; intervening narrower lookups do not replace that diff baseline. A missing/incomplete baseline returns a full state. Successful repeated direct inputs receive a compact batching hint; reads and steps inside a batch do not add repeated hints.

`run_actions` preserves capture file/raster receipts and flags omitted inline
images. For a visual decision, call `screenshot` or `zoom` directly. In
Codewhale, use direct `tool_search` to load that schema first; `execute_tools`
keeps nested text/JSON and does not expose nested image blocks as images.

## Observe, act, verify (full loop)

1. `list_apps` finds running apps; `installed:true` finds cold-launch targets. Open the intended app once; do not guess identities. Pass `computer` when switching machines and read the receipt's identity.
2. Start with `get_app_state` for text, controls and opaque element refs. Pass a returned ref as `target`; `state_id` is for cached searches and diffs. Use `query`, `role`, `limit` to narrow. Repeat the same view with `since:state_id` (or `"latest"`) for changed rows; `resync_required:true` supplies a new full baseline. `removed_indices` left that view. Missing labels are unknown; do not guess them. Re-observe shallow/loading trees.
3. Prefer returned refs, `set_value`, or `focus` then `type`/`key`. On Linux, keys go to the active window and are refused while a menu is open; observe before typing, and send `key escape` to close a menu. Newlines and `press_enter` send Return. `wait_for` handles UI transitions. Re-observe after stale targets or a timeout.
4. Use screenshots/zoom only when the tree cannot answer the task. Whole-screen shots show every app. Coordinates are pixels in the returned raster unless explicitly `space:"screen"`. Pass its `raster_id` in every raster coordinate target and as the parent of `zoom`; use the zoom's new ID for child-image points. OCR targets already carry it. `raster_stale` means observe again; never drop the ID to retry. A pin detects capture replacement, not a changed UI. Never calculate from a file path, omitted image, stale raster or invented state. Text-only models may use macOS OCR, not infer graphical meaning.
5. Verify with fresh state or field readback; a sent action is not proof of success. When typing says `verified:false`, inspect the requested screenshot before relying on it.

Prefer `run_actions` for 1–8 known related `{tool,arguments}` steps (`args` is an alias). `find:{query,role,app_ref?,window_id?}` observes a unique target immediately before a step. For a drag, `find:{from_target:{query,role},to:{query,role}}` resolves both ends from one fresh observation with a shared app/window scope. Use the exact role to disambiguate controls from their text. Ambiguity or staleness stops input. `wait_for` timeout stops later steps. `observe:true` adds fresh compact final state, avoiding another model round trip; an object supplies its arguments. Inspect `completed_steps`, `action_sent`, `outcome_unknown`: failure never authorizes replaying earlier input.

## Observe
- `request_access` — permissions + capabilities; use for setup diagnostics or unknown readiness.
- `list_apps {all?, installed?, query?, limit?}` — running apps by default; `all:true` includes helpers, `installed:true` lists launchable apps, and `query`/`limit` filter by name/bundle_id.
- `list_windows {app_ref?, query?}` — windows with indices for `window_id`, optionally filtered by title.
- `get_app_state {app_ref?, query?, exact?, role?, interactive?, limit?, detail?, since?}` — elements +
  `state_id` and a `ref` per element. `interactive:true` keeps actionable/editable/focused controls; `exact:true` matches `query` exactly. Truncated trees include `role_counts` and `focused_element` (if off-page). `since` takes an earlier state ID or `"latest"` for diffs, otherwise a full baseline.
- Filter an already returned `elements` array in host code; use `get_app_state {query,role}` for a fresh narrow view.
- Default summary/compact views omit empty layout groups and report `omitted_containers`. Full views and explicit query/role searches retain them. Original indices and target identities stay in the cache.
- `wait_for {query|role, exact?, state, timeout?}` — poll until UI appears/disappears.
- `screenshot {app_ref?|region?|display?, max_dimension?}` — raster geometry and `raster_id` for visual work (default captures scale `max_dimension` to `1568` on macOS/Windows/Linux).
- `zoom {region, raster_id}` — crop that parent; returns a new child `raster_id`.
- `get_value {target}` — read an element's value.
- `cursor_position` — hardware pointer.
- `list_sessions` — who is driving this machine: live sessions with bound targets, modes, and held pointers.
- `clipboard {action:"read"}` — user clipboard text (ask before reading if unsure).

Unverified `set_value` returns `value_not_verified` and stops known batches.
Typing with Return preserves `text_verified`; a key receipt alone cannot
verify the text. Observe the resulting field or saved effect. On macOS,
`type {target, text, delivery:"events"}` explicitly uses the target window's
confirmed key-event route when an app ignores or refuses accessibility text.
It needs a current helper and retains all focus, input-owner and stop guards.
Never use a different delivery mode to replay uncertain input.

## Act

For raster points use `target:{type:"coordinate",x,y,raster_id}` from the image
you observed. OCR targets include the ID. A new capture, crop or app binding
retires the previous raster; `raster_stale` / `no_raster` means observe again.
Never remove the pin to retry. Absolute `space:"screen"` points cannot carry
a raster ID. Browser viewport points use the browser's separate contract.

- `click {target, button?, clicks?}` — left (1–3 clicks), right, or middle.
- `type {text, target?, press_enter?}` — unicode-safe; verifies by read-back where possible.
- `key {text, repeat?|duration?}` — chords like `cmd+s`; `duration` holds the key.
- `set_value {target, value}` — semantic write with read-back.
- `run_actions {steps, observe?}` — 1–8 `{tool,arguments}` steps (`args` is an
  alias). `find:{query,role,app_ref?,window_id?}` resolves a fresh unique element
  for that step. `observe:true` adds compact final state. Stop on failure; read
  completed steps and delivery uncertainty before continuing.
- `select_text {target, text_range}` · `focus {target}` · `perform_action {target, action}`
- `scroll {target, direction, amount?}` · `drag {from_target, to}`
- `invoke_menu {path:["File","New"]}` — app-level/menu-only commands. For document Save use `key {text:"cmd+s",target}` with its observed window ref; use its close button for Close.
- `pointer {action, target?}` — move/down/up primitives (foreground/shared only).
- `app_script {script, language?, timeout?}` — macOS local only: AppleScript
  (default) or JXA through osascript. `result` is stdout; refusals are
  `script_error`, `script_timeout`, `automation_denied` (-1743 consent),
  `script_refused` (shell escapes, ObjC bridge, terminal apps, or an app not
  named with a literal) and `unsupported_on_transport` on ssh/docker/hdc.
  Exact-script human approval and app exclusions still apply after host trust.

## Apps & computers
- `open_application {name|bundle_id|pid, activate?, observe?}` — bind the input target (`observe:true` or `get_app_state` args observes immediately in one round-trip); `app_not_found` when the selector resolves nowhere.
- `list_apps {installed:true}` — the installed catalog (openable apps, running or not, one subdirectory deep) instead of the running list.
- `kill_app {name|bundle_id|pid, force?}` — quit an app; refuses an ambiguous name match (pass pid); never the helper itself. Linux: closes the window first; `still_running` means the app refused to quit; `force:true` sends SIGKILL and discards unsaved work.
- `set_window_frame {app_ref?, window_id, frame:{x,y,w,h}}` — move/resize one window; readbacks report what the app actually did (`verified`, `ax_errors`).
- `preview {enabled}` — optional floating panel with captured window and agent/user cursors; off by default. Enable only when the user asks to watch.
- `computer {action, id?}` — list / switch / register / **spawn** / remove.
  `spawn {id, transport:"docker", image?}` provisions a task-owned disposable
  Linux desktop (registered `owned:true`, becomes active) — the default
  workspace for anything that does not need the user's own session. `remove`
  or session end destroys it. `local` stays for work in the user's session.
- `recording {action, …}` — start / stop / status / list (opt-in screen recordings: macOS ScreenCaptureKit, Linux X11 ffmpeg; Windows unavailable).

## Browser (CDP)
- `browser {action:"start", url?}` — self-owned Chromium profile + this session's tab; the user's own browser is never touched.
- `browser {action:"navigate", url}` — http(s) or about:blank; waits for load (`verified`).
- `browser {action:"snapshot", query?, limit?, include_text?}` — read visible interactive elements (with unique CSS selectors, labels, values, `href`s) and page text without taking a screenshot.
- `browser {action:"click", selector | point}` — CSS selector's box center, or page-viewport pixels from a browser screenshot.
- `browser {action:"type", text, selector?, enter?, clear?}` — inserts text (unicode), optional focus selector, `clear:true` to replace existing text, and Enter.
- `browser {action:"key", key}` — press a key or chord (e.g. `Escape`, `Enter`, `Tab`, `cmd+a`).
- `browser {action:"scroll", direction?, amount?, selector?}` — scroll the page or a selector via mouseWheel.
- `browser {action:"wait", selector?, query?, state?, timeout?}` — wait until a selector or text is present or absent.
- `browser {action:"screenshot", full?}` — page PNG (inline image); viewport is the click-point space.
- `browser {action:"status"}` · `browser {action:"stop"}` — tabs/active tab; close this session's tab (last one out closes the browser).

## Session
- On Mac, `approval:"standard"` (see `request_access`) admits every app the
  person has not denied, with no per-app or trust prompt, so never request
  one. `strict` approval, other platforms and non-local computers keep the
  per-app or native-trust flow described in the operating details.
- `consent {action:"status"}` reports current helper trust and exclusions
  without opening a prompt. Current-helper app `deny` or `revoke` narrows
  access; it cannot clear native exclusions. The person revokes host trust
  in the native controls. Honor foreground exclusions too.
- Older/direct routes retain the per-app ledger and its `allow`/`deny`/`revoke`
  flow; follow actual receipts and record only the person's decision.
  Never rename targets, switch connections or alter installation state to
  bypass a denial. `remember:true` is not native host enrollment.
- `consent {action:"allow", confirm:"<token>"}` records the user's approval
  of one exact pay/buy/send/transfer/delete call that refused
  `confirmation_required` — only after they approved it.
- `list_sessions` — live sessions on this machine (content-free) and the user's control mode.
- `trajectory {action:"start"|"stop"|"status"|"replay", id?, dry_run?}` — record to local, owner-only JSONL; entered text is redacted. Saved capture pins, redacted text and consent decisions do not replay. Review `not_replayable` first; other steps re-enter the normal pipeline and stop at the first refusal.
- `stop_computer_control {reason?}` — kill switch; input for this session ends.
- Capability grant (host config): `CODEWHALE_CU_GRANT="read-only"` or a tool list — the session can never see or call beyond it (`not_granted`).

Receipt fields worth reading: `yield_ms` is how long an action waited for a
gap in the user's hardware input before taking a shared surface; a deny
never carries `action_sent`.

## Recipes

Type into the document body:
1. `open_application {name:"TextEdit", activate:false}`
2. `get_app_state {role:"AXTextArea"}` → ref
3. `type {target:"<returned-ref>", text:"…"}`
4. `get_value {target:"<returned-ref>"}` → confirm

Close a window without borrowing focus:
1. Press the window's close-button element (`click` on the window's
   `AXButton`), or use an available `invoke_menu` close action. A modified
   key such as cmd+w also works; it goes to the app's process.
2. `list_windows` → window gone

Fill and submit a web form (CDP, no pixels):
1. `browser {action:"start", url:"https://…"}`
2. `browser {action:"type", selector:"#email", text:"…"}`
3. `browser {action:"click", selector:"button[type=submit]"}`
4. Verify with `browser {action:"status"}` (url/title) or a fresh
   `browser {action:"screenshot"}` — never assume the click landed.

Record and re-verify a session:
1. `trajectory {action:"start"}`
2. …do the work…
3. `trajectory {action:"stop"}` → file + turns
4. `trajectory {action:"replay", id, dry_run:true}` to review the plan and
   `not_replayable` steps. Saved capture pins, entered text and consent decisions
   cannot replay; replay stops at the first such step. Observe and plan new
   actions instead of stripping or remapping saved pins. Other steps re-enter
   the normal gates when replayed without `dry_run`.

> Background document commands depend on the app's key window. Use an observed
> document target with `key` for Save, and its close-button element for Close.
> Never retry a disabled menu unchanged. Verify the saved result.

Move between apps mid-task: `open_application` retires the previous app's
indices; always `get_app_state` after switching.

> The per-action wire names (`left_click`, `read_clipboard`, `recording_start`,
> `computer_list`, `hold_key`, …) remain callable as aliases; `tools/list`
> advertises the merged set above.

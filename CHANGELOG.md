# Release notes

## Unreleased

## 0.17.12 — candidate

- Browser snapshots match full labels, values and links after password redaction. Each element lists shortened previews in `truncated_fields`. The top-level `truncated` flag still refers to omitted rows (#65).
- When a script logs messages, success and error results include `logs_total`, `logs_omitted`, `logs_clipped` (shortened entries among those returned) and `logs_truncated`. The first 100 messages retain up to 500 UTF-16 units each without splitting a surrogate pair (#66).

## 0.17.11 — candidate

- On Linux, short observations surface a verified active dialog and return reusable X11 window IDs. Keyboard input stays pinned to its original target. Incomplete foreground checks report why they stopped and how much they inspected.
- Use a focused-field or active-cell condition on the same step as an edit to check the live destination before typing. Pointer actions refuse missing or unusable rectangles while semantic actions remain available.
- Batch steps share one parser for explicit tools, shorthand and named targets. Use `observe` to read the result in the same call. No new public tools.
- Hosts can send a remaining time budget in MCP request metadata. Queued and in-progress calls distinguish caller expiry from the batch time limit.
- The opt-in Linux evaluation runner can restrict input by the receiving executable. Its reports separate raw scores, interaction policy and uncertain delivery.

## 0.17.10 — candidate

- A batch has one time limit for input, waits, checks and the final observation. On timeout, inspect the completed steps and any uncertain input before continuing.
- Linux accessibility reads can return a visible spreadsheet range, the active cell or selection, text formatting and toggle states. Use an active-cell check before typing a formula. Caret moves, selections and edits report failed verification.
- On X11, select or activate a specific existing window by ID. Keyboard input checks the foreground window and open menus. Native Unicode typing can use XTest and xmodmap without xdotool.
- Restricted tool descriptions show available targeting options. Use `query` to search text. Existing calls with `name` still work. Repeated key presses fit in a single batch step.
- The source checkout includes an opt-in runner for 12 OSWorld tasks with offline grading controls. It adds no runtime tools or dependencies.

## 0.17.9 — candidate

- On Linux, large spreadsheet grids now return visible cells and their values within a bounded read. The resident agent and fallback share the same accessibility reader.
- On X11, an unnamed read identifies the focused application. Observing a single visible window with a verified process can bind it for named keyboard batches without launching another instance. Keys stop if that window loses focus.
- On Linux, the next request can reconnect the resident input agent after a read times out. Unicode typing checks for the required X11 tools before sending input.
- Restricted sessions now omit ungranted screenshot options. A session limited to the local Linux desktop advertises name-based application selectors and the click strategies it supports.

## 0.17.8 — candidate

- Opening an app with `observe: {include_screenshot: true}` now returns the requested image alongside the accessibility tree in one call.
- On Mac, the first look at an embedded web page briefly waits for its controls if the window is still publishing them.
- The batch schema now catches missing click targets, missing key or typing text and mixed step formats. Failed validation explains how to correct the request when no input was sent.
- After repeated single actions the tool suggests a focused check and only recommends batching or scripting when the session allows it. A batch requesting a final observation without permission now stops before sending input.
- On Mac, an open sheet and its controls appear before the content it blocks, even in a short observation.
- When Excel opens a workbook with only the window focused, background typing now stops before sending text or Return and asks for a click on the intended cell.
- A batch that names an app now checks which app will receive untargeted text and keystrokes. If the app is not bound, the step stops with `app_not_bound`. Open that app first or target an observed element.
- On Mac, Computer Use can type and press Return in Excel’s in-cell editor and Finder’s rename field. The result reports whether the text matched and whether the editor closed. A failed check stops the next batch step.
- On Mac, Computer Use recognizes floating panels such as WhaleDive’s practice report at launch and in screenshots. It checks the panel’s window ID, owner and frame before capture.
- On Mac, selecting text focuses the requested field and checks the exact range. If the app ignores or changes the selection, Computer Use stops before typing over the wrong text.
- On Mac, checking Screen Recording access no longer takes a screenshot. If macOS does not answer in time, Computer Use reports the permission as unknown.

## 0.17.7 — 2026-12-22

Windows, checked in Calculator, Notepad, File Explorer, Settings, Paint, Chrome, Edge, VS Code and WinForms and Tk test apps on Windows 11 (one display at 100% scaling):

- **Reading apps on Windows:** The first look at Chrome, Edge and VS Code includes the page, not only the toolbar. Icon buttons and list rows have names, selected and expanded items say so, and a list that was cut short says so.
- **Work stays in the background where Windows allows it:** Buttons, text fields, drop-downs, menus and scroll areas are used through accessibility first, without moving the cursor or taking focus. When an app accepts only real input, the result says so, and your window and cursor are put back afterwards, also when an action runs out of time.
- **Results say what happened:** A click, key or menu command that could not be confirmed is reported as unverified, with the reason. Input that may already have been sent is never repeated.
- **Clicks stay in the chosen app:** A click on a point covered by another app's window is refused with `point_covered` when the app cannot be brought forward, instead of landing in the other app.
- **Scrolling on Windows reports whether anything moved.** Where an app gives no scroll position, the picture under the pointer is compared, after highlights caused by the pointer have settled.
- **Menus on Windows:** `invoke_menu` works in classic menus, WinUI menus such as Notepad's, and VS Code. Titles ignore A–Z case and a final "...".
- **Typing on Windows:** Accents, emoji and other scripts arrive intact, in the control that was asked for. The text is read back where the app allows it.
- **Minimized windows on Windows** are listed as minimized and are not restored to look at them. Coordinates on them are refused with `window_minimized`.
- **One app that hangs no longer holds up the others,** and every wait has a limit and obeys Stop. An action stopped while an app hangs lets go of the keyboard, the mouse and the front window in under a second instead of at its time limit.
- **App blocks on Windows cover every name of an app:** Blocking an app also blocks its program name, its Start menu name, its window title, its process number and its windows' numbers. It is not read or captured by asking for the front window, or by pairing its window with another app's name. Store apps are blocked by their own name rather than the name of the process that hosts them. Blocking a window title blocks the whole program that shows it, also after the title changes. A block also holds when it is made while Computer Use is stopped and when the desktop helper restarts. A window title blocked while Computer Use is stopped blocks only that title, and the reply says so. A window number that belongs to no open window is refused while an app is blocked.
- **Purchase confirmation on Windows** recognizes Windows control types, so "Buy now" asks first whether it is clicked by name, by position, through `invoke_menu` or with Return or Space. Text that could press a button, including Return on its own, is not typed while that button has keyboard focus (`not_a_text_field`), and typing stops if Tab, Return or a new dialog has moved the focus to such a button.
- **Blocks, settings and Pause are saved reliably on Windows:** Saving no longer fails when another program is reading the same file at that moment. If the list of blocked apps cannot be read, the action is refused instead of going ahead without it.
- **Text typed into Calculator and similar Windows apps arrives:** Apps without a readable text field lost the text when they were not in front, because focus was given back too early.
- **More controls in each reply, on every platform:** A window with many controls returns as many as fit instead of dropping half of them.
- **A paused or stopped session says so:** Clicking a control while paused reported that the control was out of date. It now reports `control_paused` or `control_stopped`. On Windows the message points to the notification area.
- **Tests no longer touch the person's computer:** `npm test` could delete old captures from the real Computer Use folder and, on Windows, sent one real click near the top left of the screen. It now uses its own temporary folder and a stand-in desktop.

macOS, checked with a simulated Mac app and a test build of the real Mac app on macOS 27.3 (not the signed release):

- **A blocked app stays blocked on a Mac:** An app blocked before the Computer Use app was running, or before it restarted, could be read and captured again with no warning. The connection now sends its blocks again before it asks for anything else. This also covers blocks made while Computer Use is stopped or has quit, and blocks the Mac app could not save.
- **Removing app restrictions in the Mac app is final:** Blocks from before the removal are not sent again by a connected session, or once the Mac app has saved them. Removal now also works when the connection had done nothing but block an app.
- **Saved app blocks can be lifted in the Mac app:** Blocks saved from an earlier session had no way to be removed. "Trusted hosts & diagnostics…" now lists them as "Blocked apps", with "Remove app blocks…" behind Touch ID or your Mac password. An agent that tries to revoke a block is told that it stays.
- **A block the Mac app cannot store** (a name with invisible characters, an unusual bundle id, or more than 128 exclusions) is kept for the session instead of shutting a trusted connection out of every app. This needs the updated Mac app: with 0.17.6 or earlier, such a block now shuts every trusted connection out until the session that made it ends, not only until the app restarts.
- **`consent` status** lists blocks the Computer Use app may not have yet as `blocks_not_applied_yet`.
- One gap remains for blocks remembered from an earlier session. See [limitations](docs/LIMITATIONS.md).

Linux, checked on X11 with Chromium and GNOME Calculator (GTK 4.8 and 4.18):

- **Any app name from `list_apps` works on Linux:** `get_app_state`, clicks by name and element actions accept the window name and the process name as well as the accessibility name. `list_apps` shows the accessibility name when it differs, and an unknown name is answered with the names that work. A name shared by several processes is still refused. ([#29](https://github.com/codewhale-hq/codewhale-cu-plugin/issues/29))
- **Clicks by name land on the right control in GTK 4 apps:** GTK 4 does not report where its controls are on the screen, so every click went to the same wrong place and was reported as done. The position is now worked out from the app's window. Where that is not possible, such as inside a pop-up menu or on Wayland, the click is refused with `element_no_geometry`, and `perform_action` still works. ([#30](https://github.com/codewhale-hq/codewhale-cu-plugin/issues/30))
- **Clicks stay in the chosen app on Linux (X11):** A click on a control that another app's window covers went to that other app. It is now refused with `point_covered`.
- **App blocks on Linux cover every name of an app:** An app blocked under one of its names could still be read or captured under another. While an app is blocked, an app whose names cannot be read is refused.
- **Removing an approval never lifts a block (all platforms).** Removing an app's approval under one name could also delete a block saved under its other name, without asking you. It now asks whenever a block would be deleted. Opening an app by an approved name no longer overrides a newer block saved under its other name.
- **App ids with dots on Linux** (`org.gnome.Nautilus`) are kept whole instead of being shortened to `org`, and approving or blocking one by that name works.

All platforms:

- **A blocked app stays out of scripts and the live view:** While an app is blocked, `app_script` runs only when every app the script reaches can be read from its text, and the live view no longer shows a blocked app.
- **Blocks are not lost:** Two sessions saving blocks at the same moment could overwrite each other. Ending all access from an app that embeds Computer Use also deleted the blocks. If the list of blocked apps is damaged, work now stops with `consent_unreadable` instead of going on as if nothing were blocked.
- **Purchase confirmation covers older screenshots and batches:** A click on "Buy now" using an earlier screenshot was not asked about after a newer capture. A purchase named in `run_actions` or `run_script` kept asking again after you approved it; the request for approval now names the exact control to press afterwards.
- **A list that changed never moves a click to another row:** `run_actions` and `run_script` could press the remaining "Delete" button after the chosen row had gone. They now stop with `element_stale` unless only one control has that name.
- **Results no longer hide input that was sent:** This covers scripts that time out or do not wait for a click, batches that are paused, and typing that stops part way.
- **Scripts keep apps apart:** A `cu.app(...)` handle no longer types into another app opened later in the script (`handle_not_bound`).
- **Reading:** Batch checks see control descriptions and controls beyond the first page. `since: "latest"` no longer compares part of a window with the whole. Asking for OCR with a screenshot keeps the screenshot's coordinates.
- **Text in other scripts is not garbled** when a long reply arrives in pieces.
- **The built-in browser asks before a purchase:** A click, Enter or space on "Buy now", "Place order" and similar now needs your approval in `browser` too, as it already did in desktop apps. This includes sending a form with Enter, and buttons inside frames such as payment widgets. Update the desktop app and the plugin together for this.
- **Closing the built-in browser's window no longer leaves it stuck:** `browser start` opens a new tab, also when the old one closes while a page is loading. Other actions say the tab was closed (`browser_tab_closed`) instead of showing an internal error.
- **`browser`:** A page that times out while loading no longer crashes the server, a cancelled start can be repeated, and asking for a tab that has closed keeps the current one.
- **After an hour without use,** a session asks for its app to be opened again; before, it could not be used any more.
- **Drags end where they were told to on Windows and Linux:** `pointer up` with a position released the button at the old position.

More on macOS:

- **Shortcuts work with every keyboard layout:** `cmd+a`, `cmd+z` and others pressed the key in the US position, which on a French keyboard is Command-Q. The key is now looked up in the current layout.
- **Recordings are kept and have their full length:** A recording that ended early, for example when a display was unplugged, was deleted. It is now kept and marked `interrupted`. A recording of a still screen no longer ends at the last change. A recording of a region uses the display that region is on.
- **A click whose answer was lost is not repeated.** It is reported as possibly sent.
- **A click based on a picture of another app is refused** (`raster_wrong_app`) instead of landing in the app that is open.
- **The clipboard keeps accents and other scripts** in every language setting, and a clipboard that cannot be read or written is reported.
- **Updates no longer leave their download behind** in the temporary folder.

## 0.17.6 — 2026-12-21

- **macOS `browser` launch handoff (`src/browser-cdp.mjs`):** Treat a clean exit (`code 0`, no signal) from macOS `open -g -n -a ...` as a LaunchServices handoff rather than an immediate browser crash while continuing to fail fast on non-zero exits, signals, or spawn errors, so `browser { action: "start" }` connects on the first call once Chromium writes `DevToolsActivePort`.
- **macOS `open_application` with absolute `.app` paths (`src/backends/darwin.mjs`, `src/app-handler.mjs`, `src/consent.mjs`, `mcp/server.mjs`):** Keep passing the full bundle path to `open -a` while normalizing `.app` paths (with or without trailing slashes) to the app basename for `app_info` polling, `kill_app`, writer locking, and consent/exclusion matching so launching a `.app` by absolute path binds immediately instead of hitting a 10 s `app_not_found` timeout.
- **Results are complete in every app that uses them:** `open_application` with `observe: true`, `screenshot` and `zoom` now return the same details in the structured result as in the text. Some apps, including Claude Code, previously received no controls and no capture ID.
- **Idle apps are read to the end on macOS:** macOS slows down apps in the background, so even Calculator could be cut off before its answer. Small, slow apps now get up to six seconds, menus no longer use up the time meant for the window, and Stop still interrupts a long read. `wait_for` and `find` limit each look to the time they have left.
- **Reading System Settings no longer stops the helper:** A control with an invalid position could crash the macOS helper, which was then reported as a timeout. Such positions are left out. If the helper ever stops during a read, it restarts and tries once more. Clicks and typing are never repeated.
- **Easier-to-read app contents:** List rows and unlabeled buttons show the text inside them, children appear under their parents, and a limited view lists the window before the menu bar. Custom actions show plain names such as "Move previous", which `perform_action` accepts. When `interactive: true` leaves out plain text, such as a result, the reply says so. Pages and `nth` follow the order shown, and password fields are never used as a name.
- **Scrolling checks that something moved on macOS:** Apps such as System Settings ignore background wheel events, and `scroll` still reported success. It now reads the scroll position before and after, moves the scrollbar directly when the wheel had no effect, and returns `moved` with a reason when nothing moved. Scripts can pass `{ direction, amount }` like every other action; previously that scrolled up. An unknown direction is now refused.
- **Scrolling works in panes that hide their scrollbar from apps:** The right-hand side of System Settings now scrolls in the background and reports how far it moved. Scrolling a list that is already at its end no longer moves the page around it.
- **Items below the visible part of a list can be opened by name:** In System Settings and other apps that build rows as they appear, rows out of view used to have no name and clicking them failed. They are now listed by name and open directly, without scrolling first.
- **Input right after a window opens is no longer refused:** A screenshot waits until the window has stopped moving.
- **Less repetition in app contents:** A row that only repeats its button, text that only repeats its row and tooltips that repeat the label are listed once, and a run of rows with no name yet takes one line, so replies are shorter. The green window button is always named Full Screen or Zoom.
- **Simpler batch clicks:** `run_actions` accepts `click: { name, role }` directly, without a nested `find`. Coordinates without a number for `x` or `y` are refused instead of being reported as sent.
- **Purchase confirmation reads unlabeled buttons:** A button named only by the text inside it, or by a custom action such as "Buy now", now asks for confirmation like any other purchase, including when Return or Space presses it.
- **Slow first text recognition no longer jams Computer Use on macOS:** macOS prepares its recognition model once for each installed version, which can take a minute. The helper now does that in the background when it starts. A request that arrives too early gives up after 12 seconds, keeps the rest of the observation and says why, and later typing and screenshots work normally.
- **Looking at the front app works without naming it:** `list_windows` and `get_app_state` with no app no longer fail with "application not found".
- **Quitting an app reports what happened:** `kill_app` gives an app up to three seconds to quit and no longer says it is still running after it has quit. If the app really is still open, the result says why that can happen. Reopening an app straight after quitting it no longer connects to the copy that is closing, and waits for it instead of failing with error -600.
- **Named window buttons:** Close, Minimize, Zoom and Full Screen buttons now have names instead of appearing as blank buttons.
- **Web pages and Electron apps are readable on macOS:** Chrome, Chromium, VS Code and similar apps publish their page about two seconds after being asked, and each new look asked again and restarted that wait, so an agent that kept looking saw only toolbars and menus. Computer Use now asks once and waits for the page on the first look. If an app publishes no page, the reply says so and suggests a screenshot.
- **Clicks and drags land where they should in apps that read window positions:** Raw clicks and drags carried a screen position where the app expected a position inside its window. Dragging a piece in Chess did nothing; it now moves.
- **Menu commands take effect:** `invoke_menu` opened a menu and then chose the item, which some apps ignored while the result still said it was sent. In LibreOffice, File > Close now closes. Titles match without regard to capitals (A–Z) or a final "...".
- **LibreOffice works by position:** Clicking a cell or toolbar button by coordinate uses accessibility and lands on that control. Raw drags and double-clicks there still refuse, because LibreOffice follows the real mouse. Its scroll bars can be scrolled, and typing works in cells that report no text cursor.
- **Minimized windows can be seen:** `list_windows` marks them and `screenshot` captures them without restoring them. Coordinates on such a picture are refused with `window_minimized`; controls still work by name.
- **Right-click works on more controls and no longer stalls:** Controls with no menu action of their own get a background right-click. In System Settings, looking for the opened menu could hold up Computer Use for several seconds or until it timed out; that search now has a time limit.
- **Drag accepts either name for each end:** `from` or `from_target`, and `to` or `to_target`, in direct calls and batches. The listed schema still names `from_target` and `to`.
- **Shorter access message:** `request_access` says Computer Use is ready, or which access is needed, instead of describing permissions that are already on.
- **Direct text replacement:** `set_value` accepts `direct: true` for one accessibility write while Demo Mode is on. Demo Mode typing remains the default.
- **Clearer pointer errors on macOS:** A foreground pointer request with malformed steps now reports the bad step even when Accessibility access is off, instead of only reporting the missing permission.
- **Removed the retired turn-hold command:** `codewhale-cu-turn-hold` served a runtime Codewhale no longer uses.
- **Build dependency update:** Updated the build-only `semver` package for GHSA-rfgr-cjwv-66j6. The helper and plugin do not include it.

## 0.17.5 — 2026-12-07

- **SOTA speed, Electron/macOS reliability, cross-platform ergonomics, and skill-pack cutover:**
  - **1-turn AX + visual inspection, `AXIdentifier`/`AXHelp`, overlay priority, and identity-keyed diffs (`src/backends/darwin-accessibility.m`, `src/observation-format.mjs`, `mcp/server.mjs`, `src/tools.mjs`):** Added `include_screenshot: true` + `max_dimension` on `get_app_state` to capture AX state and a pinned window screenshot (`raster_id` + inline image block) in parallel in one tool turn; extended macOS's single-IPC AX attribute batch from 10 to 12 attributes (`AXIdentifier`, `AXHelp`, surfaced in compact/markdown output and `query` matching with `AXHelp` fallback for unlabeled interactive controls); prioritized modal sheets and non-standard overlay windows ahead of primary windows during observation and raised filtered AX walk budgets (`max_depth: 36`, `max_elements: 1600`, `max_visited: 6000`); exposed `AXShowAlternateUI`/`AXShowDefaultUI` under `interactive: true` and markdown `actions=[...]` so hover-only controls can be revealed via `perform_action`; and upgraded `since` markdown diffs to identity-keyed `(windowIndex, role, label)` matching with `reindexed` counts and partial-tree truncation footers.
  - **Faster background input, CDP negative caching, menu diagnostics, and browser click hit-testing (`src/backends/darwin-accessibility.m`, `src/cdp-pool.mjs`, `src/backends/darwin.mjs`, `src/browser-cdp.mjs`):** Replaced fixed 120 ms/200 ms key-window confirmation sleeps with 10 ms polling (`cuAppKeyWindowIs`), tightened inter-step pointer and menu-poll waits, dropped redundant Demo Mode beats on non-scroll actions, added negative CDP endpoint caching on non-debug Electron/Chromium PIDs and 0 ms settle when nothing was dispatched, added available-title listings (up to 20 items) to `cuInvokeMenu` `menu_item_not_found` errors, and added pre-click viewport and `document.elementFromPoint` occlusion checks (`outside_viewport` / `covered`) to `browser` selector clicks.
  - **Cross-platform selectors, `run_actions` scope inheritance, `cu.app(...)` handles, and structured recovery receipts (`src/observation-format.mjs`, `src/batch-engine.mjs`, `src/script-worker.mjs`, `src/script-runner.mjs`, `src/recovery-hints.mjs`, `src/backends/win32.mjs`, `mcp/server.mjs`):** Enabled normalized cross-platform role aliases (`button`, `textfield`, `textarea`, `menuitem`, `dropdown`, `tab`, `checkbox`, `link`, etc.) across `get_app_state`, `run_actions`, and `run_script`, delegating Windows native-agent role/query filtering to MCP with expanded walk budgets so aliases match consistently across macOS, Linux, and Windows; forwarded trimmed `query`/`text`/`role`/`exact` filters from `pollCheck` (`wait_for`/`expect`/`cu.waitFor`) to `get_app_state`, guarded `gone: true` against truncated observations, aligned `filterElements` query matching with `title`/`description`, and tightened poll intervals to 80 ms; added `name` as a selector alias, `root_ref` in `find`, action-compatible multi-hit tie-breaking, and top-level `app_ref`/`window_id` inheritance on `run_actions`; expanded `run_script` with bound `cu.app(...)` handles, `cu.screenshot`, `cu.getValue`, auto-stale-ref recovery, per-call timing `trace`, and `kill_app` prohibition; added grant-aware `hint` + `next_call` recovery receipts, `current_state_id` on stale-ref / `unknown_state` refusals, explicit `set_value` `verified: false` fallback hints, and tighter `batch_nudge` guidance (every 2 single actions).
  - **Skill pack & quick-reference refresh (`skills/computer-use/SKILL.md`, `skills/computer-use/references/quick-reference.md`):** Rewrote the packaged guide (under the 4,096-byte MCP instructions cap) and synced the quick reference for 64-step `run_actions`, `run_script` (`cu.app(...)` + `trace`), paired `include_screenshot`, identity-keyed `since: "latest"` markdown diffs, normalized roles, `post_action_wait: "none"`, `AXShowAlternateUI`, and `hint`/`next_call` recovery (completing the Linux parity and SOTA speed cutover).
- **Unbranded Mode (`unbranded`, `CODEWHALE_CU_UNBRANDED=1|0`):** Strips all visible Codewhale branding across the macOS menu bar, Control Panel, floating session pill, container mini-preview, consent and approval dialogs, Practice window, Windows tray/Control Panel, Linux controller, and MCP App live viewport (`ui://codewhale-cu/viewport.html`) — swapping whale icons for neutral system icons, hiding bylines and GitHub links, and neutralizing cursors and copy while keeping the existing bundle ID and macOS TCC grants intact. Toggleable live from the menu bar or Control Panel without restarting.
- **Full Demo Mode (`demoMode`, `CODEWHALE_CU_DEMO_MODE=1|0`):** Makes automated desktop workflows look like a real human driving a clean product demo while keeping your own hardware cursor and foreground focus completely free. Automatically enables Unbranded Mode, silences the menu bar icon (no active app text or colored dot while running normally), suppresses all floating agent chrome and ScreenCaptureKit window-sharing streams (eliminating macOS's purple sharing indicator), displays a crisp `1.0`-opacity capturable second neutral macOS system arrow cursor (`NSCursor.arrowCursor` with `NSWindowSharingReadOnly`, zero whale mark or click ripple, smooth entry glide into frame on first action and after idle fade) that glides along minimum-jerk cubic Bézier arcs with Fitts's Law pacing to every target, and delivers organic human-cadence typing (`type` and text `set_value`), continuous ease-out trackpad-style scrolling, and natural click dwell in the background — all immediately cancellable on Pause/Stop while keeping `CODEWHALE_CU_DEMO_CLEAN_STAGE=1` available as opt-in for explicit foreground activations.
- **Retina 60 fps unobstructed recording, Chromium/Electron `<webview>` hover & click feedback, and instant `activate: true` confirmation on macOS:** Wired `fps` (1–60) and native Retina `scale` (defaulting to display pixel scale in Demo Mode) with high-bitrate `bt709` H.264 output and app-scoped `SCContentFilter` exclusion (capturing background `app_ref` windows unobstructed alongside the neutral second cursor even when other apps overlap); synchronized Chromium/Electron CDP `Input.dispatchMouseEvent` hover and Demo Mode clicks (with natural press dwell for real `:hover` tooltips and `:active` button depression) with the second cursor glide and added embedded `<webview>` + nested `AXWebArea` matching; and switched `app_info` activation polling/readback to SkyLight's live `cuFrontmostIsPid` to eliminate 3 s `activation_not_confirmed` false negatives.
- **5–10× faster observation, pooled Chromium/Electron CDP, recording-aware step pacing, 64-step `run_actions`, sandboxed `run_script`, and recording fast-forward planning:**
  - **Native macOS AX Engine & 0 ms detached settle (`src/backends/darwin-accessibility.m`):** Batched `AXChildren` into `cuInfoAttrNames()` (10 attributes in a single `AXUIElementCopyMultipleAttributeValues` Mach RPC), deferred `AXUIElementCopyActionNames` behind passive-wrapper and collapsed-node checks (dropping passive Electron wrappers from 3 RPCs to 1), added `AXUIElementSetMessagingTimeout(app, 1.5f)`, adaptive walk budgets + wall-clock deadlines (`max_elements`, `max_depth`, `timeout_ms`), `<= 1px` collapsed-node pruning while still descending into children, `AXTitleUIElement` label fallback for unnamed interactive controls, and an immediate `report_ms: 0` deferred settle path (`deferred: true`) that still starts detached focus-steal/late-window watches.
  - **Persistent `CdpTargetPool`, zero-spawn `nativeRpc` pointer, and recording-aware `StepPacing` (`src/step-pacing.mjs`, `src/backends/darwin-chromium.mjs`, `src/backends/darwin.mjs`, `src/app-handler.mjs`):** Added per-PID 30 s endpoint caching (eliminating repeat `/bin/ps` + `/usr/sbin/lsof` spawns), 60 s idle `.unref()` WebSocket + `Page`/`Runtime` + `isolatedWorld` pooling with live navigation/resize/dialog/close invalidation and single-per-gesture geometry validation, `chromiumInsertText` (`Input.insertText` / paced `Input.dispatchKeyEvent`), single `pointer_context` reuse without `bg_pointer` lease spawns when `nativeRpc` is active, 10 s `input_capabilities` `statSync` throttling, `post_action_wait: "default" | "none"` on action tools, and recording-aware Demo Mode pacing (fast batched setup outside recordings, full human Demo Mode cadence automatically whenever a recording is active or `CODEWHALE_CU_DEMO_ALWAYS_PACE=1`).
  - **Compact Markdown observations, 64-step `run_actions`, sandboxed `run_script`, and `<id>.turns.json` fast-forward plans (`src/observation-format.mjs`, `src/batch-engine.mjs`, `src/script-runner.mjs`, `src/script-worker.mjs`, `src/recordings.mjs`, `src/tools.mjs`, `mcp/server.mjs`):** Added `format: "markdown"` (and `+`/`~`/`-` `tree_diff` on `since`) to `get_app_state` while keeping `"json"` default, expanded `run_actions` to 64 steps with `delay_ms`, shorthand steps (`click`/`type`/`pointer`/`key`/`wait_for`), polling `find` (`timeout_ms`, `nth`, exact case-insensitive tie-break), per-step `wait_for` and up to 4 `expect` post-checks, single stale-ref recovery, and modal-dialog auto-observe on failure; added `worker_threads` + strict `vm` sandboxed `run_script` (`cu.*` API including `cu.record` with guaranteed `finally` stop, `CODEWHALE_CU_DISABLE_RUN_SCRIPT=1` kill-switch, trajectory code redaction, and hard worker termination on timeout) within the 32 KB MCP schema budget; and added `TurnTracker`, `planFastForward`, and `buildFfmpegFastForwardFilter` writing `<id>.turns.json` beside completed recordings with `turns_count`, `dead_air_ms`, and `fast_forward_plan` in `recording_stop` receipts.
- **Linux macOS-parity turbo overhaul (`src/backends/linux-agent.py`, `src/cdp-pool.mjs`, `src/backends/linux-chromium.mjs`, `src/backends/linux.mjs`, `src/backends/linux-wayland.mjs`):**
  - **Resident native X11 + AT-SPI helper (`src/backends/linux-agent.py`):** Eliminates per-action `xprop`/`wmctrl`/`xwininfo`/`xdotool`/`scrot`/`python3` cold-starts via a persistent JSONL worker over `libX11`/`libXtst` (`ctypes`) and `pyatspi` (with automatic `/usr/bin/python3` detection when `pyenv`/virtualenvs hide system `pyatspi`), serving 1–5 ms full EWMH window/dialog/cursor snapshots, smooth minimum-jerk Bézier Demo Mode cursor glides and click dwell, native `XGetImage` PNG screenshots and `blake2b` ETag `liveFrame` streaming (no `scrot` or `imagemagick` required), and direct O(depth) AT-SPI operations.
  - **Upgraded AT-SPI observation engine:** Switched both resident and fallback walkers to breadth-first search (BFS) with macOS-matched adaptive budgets and monotonic deadlines (`max_elements`, `max_depth`, `timeout_ms`, `include_hidden`), lazy passive-wrapper skipping, `<= 1px` collapsed-node pruning while still descending into children, `RELATION_LABELLED_BY` / `description` label fallback for unnamed interactive controls, and `root_ref` (`root_path`) subtree expansion.
  - **Zero-spawn pooled Linux Chromium/Electron CDP (`src/cdp-pool.mjs`, `src/backends/linux-chromium.mjs`):** Extracted the shared `CdpTargetPool` engine and added pure `/proc/<pid>/cmdline` + `/proc/<pid>/fd` + `/proc/net/tcp{,6}` loopback discovery (handling Chromium's `SetProcessTitleFromCommandLine` space-joined `cmdline`), window-title and toolbar-offset viewport matching, pooled WebSocket mouse clicks/drags, and instant Unicode/emoji `Input.insertText` (or paced `Input.dispatchKeyEvent` in Demo Mode recordings) with automatic native X11 fallback for browser chrome and non-CDP apps.
  - **Linux `set_window_frame`, `liveFrame`, `StepPacing`, and Demo Mode recording parity:** Added `set_window_frame` on X11 (EWMH `_NET_MOVERESIZE_WINDOW` + `wmctrl`/`xdotool` fallback with readback verification) and Wayland (`swaymsg`/`hyprctl`), added `liveFrame` with `if_none_match` ETag short-circuiting for the MCP App live viewport, wired `StepPacing` + recording-aware Demo Mode + post-click X11 WM focus settle across X11 and Wayland, and upgraded Linux recordings with `noteRecordingActive`, Demo Mode 30 fps `crf 18` `bt709` H.264 output, and `durationSec` reporting for `<id>.turns.json` fast-forward plans.

## 0.17.4 — 2026-12-06

- **Exact macOS `zoom` cropping:** Replaced `sips --cropOffset` (whose macOS `0,0` bug silently center-cropped `[0, 0, w, h]` regions) with native CoreGraphics/ImageIO `crop_image` (`CGImageCreateWithImageInRect`), preserving pixel-exact origins across PNG and JPEG captures.
- **Parallel `zoom` generation cache:** Read-only `zoom` calls now keep their parent and sibling `raster_id`s valid within the same capture generation across MCP and macOS/Windows/Linux backends until superseded by a new screenshot or binding change.
- **Non-disruptive auto-binding for element refs:** `click`, `right_click`, `scroll`, and `set_value` on element refs from an unbound `get_app_state({ app_ref })` now auto-bind in background (`allowVirtual: false`) on macOS without yanking live windows onto a virtual display.
- **Read-only observation status cue:** Active read-only inspection (`screenshot`, `list_windows`, `get_app_state`, `zoom`) now surfaces a brief, calm `Observing <App>` status indicator in the macOS menu bar, Control Panel, floating pill, and Windows tray that clears automatically when idle.
- **Cleaner `get_app_state({ interactive: true })` & subtree expansion:** Pruned unlabeled passive wrapper containers (`AXGroup`/`AXSplitGroup`/`AXGenericElement` exposing only `AXShowMenu`/`AXScrollToVisible`) before traversal truncation, added optional `root_ref` / `parent_ref` subtree expansion, and preserved full actionable paths.
- **Primary window ordering & schema clarity:** `AXWindows` indexing now stably sorts primary `AXStandardWindow`s ahead of smaller floating/auxiliary panels so `window_id: 0` lands on the main workspace window (with `window_count` hints in `screenshot`), and `screenshot`/`zoom` tool schemas now document the `~/.codewhale-cu/recordings` path requirement.

## 0.17.3 — 2026-12-06

- Brought Windows (`win32`) up to desktop feature and UX parity with macOS `v0.17.2`:
  - Added a persistent Per-Monitor DPI v2 native Windows C# worker (`app/windows/win32-agent.cs` → `win32-agent.exe`, zero external dependencies via built-in `.NET Framework 4.x csc.exe`, with automatic PowerShell fallback for minimal SSH remote-agent installs) replacing per-call PowerShell spawning in production and adding background window capture (`PrintWindow` with `PW_RENDERFULLCONTENT` and `DWMWA_EXTENDED_FRAME_BOUNDS` border cropping), zero-bandwidth `liveFrame` streaming (`frame_hash` + `if_none_match`), `open_application` window binding, `focusBoundApp`, `parkContainer` (restoring the prior foreground window), `set_window_frame`, `kill_app`, `focus`, `get_value`, `resolve_element`, and `app_ref`/`window_id` targeting across `list_windows`, `get_app_state`, and `screenshot`.
  - Added a native Windows desktop helper app (`app/windows/launcher.cs` → `Codewhale Computer Use.exe`) connected to `app/daemon.mjs` over a kernel-isolated parent-child `stdio` control channel (`CODEWHALE_CU_CONTROL_FD=stdio`, fail-closed EOF shutdown) with a dynamically badged System Tray whale icon (`NotifyIcon`), Codewhale v5.6.1 dark ocean Control Panel, top-level Quick Settings (`Background Window` vs `Direct`, `Standard` vs `Strict` Approval, Codewhale cursor, `Hold still`, opt-in floating mini preview), native Strict-mode approval dialog, opt-in `WDA_EXCLUDEFROMCAPTURE` floating mini preview with click-to-focus, and a branded `#69DAE4` Codewhale agent cursor overlay with click ripples and reduced-motion support.
  - Hardened live Windows 11 desktop UX based on end-to-end testing: paced `SendInput` Unicode typing (5ms per code point plus native `VK_RETURN`/`VK_TAB`) so WinUI 3 / TSF apps like Windows 11 Notepad never drop or repeat `VK_PACKET` characters, added UWP/stub-launcher window detection, aliases, `target_exited` detection, and clean `WM_CLOSE` teardown (`calc` → `Calculator`, `wt` → `WindowsTerminal`, `mspaint` → `Paint`, `ApplicationFrameHost` window binding and `get_app_state` `window_id` forwarding), polished Control Panel layout (`UseMnemonic = false`, non-clipping `Mini preview` header button, crisp dark focus state, uncluttered footer, reliable tray hide/re-open across `WM_CLOSE`), and stopped running Windows helpers during `--no-open` upgrades so directory replacement never hits `EBUSY`.
  - Enabled `"window"` background container mode for `win32` in `mcp/server.mjs` and upgraded the embedded desktop `src/bridge-server.mjs` with `focus_container`, `park_container`, `if_none_match` ETag forwarding, and `stop_work` `session_gen` parity so the SEP-1865 MCP App live viewport (`ui://codewhale-cu/viewport.html`) works seamlessly inside Codewhale Desktop on both macOS and Windows.

## 0.17.2 — 2026-12-06

- Simplified the SEP-1865 MCP App live viewport (`ui://codewhale-cu/viewport.html`) and stopped duplicate chat cards: removed `_meta.ui` from `screenshot` and `zoom` so only `open_application` (inline) and `preview` (`aux_pane`) open viewports, auto-retired older inline cards when the active app switches, fixed `[hidden]` CSS specificity (eliminating the `↗↙` double-arrow and leaked `Expand` button in the side pane) and full-height `.stage` layout (removing dead vertical space in the side pane), shortened narrow-card headers to avoid truncation, and consolidated controls down to Focus/Background, Pause/Resume, Stop, and Recent Steps (removing the redundant Live/Refresh buttons and raw resolution footer).

## 0.17.1 — 2026-12-06

- Hardened macOS isolated container mode, ScreenCaptureKit window sharing, and MCP session recovery so background automation never pops windows onto your main screen or locks up after app restarts:
  - Distinguished real user Stop Sharing (`SCStreamErrorUserStopped` `-3817` with a live window and unlocked screen) from target app/window exits in both the native preview controller and resident `SCStream`, preventing closing or restarting an app from permanently terminating the MCP session (`control_stopped`), and preserved `sharing_stopped` error reporting plus clean recovery on menu-bar Resume and daemon restarts (`session_owner_required` reconnect + stale-state clearing).
  - Kept macOS's native purple menu-bar Screen Sharing pill active via `SCStream` while making the `460×312` floating container preview window opt-in via the menu bar, cutting WindowServer GPU load dramatically (hidden streams drop to `160px @ 0.5 fps` with `queueDepth = 1` and ramp to `12 fps` only while shown, virtual display defaults to `1440×900 @ 60 Hz` 1x with `CODEWHALE_CU_VIRTUAL_HIDPI=1` opt-in, live frames prefer zero-enumeration backing-store capture before one-shot ScreenCaptureKit, and idle viewport polling calms to 1–3s), eliminated `CUSessionPillWindow` retry flashing and screen-capture leakage (`NSWindowSharingNone`), fixed menu-bar Quit racing to write `control.json: "stopped"`, and fixed MRC memory leaks and `NSDistributedNotificationCenter` type guards.
  - Added a unified primary-window selector preferring the parked container window and `AXStandardWindow` over hidden/utility dialogs (`window_not_capturable` on Electron apps), added `window_id` to `screenshot` tool schema/validation, hardened `canForegroundFallback()` and HID virtual-bounds guards so background actions never silently steal focus or warp the hardware pointer, fixed `focus`/`get_value`/`select_text`/`perform_action`/`resolve_element` to stay bound to the session app when `app_ref` is omitted, and improved multi-window virtual-display parking/unparking, dead-PID pruning, and teardown responsiveness.
  - Hardened the SEP-1865 MCP App live viewport (`ui://codewhale-cu/viewport.html`) for Antigravity side-pane sizing, automatic polling recovery after Stop + Resume, `ui_control` `not_granted`/`releaseOnly` handling, cold `preview {}` helper binding, `target_exited` transitions, dynamic version injection, and cross-platform image downscaling; also refreshed the committed universal `assets/macos/codewhale-cu` binary and hardened `replaceMacBundle` / `stopRunningApp`.
  - Defaulted macOS background container isolation to zero-reconfiguration `"window"` mode (keeping `CODEWHALE_CU_CONTAINER=virtual` as explicit opt-in) so launching or parking apps never triggers macOS WindowServer display reconfigurations or Finder desktop icon flashes, while preserving background window-routed input, ScreenCaptureKit sharing, click-to-focus with prior-app restoration, and live viewport streaming.
  - Redesigned the MCP App live viewport with Codewhale v5.6.1 ocean styling (compact inline preview + expandable view + Hide preview, prominent GPU-glided Codewhale pointer arrow with click/double-click/right-click/drag/scroll/keycap overlays, click-to-focus and return-to-background/container controls, session-local Pause/Resume that never overrides menu-bar Pause/Stop, and privacy-safe live action telemetry with collapsible recent steps), and cut idle/polling overhead via zero-bandwidth `if_none_match`/`frame_hash` live frames, 15 s granted-TCC caching + `hello(includeGrants: false)`, cached MCP app-socket handles, FD3 status deduplication, zero-glide parked pointer cues, and native `max_dimension` window capture.
  - Upgraded the macOS top menu bar item and Control Panel window with a live active status indicator (quiet whale icon when idle; Cyan/Seafoam/Amber/Coral status dot plus active app or state label when working, paused, waiting for approval, or missing permissions), top-level Focus app and Quick Settings controls in the menu bar dropdown and Control Panel window (Background Window / Virtual Display / Direct mode, Standard vs Strict Touch ID approval mode, menu bar label, Codewhale cursor, Hold still reduced motion, and opt-in floating mini preview persisted via the human-only FD3 control channel to `settings.json`), hid the legacy preview menu item unless active, and honored Hold still / macOS Reduce Motion across the on-screen cursor, floating preview, and MCP App viewport.

## 0.17.0 — 2026-12-06

- Added an interactive SEP-1865 MCP App live container viewport (`ui://codewhale-cu/viewport.html`, `text/html;profile=mcp-app`) attached to `open_application`, `screenshot`, `zoom`, and `preview` (with `aux_pane` side-pane entrypoint) plus app-only `ui_live_frame` and `ui_control` tools so MCP Apps hosts render a live, zero-token-overhead container feed with cyan agent cursor overlay and Return Window / Stop controls directly in chat or the side pane; also hardened container ownership refcounting, pinned-raster auto-bind targeting, minimized-window restore, `CODEWHALE_CU_CONTAINER=off` preview opt-out, and Stop Sharing enforcement on `recordingStart`.
- Added macOS isolated container mode and native window-sharing UX so Computer Use never takes over your screen by default: `open_application` parks background app windows onto an off-corner `CGVirtualDisplay` container (configurable via `CODEWHALE_CU_CONTAINER=virtual|window|off`, automatically restoring windows and tearing down the virtual display on session end, app switch, or Return window), holds a persistent window-scoped ScreenCaptureKit `SCStream` that activates macOS's native top-left purple window-sharing pill (`WindowSharingSessionButton`, filtered out of window hit-testing and wired so Stop Sharing immediately aborts the session and returns windows), streams live 24 fps GPU-backed frames into a floating mini-container preview panel in `Codewhale Computer Use.app` with Return/Pause/Stop controls, and defaults macOS input to never-takeover background mode (auto-binding unbound coordinate clicks to background window-routed delivery instead of silently seizing the hardware cursor or foreground).
- Simplified standard Computer Use permissions, helper fallback, and input delivery to align with mainstream desktop automation UX while keeping lightweight guardrails (`app_denied` blocklist, Pause/Stop, OS TCC grants, and payment/purchase `confirmation_required`). Standard mode is now the default across all platforms (with `CODEWHALE_CU_APPROVAL=strict` opt-in for full lockdown), falls back cleanly to direct native execution on macOS when the helper app is missing or not installed, removes `kill_not_owned` and routine `app_script` approval/lexical walls, supports direct `screenshot → click/type/key` without pre-binding `open_application`, adds automatic foreground CGEvent / element-center fallback when background delivery fails, and raises `run_actions` to 20 steps.
- Added `src/bridge-server.mjs` (`createBridgeServer`), optional `bridgeToken` session authentication in `src/app-socket.mjs`, `CODEWHALE_CU_HELPER_BIN` lookup and desktop bundle recognition on macOS (`request_permissions` helper support), and cross-platform `plugin.json` `when.os` (`macos`, `windows`, `linux`) so Codewhale Desktop can embed Computer Use directly while preserving standalone MCP and helper app support.

## 0.16.4 — 2026-11-30

- **Model ergonomics, context efficiency, and richer browser CDP actions.**
  - Tightened `tools/list` schema descriptions while keeping the 37-tool advertised surface and adding 4 hidden browser wire aliases (`browser_snapshot`, `browser_scroll`, `browser_key`, `browser_wait`), cutting advertised schema JSON from ~54 KB to ~30 KB (~44% fewer upfront tokens).
  - Added `browser {action:"snapshot"}` (interactive DOM elements with unique CSS selectors, redacting password values, plus visible page text), `browser {action:"scroll"}`, `browser {action:"key"}`, `browser {action:"wait"}`, and `clear:true` on `browser {action:"type"}`.
  - Added `interactive` and `exact` filters to `get_app_state` (and `exact` to `wait_for` and `run_actions` `find`), leaner `compact` element rows (omitting empty/default fields), `role_counts` and `focused_element` orientation metadata on truncated states, `query`/`limit` filters on `list_apps` and `list_windows`, `observe` on `open_application`, up to 5 ref-annotated candidates on `run_actions` `element_ambiguous`, and stripped redundant `computer`/`ts`/`switched:false` fields from nested `run_actions` step receipts.
  - Defaulted `screenshot` captures to `max_dimension: 1568` across macOS (JPEG), Windows, and Linux (configurable via `CODEWHALE_CU_DEFAULT_MAX_DIMENSION`; Linux skips auto-scaling when no resizer binary is installed, and explicit caller `path` stays unscaled unless `max_dimension` is passed; Linux scaled full-screen `points`/`scale` now keep pre-scale display geometry).
  - Extended Windows UIA (`HasKeyboardFocus`) and Linux AT-SPI (`focused` / `enabled`) state fields, broadened `list_apps`/`list_windows` `query` matching across Windows `title` and Linux `wm_class`/`process`, added `win`/`super` modifiers in `browser {action:"key"}`, and made `open_application {observe:true}` resolve safely on Windows and Linux without inventing unsupported selectors.
- **A missing helper is reported as needing repair instead of connected (CW-8266).** When the registered Computer Use helper app is gone from its registered path and no helper is answering on the local socket, `initialize` carries `serverInfo.health` (`status`, `code`, `reason`, `repair`) and leads its instructions within the 4096-byte budget with the repair step for this Mac while noting remote computers are unaffected, and every `app_missing` or `app_setup_required` refusal repeats that step as `repair`. For a desktop-managed helper the step is Settings, Connectors, This Mac, "Set up Computer Use on this Mac".
- **Hardened `app_script` script policy parsing.** Comment, string, template, regular-expression, destructured/chained bracket, identifier-alias and CR continuation forms that previously obscured target apps or denied APIs in AppleScript and JXA are now parsed consistently or refused before reaching `osascript`.
- **The helper's `hello` reply now reports macOS Accessibility and Screen Recording grants.** On macOS, `hello` includes `app.grants` with `accessibility` and `screen_recording` booleans read directly from the helper's own OS grant state without triggering a screen capture or permission prompt, and omits `grants` on other platforms or when the native check is unavailable (CW-8195).

## 0.16.3 — 2026-11-12

Published from `0f0ee2342b9d58439f8c40c72a1fa2edddb45387`, runtime `364c70a90c6a84e4`, with 11 verified assets. Exact-source three-platform CI and CodeQL passed; local Mac suite 567 pass, 21 platform skips, zero failures. Caret placement verified through the notarized build in an isolated instance; not run through a desktop-managed install. [Qualification record](docs/RELEASE_CHECKLIST.md#0163--published-2026-11-12).

- **The Codewhale cursor no longer moves for an action that is refused up front.** The helper glided the cursor and rang a click before checking the request, so an action refused for an unbound or protected app, a locked screen or missing Accessibility permission still showed a click that never happened and took 180 ms longer. The cursor now moves after those checks, and not at all when no Computer Use app is running to draw it. Refusals found later (a stale element, the person typing) can still follow a glide.
- **A click in a text area now puts the caret where you clicked.** A coordinate click on a text field or text area in a background app only gave it focus, so the next `type` landed wherever the caret already was (the start of the document in TextEdit). The click now moves the insertion point to the clicked character and reports `caret_placed` and `caret_offset`; when the app does not support that, `caret_placed` is false and the receipt says typing will land at the old caret. Verified in a background TextEdit document: text typed after clicking the end of line two and the start of line three landed at those points, with the front app and key focus unchanged (CW-8095).
- **The Codewhale cursor is drawn faint where another app covers the point.** A background click at a point hidden behind another app's window drew the full cursor and click ring on top of that window, as if it had clicked the app in front. It is now drawn at about a third strength with no ring there. The Dock and menu bar layers do not count as cover (CW-8096).
- **The helper's run file no longer shows a finished update as still in progress.** After a managed update completed or was aborted, `app-run.json` kept the phase it had when the helper started (`retired`), while the helper itself reported idle. The run file is rewritten whenever the managed state changes (CW-8097).

## 0.16.2 — 2026-11-11

Published from `283e2d3cc0b51d3e1fc67abe0372e3c29506a7df`, runtime `416cf8a9cb999971`, with 11 verified assets. Exact-source three-platform CI and CodeQL passed; local Mac suite 566 pass, 21 platform skips, zero failures. No installed end-to-end task was run through the notarized build before publication. [Qualification record](docs/RELEASE_CHECKLIST.md#0162--published-2026-11-11).

- **A visible Codewhale cursor on macOS.** Every action that targets a point glides an on-screen Codewhale pointer there before the action lands: the cyan arrow from the app icon with a whale badge, and a ring on clicks. The helper app draws it in a click-through window that screen capture excludes, so it never receives a click or appears in a screenshot. Your own cursor still never moves. It fades after 8 s idle and hides when the session closes. `CODEWHALE_CU_AGENT_CURSOR=0` turns it off and `CODEWHALE_CU_AGENT_CURSOR_GLIDE_MS` (default 180, max 600) sets the glide, which each pointing action waits for. It appears only with a helper that advertises it (`agent_cursor`); with an older helper nothing is sent. The preview panel draws the same pointer.
- **macOS region screenshots work on displays left of or above the main one.** `screenshot` with `region` refused negative x or y, so a display arranged to the left of or above the main display could not be cropped. The region is now taken as global screen points, sent to `screencapture` on its own, and the receipt's `display` names the display the region is on. Malformed regions are still refused before any capture. Contributed by @asto18089 (PR 16). Checked on a two-display Mac: the same region produced identical bytes with and without a display beside it, and a region on the second display came back at that display's scale. A negative-origin layout was not available to test.
- **A screenshot with unknown display geometry no longer re-anchors coordinates at a guessed origin.** When a capture came back without its screen position, the server bound it at (0,0) and mapped later coordinate clicks and zooms through that guess. It now keeps the previous capture as the frame coordinates resolve against, says so in the receipt (`display geometry unknown; coordinates not re-anchored`), and refuses coordinates with `no_raster` when there is no previous capture. An OCR observation in that state no longer fails outright. Contributed by @asto18089 (PR 17).

## 0.16.1 — 2026-11-05

Published from `5b2466aef68de52aa1b46e58446135adeb850e7c`, runtime `4c743d2017143416`, with 11 verified assets. Exact-source three-platform CI and CodeQL passed; local Mac suite 550 pass, 29 platform skips, zero failures. Verified installed by a signed Codewhale desktop on macOS 26.1. [Qualification record](docs/RELEASE_CHECKLIST.md#0161--published-2026-11-05).

- **Comes with the Codewhale desktop, installed as its own app.** Codewhale carries the signed helper and installs it to `~/.codewhale/computer-use/Codewhale Computer Use.app`, then owns its updates: the helper is pinned to that desktop's key and location, drains and retires before a new copy replaces it, and an existing unowned helper is preserved and refused rather than taken over. Because it is not nested inside Codewhale.app, macOS lists it as Codewhale Computer Use and its permissions survive desktop rebuilds. Details: [MANAGED_HELPER.md](docs/MANAGED_HELPER.md).
- **Screen Recording guidance names the app macOS actually checks.** When Computer Use runs inside another app such as Codewhale, macOS grants screen capture to that containing app, not to Codewhale Computer Use. The setup panel and `request_access` (`screen_recording_app`, `setup_hint`) now say which app to turn on. Verified on macOS 26.1: the tccd log charged the bundled helper's capture to `net.codewhale.desktop`.
- **Opening a document in a running app no longer claims the app was launched.** `open_application` with `url` reported `launched: true` for an app that was already open, which let `kill_app` treat the person's app as one Computer Use started. It now reports `launched: false` there, and the quit guard keeps applying.

## 0.16.0 — 2026-11-02

Published from `369b6141bdee59dc11db71cfaa196ae951c56bb3`, runtime `f40cba077ff48ba5`, with 11 verified assets. Exact-source three-platform CI and CodeQL passed; Mac CI: 550 pass, 29 platform skips, zero failures. The notarized app and trusted plugin are globally installed. A real Codewhale/DeepSeek task saved 246 exact Unicode bytes in 25.795 seconds / six requests, then passed independent saved-file and fresh-process reopen checks. [Qualification record](docs/RELEASE_CHECKLIST.md#0160--published-2026-11-02).

- Default observations omit empty layout groups, report their count and retain every control in full views and explicit searches. Original target identities and indices remain intact.
- Text clicks, focus, typing, keys and literal replacement share one confirmed native text receiver. Unconfirmed focus refuses before later input. Standard typing uses window events by default; strict mode keeps its guarded semantic path.
- Narrow grants retain only the private queries required to validate their allowed operations. Capture reuses the exact accessibility-to-native-window bridge. Known unreliable VCL coordinate delivery refuses before input; keyboard and element targets remain available.
- Two goal-only DeepSeek Calc tasks passed saved values, formulas, currency formats and fresh-process reopen. The corrected harness run took 452.323 seconds / 72 requests: functionality is verified on the measured Mac; efficiency parity remains unproven.

- Batch capture receipts explicitly flag omitted inline images; the guide directs visual decisions to direct capture calls. Codewhale composition remains available for text, data and known actions.

- Capability grants also narrow the batch step enum to advertised operations. Discovery no longer teaches a scoped model unavailable batch choices.

- Unverified `set_value` readback returns `value_not_verified` and stops a known batch. Typing with Return preserves `text_verified` rather than hiding it behind the last key receipt; final app/file state still needs verification. macOS event typing reuses the same confirmed exact-window key route as document commands; explicit `delivery:"events"` exposes the existing event path without an automatic semantic fallback.

- Element targets are copied opaque refs from a specific observation and computer. They use the existing target resolver and native identity checks; old object targets remain callable. Refs cannot cross sessions or replay from a saved trajectory.
- The advertised surface uses `drag` and observation filters instead of exposing `left_click_drag` and cached `find_elements` separately. Compatibility names still dispatch through the same guards. The batch schema lists 34 canonical members instead of 67 names and aliases.
- Text operations distinguish full replacement (`set_value`) from insertion (`type`). `select_text` requires an explicit range instead of silently placing the caret at zero.
- Batch arguments expose common field shapes from the existing tool schemas, and app guidance distinguishes input binding from read scope. Background document Save uses an observed element target with `key`; disabled menu commands must not be retried unchanged.
- Compact observations mark shortened labels and values. Real DeepSeek saved-document outcomes and the remaining Engine composition issues are recorded in [the efficiency observations](docs/AGENT_DESKTOP.md#end-to-end-efficiency-after-installation). Original 0.15.0 artifacts retain their source; these changes ship in 0.16.0.

## 0.15.0 — 2026-11-01

Published from `ec3bbb6821deb343758437f43312bd67d755157e` with 11 verified assets: notarized universal Mac ZIP/DMG, portable plugin and unsigned Windows preview. Final local checks: 550 pass, 29 platform skips, zero failures; exact-source three-platform CI and CodeQL passed. [Qualification record](docs/RELEASE_CHECKLIST.md#0150--published-2026-11-01).

- Native document-window input uses the accessibility-to-WindowServer window ID bridge when available, validating the exact owner and geometry. Same-sized retained windows no longer make a reopened document indistinguishable by bounds alone. Hosted sheets keep their separate ownership checks; unavailable bridges retain the guarded geometry path.

- Native multiline text replacement uses the supported selected-text edit path so document editors update their document model. A real TextEdit save/reopen check exposed an AXValue write that looked correct in immediate readback but reverted on save. Setter receipts now identify `verification_scope:"control-value"`; saved files and application effects still require independent verification.

- macOS observations retain native accessibility objects in the existing resident helper. An element target must still identify the same object and application launch instance, even when its replacement has the same role, label and path. Expired observations, a restarted helper, replacement controls and reordered paths refuse `element_stale` before a semantic action. The cache keeps 24 native observations; internal object tokens stay out of model-facing state. This adopts the retained-identity principle from [vercel-labs/agent-desktop](https://github.com/vercel-labs/agent-desktop); see [the source comparison](docs/AGENT_DESKTOP.md). Raw pointer gestures keep their existing window/renderer ownership checks and receive native identity validation before their dedicated input owner starts.

- MCP stdin refuses JSON lines over 1 MiB before buffering and rejects invalid UTF8 without executing the frame. It discards only through the rejected line's next newline, then continues serving valid messages on the same connection. App-socket, SSH, native-agent and CDP transport bounds remain separate qualification work.
- Ordinary native commands now reuse the resident helper through a bounded serial work queue. Each command can be cancelled without terminating the focus/menu monitor, releases its kernel input lock before replying, and exits cleanly on owner disconnect. Held-input commands retain a dedicated owner pipe; older helpers retain the per-call path.
- Chromium gestures validate retained window/web accessibility objects through the live input owner instead of starting another helper and walking the tree at every motion. Renderer checks use the same isolated context with navigation/context/resize/dialog invalidation and live visibility/geometry checks. Native capability discovery is cached per helper binary identity.
- Named batches declare exact step names, report rejected plans as zero completed steps/no input, and can resolve both drag endpoints from one fresh observation. Batch end observations default to a diff against the latest matching app/window/view; narrower intervening reads preserve that baseline. Repeated direct successful inputs get a compact batching hint. The packaged guide recommends the host's existing composition runtime for branching workflows, uses access probes for diagnostics, and fits the 4,096-byte host limit.

- Electron/Chromium hover and drag use an already enabled renderer CDP endpoint, discovered only among loopback listeners of the exact bound process. The native window, accessible web surface, visible renderer, geometry, title, URL and document loader must match. Geometry is read in a fresh isolated JavaScript context. This reuses the browser transport and keeps the native input lock, resident guard and cancellation cleanup; no Node inspector is opened and debugging is never enabled by Computer Use. Without that opt-in endpoint, these gestures refuse `chromium_pointer_unavailable` before input. The route reports `strategy:"chromium-cdp"` and still requires observation of the effect.
- Chromium drags carry held-button state through pointer capture. HTML5 drag data is intercepted and dropped through the renderer instead of starting a macOS drag session. Native gestures detect an active/new drag-image window, cancel a new session, release the button and refuse `drag_session_active` / `drag_session_detected`; an unconfirmed drop is never replayed. Raw pointer gestures also revalidate their window during dispatch and release held buttons on cancellation.
- Web scrolling falls back to process-routed arrow keys only after confirming the requested web page/scroll area's focus and key window. Text controls refuse this fallback. Receipts name `keyboard-scroll`, line units and `verified:false` until the caller observes the effect.
- Tk's mapped toolkit is detected at runtime and raw pointer input refuses `pointer_reading_toolkit`; the hardware cursor is never substituted, including in foreground mode.
- `invoke_menu` has no three-title limit. One native operation resolves each exact title under its immediate parent, refuses disabled or duplicate matches, and closes menus on failure. Cleanup uses accessibility cancellation and, if needed, Escape posted only to the target process. The overall operation remains time-bounded.
- An observation retries an empty AX window list when WindowServer still reports a visible app window, covering asynchronous accessibility initialization.
- Qualification and remaining restrictions: [Phase 3 source proof](docs/CUA_PARITY.md#october-31-macos-phase-3-source-candidate). These changes follow the published 0.14.0 artifacts.

## 0.14.0 — 2026-10-31

Published with notarized universal Mac ZIP/DMG and 11 verified release assets. A live task through the installed Codewhale Engine and DeepSeek verified Unicode entry and Apply in a background AppKit fixture; an independent oracle confirmed the result, with zero cursor or foreground changes across 1,460 observer samples. Platform and workflow qualification limits remain in the release checklist.

- **Backup cleanup reports failures.** Install and update cleanup makes expired backup directories writable before removal, without following their symlinks. Read or removal failures now produce a warning instead of silently retaining the backup. The newly retained rollback bundle and the configured retention count remain protected. Verified with disposable filesystem fixtures on macOS; Windows remains unqualified.
- Installer connection guidance says to quit Claude Desktop before editing its MCP configuration and verify the saved command after reopening; Desktop may rewrite it on restart. The README now distinguishes published v0.13.1 from the 0.14.0 candidate and describes the process-routed background gestures available since v0.13.1.
- **A resident native agent.** The helper app now keeps one long-lived copy of its native helper running (`{"tool":"agent"}`, JSON lines over a pipe, exits when the app does) beside the per-call helper. It can watch WindowServer between and across calls, which a process that lives for one call cannot. Older helpers without it keep the 0.13.1 behavior.
- **Background menus no longer take the person's keyboard.** When a background app opens a context or popup menu, AppKit steals key focus from the person's app. The agent taps the person's app for WindowServer's "lost key focus" notice, drops it, and releases the menu's theft by id once the menu window is on screen, so the person keeps typing in their own window while the menu stays open for an accessibility pick. Key focus still leaves the person's app for about 50 ms (measured 49 to 61 ms) while the menu opens; before, it stayed away until the menu closed. Approach from trycua/cua's key-focus guard (MIT). Receipts report `window_changes.key_focus_released` and `menu_holds_key_focus:false`.
- **Self-activation is undone.** If a background target makes itself the front process after an action or during a background launch, and the person did not click in the last second and is not holding Command or Control, the agent makes the person's window front and key again and raises it back over a target window that came above it, for 2.5 s after the action (at most three times). Receipts report `self_activation_reverted` and `window_order_restored`. Measured on macOS 26.1: a fixture that forces itself to the front held it 42 to 55 ms, a self-activating background launch 23 ms.
- **Window-change evidence on every background action.** `window_changes.new_windows` lists windows, sheets, other-process panels and menus that appeared within 300 ms of the action, plus late ones from the previous action (`earlier_new_windows`) and whether the front process changed.
- **`screen_locked`.** Input, observation and screenshots refuse while the Mac is locked instead of returning an empty tree or the lock screen. While actions run, the agent holds a display-sleep assertion that lapses 600 s after the last action (`CODEWHALE_CU_KEEP_DISPLAY_AWAKE`).
- **Window screenshots through ScreenCaptureKit.** An app window capture now runs inside the resident agent with `SCScreenshotManager` and a desktop-independent window filter (no `screencapture` process per shot), at the window's backing scale, and rejects a fully transparent frame. A window on another Space or in another app's full-screen Space is read from its WindowServer backing store (`SLSHWCaptureWindowList`, as cua and window switchers do) without switching Spaces; an app whose windows are all on other Spaces can be captured even though Accessibility lists none of them. Receipts name `capture_route` (`screencapturekit`, `window-backing-store`, or `screencapture` when the agent is unavailable). Coordinates on an off-Space raster refuse `window_off_space`. Measured on macOS 26.1: 181 to 212 ms per screenshot tool call once warm, including a hidden app's window; the off-Space route was not exercised live (no window was on another Space).
- **Launches wait for the first window.** A background `open_application` launch waits for the app's process and first window (up to 10 s) instead of a fixed 600 ms, and returns `first_window`.
- The resident agent runs from inside the app bundle, so it is excluded from `list_apps` and from name or bundle matching; naming the helper still refuses `protected_application`.
- The skill text and probe note still described 0.13.0's front lease; corrected.

## 0.13.1 — 2026-10-31

- **Background input no longer takes the front.** In 0.13.0 a pixel click, drag, scroll, modified key or hosted-panel typing made the target app the system's front process for about 200 ms; a keystroke the person typed in that window could land in the target (a live `shift+8` reported `user_input_during_lease:true`). These now go to the target app's process (`SLEventPostToPid`) after a focus record to its window, following trycua/cua's background driver (MIT; the focus-without-raise record from yabai, MIT). A pointer gesture leads with an off-screen primer press so AppKit's first-mouse handling consumes it instead of the real press; a chord's window is made key inside its app and read back, and the chord is refused with `key_window_unconfirmed` when that does not hold. Receipts say `strategy:"pid-routed"`, `front_lease:false`. Measured on macOS 26.1 against an AppKit fixture with a key-focus watcher polling every 2 ms: keys, chords, `cmd+a`, typing, pixel clicks, drags and scroll all delivered while the person's app kept both the front and key focus.
- **Menus opened in the background are reported and bounded.** A context or popup menu opened in a background app takes the person's key focus while it is open (measured). Such a press now waits for a gap in the person's typing first, the receipt says `menu_holds_key_focus:true` (also for accessibility `AXShowMenu` and popup presses, which reported nothing before), and the next raw input or a 6 s watchdog closes the menu with Escape posted to that app instead of handing the front back.
- **Symbol keys.** `key` accepts `* + ! @ # $ % ^ & ( ) _ { } | : " < > ? ~` and backtick, sent as their US-layout shift chords; `*` was refused before.
- Docs and tool descriptions no longer describe the front lease; `docs/LIMITATIONS.md` had claimed background input never took one while 0.13.0 did.

## 0.13.0 — 2026-10-31

- **Standard approval is the new default on macOS.** Computer Use no longer asks before it works. The "Let Codewhale use your Mac?" trust panel with its Touch ID step, the per-app `consent_required` refusal and the "ask the user, then record consent allow" round trip are gone from the default path, so the first call returns content instead of blocking on a person. This follows cua-driver's promptless `standard` mode: every app the person has not denied is open, and the controls that remain are theirs: macOS Accessibility and Screen Recording, Pause and Stop, explicit app and foreground denies, the exact-script approval for `app_script`, the pay/buy/send/transfer/delete confirmation, and the launch policy. `request_access` and `consent status` report `approval:"standard"`; `consent allow` returns `recorded:false` and writes nothing. An `approval.json` in the state directory that does not say `standard` (or that cannot be read), or `CODEWHALE_CU_APPROVAL=strict` in the environment of the process that reads it, selects the earlier behavior; the file is the switch the helper app honors, and it is a same-user-writable preference, not a tamper-resistant control. Windows, Linux, HarmonyOS and every non-local computer stay strict. A deny still wins: when any deny exists, an app that cannot be matched to exactly one running application refuses `consent_identity_ambiguous` instead of being waved through. `kill_app` in standard mode quits only an app this session launched (`kill_not_owned`), because ending someone's unsaved work is not covered by "not denied". An unnamed target now reports `app_not_identified` instead of a misleading consent request. The trade: in standard mode any process of this user that can open the helper's socket can use the helper's Accessibility and Screen Recording grants without a panel (cua-driver's standard mode is the same); only strict mode stops that. Some Codewhale 0.10.2 builds embed a 0.12.1 copy that hides this plugin by name even when it is disabled; an engine build without the embedded bundle is required (see `docs/TROUBLESHOOTING.md`, verified in an isolated home).

- **Background pointer and chord input work in standard mode.** A pixel click, drag, scroll wheel or modified key in a background app used to refuse `background_focus_required`, so cmd+w, a drag or a click on an element without an accessibility press could not be done without bringing the app forward. They now take the same brief front-process lease the helper already used for foreground steps: the helper first waits for a gap in the person's own typing (refusing `user_busy` rather than interrupting), makes the target window key, delivers window-routed events, and hands the front back, reporting `front_lease`, `lease_ms`, `yield_ms`, `front_restored` and `user_input_during_lease`. The user's cursor is still never moved. The helper advertises `focus_lease` and the plugin refuses with `app_upgrade_required` against an older helper. Strict mode keeps the refusal. Held chords and literal web text replacement still require `activate:true` in every mode, because they hold keys or rewrite the clipboard.

- **Isolated live proof, 17 of 17 checks, against a disposable fixture app and a separate helper instance** (own state directory and socket; the installed helper, its Keychain trust record and `~/.codewhale-cu` were not touched): the first content request returned in 41 ms with no panel; open, observe, click, Unicode typing and Apply reached an app that had never been approved; a pixel click, a drag (12 drag events, square reached its zone) and cmd+a were delivered to the background app; an independent observer saw 0 of 290 samples with the user's cursor moved and the user's app frontmost again at the end, with the target borrowed for about 3.2 s across the whole run; an explicit deny, the helper's own UI, `kill_app` on an app this session did not launch, and Stop were each refused. Strict mode, run the same way, left the first request waiting on the native panel and returned nothing. Not shown: a person typing during a lease, apps other than the fixture, other macOS versions (26.1 only), or the installed helper.

- The helper's Settings text describes standard mode instead of promising a first-use question. The menu bar, Pause, Stop and the exact-script panel are unchanged.

- On Linux X11, input to a window is refused while a visible related dialog names it as its parent, preventing a parent click from stealing focus in the exercised Tk dialog. Some non-modal dialogs are also refused; other dialog types and window-state races remain limitations.

- The macOS control panel loads the bundled Computer Use whale-and-pointer icon directly.

- The Linux helper has a GTK control window and per-app, per-session polkit approval. It keeps the helper's private control channel, requires a root-owned matching policy and a fresh authentication challenge, and stops on controller disconnect. The source candidate has only been exercised in a disposable Linux environment; real desktop qualification remains open. Direct development mode has no helper controls or held gestures.

- Linux X11 non-ASCII typing keeps a temporary key mapping in place briefly around each keystroke, without using the clipboard. Concurrent Unicode typing requests for the same user serialize, and the mapping is restored on completion, cancellation or owner disconnect. Python 3 and xmodmap are required; verify the resulting text. (CW-7390)

- The macOS preview has a Close button and a **Close preview** menu-bar action, and hides when its session goes idle or closes. A lost session also expires the panel. Closing it stops that session's preview capture; concurrent sessions no longer share preview files or hide one another's panel. Preview remains off until requested. (CW-7643)

- The operating guide that the server sends as MCP `instructions` now fits Codewhale's 4,096-byte limit. At 6,491 bytes, Codewhale cut it partway through "Observe, act, verify", so the model lost the rest of the loop and the pointers to the detailed references. The guide is now 4,015 bytes and keeps every consent, stop and safety rule. The full observe–act–verify loop and `run_actions` details moved verbatim to `references/quick-reference.md`, which the guide says to read before the first action.

- Input through a Windows runner works again. The Windows desktop helper and an ssh-registered Windows computer have no `input_owner` query, and the server tolerated that only for macOS, so every click, type, key and scroll routed through them was refused with `unsupported_on_platform`, while the direct Windows route accepted the same input. A Windows runner now keeps the bound-app and window checks its direct route uses, as macOS does. (CW-7440)

- The `computer {action:"list"}` note names the merged `computer {action:"switch", id}` form instead of the hidden `computer_switch` alias.

- The skill pack now follows the published MCP Skills extension (SEP-2640). The server advertises it under `capabilities.extensions`, `skills/list` and `skills/get` return entries with verbatim frontmatter and `resources[{uri, digest, size}]` using `sha256:` digests, and results carry `ttlMs` and `cacheScope: "public"`. `skills/get` accepts only the skill's own `SKILL.md` URI. The older experimental `files`/`manifest` shapes are removed; no Codewhale release read them. (CW-7545)

- In strict approval mode, Codewhale pairs once with Computer Use. The first request to read or operate the Mac opens the native approval panel; Trust until revoked covers apps, models and future tasks. The helper stores the approved installation key in Keychain, and each live connection proves possession of that key. Host labels do not grant access. Other hosts without a persistent pairing key receive connection-scoped access.

- A small Codewhale controller names the app being operated, with a direct Stop computer use button and Pause in its menu. Stop ends all current computer sessions. The controller stays reachable when the target window is hidden or covered; the screenshot preview stays off until requested. The idle window shows Ready, with remembered access, previous connections and diagnostics in Settings. Turn off removes an installation's saved access and cancels its sessions; only a native authenticated decision can allow it again. The controller is Codewhale UI, distinct from macOS recording indicators.

- Connections cannot reuse another session's approval tokens. Disconnecting cancels pending approval and releases input. App-script approvals use one clock for expiry and cannot be replayed by another session. Existing exact-action confirmations remain in place. Explicit app exclusions survive reconnects and block unscoped screen capture.

- Approval panels appear without taking keyboard focus from the app you are using. Withdrawing or expiring a request cancels its authentication prompt; a late authentication response cannot approve a different request.

- The native verification scripts now initialize MCP, request real approval, and measure background behavior after that approval. Source checks, native acceptance, signed packaging and public availability are recorded separately in the release checklist.

- The default recordings directory is tightened more carefully. The 0700 change followed a symlink and changed the mode of whatever the default path pointed at (including setgid and group access on a shared directory) and swallowed every failure. It now skips a directory that is a symlink, changes only a directory the current user owns, through an opened handle, keeps the owner's own permission bits, and writes one line to stderr when it could not make the directory private. A directory named by `CODEWHALE_CU_RECORDINGS_DIR` that does not exist yet is created 0700 by the plugin (its parents keep the default mode); an existing one is still left as the operator made it.

- Windows input that fails partway reports that input may have been sent. A PowerShell failure on an input script, such as typing that dies after some characters, now sets `outcome_unknown` so the caller does not replay it, unless the failure came before any input (`cursor_move_failed` before a press, `element_stale`, `element_disabled`, `element_read_only`). A script that fails before it starts (the type compile failing, PowerShell's constrained language mode) is reported the same way, which errs on the side of not replaying. HarmonyOS `list_displays` ignores a failure to delete its probe directory instead of failing a probe that worked. The Windows code is source-only: it was checked against injected runners and has never run on Windows.

- Re-registering an ssh computer no longer inherits fields across users or ports. User, port, known-hosts file, agent path and platform hint carry over only when host, user and port all match; before, the same host with another user or port kept them, and a stale `platformHint` could make the launch policy and the owner checks apply another platform's rules.

- A runner that cannot read the focused control says so. When the desktop helper or ssh agent is too old to report it (or the backend lacks it) and a key press would have been judged, the receipt carries `focus_gate: "unavailable"`, so the model and the user learn that a Return on a focused button is not being checked. The macOS native read of the focused control has still never run against a live app (Accessibility is not granted to the build host); the macOS gate is checked with fake helpers only.

- Documentation corrections. The skill reference said Windows refuses scoped semantic mutations; it binds window and element identities and refuses a stale path (unverified on Windows), and the 0.3.1 publication-review row now says so. The a196196 and f3859d0 commit messages are slightly off (the recordings directory held 2,495 entries, 2,497 being its link count; `docs/RELEASE_CHECKLIST.md` still links the historical v0.11.2 release under the old owner on purpose).

- The spawned-container reaper proves ownership. It matched a dead owner by hostname and local pid alone, so two clients sharing a daemon with the same hostname, or a reused pid, could make a live container look orphaned or an orphan look alive. Containers now carry a host identity (hostname, machine id and pid namespace, hashed) and the owner's start time; the reaper removes a container only when the host identity matches and the owner pid is dead or belongs to a process that started at a different time (the start time comes from `ps`, the same source the reaper compares against, so a laptop that slept does not make a live owner look new; without `ps`, as on Windows, the container carries no start time), and also removes this session's own containers that have stopped at the end of their lifetime. The receipt and tool text now say a spawned desktop is stopped, not destroyed, when its lifetime ends. Containers started by an earlier build carry the old host label and are left alone. Windows does not read the start time. Not run against a remote daemon or podman.

- More key spellings are judged on the focused control. The focus gate recognized `return`, `enter`, `kpenter`, `keypadenter`, `space` and `spacebar`, but Linux passes unknown key names to `xdotool`, so `ISO_Enter`, `KP_Space`, `Linefeed` and `3270_Enter` (GTK binds the first two to button activation) were sent without a focus judgment. They are judged now.

- The launch policy is stricter. A `url` with any control character (a tab or newline inside a scheme is stripped by browsers, so `java<TAB>script:` and a leading C0 byte slipped through on macOS) is refused on every platform; macOS accepts only a URL or an absolute path (relative paths, `~` and a leading `-` are refused); Windows accepts a `file:` URL only as a local drive path (`file:///C:/...`, or `file://localhost/C:/...`, with no backslash), which closes the spellings that reach a network share (`file:////host/share`, `file://localhost//host/s`, a percent-encoded or full-width `localhost`), and refuses the `ms-msdt`, `search-ms`, `ms-search`, `ms-appinstaller`, `ms-officecmd`, `mhtml`, `jar`, `shell`, `ssh`, `telnet` and `applescript` schemes; a `name` or `bundle_id` longer than 256 characters is refused before any pattern runs (a 100,000-dot name used to stall the server for 80 seconds), a trailing slash or `/.` no longer hides an interpreter path on macOS, versioned interpreters (`node18`, `python3.13t`, `java17`, `bash-5.2`) and script or installer file names (`.vbs`, `.js`, `.ps1`, `.msi`, `.bat`, `.py`, `.sh`, `.command` and similar) are refused; and a remote computer (ssh, Docker, hdc), which has no ledger behind the policy, opens only `http`, `https`, `mailto` and `file` URLs. The interpreter list gained `pwsh-preview`, `pypy`, `jshell`, `sftp`, `ftp`, `telnet`, `aria2c`, `awk`, `tclsh`, `expect`, `groovy`, `kotlin`, `scala`, `julia`, `Rscript`, `swift`, `swiftc`, `dotnet`, `go`, `cargo` and `rustc`. It is still a deny-list for local computers, not a sandbox.

- Whole-screen capture on the paired helper requires host approval and refuses while an app exclusion exists; use `app_ref` for an allowed app. Older helpers and direct execution retain the per-app compatibility gate: at least one approved app is required, and an excluded frontmost app refuses capture. A display, region or unscoped recording still covers the desktop even when an app is bound.

- A launch that fails no longer makes the server forget the app it had bound. `open_application` cleared the server's bound app whenever the call had been sent to the runner, but the desktop helper can refuse (paused, stopped, input busy, session limit, its own policy) before the backend rebinds, so the backend kept the old app while the server stopped judging it: keys and clicks then reached an app the user had since denied. The server now keeps the old binding and, until a later launch succeeds, judges the failed launch's target as well, as it does for a launch that reports no resolved app, even when nothing was bound before. The remembered targets are kept by name and bundle id (a launch by pid is remembered as the app that pid named), deduplicated and capped at eight.

- A repeated press is not judged by one read of the focused control. `key` with `repeat`, and `type` with two or more newlines (or `press_enter` after a newline), read the focus once and reused that judgment for every press, so a first Return on a harmless button that moved focus to a Delete or Send button was followed by unjudged presses. When a button or other non-text control has focus, such a call now asks for the single-use confirmation as a whole (the message says how many presses); a text field or container in focus is unaffected, as is a single press.

- The ledger no longer trusts a window name or a stale pid. On Windows and Linux the owner of a window is decided by its process: a name that a window or document controls (a Windows window title, a Linux sibling window name) can add an allow only when the process itself has no decision, and can never override a deny on the process; a Windows title now counts only for the shared `ApplicationFrameHost` process, so a browser tab titled like an approved app no longer inherits that approval. A pid grant stays valid only while the process at that pid is still named as it was when the grant was made, and a bare `app_ref {pid}` is resolved to the app now running at that pid before it is judged (an unresolvable pid refuses `consent_required`), so an app that inherits a quit app's pid no longer inherits its approval. On macOS an unnamed call is pinned to the app's pid, bundle id and name together, so a recycled pid fails closed in the native resolver as it did before the frontmost-app change.

- `open_application` and `kill_app` are judged on every identity they name. The ledger used to check only the pid when one was given while the backends launch or kill by name (Linux and Windows ignore the pid, and macOS ran `open -a <name> <url>`), so an approved app's pid authorized opening any other app, including one the user had denied. Now the pid, the bundle id and the name are each checked and each must be allowed; a deny on any of them refuses `app_denied`. A `pid` that is not a positive integer and a `name` or `bundle_id` that is not a string refuse `bad_args`. The desktop helper's own deny check judges each identity separately too, so a newer allow on a pid no longer hides an older deny on the name.

- The operating skill no longer depends on line endings, and its consent and stop rules come first. A Windows checkout with CRLF endings made the advertised instructions 6,501 bytes, one over the 6,500-byte budget, so hosted Windows CI failed on the previous commit; `.gitattributes` now pins text files to LF. The consent and stop rules moved ahead of the observe-act-verify loop (they used to start at byte 3,595), so a host that truncates server instructions at 4,096 bytes, as the Engine does, keeps them. The never-replay rule for `action_sent:true` and `outcome_unknown` moved into that block too. No rule was dropped.

- ssh computers are steadier and safer. Every ssh and scp the plugin starts now sets `ServerAliveInterval=15` and `ServerAliveCountMax=3` (a silent connection is dropped after about 45 seconds instead of holding a dead channel open) and turns off agent, X11 and port forwarding and local commands. On a remote with a POSIX shell the agent install builds the new tree beside the old one under a name unique to that install and swaps it in with two renames, restoring the old tree if the swap fails, so an interrupted registration no longer leaves a half-copied agent; a remote without `sh` (a Windows host whose default shell is cmd or PowerShell) is installed in place as before. The install also copies `wayland-input.py`, which the Wayland backend needs and the installer used to skip. A request that times out retires its persistent channel (the agent releases held input as the channel closes) so the late request cannot run after the caller moved on, and a channel that dies reports the last lines the ssh client printed, such as a refused connection or a host-key failure, instead of only `exited 255`. A malformed one-shot receipt is an error instead of a crash. Screenshots and zooms from an ssh computer now come back as images, read over ssh with `wc` and `base64` under the same size budget as a local capture; only a plain absolute `.png`, `.jpg` or `.jpeg` path is fetched and the bytes must start with a PNG or JPEG signature; a remote without a POSIX shell, or a path the host will not fetch, reports `image_omitted` with the reason instead of failing the call. A replacement channel inherits whether the first one ever replied, so one timeout cannot demote the session to one-shot mode; a retired ssh client that ignores SIGTERM is killed two seconds later. Checked against a real sshd in a loopback container: two installs, the swap, option resolution, image read-back, the timeout and a refused connection.

- Windows now names the window that receives input. The backend had no `input_owner`, so keyboard and pointer input through the desktop helper or an ssh agent was refused outright and the direct route sent keys and clicks to whatever window was in front with no consent check. `input_owner` reports the process behind the foreground window (keys) or the top-level window under the point (pointer), so the consent ledger judges the application that would receive the input, as on Linux; a pointer position with no window under it (off the screen, or in a gap between monitors) and an unnamed or missing foreground window refuse `input_owner_unknown`, so a click aimed beyond the screen edge, which Windows clamps onto the nearest pixel, is no longer allowed through unjudged. `focused_control` reads the UI Automation focused element so an untargeted Return or space on a button that would pay, buy, send or delete needs the confirmation a click needs. A cursor move that Windows refuses now stops the action before any button event (`cursor_move_failed`) instead of clicking wherever the pointer was, a PowerShell timeout or cancellation on an input script is reported as input that may have been sent, and `element_stale`, `element_disabled` and `element_read_only` from UI Automation arrive as codes instead of a plain exit status. Each input call now runs an extra PowerShell process to name its target (two for a drag, and one more to read the focused control for Return, Enter, space or a newline), so Windows input is slower. The desktop belongs to `explorer`, and UWP and Store apps share the `ApplicationFrameHost` process, so approving the host covers all of them (a window title stands in for the host only while the host itself has no decision). A drag now checks both ends are reachable before pressing, and a refused move after the press reports that input may have been sent; a release failure no longer replaces the original error. This is source behavior for the Windows preview: it was written and checked against an injected runner only, and has not been run on Windows.

- Captures are private. The default recordings directory (`~/.codewhale-cu/recordings`, holding screenshots, zoom crops, OCR captures and trajectories) is created with mode 0700 and an existing broader one is tightened, so other local users can no longer read files in it; before, the directory was 0755 and the files 0644. A directory chosen with `CODEWHALE_CU_RECORDINGS_DIR` is left as the operator made it unless the plugin creates it.

- Retention. Screenshots, zoom crops and OCR captures (`.png`, `.jpg`, `.jpeg` files directly in the default recordings directory and in its `captures` folder) older than 14 days are deleted, at most once every six hours across all processes (a `.pruned` marker records the last scan) and at most 5,000 files per scan; a recordings directory or `captures` folder that is itself a symlink is skipped, symlinked files are never removed, and recordings (`.mov`, `.mp4`), trajectories and any directory chosen with `CODEWHALE_CU_RECORDINGS_DIR` are left alone. An image you saved at the top level of the default recordings directory is covered too: copy it elsewhere to keep it. `CODEWHALE_CU_RETENTION_DAYS` changes the age (1 or more); `0`, or a value that is not a number of days, keeps everything. After a successful install or update that replaced an existing app, the app keeps the two newest rollback backups in `.codewhale-cu-backups` (named `<timestamp>-<uuid>`, with or without `.app`), always including the backup that install just made, and deletes older ones, on macOS and Windows; other entries in that folder are not touched. `CODEWHALE_CU_BACKUPS_KEEP` sets the count (at least 1). The first scan after this change deletes what the rules already cover, which can be thousands of old captures (up to 5,000 per scan, six hours apart) and, at the next update, many gigabytes of old backups. Not run on Windows.

- HarmonyOS: the first `list_displays` on a computer no longer throws a TypeError from its probe capture cleanup.

- Spawned Docker computers are bounded. `spawn` used to share the host IPC namespace and set no limits, capabilities or lifetime, and a hard-killed host left the container running with nothing to remove it. A spawned desktop now has a private IPC namespace with a 1 GB `/dev/shm`, all capabilities dropped, `no-new-privileges`, 4 GB of memory, 2 CPUs (capped at what the daemon has), 2048 processes and a six-hour lifetime, which the spawn receipt reports; `CODEWHALE_CU_SPAWN_MEMORY`, `_CPUS`, `_PIDS` and `_TTL_S` override the limits and `CODEWHALE_CU_SPAWN_NETWORK=none` removes network access (egress stays on by default). Each container carries its owner's pid and host, and the next spawn removes spawned containers whose owner process is gone on the same host. The image reference and computer id are validated before anything is started, and a desktop that fails to start reports its container log. Chromium, the screenshot path and AT-SPI were exercised in a hardened container; a hand-edited docker entry is still never destroyed.

- Irreversible-action confirmation reaches more presses. On macOS an untargeted Return, Enter, keypad Enter or space, a `type` with a newline or `press_enter`, and `hold_key` are now judged against the control that has keyboard focus, as they already were on Linux: the helper reads the bound app's focused control (new `focused_control` tool and capability) and a focused control that would pay, buy, send, transfer or delete asks for the same single-use confirmation as a click on it. Spellings the backends accept (`kp-enter`, `KP Enter`, `return+cmd`, a bare space character) are judged too, `type` with an element target and a newline is judged on that element, and `left_mouse_down` needs the confirmation a click needs because macOS delivers the pointer click at release. A focus the helper cannot read refuses `focused_control_unknown`; an app with no focus is not gated; focused text fields, search fields and containers (web areas) are exempt, as before. A helper without the capability, such as an installed 0.12.0 app, keeps the old behaviour. Limits: a key pressed inside a text field still submits (composers send that way), the label match is English-only, and drags are not judged.

- Remote and Linux hardening. `open_application` passed `url` as the first argument of any executable on the PATH without validation, so on Linux `name:"node", url:"--eval=..."` ran code, and on ssh and spawned computers no per-app consent applies, which contradicted "no shell over the socket". One launch policy (`src/launch-policy.mjs`) now runs in the MCP server for every computer and again in the runner that executes the call (desktop helper and ssh agent): `url` must be an absolute URL with a real scheme (`file:///` for a document; `javascript:`, `vbscript:` and `data:` are refused), macOS also accepts a path but refuses a value that starts with `-`, `name` and `bundle_id` must be strings, and interpreters, shells, package runners and script hosts (`sh`, `node`, `npx`, `python`, `powershell`, `mshta` and similar) are refused with `launch_refused`; on macOS only an explicit executable path is judged by name, so apps such as Dash or Java still launch. The policy runs before any consent decision, so the user is not asked to approve a launcher. Because the server enforces it, ssh hosts and Docker images that still hold an older agent are covered; the list is a deny-list, not a sandbox. The platform an ssh host reports no longer names a local backend module: registration, the catalog loader and the backend lookup accept only darwin, linux, win32 and harmonyos (`invalid_platform`), and a catalog entry with another platform is ignored. The ssh agent's persistent mode releases held input and closes its sessions when stdin closes or it is told to stop, and says so on stderr if that fails; before, a dropped channel left a button or key pressed on the remote desktop (hosts need `computer_register` to receive the new agent). `owned` and `spawnedBy` are honoured only for docker entries, and `local` is built from the running machine alone, so an edited catalog cannot mark `local` as a disposable computer and skip the ledger. Re-registering an id under another transport no longer carries the old entry's fields. A refused `open_application` no longer makes the server forget the bound app while the backend keeps its binding, which let a revoked app go on receiving keys after any refused launch; only a launch that reached the backend clears the binding.

- macOS: observing or reshaping an app without naming it no longer bypasses the per-app ledger. `get_app_state`, `find_elements`, `wait_for`, `list_windows`, `set_window_frame` and `recording_start` with a window index and no `app_ref` used to act on whichever app was frontmost, with no consent record. They now resolve the frontmost app, check the ledger on it and pin the call to its process, so the app cannot change between the check and the use; with a bound app they pin that app, so a helper that lost its binding cannot fall back to the frontmost one. When nothing can be identified they refuse `consent_required`. `set_window_frame` now defaults to the bound app, as its schema always said. A `state_id` argument no longer stands in for an app on these tools. Linux and Windows still choose an app themselves when none is named (tracked separately).

- An approved app can be brought forward with `activate:true` without a second foreground approval prompt. The grant stays scoped to that app; missing or revoked app approval and explicit foreground denials still refuse. Background stays the default, with human-input yielding, Pause/Stop, input ownership and consequential-action confirmation unchanged. This is source behavior for the next update, not an installed-helper upgrade.


- `max_dimension` now works on every backend that returns a raster. Linux X11/Wayland scales with imagemagick (`magick`/`convert`) or ffmpeg and reports the derived `scale`; Windows scales inside the existing PowerShell capture before saving; the HarmonyOS backend refuses it explicitly instead of silently ignoring the argument and returning a raster larger than the caller asked for. Before, only macOS honoured it, so a Linux or Windows host asking for a vision-sized raster still received a full-resolution one and the `pixels`/`scale` receipt kept describing a picture the model never got.

- `screenshot` takes `max_dimension`: the longest side of the returned raster in pixels. A 6K display returned 5760x3240 (2.1MB), which no vision model receives at that size, so the picture the model saw and the raster its coordinate targets were checked against were different grids. Passing the model's vision budget (for example 1568) makes the returned image exactly the raster the receipt describes, and `pixels`/`scale` are derived from the file actually written.
- The setup background check writes its verification capture to a generated path in the recordings directory instead of a temp directory the sanitizer refuses. Before, every check that reached the final screenshot failed with `output path must be inside the recordings directory` after the click and typing had already succeeded.
- Document `max_dimension` in the operating details next to the raster_id guidance a vision model reads before acting.

- Integrate the October 6–8 Cua Driver workflow improvements through the existing tools: fresh unique element lookup in batches, `args` compatibility, final observations, complete-plan validation and explicit completed/delivery receipts.
- Stop batches on failed waits and recheck wait conditions on the returned observation.
- Add same-view `get_app_state since` diffs without replacing the complete target cache; expired, changed or incomplete baselines return a full resync.
- Forward filtered macOS searches to the native deep walk and accept common key spellings (`Page_Down`, `PgDn`, `ArrowLeft`, `Forward_Delete`, `KP_Enter`).
- Preserve trajectory text redaction and capture-pin replay refusal for aliased batch arguments.
- Supply the concise operating skill through standard MCP initialization.
- Serve detailed operations and recording as exact packaged MCP resources; incomplete skill packs fail at startup.
- Clarify bundled-helper setup and the local-app, signed-in-Chrome and isolated-browser routes.
- `computer_register` removes an ssh computer it just added when installing or probing the agent fails; before, the failed computer stayed listed and selectable. An entry that existed before the call is left alone.

### Many live sessions (CW-7495)

- macOS: the live preview stops capturing after 60 s without a bind, preview or action (`CODEWHALE_CU_PREVIEW_IDLE_MS`), and the next action restarts it. Before, a bound session refreshed it every second (a window capture, a cursor read and a panel update) until the session closed, which never happens under a host that keeps idle sessions open.
- macOS menu-bar app: it reads the helper's control channel when data arrives, asks for status every 250 ms only while its window is open and when its menu opens, and waits on the helper process instead of polling it. Before, it asked for status and rechecked Accessibility and Screen Recording four times a second for as long as it ran. Takes effect in the next helper build.
- Through the helper, one session at a time sends input to an app. Another session's input to the same process is refused `input_busy` before anything is sent, until the first session binds another app, closes, is stopped or makes no request for `CODEWHALE_CU_INPUT_IDLE_MS` (default 60 s). Before, two sessions bound to one app could interleave their keystrokes in it. `input_busy` is now in the refusal-code reference.
- A held pointer whose session has made no request for that idle window is released when another session sends input. Before, it refused every other session's input until its host closed the connection.
- `list_sessions` through the helper reports each session's `owner` (`pid`, `host_pid`), `self` and `writing`, and the idle window as `inputIdleSec`.
- Limitations: Codex keeps one server per thread; what was and was not established about doubled keystrokes; a helper without a build fingerprint cannot be told apart from another build of its version.
- The helper's `hello` carries a build fingerprint (a hash of the plugin's `src`, `app` and `plugin.json` taken at start) and its plugin path. `request_access` marks `app.stale` with `installed_build` when the helper's app on disk has changed since it started, and `app.build_skew` with `bundled_build` when this plugin and the helper are different builds of one version. Before, both read as the same version and nothing was reported. Helpers without a fingerprint are compared by version only, as before.

### Input ownership on the desktop-helper and ssh routes

- The consent check on the app that would receive keyboard or pointer input now also runs when input goes through the desktop helper or an ssh agent. Before, it ran only when the server drove the backend in-process, so helper-routed input into an unapproved Linux window was delivered. The runner answers a new allow-listed `input_owner` request, and the same ledger decision applies before dispatch.
- A runner that cannot name the owner refuses the input. Only a macOS runner may lack the request, because the macOS backend gates input on the bound app. An older helper or agent without the request returns `app_upgrade_required`.
- Windows, current behaviour: the Windows backend does not implement `input_owner`, so keyboard and pointer input through the Windows desktop helper or an ssh agent on Windows is refused (`unsupported_on_platform`; an older helper returns `app_upgrade_required`). The direct Windows route does not run this check and keeps the bound-app checks. Held input on Windows needs the helper, so it is refused on both routes.

### Linux desktop control (X11)

- Consent now covers the window that receives input. Keystrokes check the active window's app and pointer events check the topmost window under the point, so input aimed at an unapproved app is refused. Previously a fresh server could click and type into any window, and an approved app's decision covered input that landed elsewhere.
- A window's app identity comes from its process. Toolkits that set no `_NET_WM_PID`, Tk among them, are identified through the X server's X-Resource extension, and a process's other windows count as the same app for consent.
- Keystrokes are refused while a menu or popup item is open (`popup_open`); Escape is always allowed. A menu probe that does not answer refuses the keystroke (`popup_unknown`).
- `focus`, `get_value` and `select_text` work through AT-SPI. Targeted `type` and `key` refuse when the element's window is not the active one (`window_not_active`). When AT-SPI and X11 name an app differently (Chromium), these checks match by pid.
- An untargeted Return, Enter or space reads the focused control, whether it is sent through `key`, `hold_key`, or `type` with a newline or `press_enter`. If that control would pay, buy, send, transfer or delete, the key needs the same confirmation as a click on it (`confirmation_required`). A focused control that cannot be read refuses the key (`focused_control_unknown`). The helper and ssh routes answer the same `focused_control` request.
- `screenshot` and `list_windows` accept `app_ref.name`. App-window captures list the windows stacked above them in `occluded_by`.
- `switch_display` and `screenshot {display}` check the index against `list_displays` and refuse an unknown one (`bad_args`). `screenshot` with `display` crops to that display, and `switch_display` sets the display later full-screen captures use. `display:"all"` captures the whole screen. `display` cannot be combined with `region` or `app_ref`.
- `list_apps` returns one entry per process, with its pid.
- `open_application` and `write_clipboard` report an executable that is not installed as `app_not_found` (or `launch_failed`); before, the server exited.
- Screen recording runs ffmpeg `x11grab` as a child this server owns; it is finished by `recording_stop`, session close and server exit.
- `kill_app` is implemented: window close first, `force:true` for SIGKILL, ambiguous names refused.
- `list_sessions` is implemented.
- `browser start` reports why Chromium exited (root sandbox, exit code, stderr tail) instead of a generic timeout.
- `computer_switch` reports an unknown computer as a tool error (`unknown_computer`), not a protocol error.
- Smoke: consent checks run only for the app named in `CU_SMOKE_APP`; the registry checks expect the refusals the host actually gives.
- Held input on standalone Linux (drag, hold, held mouse) still requires the desktop helper. See LIMITATIONS for why.

### Linux on Wayland

- A session counts as Wayland when `XDG_SESSION_TYPE=wayland` or the `WAYLAND_DISPLAY` socket exists, even with an XWayland `DISPLAY` set; before, such a session was driven with X11 tools that saw only XWayland windows. `request_access` reports the reason (`session_reason`).
- On sway and Hyprland, keyboard and pointer input go through virtual Wayland devices (`src/backends/wayland-input.py`). Consent applies to the app the compositor names: the focused window's pid for keys, the window under the point for the pointer. The `window_not_active` and `popup_open` guards run here too.
- Refused even on sway: a point where floating windows, or XWayland windows, of two different apps overlap, and pointer input with no coordinates (sway does not report the pointer position).
- Every other compositor, GNOME and KDE included, is observation only: screenshots (grim, wlroots only), the clipboard and the AT-SPI tree. Input is refused (`input_owner_unknown`) and `request_access` says why.
- `read_clipboard` no longer appends a newline, and `list_apps` on sway no longer throws.
- Verified on headless sway 1.9 with XWayland, direct route: 21 of 27 parity tasks demonstrated at 5 repeats (`parity/results/linux-wayland-isolated-sway-2026-10-11.json`). Hyprland is unit-tested only. A real sway login session and the desktop-helper route are not exercised.

### Docker computers

- `screenshot`, `zoom` and `browser_screenshot` on a spawned Docker computer return the image. It is read back over `docker exec` under the same single-message budget as a local capture, or reported as `image_omitted`. Before, they returned an in-container path.
- Spawn reports ready only once the container's session bus is up, so an app opened right after spawn reaches AT-SPI.
- The image no longer runs `npm ci`; the server and tests have no npm dependencies.

Host guidance delivery is owned by Engine separately. No app or store publication is claimed.
Local source checks on macOS: 515 tests, 494 passed, 0 failed, 21 skipped; focused MCP resource suite (`tests/mcp-skills.test.mjs`): 12 passed.

## 0.12.0 — the agent gets its own pointer

The agent no longer uses the person's cursor on macOS; the shared-computer
attach mode lands for Codewhale Computers; and a safety floor gates app
scripting, irreversible clicks and recorded consent.

### The agent never drives the user's cursor (macOS)

- **Every macOS pointer gesture is window-routed.** Clicks, hover, drag and
  wheel go to a window of the bound app as window-routed event records in
  both background and `activate:true` modes. The HID-tap `pointer_sequence`
  route, the `strategy:"app"` move-and-restore fallback and native
  `release_input` are gone; the helper refuses them with
  `real_pointer_refused`. Foreground mode no longer means shared pointer:
  binding receipts report `shared_pointer: false` and
  `pointer_route: "window-record"`.
- `pointer` down/move/up buffer a drag on the Codewhale pointer and deliver it
  to the window on `up`; nothing is held on a real button, so there is
  nothing to release on disconnect.
- `activate:true` still takes foreground and keyboard focus; Windows and
  Linux raw input is unchanged and still shares the desktop.

### Shared-computer attach mode (Codewhale Computers)

- **Browser attach:** `CODEWHALE_CU_BROWSER_ATTACH=/run/cw/cdp.sock` connects
  to the shared Chromium's CDP bridge instead of launching a private browser.
  The agent opens and fronts its own tab beside the person's, `status` lists
  every tab, `start {tab}` moves to a named one, and `stop` only detaches — no
  tab or browser is closed. A second controller gets `browser_busy`.
- **Control lease gate:** with `CODEWHALE_CU_LEASE_FILE`, every input tool
  refuses `computer_busy_human_driving` while a person holds the lease;
  observation keeps working and hand-back restores input without a restart.
  An unreadable lease fails closed (`computer_lease_unreadable`).
- **Turn hold:** `codewhale-cu-turn-hold` keeps a Sprite Task registered for
  the turn (5 min capped expiry, refreshed every 60 s) and releases it when
  the turn ends.

### Safety floor

- `app_script` is app scripting, not a shell: `do shell script`,
  `doShellScript`, terminal `do script`, the Objective-C bridge, dynamic code,
  raw Apple event codes and System Events keystrokes refuse `script_refused`,
  and every app a script names — System Events and each `process "X"` it
  drives included — goes through the per-app consent ledger. Operators can set
  `CODEWHALE_CU_APP_SCRIPT=off|unrestricted`.
- Clicks and presses on controls labelled pay, buy, place order, send,
  transfer or delete refuse `confirmation_required` until the user confirms
  that exact call with `consent {action:"allow", confirm}`; no app grant
  covers it. The skill gains a section on untrusted screen text, links and
  irreversible actions, and routes signed-in web work to Chromewhale.
- A consent decision (allow, deny, revoke or confirm) must be its own call:
  it is refused as a `run_actions` step and stops a trajectory replay
  (`not_replayable`), so a batched or recorded decision never passes as one
  the user just made.
- Trajectories redact typed text, set values and clipboard writes, mark those
  steps not replayable, and are written 0600 in a 0700 directory.
- A helper newer than the plugin no longer reports itself as stale.
- `have()` resolves tools on PATH in-process instead of spawning
  `which`/`where`, which timed out on loaded Windows runners and turned the
  v0.11.2 and v0.11.3 tag runs red; a Windows test fixture retries a rename
  that a concurrent reader briefly blocks. The Sprite Unix-socket transport
  tests skip on Windows, which cannot bind the socket path.

## 0.11.3 — MCP protocol conformance

- The MCP server answers `resources/templates/list` with an empty template
  list instead of `-32601 method not found`. It publishes a fixed skill pack
  and never a parameterized URI space, so an empty list is the correct answer;
  a host that probes the method because the server advertises `resources` no
  longer records a discovery warning at the start of every session. The
  advertised capabilities are unchanged, and genuinely unknown methods are
  still refused.

## 0.11.2 — shared-desktop reliability

- macOS background mode refuses window-record focus leases before input,
  including pointer fallbacks, modified keys and web value replacement.
  Native typing cannot silently take focus for Unicode or hosted panels.
  Older helpers are refused for background typing until updated.
- Linux semantic value edits select the supported accessibility interface
  before writing, verify the value, and never replay a refused or uncertain edit.
- Disposable Linux desktops stop and reap their display processes before
  container exit, preventing stale display locks after an orderly restart.
- Routine consent tests use a recording backend and never launch, activate
  or quit a user's desktop application.
- Windows UIA targets bind to observed window/element identities; display and
  region capture preserve geometry. Bundled-Node installation, native input
  contracts, control pipes and real controlled-desktop acceptance run in CI.

- App bundles include the Docker build context and lockfile required by
  `computer spawn` on first use.
- Typing without a focus lease no longer reads uninitialized accounting
  data, fixing invalid JSON receipts and the macOS CI failure.
- A busy desktop now refuses `user_busy` when the quiet-input deadline
  expires, before taking focus or sending input. Foreground key presses
  revalidate their app after waiting. Input arriving mid-action remains
  a documented limitation.

Distribution: notarized universal macOS app; experimental unsigned Windows x64
preview with bundled Node; Linux source and Docker desktop. Windows preview
is not a signed production installer. Physical keyboard coexistence, native
sharing-picker integration, fresh-machine permissions and Windows mixed-DPI
acceptance remain open. The Codewhale Engine has its own release lifecycle;
its pending-approval Stop fix is tracked separately in Core14c64b5bdc.

## 0.11.1 — background is the default on every platform

- `activate:true` now requires the separate foreground consent on **every**
  local platform, not just macOS — the shared-surface escalation always asks.
- Windows `open_application` honors `activate:false` by launching the app
  minimized instead of stealing the user's foreground.
- Linux `open_application` honors `activate:false` by restoring the
  previously focused window after launch (X11/xdotool, best-effort). Raw
  input on Windows and Linux remains shared-surface by nature — background
  there means the launch doesn't steal focus.

## 0.11.0 — consent and turn-taking: working *with* the person on their Mac

The other half of "don't take over my computer": when the model works on the
user's own machine, the app — not the tool — becomes the unit of trust, and
shared-surface moments learn to take turns with the person at the keyboard.
Both products that shipped local computer use this year converged on these
same primitives; this release lands them.

- **Per-app consent ledger** (`consent {action:"status"|"allow"|"deny"|"revoke"}`).
  The first call that targets an application on `local` — `open_application`,
  an `app_ref`, an element or `state_id`, or an action on the bound app —
  refuses `consent_required` until the user decides. Decisions cover the
  session; `remember:true` persists them to `consent.json` for the computer.
  A deny is a wall: identity resolution folds name, bundle id and pid
  together, so a denied app fails `app_denied` under every spelling and
  cannot be opened, driven, or killed through this surface.
- **Foreground consent is a second axis.** `open_application
  {activate:true}` on macOS — the shared-desktop escalation — additionally
  requires `consent {action:"allow", scope:"foreground"}`;
  `foreground_consent_required` / `foreground_denied` are the typed
  refusals. Background control (`activate:false`) never needs it.
- **The helper yields to the person.** Before taking a shared surface — a
  front lease for window-record input, a real-pointer gesture, foreground
  keys, an activation — it waits for a gap in the user's hardware input
  (the same HID clock the interference accounting already reads; the agent's
  own posted events never tick it). Bounded: `CODEWHALE_CU_YIELD_GAP_MS`
  450 / `CODEWHALE_CU_YIELD_WAIT_MS` 2500 by default, 0 disables. Every
  receipt that waited reports `yield_ms`; mid-action user input is still
  reported, not prevented.
- **Bound-app identity tracking.** `open_application` records the resolved
  app; implicit actions consent-check against it, and rebinding a different
  app invalidates stale observations so old element indices can't silently
  target the previous app. Route teardown drops the computer's session
  consent with it.
- **Scope honesty**: spawned computers are exempt (task-owned, nothing of
  the user's); remote computers are covered by the transport's trust;
  `app_script` keeps macOS's own Automation consent; the ledger is a
  model-level gate, not a sandbox — see `docs/LIMITATIONS.md`.

Verification: `npm test` adds `tests/consent.test.mjs` (14 tests: ledger
units, `consent_required`/`app_denied`/`foreground_*` refusals live over
stdio, deny-bypass across all spellings including `kill_app`, session vs
persisted layers, remote/owned exemption) and `tool-merge` coverage for
the new merged tool. Live-verified: Calculator refused → allowed →
foreground-consented → activated; consent decisions alias across name,
bundle id and pid.

## 0.10.0 — spawned computers: the agent gets its own desktop

The missing primitive behind "don't take over my computer": a computer is
an execution environment, not necessarily the user's desktop. This release
adds the disposable kind.

- **`computer {action:"spawn", id, transport:"docker"}`** — provisions a
  task-owned Linux desktop container (the plugin's `docker/Dockerfile`
  image: Xvfb, openbox, AT-SPI, Chromium, the bundled agent), registers it
  `owned:true`, and makes it active. Every existing tool works on it
  unchanged — screenshots, the accessibility tree, `open_application`,
  clicks, `browser` — through the same allow-listed agent protocol as
  ssh: the channel is `docker exec` into `agent.mjs`, never a shell.
- **Transactional lifecycle.** Spawn auto-builds the image on first use,
  waits for a live window manager before reporting ready, and removes the
  container on any failure. `computer remove` destroys the container;
  MCP session end (stdin close, SIGTERM/SIGINT/SIGHUP) reaps every
  container this session spawned — labelled
  `codewhale.cu.spawned/session/computer` so teardown is auditable and
  never touches another session's or user's containers.
- **`local` becomes the exceptional route** — for tasks that need the
  user's own session, not the default. The skill now names the two
  computer kinds (spawned = ours, registered = someone's) and prefers a
  spawned desktop for general work.
- **Failures are typed**: `docker_unavailable`, `spawn_image_missing`,
  `spawn_failed`, `invalid_container`, `cleanup_failed`.
- **Scope honesty**: spawned desktops are Linux/X11 only. macOS and
  Windows still have no isolated in-session desktop (one WindowServer /
  one interactive session per login) — the architecture leaves room for
  a VM transport next.

Verification: `npm test` (new `tests/spawn.test.mjs` — real-container
integration gated on a live docker daemon, unit tests otherwise);
live on docker 28.4 / Colima: spawn in ~1s → `open_application`
chromium → `list_windows` shows the window, AT-SPI `get_app_state`
returns real elements, `type` lands, `computer remove` destroys the
container, server exit reaps session-owned containers.

## 0.9.0 — use the whole computer: `app_script` and interface choice

Clicking was the plugin's only way into an app. This release adds the
programmatic one and teaches the skill to choose between them — computer
use means using the whole computer, not only its screen.

- **`app_script` (advertised 37)** — AppleScript or JXA through osascript
  into apps that ship a scripting dictionary (Finder, Mail, Safari,
  Calendar, Notes, Reminders, System Events…). Deterministic, returns
  stdout as `result`, needs no Accessibility grant and never touches the
  pointer; `language:"javascript"` selects JXA, `timeout` caps at 120s.
  Refusals are typed: `script_error` (stderr in the message),
  `script_timeout`, `script_cancelled` (-128), and `automation_denied`
  (-1743 — the fix is Automation consent in Settings, not a retry).
  macOS only; other backends fail `unsupported_on_backend`.
- **Local computer only, by construction.** `app_script` is refused for
  ssh/hdc computers twice — the server fails `unsupported_on_transport`
  before dispatch, and the remote handler refuses it for any computerId
  that is not `local` — so a remote channel stays a computer-use
  surface and can never be steered into a shell. Routed through the
  helper when the app owns the session, so the action appears in
  `list_sessions`, honors Pause/Stop, and Automation consent lands on the
  bundle the user already manages.
- **The skill now leads with interface choice.** Per step: the host's own
  tools → `app_script` → `browser` (CDP) → accessibility actions →
  pixels. The observe–act–verify loop stays, reframed as the GUI loop —
  the route for apps with no better interface, not the whole product.
  A step that can be clicked still costs more than the same step
  scripted, and `action_sent` proves less than a returned value.

Verification: `npm test` 345 tests — 330 pass / 0 fail / 15
platform-skipped; `node scripts/check-receipts.mjs docs parity/results`
clean; `npm run smoke` 23/23 on macOS arm64 (the script's tools/list
checks were stale since the 0.7.0 merge — fixed to the advertised
surface in this release).
Live smoke in direct mode (`CODEWHALE_CU_APP=off`, macOS arm64):
AppleScript `return "whole computer"` → `result`, JXA
`"ok".toUpperCase()` → `OK`, syntax error → `script_error` with stderr,
`tell application "Finder" to count windows` → `0` with no consent
dialog where Automation was already granted.

## 0.8.0 — window frames, installed apps, trajectories, capability grants

The last four from the dogfood gap list, in one batch (no per-feature version
churn):

- **`set_window_frame`** — move or resize one window by exact geometry
  (`{x,y,w,h}` in the `list_windows` space) and read the result back from the
  app itself: `verified` is the app's own geometry after a settle loop, with
  `ax_errors` and a plain note when an app constrains (minimum sizes are
  common) or refuses (fixed-size windows) part of the frame. Both axes
  refusing is `frame_refused`.
- **`list_apps {installed:true}`** — the installed catalog of openable apps
  (`/Applications`, `/System/Applications`, `~/Applications`, one
  subdirectory deep; bundle identity read from the bundle, never the folder
  name) with running flags. On the dogfood machine: 143 apps, the user's
  Chrome correctly flagged with its pid. The running-process list is not
  consulted for this view.
- **Trajectories — record, status, replay** (`trajectory`, advertised 36).
  A local JSONL of every tool call the session makes — refusals included —
  in the recordings dir, off until started. `replay` re-enters the normal
  pipeline (grants, permissions and the kill switch all still apply), stops
  at the first refusal, never re-records itself, refuses ids that escape the
  trajectories directory, and caps a replay at 200 turns; `dry_run` lists the
  plan first. Arguments are stored verbatim so replay is faithful — that is
  the documented trade.
- **Capability grants** — `CODEWHALE_CU_GRANT` (`read-only`, or a comma list
  of tool names; merged names expand to their whole action set), fixed at
  launch, nothing can widen it. Enforced twice: the server filters
  `tools/list` and refuses calls as `not_granted` before validation, and the
  app daemon stores the granted wire set on the session lease and refuses
  ungranted tools at the boundary that actually sends input. Cleanup
  (`close_session` / `release_session_input`) and `stop_computer_control` are
  never blocked; `request_access` reports the active grant.

Verification: `npm test` 332 tests — 318 pass / 0 fail / 15 platform-skipped
(9 new across darwin, trajectory, grants, session lifecycle). Live smoke, app
mode against the installed bundle: 143-app installed catalog with running
flags (the user's Chrome flagged, its pid intact); TextEdit and Calculator
frame changes with the app's own readback (Calculator's fixed-size refusal
surfaced as ax_errors while the position moved); trajectory recorded three
turns including a refusal, dry-run listed the plan, replay stopped at the
refusal; a read-only grant narrowed the surface to 19 tools, refused
`click` as not_granted, rode the daemon lease, and reported itself via
request_access; browser and session registry spot checks stayed green —
25/25 (receipts in /tmp/cu-probe-082).

Follow-up on the same release, from the first hosted CI run of the sync:
`request_access` now reports the active grant on its *refusal* receipt too.
The Linux CI environment has no `DISPLAY`, so the probe itself refuses with
`no_session` before the grant was attached — a narrowed session on a headless
host could not see its own bounds. The grant is a launch-time server fact; it
now rides both the success and the refusal receipt, and the Linux suite (which
runs the platform tests macOS skips) is green: 333 tests — 306 pass / 0 fail /
27 skipped in a `node:22` Linux container; macOS 318 pass / 0 fail / 15
skipped. This is a fix, not a feature: the release stays 0.8.0.

Second follow-up on the same release, from the muse-driven acceptance pass:
macOS `open_application` reported `launched: true` even when it merely
resolved an already-running process — the literal was hardcoded while the
launch branch above it is conditional. It now reports whether this call
actually ran the opener (linux/win32/harmonyos always spawn, so theirs was
already accurate). macOS suite: 334 tests — 319 pass / 0 fail / 15 skipped.
Still a fix: the release stays 0.8.0.

Third follow-up: front-lease interference accounting (SHA-6643 slice 1).
Every taken window-record lease now reports its borrow window (`lease_ms`)
and the hardware-input clock around it (`idle_before_s`, `idle_after_s`),
plus the verdict `user_input_during_lease` — true only when the person's
own input arrived mid-lease (synthesized events provably do not tick the
clock, verified live 2026-09-17). The verdict is computed in one JS helper
so it stays unit-tested; receipts from older helpers stay quiet instead of
lying. macOS suite: 336 tests — 321 pass / 0 fail / 15 skipped. The release
stays 0.8.0.

## 0.7.2 — browser control over CDP

The capability axis we did not have: a Chromium-family browser driven over the
DevTools protocol, in a **self-owned profile** (`state/browser/profile`) with
one tab per session. The user's own browser — profile, tabs, logins — is never
attached to and never touched; the last session out closes the shared browser.
No screen coordinates and no accessibility are involved: elements are CSS
selectors through the DOM domain, and coordinate clicks are page-viewport
pixels — a space named differently from screen points so the two can never be
confused.

One advertised tool (`browser`, 33 -> 34) with actions `start | status |
navigate | click | type | screenshot | stop`; the seven wire names stay
callable and hidden. Page screenshots come back as inline images through the
same single-message budget guard as screen captures. Wired into all three
desktop backends (CDP is OS-independent) and the ssh transport. Node needs a
global WebSocket (22+); older runtimes refuse with `unsupported_runtime`
instead of half-working.

Verification: `npm test` 321 tests — 306 pass / 0 fail / 15 platform-skipped
(14 new: scripted-CDP unit coverage for every action, launch-tab adoption,
busy-instance tab creation, live-endpoint reuse, stale-port replacement,
last-one-out close, url refusals). Live smoke against the installed bundle:
real Chrome launched in its own profile, fixture-page click and type verified
by the page's own title, page screenshot inlined as an image, `stop` closed
the tab and the browser while the user's own Chrome was untouched — 20/20
(receipts in /tmp/cu-smoke-072).

## 0.7.1 — live preview, session visibility, kill_app; dogfood fixes

Straight out of the 2026-09-17 live dogfooding of 0.7.0 on a real Mac (a
scripted 9-check sweep with raw JSON-RPC receipts, run while another model
drove the same daemon):

- **The preview panel is live while a session is bound.** After the first
  successful capture a timer keeps refreshing it (default 1s;
  `CODEWHALE_CU_PREVIEW_REFRESH_MS=0` disables), so the person watches the app
  instead of a frozen still. A hide now quiesces an in-flight capture (its late
  notify could re-show a just-dismissed panel), and the session that showed
  the panel hides it on close — a dead session no longer leaves an orphaned
  panel with no owner to refresh or hide it.
- **`list_sessions`.** Multi-agent coexistence made visible: live sessions as
  content-free summaries (bound target, delivery mode, current action, idle
  age, whether any session holds a pointer) plus the user's control mode.
  Lease-gated; available even while the user has paused or stopped another
  session, because seeing who is driving is how a model explains machine
  state. In direct mode it reports the one in-process session.
- **`kill_app`.** Quit or force-quit by exact name, bundle id or pid. Refuses
  an ambiguous name match (`ambiguous_application` — pass pid), never
  terminates the Computer Use helper or its host (`protected_application`),
  and reports verified termination in the receipt.
- **`open_application` now returns `app_not_found`** for names and bundle ids
  that resolve nowhere and for dead pids. The dogfood sweep showed all three
  answering with a generic `tool_error` (`open failed: Unable to find
  application named ...`), so agents could not branch on a documented code.

Advertised surface: 33 tools (31 + the two above). Docs reconciled: the quick
reference and refusal codes (including the real `window_ambiguous` trigger —
duplicate window frames for the resolved window, not merely "several
windows"), and the README preview paragraph.

Verification: `npm test` 307 tests — 292 pass / 0 fail / 15 platform-skipped
(6 new: live-preview lifecycle, `app_not_found` codes, direct-mode
`list_sessions`, `kill_app` pass-through, daemon session registry). Live smoke
on this machine (0.7.1 installed, receipts in /tmp/cu-smoke-071): 33 tools
advertised; two live MCP clients visible in `list_sessions`; Calculator
launched in the background and killed with `kill_app` (the protected guard
refuses the helper itself); the preview file advanced 2.2s of mtime over a
2.6s window, froze on mute, resumed on re-enable, and stopped on session
disconnect — 17/17.

## 0.7.0 — merged advertised surface; wire names stay aliases

`tools/list` advertises **31 tools instead of 45**. Every session pays for the
schemas it loads, and six families said the same thing with different verbs:

- **`click`** ← `left_click`, `double_click`, `triple_click`, `right_click`,
  `middle_click` (`button`, `clicks`)
- **`pointer`** ← `mouse_move`, `left_mouse_down`, `left_mouse_up`
  (`action: move|down|up`)
- **`clipboard`** ← `read_clipboard`, `write_clipboard` (`action: read|write`)
- **`recording`** ← `recording_start/stop/status/list` (`action`)
- **`computer`** ← `computer_list/switch/register/remove` (`action`, `id`)
- **`key {duration}`** ← `hold_key`

All 19 wire names remain callable as aliases: resolution runs before every gate
(required args, kill switch, routing), so a merged call and its alias enforce
identical policy, and `run_actions` steps accept either. Validation the wire
schemas cannot express (which action, what each action requires) fails as
`bad_args` naming the tool the caller asked for.

Verification: `npm test` 301 tests — 286 pass / 0 fail / 15 platform-skipped
(8 new in `tests/tool-merge.test.mjs`), including that a merged call and its
wire alias produce identical refusals and that aliases never appear in
`tools/list`.

## 0.6.2 — context diet, focus accounting, and a menu route

- **The skill travels with the server.** The existing operating guide gains
  `references/quick-reference.md` (every tool on one page, plus recipes) and
  `references/refusal-codes.md` (fail-closed codes and the move that fixes
  each), and the whole pack is now served as MCP resources: `resources/list`,
  `resources/read`, and `skills/list` / `skills/get` with a sha256 manifest
  (`skill://codewhale-cu/SKILL.md`). Guidance is read once per session
  instead of being re-stated in receipts.
- **Tools advertise MCP annotations** (`readOnlyHint`, `destructiveHint`,
  `idempotentHint`, `openWorldHint`) so hosts can build approval and sandbox
  policy without guessing from prose.
- **`list_apps` defaults to regular apps.** The 22 KB process soup (XPC
  helpers, menu-bar extras, CLI children) is now opt-in with `all:true`; the
  default list is the apps a person would name. A helper that predates the
  new `activation_policy` field still returns the full list rather than
  hiding everything.
- **`invoke_menu` activates menu items by title path through accessibility
  alone** — no key events, no focus lease. App-level commands (New, Save,
  Quit) are exact; window-targeted items (Close) can validate against a key
  window a background app does not have and legitimately no-op, so the
  reference points those at the window's close-button element. Disabled items
  are refused (`menu_item_disabled`) instead of pressed; exact titles only,
  and each level is polled because menus expose items only while open.
- **Focus accounting is honest.** A window-record lease is skipped entirely
  when the target app is already frontmost (the swap would be a no-op);
  leases that *are* taken report `front_restored`, and a failed restore says
  so in the receipt — the person's menu bar must never silently stay where
  they did not put it. Restore re-asserts for up to one second.
- **The chord hedge note is gone.** A process-delivered chord now says what
  happened (`process delivery (no focus lease was taken)`) instead of
  speculating about failure.
- **Stale helpers are named.** When the running helper reports a different
  version than the plugin, `request_access` marks `app.stale` and says which
  restart fixes it — instead of letting an agent debug a build that is not
  running.
- **Native refusals map to stable codes** (`window_ambiguous`,
  `window_not_capturable`, `window_target_not_found`, `app_not_found`) for
  programmatic branching; the `get_app_state` note is shorter.

Verification: `npm test` 293 tests — 278 pass / 0 fail / 15 platform-skipped
(10 new in `tests/mcp-skills.test.mjs`); native helper compiles clean under
`-DCU_TEST=1`.

## 0.6.1 — concurrent-use hardening and honest chord delivery

Dogfooding while a person used the same Mac surfaced four defects; all are
fixed and re-verified live on macOS 26.1 (TextEdit, background mode):

- **Missing arguments no longer crash or reach the helper.** The server now
  enforces each tool schema's `required` fields before dispatch, so a bare
  `left_mouse_down`/`select_text`/`key`/`hold_key`/… call returns a
  structured `bad_args` receipt instead of a `TypeError` ("Cannot read
  properties of undefined") or an opaque native error (`-25205`). Schemas
  themselves were corrected too: `left_mouse_down` and `select_text` now
  declare `required:["target"]`, and `set_value`/`select_text`/
  `perform_action` accept element targets only — a coordinate there never
  worked and now fails `bad_target` at the boundary. Backend handlers got
  matching null-guards for direct/agent call paths.
- **`key` modifier chords actually fire in background mode.** `cmd+w`,
  `cmd+s` and friends are menu key equivalents that only validate against a
  key window; the 0.6.0 process-bound route discarded them while reporting
  `action_sent`. Flagged chords now use the window-record channel when the
  helper supports it (`keyboard_delivery:"window-record"`,
  `front_lease:true` — a momentary no-raise lease, cursor untouched). Live
  check: `cmd+w` closed the target TextEdit document while the user kept
  working. With no focusable window the chord falls back to process
  delivery *and says so* in a receipt note, so a silent no-op is no longer
  reported as success.
- **Stale targets report what actually happened.** A bare element index
  binds the computer's latest observation; the failure message previously
  printed `element 16 of undefined` because it echoed the absent
  `state_id`. Stale/stale-adjacent errors now name the resolved state id
  and app (`element 16 of state s-4 (TextEdit) no longer resolves
  (window_not_found)`) and note that the user or app may have changed it.
- **`open_application` retires cross-app element indices.** Rebinding to a
  different app deletes the computer's latest-observation pointer so a bare
  `index` can't silently address the previous app's tree under a concurrent
  user; the receipt carries a note. Explicit `state_id` pins still resolve
  through their own observation.

Also fixed: `set_value`'s web replacement path sent cmd+a twice — `bg_key`
posts a complete press per call, so the separate down/up calls were
redundant (harmless for select-all, but two front leases).

And the preview panel:

- **Borderless.** The watch panel drops its titlebar and edge chrome — it
  floats as the captured window with rounded corners, still draggable by
  its background, still non-activating. The "Codewhale · app · mode"
  caption is drawn inside the view instead of the titlebar. Close it with
  `preview(enabled:false)` or the control panel.
- **The user's real cursor is drawn too.** Each refresh now passes the
  hardware pointer position through `preview_notify`; the panel draws a
  white "you" arrow next to the cyan "Codewhale" agent arrow, both in the
  same window-relative space, so a person working alongside the agent can
  see where their cursor actually is relative to the controlled window.

Verification: `npm test` 268 pass / 0 fail / 15 platform-skipped (8 new
regression tests); `node scripts/check-receipts.mjs docs parity/results`
clean; live MCP dogfood against the installed 0.6.0 helper (direct mode,
`CODEWHALE_CU_APP=off`) exercised malformed args, background chords, stale
elements and app-switch eviction. No native-helper changes — the running
0.6.0 helper already speaks `bg_key`/`window_record`.

## 0.6.0 — window-routed background pointer and web-area traversal

- **Background mouse input now reaches AppKit views without touching the
  user's cursor.** Process-directed mouse events (`CGEventPostToPid`) never
  reach AppKit, and posting to the HID tap moves the real cursor. The
  production route addresses each event to the target window id (event fields
  `0x33`/`0x5b`/`0x5c`) with a window-space location
  (`CGEventSetWindowLocation`) and posts it as its raw event record through
  `SLPSPostEventRecordTo`. Measured on macOS 26.1: view-level delivery
  requires the window to be *key* — the window-focus record alone makes it
  only *main* (events arrive and are swallowed) — so the helper takes a
  momentary front-process lease with no-windows options and restores it in
  `@finally`, re-asserting the previous app through the Accessibility grant
  when the restore lags. Every receipt reports `front_lease` truthfully.
  - Coordinate `left_click`/`double_click`/`triple_click`/
    `right_click`/`middle_click` on a point with no pressable AX element and
    `left_click_drag` now deliver in background mode instead of refusing
    with `shared_pointer_required`. Delivery is by window id to a window
    owned by the bound app, so events cannot land on a covering window.
  - **Menus survive the flow.** A menu opened by a background click closes
    the moment the lease ends, so menu-opening clicks hold the lease across
    calls (state file + 15 s watchdog + restore at the next raw-input call,
    and only while the target is still frontmost). Web popup buttons report
    unpressable so they get a real click — `AXPress` does not open the
    native menu — and the helper polls for the menu through Chromium's
    post-activation AX rebuild. Observes poll for menu items while a menu
    lease is held.
  - **Wheel scrolling uses pixel units.** Chromium ignores line-unit wheel
    events entirely (measured); one notch now maps to 40 px.
  - **Astral-plane typing works in occluded windows.** The WindowServer
    drops key translation for covered windows, losing surrogate-pair
    graphemes (measured: "héllo wörld 日本 🐳" → "héllo wörld 日本 "). Any
    multi-unit grapheme now routes the whole keystream through the record
    channel under one lease; receipts say `keyboard_delivery:"window-record"`.
  - **Activation repaired.** `open_application(activate:true)` uses the
    WindowServer front-process channel (options 0x200) with the AXFrontmost
    fallback, and the confirmation wait pumps the run loop — a one-shot
    helper otherwise reads a stale NSWorkspace answer for seconds.
  - **`set_value` covers web text fields.** Direct `AXValue` writes are
    still refused (Chromium ignores or coerces them), but the backend now
    answers with the replacement path instead of an instruction: focus,
    select-all through the window-record channel (menu key equivalents need
    a key window — new `bg_key` primitive), type, read-back verify.
    Receipts say `strategy:"focus-type-replace"` with `verified` from the
    control's own value — the last capability kimi-cu held over us.
  - **Observation rides out Chromium's a11y rebuilds.** Windows that vend
    zero content are rebuilt-tree states, not empty pages: unfiltered
    observes poll up to 2.4 s (longer while a menu lease is held) before
    returning. Filtered observes are exempt — an empty match is a legitimate
    answer.
  - Live receipts (macOS 26.1): full parity suite 28/28 tasks × 5 reps —
    background drag to a drop zone, `<select>` popup open + pick, native
    file-picker upload, emoji into a fully occluded window — with the real
    cursor position unchanged across every gesture and the operator's
    foreground restored.

The plugin could not see inside browser pages: `get_app_state` on Chrome
returned the toolbar and tab strip but never descended into `AXWebArea`, so
every control on the page was invisible to observe, target and verify. This
version fixes the blindness and the interaction-model friction around it,
matching the behavior kimi-cu demonstrated while keeping Codewhale's
receipts, batching, clipboard, preview and remote-computer surfaces.

- **macOS observation now unlocks web content.** The backend sets
  `AXEnhancedUserInterface` + `AXManualAccessibility` on target app
  elements before walking, so Chrome/Electron `AXWebArea` subtrees vend
  their DOM. Traversal budgets grow to depth 16 / 900 elements for
  summaries and depth 24 / 1600 for `detail:"full"` and `query`/`role`
  filtered observes — a filtered find can now reach deeply nested web
  controls. An `AXWebArea` that arrives with no descendants (page still
  populating) triggers one 200 ms re-observation before returning.
- **`state_id` is optional on element targets.** `{type:"element", index}`
  binds the computer's latest observation — observe, then act on the flat
  index, kimi-style. Passing `state_id` pins a specific earlier snapshot
  (e.g. one returned by `wait_for`). Live-tree revalidation,
  `element_stale`, `state_wrong_computer` and `target_reacquired` receipts
  are unchanged.
- **Degenerate-frame refusal.** Acting on a zero-size element — collapsed
  placeholder rows vended by virtualized lists (`13x0`, `734x1`) — fails
  `degenerate_frame` telling the caller to scroll the row into view and
  re-observe, instead of pressing a phantom rect.
- **`set_value` handles numeric controls honestly.** `AXIncrementor`,
  `AXSlider`, `AXStepper`, `AXValueIndicator` and `AXProgressIndicator`
  receive an `NSNumber` parsed with a POSIX `NSNumberFormatter`; a
  non-numeric string fails before dispatch with a focus-then-type
  instruction (previously a string write could clear the control). The
  value is read back and reported as `verified`. Elements under
  `AXWebArea` refuse `set_value` before dispatch entirely — Chromium
  accepts `AXValue` sets and then ignores them, or a numeric control
  coerces the write to empty — with an instruction to `focus` the
  element and `type` instead.
- **Web-area typing uses real key events.** `type` skips the
  `AXSelectedText` semantic path for elements under `AXWebArea`
  (Chromium accepts the write and drops it) and sends process-bound
  unicode events after accessibility focus — still no pointer movement,
  still verified against the control's own value.
- **The preview panel is on by default** while an app is bound: a
  nonactivating mini view of the captured app window with the agent
  cursor drawn at each action's target — element-targeted actions update
  it too, not just pointer gestures. The real pointer never moves;
  `preview(enabled:false)` mutes it for the session.
- **Source installs reuse the signed helper.** When the plugin runs from
  a plain checkout (Kimi Code and other hosts' plugin dirs), the backend
  now prefers `~/Applications/Codewhale Computer Use.app`'s signed helper
  over compiling an unsigned one — so accessibility and screen-recording
  grants carry over instead of re-prompting or silently failing.

Live spot check on the maintainer Mac (macOS 26.1, arm64): real Chrome on
a long ChatGPT page yields ~750 elements to depth 24 including the composer
`AXTextArea`; the same call before the change returned ~85 browser-chrome
elements. An OCI-style create-instance form driven end-to-end through the
installed app — background, flat indices, no pointer movement — typed the
name field (`verified:true`), pressed the radio, refused the web
incrementor, filled the textarea and produced `created:<name>`. The real
OCI wizard (`cloud.oracle.com/compute/instances/create`) still wants its
own receipt before the `docs/LIMITATIONS.md` rows change.

Source suite: 260 passed, 0 failed, 15 platform skips (`npm test`);
Objective-C helper compiles clean in normal and `CU_TEST` builds.

## 0.5.0 — stateful waits and persistent SSH sessions

The workflows that burned observe→wait→observe round-trips on dynamic UI now
have a first-class wait, and SSH remotes are no longer one-shot-per-call.

- `wait_for` polls the accessibility tree until a `query`/`role` match
  appears (`state:"present"`, the default) or disappears
  (`state:"absent"` — dialogs dismissed, spinners finished). Intermediate
  polls are ephemeral so they cannot evict the states you already hold or be
  targeted by accident; the satisfying observation is rebound and returned as
  a fresh `state_id` with its matched elements, ready to act on. Timeouts
  return an honest `timed_out:true` receipt rather than throwing, and
  cancellation / stop / computer-switch abort immediately.
- `type` and `key` accept an element `target` from `get_app_state`: the
  element is revalidated and accessibility-focused first, then the text or
  key is sent — the documented focus-then-act idiom in one call. If the
  element went stale, the call fails closed at `stage:"focus"` and no
  keystrokes are sent.
- `recording_start` accepts `app_ref`/`window_id` on macOS to crop the
  recording to that window's rect at start (it does not follow later moves),
  picking the display the window lives on.
- `recording_list` on macOS now returns `.jpg`/`.jpeg` files — screenshots
  saved by the system default JPEG format were previously invisible.
- `agent.mjs --serve` runs the SSH remote agent as a persistent session over
  one connection, so `open_application` bindings and session-owned input
  survive between calls instead of dying with each request. The server uses
  it automatically, falls back to one-shot mode for an older pushed agent,
  and fails closed after a channel restart until the remote app is rebound
  and re-observed — requests that may have run remotely before a timeout or
  disconnect are marked `requestDispatched` rather than silently retried.

Source suite at commit `b25f11c8673667329af2d9172aa57b153b9cc49d`:
258 passed, 0 failed, 15 platform skips (`npm test`); live smoke on the
maintainer Mac 23/23.

0.5.0 is a Developer ID-signed, notarized universal macOS build from commit
b25f11c8673667329af2d9172aa57b153b9cc49d, with its packaging receipt in
[docs/releases/0.5.0.json](docs/releases/0.5.0.json). It was published on
2026-09-15 (PDT) as the [v0.5.0 GitHub release](https://github.com/Hmbown/codewhale-cu-plugin/releases/tag/v0.5.0);
the setup page at https://codewhale.net/computer-use offers the download and
**Check for updates…** in an installed 0.4.0 app offers it.

## 0.4.0 — AX primitives

The session that tried to send a WeChat message could not press Return, could
not read a truncated tree, and had no click path for a non-AXPressable
control. This version adds those primitives without weakening the
shared-pointer gate.

- `type` treats newlines and `press_enter` as Return/Enter instead of
  inserting a literal character (the WeChat composer U+FFFC failure).
- `key` remains the named key-press tool (`return`, `backspace`, chords).
- `get_app_state` filters (`query`, `role`), paginates (`limit`, `offset`),
  and truncates oversized dumps instead of eating the middle of the JSON.
  `detail:"compact"` is actually smaller. `find_elements` searches a cached
  `state_id`.
- `focus` and `get_value` act on observed elements; text-field values stay
  in the state dump.
- Accessibility clicks will focus a field that exposes AXFocused even when
  it is not AXPressable (Qt search boxes).
- `strategy:"app"` is the missing middle: a pointer event allowed only when
  the point is inside the bound app's window, then the cursor is restored.
  `strategy:"event"` still requires shared-desktop authorization.
- Coordinate targets accept `space:"screen"` so AX screen points do not need
  a hand conversion through the latest raster.
- `ocr_region` limits OCR to a screen rect. `run_actions` batches up to 8
  steps.
- Receipts no longer tell the model to use tools that are not in this
  catalog.

0.4.0 is a Developer ID-signed, notarized universal macOS build from commit 249ae77fad9162c2af11d5460d91b2b5b909c06c, with its packaging receipt in [docs/releases/0.4.0.json](docs/releases/0.4.0.json). Source suite at that commit: 245 passed, 0 failed, 15 platform skips. It was published on 2026-09-13 (PDT) as the [v0.4.0 GitHub release](https://github.com/Hmbown/codewhale-cu-plugin/releases/tag/v0.4.0); the setup page at https://codewhale.net/computer-use offers the download and **Check for updates…** in an installed 0.3.1 app offers it.

0.3.1 is the first public macOS build: a Developer ID-signed, notarized universal app built from commit 9f6c39f738c0d8e8dcc93af11af5e00d19081b60, with its packaging receipt in [docs/releases/0.3.1.json](docs/releases/0.3.1.json). It was published on 2026-09-13 as the [v0.3.1 GitHub release](https://github.com/Hmbown/codewhale-cu-plugin/releases/tag/v0.3.1); the setup page at https://codewhale.net/computer-use offers the download. Earlier versions were developed privately; their notes are kept below for context.

## 0.3.1 — macOS beta

- Retire the helper when its menu-bar owner disconnects, so reopening the app
  restores human controls with input still stopped.
- Preserve a replacement helper's socket and run receipt during old-session
  cleanup.
- Show the result of an update after relaunch, including failed installs.
- Report the manifest version to MCP hosts and explain how to repair a missing
  registered app without bypassing it.
- Limit the public plugin host eligibility to macOS. Windows and Linux remain
  experimental source-only backends pending targeting, human controls and
  native qualification.

Qualification record. The public build was produced on 2026-09-13 from commit
`9f6c39f738c0d8e8dcc93af11af5e00d19081b60` (clean `main`); all 33 packaged
runtime files are byte-identical to that commit. The archive
`Codewhale-Computer-Use-0.3.1-macos-universal.zip` (79,720,031 bytes, SHA-256
`76752d33fff60d62b5445452e5a7f21396eb5aace6dbf632fc2a172f75e4720a`) is signed
with "Developer ID Application: Hunter Bown (5RDNSHA5TY)" under the hardened
runtime, is universal (arm64 and x86_64), bundles Node 24.21.0 and requires
macOS 13.5+. Apple notarization submission
`769ff14d-ee5c-4db5-a3b9-f733c2743e6e` was Accepted; the ticket is stapled,
`codesign --verify --deep --strict` passes, and `spctl` accepts the app with
source "Notarized Developer ID". The source suite at that commit passes
(240 passed, 0 failed, 15 platform skips). The build scripts ran with Node
v25.8.0 on the maintainer Mac; hosted CI pins Node 22. Later on 2026-09-13 the
drag-to-Applications disk image
`Codewhale-Computer-Use-0.3.1-macos-universal.dmg` (88,246,026 bytes, SHA-256
`91491faa6d44b8e4b52113fea1831c07c402fdd8f673323c8125468d0d89be3a`) was built
from that same stapled app by `scripts/package-dmg.mjs`, signed, notarized
(submission `a24464ec-f3ed-4670-b873-fcacb8a1bef3` Accepted), stapled and
added to the v0.3.1 release as the human download; the archive is unchanged
and remains the updater's input. Earlier on the same
Mac, a signed 0.3.1 candidate passed the menu-bar owner crash and reopen check
with isolated state, and the updater's apply step replaced an installed
notarized 0.3.0 with that notarized 0.3.1 build, kept the previous bundle and
restarted with controls stopped.

Still open, recorded as open and not as done: a clean-machine install with
fresh Accessibility and Screen Recording grants; a model-driven task through
an installed Codewhale Engine; the non-admin Applications-directory update;
and the real post-publication **Check for updates…** path from an installed
older notarized build. See
[docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md).

## 0.3.0 — notarized locally, never published

- Whale-and-pointer identity with light, dark, small and monochrome assets.
- Marketplace artwork, publisher and host-platform labels.
- macOS menu-bar setup with live Accessibility and Screen Recording status.
- A disposable background edit-and-capture check with an observed result.
- Live app/mode status, Pause and Stop. Pausing cancels active and queued
  input; stopped sessions stay invalid after new sessions are allowed.
- Installed-helper routing takes precedence over embedded binaries and fails
  closed when the helper is unavailable.
- Self-contained macOS packaging with a pinned universal Node runtime,
  notarization gates and verified updates that preserve the prior install.

Native panel and updater: macOS 13.5+. Other host platforms retain their
existing MCP setup. The 0.3.0 universal archive was Developer ID signed and
accepted by Apple notarization (record in
[docs/releases/0.3.0.json](docs/releases/0.3.0.json)) and installed on one
Mac, but it was never published as a release. Source availability alone is not
a notarization verdict.

## 0.2.2

Background field focus, text selection, accessibility scrolling and context
menus on macOS. Default observations follow the selected app. Foreground
gestures stop when the user changes apps instead of reclaiming focus.

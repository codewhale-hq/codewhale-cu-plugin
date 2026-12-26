# Refusal codes and the move that fixes them

Named batch lookup returns `element_not_found` or `element_ambiguous` before
input when its search has zero or multiple matches. `observation_incomplete`
means a truncated walk cannot prove uniqueness or absence. Narrow the app/window
or explicitly observe/select a target. Observe and narrow query
and exact role; do not substitute guessed coordinates. `condition_not_met`
means a batch wait timed out and subsequent steps did not run. Inspect
`completed_steps`, `action_sent` and `outcome_unknown`; earlier effects remain.

Every refusal is structured: `ok:false` with an `error.code` you can branch on.
For stale targets, re-observe before retrying. For a denial, Pause or Stop,
stop; never change targets or routes to bypass it.

## Target and state

| code | meaning | move |
| --- | --- | --- |
| `element_stale` | the live tree no longer matches the observation (user or app changed it) | `get_app_state` again and re-target |
| `unknown_state` | no observation on this computer (or the app was rebound) | observe first; bare indices bind the latest observation of the bound app |
| `state_wrong_computer` | `state_id` came from a different computer | observe on the computer you are acting on |
| `unknown_element` | index outside the cached tree | observe again; use `query`/`role` filters |
| `handle_not_bound` | `run_script`: this `cu.app(...)` handle belongs to an app that is no longer the open one; nothing was sent | call `cu.app(...)` for that app again, then continue with the new handle |
| `app_not_bound` | `run_actions`: the batch names an app, but a `type`, `key` or `hold_key` step without a target would reach another one; nothing was sent for that step | `open_application` for the named app first, or pass an element as `target` |
| `raster_wrong_app` | macOS: the coordinates come from a picture of another app than the one that receives input; nothing was sent | `open_application` for the app in the picture, or capture the app you are working in |
| `computer_observation_required` | the session was idle for over an hour, or the connection to the computer was renewed, so its app is no longer bound; nothing was sent | `open_application` for that app, then observe and continue |
| `element_no_geometry` | element has no known screen position (e.g. inside a GTK 4 popup) | `perform_action` on it, or a coordinate target from a fresh raster |
| `degenerate_frame` | zero-size placeholder row (virtualized list) | scroll the real row into view, re-observe |
| `target_outside_raster` | coordinate outside the bound screenshot | take a fresh screenshot/zoom and use its pixels |
| `no_raster` | coordinate target with no raster bound | `screenshot` first |
| `window_blocked_by_modal_sheet` | an accessibility press would cross a sheet | deal with the sheet first |
| `window_ambiguous` | two windows share the resolved window's frame (stacked or identical geometry) | `list_windows`, pick one, pass `window_id` (or re-target the press) |
| `window_not_capturable` | the selected window cannot be captured (e.g. an Electron/SCK auxiliary overlay or non-capturable utility window) | call `list_windows`, pick the main standard window, and pass its `window_id` to `screenshot` |
| `window_target_not_found` | PID has no eligible window | `list_windows`; open or pick the right app |
| `text_focus_unconfirmed` | the requested text receiver did not acquire confirmed focus | observe its editable child or use the app's keyboard navigation; read `skill://codewhale-cu/references/operating-details.md` for field and selection details |
| `pointer_reading_toolkit` | the toolkit cannot reliably deliver background pointer input at the requested point | no pointer action was sent; use observed element refs, keyboard navigation or a separate computer |

## Route and policy

| code | meaning | move |
| --- | --- | --- |
| `background_focus_required` | strict approval mode, or a held chord / web value replacement, would need keyboard focus | use element targets; select the app with activate:true when the task needs focus |
| `app_upgrade_required` | the running helper predates the brief focus lease | update and restart the Codewhale Computer Use app, or use an accessibility action |
| `window_minimized` | the last raster shows a minimized window, which has no place on screen | act by element ref or key; ask the person to restore it for pixel input |
| `consent_unreadable` | the saved list of blocked apps could not be read, is damaged, or is being changed by another session, so the action was stopped | try again; if it keeps failing, tell the person: the message names the file to repair or the folder permissions to check. Never delete it for them |
| `start_menu_unreadable` | Windows: an app is blocked and the Start menu could not be read to check names; nothing was sent | try again; if it keeps failing, tell the person |
| `not_a_text_field` | Windows: a button or similar control has keyboard focus, and typing could press it; nothing was typed | click a text field or pass its element as `target`; where the app has none, send single keys with `key`; press the button with its own call |
| `point_covered` | another app's window is on top of this point (Windows: even with the app in front; Linux X11: element targets only); nothing was sent | use `perform_action` on the element, or ask the person to move that window |
| `point_off_window` | Windows: the point is outside the app's window; nothing was sent | take a fresh screenshot and use its pixels |
| `app_not_responding` | Windows: the app is frozen | other apps still work; observe it again later. If the receipt says input may have been sent, observe before retrying |
| `elevated_window` | Windows: the app runs as administrator, so Windows blocks input to it | ask the person to do that step; never work around it |
| `input_interrupted` | Windows: another window came to the front while typing or holding a key, so input stopped there | read the field to see how much arrived; do not send it all again |
| `foreground_refused` | Windows did not let the app come forward; nothing was sent | use element refs, or try again when the person is not typing |
| `option_not_found` | the list has no choice with that name; nothing changed | observe the list and use one of its names |
| `dialog_open` | a dialog blocks the app's menus | deal with the dialog first |
| `menu_item_ambiguous` | two items at that level have the same title | open the menu and choose by element ref |
| `window_off_space` | the last raster shows a window on another Space; coordinates on it are not supported | use an element action, or ask the person to bring the window to this desktop |
| `screen_locked` | the screen is locked or shows a secure prompt; apps cannot be read or controlled | stop and tell the person; nothing was sent, and only they can unlock |
| `app_not_identified` | strict mode or observation has no named, bound or frontmost app | pass `app_ref`, or `open_application` first |
| `bg_dispatch_unavailable` | the window-routed pointer cannot be resolved (strict mode or foreground denied) | update Computer Use, use element targets, or allow standard fallback |
| `real_pointer_refused` | legacy `pointer_sequence` route was called | use `click`, `pointer`, `drag`, or `scroll` |
| `background_scroll_unavailable` | no scrollbar at that point | target an observed scroll area |
| `menu_item_not_found` | no item with that title | pick one of the listed titles; capitals and a final `...` do not matter |
| `menu_item_disabled` | item present but the app refuses it right now (often a missing key window) | use the window's own control element instead |
| `app_not_found` | selector missed — `open_application` names/bundle ids that resolve nowhere and dead pids report it too | `list_apps` for running names/pids, or `installed:true` for a launchable app |
| `ambiguous_application` | an app name or bundle id matched several running apps (observation, input or `kill_app`) | pass `pid` to choose one |
| `protected_application` | the target is the Computer Use helper or its host | name the intended app instead; these cannot be terminated through the plugin |
| `browser_not_running` | browser action before `browser {action:"start"}` (or the browser went away) | start it; a closed CDP connection clears the session state |
| `browser_tab_closed` | the tab this session was using was closed, for example with its window | `browser {action:"start", url}` opens a new one; earlier page state is gone |
| `browser_not_installed` | no Chromium-family browser found | install one, or set `CODEWHALE_CU_BROWSER_APP` to the app path |
| `selector_not_found` | no element matches the CSS selector on the current page | re-check the selector against a fresh `browser {action:"screenshot"}` or `browser {action:"status"}` |
| `unsupported_runtime` | this Node has no global WebSocket (browser transport) | use Node 22+ for the daemon/server running the plugin |
| `not_granted` | the session's capability grant (`CODEWHALE_CU_GRANT`) does not include this tool | work inside the grant; the host narrowed it deliberately |
| `consent_required` | a target is not bound/resolved, an exact-script token is missing, or an older/direct route needs per-app consent | follow the receipt: bind/observe the intended app, use the supported exact-script approval, or record the person's legacy app decision; do not invent a broad allow |
| `app_denied` | the person excluded this app or a capture/browser route cannot enforce the exclusions | use an allowed scoped target; never rename the app or change routes to bypass it. Current-helper `revoke` narrows access and cannot clear native exclusions |
| `host_auth_failed` / `host_auth_required` | the connection did not prove its installation key for the live helper lease | restart the updated MCP connection; never borrow another session's proof or lease |
| `host_revoked` | the person revoked installation access | stop; only the person can reconsider in the native controls. A new task, model or key is not a workaround |
| `host_trust_unavailable` | the native trust store or a permission change could not be read/saved | report the helper's Keychain/persistence error; stay blocked until the person resolves it, without deleting trust data or using direct input |
| `host_trust_pending` | a native exclusion is being saved | wait for the current permission change to finish; do not act through another connection |
| `launch_refused` | `open_application` named an interpreter, shell, package runner or script host | launch the application itself by its own name; never start a command runner through the launcher |
| `invalid_platform` | a registry entry or an ssh host reported a platform other than darwin, linux, win32 or harmonyos | re-register the computer; do not retry the same entry |
| `cursor_move_failed` | Windows refused to move the pointer, so no button event was sent | retry once; if it persists the desktop may be locked or a secure prompt is showing, so ask the person |
| `consent_needs_user` | a decision requires actual human approval and its helper/host decision path is unavailable, outdated or unattested | report the required supported decision/update path; never synthesize approval or retry through a batch |
| `consent_declined` | the user declined the Codewhale Computer Use approval panel (or failed Touch ID / password authentication), the host's prompt, or the macOS dialog, or the prompt timed out | do not retry; continue without it or ask them |
| `consent_pending` | a native approval panel is waiting; other input and observation are blocked | wait for the person; never answer, move or close it. Stop can cancel it, and consent status remains metadata |
| `consent_rate_limited` | repeated prompts reached the helper's gap/rate bound; `retry_after_s` reports the wait | do not loop or retry a denial; continue without access or explain the required decision |
| `consent_identity_ambiguous` | the supplied app fields cannot identify one application safely | inspect `list_apps` or the installed catalog and use one exact identity; never guess or disguise an excluded app |
| `foreground_consent_required` | an older installed server requires a separate foreground decision | follow that installed server's permission flow; the current helper reuses installation trust while honoring foreground exclusions |
| `confirmation_required` | the click or press would activate a pay/buy/purchase/order/checkout control | stop and show the user exactly what will happen; only on their approval, `consent {action:"allow", confirm:"<token>"}` and repeat the call with `confirm.ref` as its target (without a ref, repeat the identical call) |
| `confirmation_unknown` | the confirmation token is unknown, used, or expired | repeat the original call for a fresh token and ask the user again |
| `script_refused` | strict `app_script` policy (`CODEWHALE_CU_APPROVAL=strict`, `CODEWHALE_CU_APP_SCRIPT=apps`, or `off`) refused the script, or the person has blocked an app and this script does not name every app it reaches | use the host's shell for shell work, or name each app literally; never rewrite the script to get around a policy or a block |
| `not_replayable` | a trajectory step contains saved capture pins, redacted text or a consent decision | replay stops there; observe and plan a new action, preserving the actual permission and confirmation gates; never strip or remap pins |
| `foreground_denied` | the user denied shared-desktop (foreground) control | work background-only; do not retry `activate:true` |
| `sharing_stopped` | the user stopped macOS window sharing (clicked Stop Sharing on the purple sharing pill or Control Center) | stop acting and report to the user; parked windows are returned automatically and no input was sent |
| `frame_refused` | the app refused both the position and the size write | the window is fullscreen, tiled or otherwise not movable by the app |
| `trajectory_not_found` | no trajectory file matches the id (or none exist) | `trajectory {action:"status"}` lists recent files |
| `replay_too_large` | the trajectory exceeds the 200-turn replay cap | split it, or replay a pruned copy |
| `input_owner_unknown` | Linux or Windows cannot tell which app would receive this input: no window manager publishes its stacking order, no managed window has keyboard focus, windows of two apps overlap where the compositor cannot order them, or the Wayland compositor is not sway or Hyprland | bring the target app's window to the front (observe it or click it), give pointer input explicit coordinates, then retry; on GNOME or KDE Wayland use an X11 session |
| `popup_open` | a menu or popup item is open in the app that would receive the keys | send `key escape` (allowed while a menu is open), observe the app, then retry |
| `popup_unknown` | Linux could not check the receiving app for an open menu (the AT-SPI probe did not answer), so keystrokes are refused | retry, or send `key escape` first |
| `focused_control_unknown` | the focused control could not be read (Linux: the AT-SPI probe did not answer; macOS and Windows: the accessibility read failed), so an untargeted Return, Enter or space is refused | retry, or target the control with an element target |
| `window_not_active` | the element is focused, but its window is not the active one, so keys would go to another window | bring the app forward (`open_application activate:true`, covered by that app's permission) or ask the user to focus it |
| `no_window` | the app has no visible window to capture (minimized or unmapped) | restore it, or ask the user; capture the display instead |
| `no_window_manager` | window geometry is not published, so app-window screenshots and recordings cannot be cropped | start a window manager, or capture the display |
| `focus_failed` | AT-SPI refused focus on the element (not focusable, or focus refused) | observe again and choose a focusable control |
| `select_text_failed` | AT-SPI refused the text range or the caret position | observe the element; the range must lie inside its text |
| `no_value` | the element exposes neither a text nor a numeric value | read a labelled control or a different element |
| `recording_failed` | ffmpeg could not start or finish the recording | check the display and the ffmpeg install; the receipt names the partial file |
| `app_upgrade_required` | the helper predates the feature or is not running | restart/update the Codewhale Computer Use app |
| `unsupported_on_backend` | tool not implemented on that platform backend | check the platform note in the main skill |
| `unsupported_on_transport` | `app_script` sent to an ssh/docker/hdc computer — scripting is local-only so a remote channel never becomes a shell | run it on `local`, or use the host's own remote access |
| `docker_unavailable` | `computer spawn` found no reachable docker daemon | start Docker (or Colima); spawn needs the daemon, not just the CLI |
| `spawn_image_missing` | the requested spawn image is not present locally | build/pull it, or omit `image` to use the plugin's own Linux desktop image (auto-built on first spawn) |
| `spawn_failed` | provisioning failed or the desktop did not become ready | read the message; the failed container is removed automatically — fix the cause and spawn again |
| `invalid_container` | a docker registry entry lacks a valid container name | register it through `computer spawn`, never by hand |
| `cleanup_failed` | `docker rm` failed while tearing down a spawned computer | the registry entry is still removed; check `docker ps` for the labeled container and remove it manually |
| `computer_owned_elsewhere` | `computer remove`, `register` or `spawn` named a desktop another session spawned | leave it; its session removes it at exit (the message names the container if that session is gone) |
| `script_error` | osascript exited non-zero; stderr is in the message | read the error, check the app's scripting dictionary (`sdef`), fix the script |
| `script_timeout` | the script — or a consent dialog — was still open at the deadline | narrow the script; a consent prompt is the person's choice, report it |
| `script_cancelled` | the script's own dialog was cancelled (-128) | the user declined in-app; stop or ask |
| `automation_denied` | -1743: the responsible app lacks Automation consent for the target | name System Settings → Privacy & Security → Automation; never retry it away |
| `permission` / `permissions_denied` | a grant is missing | name the permission and the Settings pane, then stop |
| `control_stopped` | the kill switch ended this session | report to the user; the session cannot resume |
| `input_busy` | another live session holds a pointer, or is sending input to the same app; nothing was sent | `list_sessions` to see who; work in another app or wait — the claim lapses once that session goes quiet |
| `cancelled` | the host cancelled the request | the input may or may not have landed — observe before retrying |
| `timeout` | the request exceeded its deadline | observe; only retry after confirming the first attempt did not land |

`background_focus_required` means this path would take keyboard focus in a mode
that does not allow it, and was refused before delivery. Use accessibility,
browser control or a separate computer, or select the app with `activate:true`
if the task needs focus. A typing pause does not override a denial.

## Reading a receipt

- `raster_id` identifies a screenshot, zoom or OCR image on this server and
  computer. Supply it with raster coordinates. `raster_stale` means another
  capture replaced it; `no_raster` means the context was retired or no image
  was observed. Both refuse before input: observe again instead of removing
  the pin. `bad_target` refuses malformed IDs or IDs on absolute screen points.
- `target_raster_id` on a successful coordinate receipt names the image used
  for conversion; `parent_raster_id` on a zoom names the image actually cropped.
  These are identity receipts, not proof of a current UI or completed task.

- `action_sent` / `verified` mean dispatch (and, where available, read-back) —
  not task success. Verify the effect with a fresh observation.
- `front_lease` is false for background deliveries: they go to the app's
  process. `menu_holds_key_focus:true` means a menu opened in a background app
  currently holds the person's key focus: pick or dismiss it immediately.
- `window_changes` lists what the action changed on screen: `new_windows`
  (with `menu:true` for menus), `foreground_changed`, `key_focus_kept`
  (the person's app still has the keyboard), and the guard's own work
  (`key_focus_released`, `self_activation_reverted`, `window_order_restored`).
  `observed:false` means the agent could not watch; assume nothing.
- `key_window_unconfirmed`: the target window could not be confirmed as its
  app's key window, so no key was sent (it could have reached another window
  of the same app). Close the other window, or use `activate:true`.
- `outcome_unknown: true` (with `request_dispatched: true`) on an error means
  the action was already handed to the helper, remote agent or browser when it
  timed out, was cancelled or lost its reply: observe the target before doing
  anything else, and never retry the action blindly.

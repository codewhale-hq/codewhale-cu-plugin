# Limitations

## Value readback and saved results

`set_value` verifies the accessible control value. It does not prove that a
document was saved or an application committed the edit. A real TextEdit task
exposed an `AXValue` write that read back correctly but reverted when saved.
Since 0.15.0, native multiline text areas use full-range `AXSelectedText`
replacement when both selection attributes are writable, updating the document
editor through its text-edit path. Other controls retain their existing value
write. Verify saved files or application outcomes independently, and observe
new windows or dialogs before continuing. A process may exit after its last
document closes; reopen it by application identity and observe its new PID.

On macOS in standard mode, Excel's in-cell editor and Finder's inline
rename field can receive keyboard input when the focused control and its
window agree. A detached editor without a matching live window is refused.
Excel can keep showing the old cell value during an edit. In that case
Computer Use checks the active formula bar in the same workbook and
whether its Enter button is enabled. Directly targeting the formula bar,
custom file browsers and other Office editors are outside this check.
In Finder, first confirm that the intended copy is selected.
Return from a file list can report `editor-opened`. Check the selected
range if the file extension matters.

For one entry, use `type` with `press_enter: true`. A successful
`text_verified` checks the editor contents. The `editor-closed` scope
checks that focus returned to the same document or file list. Neither
proves a formula calculated or a rename persisted. Use separate actions
for subsequent entries and check the final cells or filenames. If a check
fails, inspect the current state before continuing. Part of the text may
already have arrived.

Run the focused checks on a Mac with Xcode Command Line Tools installed.

```sh
node --import ./tests/isolate.mjs --test tests/darwin-editor.test.mjs tests/server-targets.test.mjs tests/simplified-defaults.test.mjs
```

## Approval modes (since 0.13.0)

On macOS the default is **standard** approval, in the spirit of cua-driver's
promptless default. Every app the person has not denied is available from the
first call, with no trust panel and no per-app question. The controls that
remain are macOS Accessibility, Screen Recording and Automation, Pause and
Stop, explicit app and foreground denies, exact-script `app_script` approval,
the irreversible-action confirmation, launch policy, and the refusal to quit an
app this session did not launch.

**The trade, stated plainly.** In standard mode the helper's socket (mode
0600, same user) accepts any local process of this user without a panel, so such
a process can use the helper's Accessibility and Screen Recording grants.
cua-driver's standard mode has the same property. Strict mode is the only mode
that stops it, because its Touch ID or password panel can be answered only by a
person at the Mac. Standard buys an agent that works out of the box; it is not
a sandbox, and the per-app ledger never was one. A person who wants the earlier
prompts writes `{"mode":"strict"}` to `approval.json` in the state directory
(`~/.codewhale-cu`), which both the helper and the MCP server read; an
unreadable `approval.json` also selects strict. `CODEWHALE_CU_APPROVAL=strict`
tightens the one process it reaches, and a helper started by `open` or from the
Dock does not inherit a shell's environment. **That file is not tamper-resistant:**
any program running as the same user can edit or delete it, so strict mode
restores the questions asked of honest clients and does not protect the Mac from
a hostile local program. A switch only the person can flip (a helper Settings
control stored in Keychain behind Touch ID) is not built. Windows and Linux
use the same setting.

On Windows, an app can be blocked by its Start menu name. That blocks the
program the entry starts, so other entries and windows of the same program are
blocked too: blocking "Developer Command Prompt" blocks every `cmd` window. A
web app that a browser installed is not told apart from the browser. The newest
answer counts: approving another entry of a blocked program in strict mode
allows that program again.

An app can also be blocked by a window title. That blocks the whole program that
shows the window, and lifting it takes revoking both names. While the desktop
helper runs, a lifted block stays in force until the helper restarts or a new
session starts. While a title is
blocked, any other program showing a window with exactly that title is refused too.
If the program behind a title cannot be checked, for example while Computer Use is
stopped, only the title is blocked, and the
reply says so.

On a Mac, a session sends its blocks to the Computer Use app again whenever that
app starts, before it asks for anything else. If the connection is already saved
as trusted, the app also saves the block for every session of that connection,
and "Remove app restrictions…" lifts it. A block made before the connection is
trusted holds only in its own session until it is sent again. If the connection
is not trusted, or the app cannot store the block, it lasts until the session
ends. A block that was never saved is sent again if the restrictions are removed
while its session is not connected. A saved block can also come back after its
removal if the session was not connected at the time and the app then starts
while the Keychain cannot be read. In both cases the restriction can be removed
again. The rest was checked with a real Mac app; those two cases were not.

Blocks saved while the app was not running or by an older version, and blocks of
connected agents that have no entry of their own in the list of trusted hosts, are
shown in the Mac app under "Trusted hosts & diagnostics…" as "Blocked apps".
"Remove app blocks…" lifts all of them after Touch ID or your Mac password. An
agent cannot lift them. The Windows and Linux apps have no such button: there a
saved block is lifted by answering the agent's request to revoke it, or by removing
its entry from `consent.json` in the Computer Use folder.

**Known gap on macOS:** a block made with `remember` while the Computer Use app
is not running is not passed on if that session ends before the app starts.
Later sessions of a connection that is already saved as trusted can then use the
blocked app. Block it again while Computer Use is running.

If Windows cannot list the Start menu, input is refused while an app is blocked,
because the blocked app could not be recognized under its other names.

## Native macOS installation trust, strict approval (since 0.13.0)

In strict mode the updated helper asks once when a host first requests local
app contents or an action. The person can trust the Codewhale installation until
revoked, using Touch ID or the Mac login password. Its agent can then choose
apps for the task without per-app, per-task or per-model approval. Hosts without
a persistent pairing key receive approval for the current connection only.
Deny, closing the panel or no answer refuses access.

The notarized 0.13.0 release shipped this trust flow and compact Codewhale
controller; v0.15.0 is the current stable release. Installed-helper evidence
and remaining human-interaction and platform gates are recorded in
[the release checklist](RELEASE_CHECKLIST.md). The resident native agent and
new capture routes shipped in 0.14.0; live acceptance remains scoped to the
recorded applications and workflows.

- **The identity is an installation key.** Codewhale supplies its stable
  ledger secret as the first message on the installed plugin's private stdin
  channel (`codewhale/host_keys`). The plugin derives an Ed25519 key using
  HKDF-SHA256 with a Computer Use domain. Each helper lease has a fresh
  challenge bound to its session, lease token and public key. The plugin signs
  it; no durable private key is sent to the helper. A signature proves key
  possession, never approval: only the native human decision can enroll it.
- **It does not authenticate vendor code.** Host labels and reported process
  ids do not select grants. Pairing proves the same installation key, not a
  Codewhale code signature or verified executable ancestry. Codewhale's
  existing secret store normally uses a user-only `0600` file; same-user code
  able to read it can impersonate the installation. This remains a control
  boundary for Computer Use, not an OS sandbox against arbitrary same-user
  code, unrelated tools or a compromised host. Resetting that secret changes
  the identity and requires new approval.
- **The helper owns remembered trust.** Its native process stores approved
  public keys, revocations and app exclusions in Keychain. The daemon accepts
  that state only over the inherited native control channel. Client-provided
  labels, ledger entries, `remember:true` and raw socket requests cannot enroll
  a key. The frontend defers local admission to this helper rather than
  creating its own broad allow. Deny/revoke narrows app access; it does not
  clear a native exclusion. Whole-host revocation is a native user control.
- **Both plugin and helper must be current.** A helper advertising
  `hostTrustProtocol:1` supplies this boundary. Update the ordinary plugin
  through Connectors and the separate native helper through its app updater.
  Updating one does not replace the other. Older clients can retain host
  cards and per-app gates; they cannot acquire a durable pairing from an app
  name. Use supported plugin/helper updates and restart their connections.
- **The person at this Mac answers.** The panel belongs to the helper's console
  session, even when a remote person drives the host. Without a configured
  password or Touch ID, Allow is unavailable. An open panel blocks other helper
  input and observation. Stop cancels it. Repeated prompts are bounded; a
  denial is never permission for the agent to ask again through another route.
- **Trust does not authorize every action.** `app_script` retains exact-script
  approval and a single-use helper token. App exclusions still apply.
  Consequential-action confirmation and registering or spawning a computer
  still need a host-attested decision or MCP elicitation. Unsupported decision
  paths fail closed. macOS Accessibility, Screen Recording and Automation
  permissions remain separate.
- **Context is requested, not continuously collected.** Trust starts no
  recording or preview. The compact Codewhale controller displays
  activity and Pause/Stop; it is app UI, not a claimed macOS system indicator.
  Preview captures begin only when requested with `preview(enabled:true)`.
  App exclusions block unscoped whole-screen capture and browser routes that
  cannot enforce the exclusions; scoped allowed-app capture remains available.
- **Other platforms have no equivalent native trust panel.** Windows, Linux,
  HarmonyOS and remote transport qualification remain as described below.
- **Linux helper approval is per app and per session.** The source candidate
  uses a GTK control window and polkit authentication over the helper's
  private control channel. The root-owned bundled policy must be installed,
  the session must be active and local, and a desktop authentication agent
  must be available. Missing or changed policy and pre-authorized checks are
  refused. After authentication, the controller must minimize before access is
  granted; if the desktop cannot confirm that, the request is refused. This is
  not macOS host pairing or remembered trust; it has been exercised in a
  disposable Linux environment, not yet qualified across real desktops. An
  operator may explicitly choose direct mode for development
  with `CODEWHALE_CU_APP=off`, but that mode has no helper controls or held
  gestures and must not be used to bypass a user's Pause or Stop.

The opt-in `CODEWHALE_CU_NATIVE_PROMPT=1` fallback uses `osascript` only for
macOS decisions without a helper or host decision path. It is off by default.
Unlike the helper's authenticated Allow, an `osascript` button can be operated
by another process with Accessibility permission. The marker blocks cooperating
plugin sessions; it is not an OS sandbox. Batches and trajectory replays cannot
grant consent.

## Many live MCP sessions (0.12.1)

The host decides how many server processes run and when they end. The plugin
cannot reap them; it keeps each one cheap and keeps them from fighting over
input.

- **Codex keeps one server per thread.** Observed 2026-10-21 on macOS: the
  ChatGPT app's Codex app-server starts every configured MCP server once per
  thread and keeps each server's stdin open after the thread goes idle. One
  app-server held 11 Codewhale `mcp/server.mjs` processes after 15 minutes,
  and the same number of each other MCP server it hosts. Each child's stdin
  was held open only by the app-server, so `server.mjs` never sees end of
  input and never exits. Quitting the host closes them. Claude Code and Claude
  Desktop also run one instance per session.
- **An idle instance is one Node process and nothing else.** Until its first
  computer request it opens no helper session, runs no timer and captures
  nothing. Measured on that Mac: 7–31 MB resident and under 1 s of CPU in
  17 hours per instance.
- **A session that worked and went quiet** keeps its helper lease (one local
  socket) and its app binding. Preview is off by default in 0.13.0. If the
  person enabled it, the macOS preview stops capturing after
  `CODEWHALE_CU_PREVIEW_IDLE_MS` (default 60 s) without a bind, preview or
  action; the next action restarts it. Through the helper, its held pointer
  and its input claim on its app lapse after `CODEWHALE_CU_INPUT_IDLE_MS`
  (default 60 s) without a request from it.
- **Finding stale sessions.** `list_sessions` reports each helper session's
  `owner` (`pid` of the MCP server and `host_pid` of the process that started
  it), `ageSec` since its last request, `writing`, and `self` for the caller.
  The ids are reported by the MCP server itself and are for display only. The
  menu bar's Stop all sessions ends every helper session. Instances that never
  used the helper hold nothing in it and are not listed.
- **One writer per app.** Through the helper, while one session is sending
  input to an app, another session's input to the same process is refused
  with `input_busy` before anything is sent. The claim ends when the first
  session binds another app, closes, is stopped, or goes quiet for the idle
  window. Observation is never blocked, and sessions on different apps run
  side by side, one gesture at a time. Direct mode (no helper) has no claim
  across processes: every gesture takes the machine-wide native input lock
  (`~/.codewhale-cu/input.lock`), so two gestures never overlap, but two
  direct-mode hosts can still alternate input into one app.
- **Doubled keystrokes are not explained by this plugin.** The helper
  installs no event tap or event monitor, and it never re-posts or replays the
  person's input; it posts only the events a tool call asked for, once, and a
  request whose reply was lost is reported `outcome_unknown`, not resent. On
  2026-10-21, `CGGetEventTapList` showed no tap owned by the helper or by any
  `server.mjs`. The doubled typing seen while many Codex `SkyComputerUseClient`
  processes were alive stopped when those processes were stopped. Its cause was
  not reproduced or established.

## Legacy per-app consent and user yield

Direct mode and older helper protocols retain the per-app ledger introduced
in 0.11.0. Current native installation trust supersedes per-app approval as
the default local flow. Shared-input yielding still applies to both.

- **The legacy ledger is a control boundary, not an OS sandbox.** Unapproved
  calls on those routes can refuse `consent_required`. Denied identities remain
  denied. This does not control unrelated tools or processes outside Computer
  Use, and it cannot enroll a host with the current native helper.
- **App consent does not authorize every action.** Recognized consequential
  controls require the separate confirmation described below. Label matching
  is incomplete, so the host must still honor the person's task authorization.
- **Yield is turn-taking, not a lock.** The wait for a hardware-input gap
  is bounded (`CODEWHALE_CU_YIELD_WAIT_MS`, default 2500; the gap is
  `CODEWHALE_CU_YIELD_GAP_MS`, default 450, and 0 disables). If the person remains active at the deadline, the call refuses
  `user_busy` before sending input. Foreground key presses recheck the
  bound app after waiting, so a switch during the wait cannot redirect them.
  Background routes do not need the wait: they post to the target app's
  process and the person's app keeps key focus (see below).
- **App approval covers foreground selection on every local platform** —
  `activate:true` uses that app's permission without another prompt; a recorded
  foreground denial still blocks it. Only macOS has a real background/foreground split:
  `activate:false` on Windows and Linux restores focus after launch; raw
  input on both is still shared-surface by nature. On Windows, UI Automation
  actions run in the background, while clicks by position, drags, wheel
  scrolling and most typing take the foreground briefly and restore the
  person's window and cursor. With no app chosen, input goes to the whole
  screen and the cursor stays where it was used.
- **Legacy remembered decisions are not native host trust.** Host-signed app
  entries are keyed by computer id. They do not replace native enrollment, and
  re-registering a computer does not confer new authority.
- **`app_script` is gated lexically, not sandboxed.** By default a script
  runs unless it names a blocked app. While any app is blocked, and always in
  strict mode (`CODEWHALE_CU_APPROVAL=strict` or `CODEWHALE_CU_APP_SCRIPT=apps`),
  the server also refuses shell escapes (`do shell script`, `doShellScript`, terminal `do script`),
  the Objective-C bridge, dynamic code, raw Apple event codes and System
  Events keystrokes, and puts every app a script names — System Events and
  each `process "X"` included — through the consent ledger. A script whose
  target cannot be read statically is refused. This is defense in depth: JXA
  is a full JavaScript runtime and a lexical check can be wrong, so the host's
  per-script human approval is the floor. Consenting to System Events is
  consenting to GUI control of the processes it names. Operators can set
  `CODEWHALE_CU_APP_SCRIPT=off`, or `unrestricted` to drop the lexical
  refusals (the ledger still applies to named apps, so a script can then
  reach a blocked app without naming it). A script that names only Finder or
  the Dock can still launch a blocked app by its file or icon.
- **Irreversible-action confirmation reads labels.** Clicks and presses on
  controls labelled pay, buy, purchase, place order, check out and close
  relatives need a per-call user confirmation. An approval counts once, within
  five minutes, for the same call on a control with the same label in the same
  app. For a control addressed by reference it is tied to that one observation
  (`confirm.ref`), and a reference from a newer observation asks again. If the
  order on the page changes after the approval, repeating the approved
  reference, coordinate click, key press or menu call does not notice it, so
  check the page before pressing. A coordinate click is matched
  against the latest observation only; a control never observed, a label in
  another language, or an unlabelled icon is not recognized. In the built-in
  browser the page itself is asked which control a click, Enter or space would
  press, including the submit button of the form that Enter would send, and
  frames inside the page. The approval holds for that page and address; an order
  that changes without loading a new page is not noticed unless the label or
  address changes. A button whose label counts down, or a page that keeps
  changing its address, asks again every time, so press it yourself. A label
  is read up to 240 characters on a button, 80 on a link and 60 on a plain
  element; text that exists only in a style sheet is not read. A page that sends an
  order from a script when another key is pressed, or without a labelled control,
  is not recognized. A desktop helper older than this version cannot answer, so
  the click goes ahead with `focus_gate:"unavailable"`. The prompt that
  confirms it is the host's `consent` approval card (on macOS under a host
  without one, the native dialog), so the host must never auto-approve
  `consent allow`.
- **Trajectories redact entered text.** Typed text, set values and clipboard
  writes are stored as `[redacted]` (the plugin cannot tell a password field
  from any other), and those steps are not replayable. Other arguments,
  `app_script` sources included, are stored as sent in owner-only files.

## Spawned computers (0.10.0)

`computer {action:"spawn", transport:"docker"}` provisions a disposable Linux
desktop in a container — Xvfb, openbox, AT-SPI, Chromium — and drives it
through the same allow-listed agent protocol as ssh. It is the isolated
workspace: nothing the agent does there can move the user's pointer, raise a
window on their session, or see their apps. What it is not:

- **It is Linux/X11 only.** macOS has one WindowServer session per login and
  Windows one interactive session — there is still no isolated in-session
  desktop on either; the polite-sharing machinery (background mode, front
  leases, preview) remains the macOS story. A macOS VM transport would be
  another `ssh` computer once booted.
- **It is a qualification desktop, not a fidelity proof.** The image is the
  parity environment: it proves the X11 code paths and the spawned-computer
  lifecycle. It says nothing about Wayland, a real login session's window
  manager, GPU rendering, or distro app catalogs.
- **Isolation is the container boundary.** There are no host mounts and no
  shared display; the agent joins the container's own session bus. The
  container has a private IPC namespace and a 1 GB `/dev/shm`, all
  capabilities dropped, `no-new-privileges`, 4 GB of memory (swap included),
  2 CPUs (fewer if the daemon has fewer), 2048 processes and a six-hour
  lifetime, after which it stops; the stopped container is removed by the
  session's end or by this session's next spawn, and the registry entry fails
  closed until `computer remove` clears it. `CODEWHALE_CU_SPAWN_MEMORY`, `_CPUS`, `_PIDS` and `_TTL_S` change
  the limits (an invalid value keeps the default). Network egress is on, as
  before; `CODEWHALE_CU_SPAWN_NETWORK=none` starts the container with no
  network. The container still shares the host kernel — it is a workspace
  boundary, not a security sandbox for hostile code.
- **Abrupt death can leave a container, briefly.** `remove` and graceful
  session end (stdin close, SIGTERM/SIGINT/SIGHUP) reap what this session
  spawned; a SIGKILL'd host cannot run its teardown. Spawned containers carry
  `codewhale.cu.spawned/session/computer/owner_pid/owner_host/owner_start`
  labels (`docker ps --filter label=codewhale.cu.spawned=1`). The next spawn
  removes containers whose owner is gone: the owner pid is dead, or a process
  with that pid started at a different time (a reused pid), on the same host.
  Host identity is a hash of the hostname, the machine id and the pid
  namespace, so another machine, or a process in another pid namespace,
  sharing the daemon is left alone even when the hostname and pid collide. A
  container started before these labels existed is left alone. On Windows the
  start time is not read, so only a dead owner pid releases a container there.
- **Registry entries can outlive their container.** If a host dies after
  spawning but before teardown, the entry remains and fails closed on next
  use (the route check and `docker exec` both fail) — remove it.

## Version 0.6.0 web-area traversal and targeting

Observation now sets `AXEnhancedUserInterface` and `AXManualAccessibility` on
target app elements before walking, so Chrome/Electron `AXWebArea` subtrees
vend their page content (pre-0.6.0 builds saw only browser chrome — the
"AXWebArea blindness" defect). Traversal budgets are depth 16 / 900 elements
for summaries and depth 24 / 1600 for `detail:"full"` and `query`/`role`
filtered observes; receipts still report `truncated:true` honestly on
pathological pages. Chromium turns page accessibility on two seconds after the
last write of those attributes, so the helper writes them at most once every
three seconds per process, and an observation waits up to three seconds for
the page after each of the first three writes. If none appears the result
carries `web_content: "unavailable"` and its note says so. If an `AXWebArea` arrives with no descendants — the page
was still populating — the observe retries once after 200 ms before
returning. A re-observation remains the right answer when a control you can
see is absent from the tree.

Element targets use the returned opaque `ref` string. It binds the original
snapshot and computer through the existing state cache and native resolver.
Legacy index objects still decode through that same path for older clients;
new callers should copy refs instead of reconstructing index/state objects.
See the packaged quick reference for current targeting.

Two honesty fixes on the action path:

- **Degenerate frames.** Acting on a zero-size element (collapsed
  virtualized-list rows report frames like `13x0` or `734x1`) fails
  `degenerate_frame` with an instruction to scroll the row into view and
  re-observe, instead of pressing a phantom rect.
- **`set_value` on numeric controls.** `AXIncrementor`, `AXSlider`,
  `AXStepper`, `AXValueIndicator` and `AXProgressIndicator` receive an
  `NSNumber` (parsed with a POSIX `NSNumberFormatter`); a non-numeric string
  fails before dispatch with a focus-then-type instruction, and the result
  is read back so the receipt reports `verified` rather than asserting the
  write. Elements under `AXWebArea` still refuse direct `AXValue` writes —
  Chromium accepts them and then ignores them or coerces the field empty —
  and background mode refuses the focus/select-all replacement path with
  `background_focus_required`. Use browser control. Explicit foreground
  mode can use focus/select-all/type with value readback.
- **Web-area typing uses real key events.** `type` skips the
  `AXSelectedText` path for elements under `AXWebArea` (Chromium accepts the
  write and drops it) and sends process-bound unicode events after the
  accessibility focus — still no pointer movement, still verified against
  the control's own value.
- **The preview panel is off by default.** When the person asks to watch,
  `preview(enabled:true)` opens it. Each action then refreshes the captured
  window and draws the agent cursor at the action's
  target — including element actions, not just pointer gestures. Since
  0.6.1 the panel is borderless (draggable by its background, caption
  drawn inside) and also draws the user's real hardware cursor as a white
  "you" arrow alongside the cyan agent arrow, in the same window-relative
  space. It is a nonactivating panel; it never moves the real cursor.
  `preview(enabled:false)` hides it and stops preview capture.

Live spot check (macOS 26.1, arm64, 2026-09-15): real Chrome on a long
ChatGPT page observed ~750 elements to depth 24 including the composer
`AXTextArea` — versus ~85 flat browser-chrome elements under the same call
before the change. This is one machine and one page, not a re-run of the
family table below.

## Version 0.3.0 presentation and controls

The menu-bar setup panel, practice check and verified updater are macOS
features. The Linux source candidate has a GTK approval and Pause/Stop window,
and the Windows preview has a tray icon with Pause, Resume and Stop. No signed
installer qualification is claimed for those platforms. The self-contained
macOS bundle requires macOS 13.5+ (its pinned Node runtime minimum).

The current macOS plugin requires the separately installed native helper.
A missing helper returns setup instructions; a registered helper that fails
to start does not fall back to direct input.
Explicit developer mode (`CODEWHALE_CU_APP=off`) has no menu-bar controls and
must never be used by a model to bypass a user's Pause or Stop.

The practice check proves one AppKit field/button and scoped screenshot. It
measures foreground/pointer changes but cannot distinguish a physical user
move from another process's move; any movement makes isolation inconclusive.
It does not qualify arbitrary apps, raw background dragging or full Codex
parity. Packaging scripts refuse a release archive until notarization,
stapling, signature and Gatekeeper checks pass.

Everything below is either untested or known-broken. The source of truth for
live verification is `docs/PARITY_MATRIX.md`; this file lists what the matrix
cannot claim, and the behaviour behind the numbers it does claim.

## Platforms not live-verified in this repo's receipts

Every row marked **untested** in the matrix's "Platforms" table appears here:

| surface | state |
|---|---|
| macOS Retina | local 0.2.1 development receipts on one arm64 Mac (macOS 26.1): 26-task run 129/130, dynamic-page retry 5/5, upload retry 5/5; all 27 workflows have five-trial passing evidence, with earlier failures retained; final artifact and full Codex parity remain separate |
| macOS non-Retina | code-complete; every macOS receipt so far is from a 2x display |
| macOS mixed | code-complete, no receipts (mixed-scale display moves are unprobed live) |
| Windows | Qualification in progress. Used live on one Windows 11 machine (build 26300, one display at 100% scaling) in Calculator, Notepad, File Explorer, Settings, Paint, Chrome, Edge, VS Code, and WinForms and Tk test apps. Controlled WinForms acceptance runs in canonical Windows CI. Semantic mutations bind the observed window and leaf runtime IDs and refuse stale paths. Browser discovery uses native vendor installation folders. An interactive parity driver exists (`scripts/lib/desktop-win32.mjs`, `parity/tasks.win32.json`, `parity/win32-probe.ps1`); scaling other than 100%, mixed-DPI, a second display, switching keyboard layouts while typing, installed-Engine, signed installer and user onboarding remain unqualified. Windows uses a shared console session. The backend names the window that receives keyboard and pointer input (`input_owner`) and reads the focused control (`focused_control`), so the consent ledger and the irreversible-action confirmation apply on the direct, desktop-helper and ssh routes; the direct and desktop-helper routes have been run live, ssh has not. Held input and drags need the desktop helper. Known limits: windows that run as administrator are refused with `elevated_window`, and UAC prompts and the lock screen cannot be used. Some apps, such as Calculator, do not show an effect that can be read from the clicked button, so those clicks are reported as unverified. Pop-ups that close when they lose focus, such as the VS Code Command Palette, need `activate:true`. Text recognition and recording are unavailable. |
| Wayland | sway: keyboard and pointer input through virtual devices (`src/backends/wayland-input.py`), attributed to the app the compositor names: the focused window's pid for keys, the window under the point for the pointer. Receipts: headless sway 1.9 with XWayland, direct route, repeats 5 at c24d746: 21 of 27 tasks demonstrated, 2 held-input rows untested on this route, `browser.upload` failing (GTK draws the file chooser with a header bar on Wayland, so Open is at the top right where the task's X11-layout click does not reach), `browser.unicode_type` failing (Chromium on Wayland drops 🐳; GTK3 receives it), `native.modal_dialog` failing (Tk's toolkit-modal dialog, as on Xvfb) and `native.unicode_type` 4/5, each with its reason in the receipt (`parity/results/linux-wayland-isolated-sway-2026-10-11.json`). Not exercised: a real sway login session, the desktop-helper route, multiple outputs, output scale other than 1. Hyprland uses the same path but is unit-tested only. Every other compositor, GNOME and KDE included, is observation only: screenshots (grim, wlroots only), the clipboard (wl-clipboard) and the AT-SPI tree; input is refused (`input_owner_unknown`) and `request_access` says why. Refused even on sway: a point where floating windows, or XWayland windows, of two different apps overlap (neither compositor reports that stacking, and XWayland routes by its own); pointer input with no coordinates (sway does not report the pointer position). Not covered by the attribution: layer-shell surfaces and popup menus are not in the compositor's window list, so a launcher holding keyboard focus or a menu extending over another app receives input attributed to the window beneath (X11 has the same gap for override-redirect windows; the AT-SPI popup guard still refuses keys while a menu is open in the owner). Recording is unavailable. A session counts as Wayland when `XDG_SESSION_TYPE=wayland` or the `WAYLAND_DISPLAY` socket exists, even with an XWayland `DISPLAY` set. |
| HarmonyOS (hdc) | code-complete, no receipts (no device) |
| SSH remote | experimental transport; persistent agent sessions (`agent --serve`) since 0.5.0, with one-shot fallback for older agents; no remote device receipts; see session limitation below |
| Codex / Claude Desktop host registration | full registration/restart flow untested; one native Codex editing baseline is recorded below |
| signed-update permission persistence | untested in the matrix (no parity run covers it). Grant retention was demonstrated once for a Developer ID reinstall over a granted install (2026-09-06, below); the notarized 0.3.0 → 0.3.1 updater apply on the same Mac ran with no recorded grant check and is described in [the release checklist](RELEASE_CHECKLIST.md); a clean-machine install with fresh grants is still open |

**Linux X11 parity (2026-10-11, repeats 5).** Isolated route (Xvfb `:99`):
direct 24/27, desktop helper 25/27. Shared route (the fixtures on the
desktop the user's pointer lives on, here Xvfb `:0` with openbox standing in
for a login session): direct 23/27, desktop helper 25/27. Summaries:
`parity/results/linux-xvfb-isolated-2026-10-11.json`,
`linux-xvfb-isolated-helper-2026-10-11.json`, `linux-x11-2026-10-11.json`,
`linux-x11-helper-2026-10-11.json`. In those runs every task was demonstrated on
at least one route except `native.modal_dialog` (0/5 everywhere). The drag
rows need the helper and are untested on the
direct route; `control.permission_denied` is a direct-route check and is
untested on the helper route; shared direct `browser.unicode_type` was 4/5
(one dropped non-ASCII character, the XTEST limitation below). Those four runs
used Xvfb, openbox and Chromium 141.

Docker route (the plugin's test image, Debian 12, Chromium 154, Xvfb +
openbox, `docker/run.sh parity`, repeats 5): direct 23/27, desktop helper
23/27 — summaries `linux-xvfb-isolated-docker-2026-10-11.json` and
`linux-xvfb-isolated-docker-helper-2026-10-11.json`. Beyond the shared
exceptions above, `browser.unicode_type` dropped non-ASCII characters in
Chromium 154 (2/5 direct, 4/5 helper; a 100 ms settle after each remapped key
did not change that, 6/10), and `browser.modifiers` missed once on a cold first
rep through the helper ("no managed application window has keyboard focus").

XFCE session (xfce4-session, xfwm4, panel, xfdesktop on Xvfb `:0`, repeats 5):
direct 23/27, desktop helper 24/27 (`linux-x11-xfce-2026-10-11.json`,
`linux-x11-xfce-helper-2026-10-11.json`). The exceptions are the same ones
(`native.modal_dialog` 0/5, so a real window manager does not change the Tk
toolkit-modal result; `browser.unicode_type` 4/5). On a real session Chromium
raises a gnome-keyring "Choose password for new keyring" dialog on first start
that takes all input; the parity fixture launches Chromium with
`--password-store=basic` to avoid it, and a person has to answer that prompt.

None of these runs say anything about GNOME or KDE sessions, real XWayland,
multiple monitors, HiDPI or SSH. Wayland has its own row in the platform
table above; its receipt is headless sway only.

Since 0.5.0 the SSH agent can run a persistent session (`agent.mjs --serve`)
that retains the macOS `open_application` binding and session-owned input
across calls; the server falls back to one-shot mode when the pushed agent
predates `--serve`, and a restarted channel fails closed until the remote
app is rebound and re-observed. Remote held-input still depends on what the
remote platform backend implements, and remote-device receipts remain
release work for that transport. Do not treat registering an SSH computer
as proof of a complete remote interaction workflow.

## Hosts not fresh-session tested

Codex CLI, Claude Code, and Claude Desktop: none were run here. The suite
spawns `mcp/server.mjs` directly over stdio, which is the same transport every
host uses, but per-host session behavior (registration, restart, permission
prompts) has not been observed live for any host product.

## Codex baseline

The full 27-task suite still has no matching Codex column. A separate
[same-document native editing comparison](../parity/results/native-text-comparison-darwin-2026-09-07.json)
ran five times through each tool surface: both completed all five Unicode,
selection and replacement trials. Median wall time was 721 ms for Codewhale
and 2,291 ms for Codex, with six API calls per trial. These are sequential
local trials with different observation response shapes; they do not establish
whole-product parity, cost or general performance. A separate
[public-browser comparison](../parity/results/public-browser-comparison-darwin-2026-09-07.json)
completed five of five navigation trials on each surface: observe Example
Domain, follow its link and verify the IANA destination. Codewhale used the
0.2.1 signed helper. Browser engines, caching, network and polling differ, so
the timings do not establish a general performance advantage. The original
local-file browser baseline was blocked by Codex file URL policy and was not
worked around. See
`docs/PARITY.md` for full-suite baseline requirements.

## macOS Phase 3 source after 0.14.0

Electron/Chromium hover and drag require an existing renderer debugging port
on the exact bound process and a uniquely matching visible accessible web
surface. Computer Use never enables debugging, sends SIGUSR1, opens a Node
inspector or falls back to the hardware cursor. Without the endpoint, or when
identity/geometry cannot be confirmed, `chromium_pointer_unavailable` refuses
before input. Renderer events carry held buttons; intercepted HTML5 drops
avoid native drag sessions. A native session instead refuses
`drag_session_detected` after cancellation/release; observe the result and use
an alternative rather than replaying the drag. Already active native sessions
refuse `drag_session_active`.

Raw Tk pointer gestures refuse `pointer_reading_toolkit` when its mapped
library is detected, in either input mode. LibreOffice (VCL) reads the
hardware cursor, so its raw gestures refuse the same way; a coordinate click
there is delivered only as an accessibility action on a control whose frame
contains the point. Semantic actions remain subject to
the app's actual accessibility support. Web keyboard scrolling requires a
confirmed page or scroll-area focus and key window; text controls refuse it.
It reports unverified line input until the effect is observed. Menus accept
exact parent-scoped paths beyond three levels and close on failure; a
cleanup-unconfirmed error must be handled by observation.

These are signed development-source qualifications on macOS 26.1 with
Electron 45.2.1 and Chrome 156.0.8078.76. They are not features of the published
0.14.0 assets. Chromium 136 appeared to lack usable page accessibility in that
fixture; the cause was the repeated attribute write described under
[web-area traversal](#version-060-web-area-traversal-and-targeting), and its
page is readable since 0.17.6. See [the dated parity evidence](CUA_PARITY.md#october-31-macos-phase-3-source-candidate)
for launch/setup and broader platform limits.

## What "background" actually means on macOS

Measured on macOS 26.1 (arm64), and the reason the macOS pointer path looks the
way it does. Receipts: `parity/results/darwin-aqua-2026-09-07.json`,
`parity/results/background-input-darwin-2026-09-07.json`.

- **Keyboard is process-scoped and quiet.** `type` prefers writable accessibility selection; otherwise text and keys post
  to the process chosen by `open_application(activate:false)`. They do not move
  the pointer and do not change the foreground.
- **The September 7 raw-pointer probe did not deliver to the tested AppKit app.**
  `CGEventPostToPid` (with a NULL source and with an HID source) and
  `CGEventPostToPSN` all deliver keyboard events and silently drop mouse and
  scroll events — measured against an AppKit application both in the background
  *and* while it was frontmost. These fixtures do not establish that every
  toolkit or process-directed pointer technique is unsupported. Those probes predate the window-record route introduced in 0.13.1;
  current production routing and its measured limits are described below.
- **So a coordinate click resolves through accessibility first.**
  `left_click` hit-tests the point against the bound application's AX tree
  (`AXUIElementCopyElementAtPosition`, then a bounded geometric search for the
  smallest pressable element containing the point, because Chromium answers the
  hit test with the window rather than the control). A hit performs the
  element's supported click, focus or selection action: no pointer motion, no activation. The receipt says
  `strategy: "a11y"`.
- **Background input never borrows the front process.** Since 0.13.1, raw
  clicks, drags, scrolling, chords and hosted-panel typing are posted to the
  target app's process (`SLEventPostToPid`) after a focus record to its
  window, and a chord's window is made key inside its app and read back first
  (`key_window_unconfirmed` otherwise). The person's app keeps the front and
  key focus; measured on macOS 26.1 with a key-focus watcher at 2 ms. 0.13.0
  borrowed the front for about 200 ms and could take a keystroke typed in
  that window. A context or popup menu opened in a background app takes key
  focus while it is open (measured); since 0.14.0 the helper's resident agent
  taps the person's app for WindowServer's key-focus notice, drops it and
  releases the menu's theft, so the person keeps typing in their app while the
  menu stays open for an accessibility pick (`window_changes.key_focus_released`,
  `menu_holds_key_focus:false`). When the agent cannot run (older helper,
  missing SPI) the press first waits for a gap in the person's typing, the
  receipt says `menu_holds_key_focus:true`, and the next raw input or a 6 s
  watchdog closes the menu with Escape. Strict approval mode still refuses these routes with
  `background_focus_required`. Only macOS 26.1 and AppKit/Chromium targets
  have been measured; other toolkits may ignore process-posted events.
- **A self-activating app is put back.** Some apps activate themselves when
  launched or when an action lands (Calculator, Chrome on cmd+L). For about
  2.5 s after a background action, and during a background launch, the agent
  watches WindowServer's front process; if the target took the front, the
  person did not click in the last second and is not holding Command or
  Control, it makes the person's window front and key again (`self_activation_reverted`) and raises
  it back above a target window that came over it (`window_order_restored`).
  The target is visible for a frame or two (measured 23 to 55 ms on macOS
  26.1). A deliberate keyboard switch to that same app within those 2.5 s
  (Cmd-Tab, Spotlight) is indistinguishable from self-activation and is
  undone; an app that activates itself again later is not chased beyond three
  reverts. A background menu still takes key focus for about 50 ms before the
  agent releases it, so a keystroke in that instant can reach the menu.
- **Window changes are reported, not inferred.** Each background action's
  receipt carries `window_changes`: windows that appeared within 300 ms
  (`CODEWHALE_CU_SETTLE_MS`), including sheets, panels from other processes and
  menus (`menu:true`), whether the front process changed, and windows the
  previous action opened after its receipt returned (`earlier_new_windows`).
  An empty list means nothing appeared in that window, not that nothing will.
  Titles need Screen Recording.
- **Window capture uses ScreenCaptureKit, then the window's backing store.**
  App window screenshots are taken by the resident agent with
  ScreenCaptureKit; a fully transparent frame counts as a failure, and a
  window on another Space is read from its WindowServer backing store without
  switching Spaces. Only this one window is captured, never what covers it.
  `screencapture -l` remains the fallback when the agent is unavailable.
  Input to an off-Space window is refused (`window_off_space`); the off-Space
  route itself has no live receipt yet.
- **A locked Mac refuses.** Input and observation refuse `screen_locked` while
  the session is locked, instead of returning an empty tree or a picture of
  the lock screen. While actions run, the agent holds a
  `PreventUserIdleDisplaySleep` assertion that lapses 600 s after the last
  action (`CODEWHALE_CU_KEEP_DISPLAY_AWAKE`, `0` turns it off), so idle dimming
  does not lock the Mac mid-task; it never wakes, unlocks or dismisses anything.
- **The agent never drives the user's cursor.** Every pointer gesture —
  clicks under any `strategy`, hover, drag and wheel — is a window-routed
  event addressed to a window of the bound app's process (`strategy:
  "pid-routed"`, `pointer_moved: false`). There is no HID-tap route and no
  move-and-restore fallback; the helper refuses `pointer_sequence` and
  `release_input` with `real_pointer_refused`.
  `left_mouse_down`/`mouse_move`/`left_mouse_up` buffer a drag and deliver it
  on release, so the agent cannot observe mid-drag. A helper without the
  window route refuses `bg_dispatch_unavailable`.
- **The foreground cannot be given back.** macOS 14+ ignores activation
  requests from a process that is not itself frontmost — measured for both
  `-[NSRunningApplication activateWithOptions:]` and setting `AXFrontmost`. The
  helper takes the foreground deliberately (otherwise AppKit swallows the
  activating mouse-down and a drag loses its press) and reports it. It does not
  pretend to restore it.
- **A global gesture is refused when the point belongs to someone else.**
  Before posting, the window under the point is resolved
  (`CGWindowListCopyWindowInfo`, skipping fully transparent overlays and
  system-level windows such as the Dock and menu bar). If a normal-layer window
  from another application covers the point, the action fails closed and names
  the owner. Observed live during development: a stray TextEdit window over the
  fixture produced a refusal rather than a click into the user's document.
- **An accessibility press refuses to cross a modal sheet.** `AXPress` invokes
  a control's action directly and would otherwise sail past a window-modal
  sheet that a real click cannot cross; `hit_test` reports
  `window_blocked_by_modal_sheet` and the click fails rather than acting.
- **`strategy` is explicit on `left_click`**: `auto` (default, accessibility
  then the pointer gesture), `a11y` (require accessibility, fail closed),
  `event` (force the pointer gesture). Other backends refuse `a11y` rather than
  silently degrading to a raw click.

## Input destination and foreground delivery

`open_application(activate:false)` binds raw keyboard input to the selected
process without requiring foreground focus. Version 0.2.1 also supports
explicit `activate:true` for workflows that require shared foreground
keyboard delivery. Each key-down and Unicode grapheme checks that the chosen
process is still frontmost. If focus changed, the action is refused before
sending more text; held keys are released only when this session actually
sent a press (or a dispatched helper was interrupted before acknowledging it).
Receipts distinguish `keyboard_delivery: "process"` and
`"foreground-guarded"`. Selecting `activate:false` resets the latter.

Background modified or window-targeted keys refuse with
`background_focus_required`. Use `invoke_menu` or an observed accessibility
control when available. Plain keys use process delivery without a focus lease.
Some astral Unicode and service-hosted fields previously needed a focus lease;
background mode now refuses those paths before input instead of taking focus.
Background typing requires a helper advertising `background_focus_guard:1`;
older installed helpers return `app_upgrade_required`.

Neither delivery mode supplies application acknowledgement. Observe the
result, especially in native file dialogs and applications whose toolkit
ignores synthesized input. Session bindings and observations are independent
across MCP clients; local app actions are serialized. Old clients/helpers
must be restarted or upgraded together for session protocol 2.

## Background input, per application family

Historical observations from `node scripts/background-input.mjs`, each against a disposable
instance the script launches and kills — never an application the user already
has open. "Background" means bound with `open_application(activate:false)` and
not explicitly activated by a tool. However, the old harness did not ensure
that the target was inactive, compared app names rather than PIDs, and sampled
only before/after. In the Chrome and Chromium receipts the target was already
frontmost. Those rows establish effects, not background isolation.

The new `scripts/verify-background-macos.mjs` keeps a disposable native AppKit
window behind the user, checks the fixture file for text/button/scroll effects,
and samples foreground PID and cursor through an independent observer with a
10 ms polling interval. Its watch loop now services NSWorkspace notifications;
earlier watch-probe receipts with cached foreground state are superseded.
It also checks that an unqualified observation and capture stay app-scoped.
A physical cursor move or any focus change invalidates that trial's isolation
verdict. It can also bind the running installed helper. An opt-in separate
trial deliberately switches to an owned decoy during held input and checks
target completion, no decoy input and no focus reclaim. These are MCP tests,
not Engine/model parity; see [the commands](DEMO.md).

| family | observable (AX elements) | keyboard in background | accessibility press in background | window stays behind | verdict |
|---|---|---|---|---|---|
| AppKit (`parity/fixtures/native-macos.m`) | 101 | yes | yes | yes | **verified live** |
| Browser — Google Chrome | 85* | target was frontmost | effect observed | not established | **background unqualified** |
| Chromium-based — Chromium | 122 | target was frontmost | effect observed | not established | **background unqualified** |
| Electron — Visual Studio Code | 17 at first look | yes (0.17.6) | dialog buttons only; no oracle | target was frontmost | **background unqualified** |
| Tk — python3 tkinter | 6 | **no** | **no** (no pressable element exists) | yes | **verified failed** |
| Java — Swing/AWT | — | — | — | — | **untested** (no Java runtime on this host) |

*Pre-0.6.0 count: the harness then could not see `AXWebArea` descendants, so
85 was the browser chrome only. See "Version 0.6.0 web-area traversal" above;
the input verdicts in this table are unaffected and still unrequalified.

Two rows in detail:

- **Electron (VS Code).** Earlier receipts recorded this as a failure. A fresh
  profile opens on a sign-in dialog that covers the editor and takes every key,
  and the harness could not see it. Since 0.17.6 the harness dismisses it by
  name, clicks the empty editor area and types; the saved file confirms the
  text. The editor's own text element has no width, so clicking it by ref
  refuses `degenerate_frame`; click the editor area by coordinate instead.
- **Tk (python3 tkinter).** Tk/Aqua consumes no CGEvent posted to its process —
  not keyboard, not pointer — whether the application is frontmost or not, and
  it exposes almost no accessibility tree (6 elements for a window with a dozen
  widgets). This is why the macOS parity suite uses a purpose-built AppKit
  fixture rather than the Tk one the Linux suite uses: Tk could not tell a
  product failure apart from a toolkit that ignores the input.

Not covered: Java (no runtime installed), Qt, GTK-on-macOS, and applications
that only expose accessibility after the user has enabled it in their own
settings.

## macOS workflow qualification

The earlier menu skip and form/file-panel failures have five-trial passing
receipts in the current matrix. Native menus use their observed AX actions;
Chrome popup choices use AXPick; file upload observes the native Go to Folder
field and completion row before opening the verified fixture file.

The broad 26-task run retained one dynamic-page failure: the fixture's 800 ms
loading timer expired before the supposedly premature click was delivered.
The fixture now holds loading until that click arrives, then reveals Confirm;
all five repetitions passed. This is a corrected test precondition, not proof
that arbitrary dynamic pages cannot race. Re-observe changed interfaces.

Native panels remain application-dependent. In the packaged Codewhale app's
folder picker, semantic setting changed the visible path, but confirming it
did not navigate; focused, foreground-guarded typing and Return did. Verify the
result after dispatch. Shared raw gestures can take focus, and physical-user
input preemption is not yet qualified.

## Models without vision

Both model types can observe text and act through the same semantic targets.
The default summary preserves controls, values, actions and layout without a
screenshot. Full detail remains available for nested menus and hierarchy.
The saved Codewhale app observation shrank from 51,759 to 17,082 bytes (67%)
while retaining all 18 nonempty values and all 77 non-menu nodes.

Optional macOS OCR recognizes text from the selected app window locally. Live
app capture returned 28 text blocks and correctly read the selected computer
and folder. A generated image independently checked exact text and pixel
bounds. OCR can misread icons or characters even at high confidence; its
blocks are recognized text, not accessibility roles or advertised actions.
It cannot substitute for visual reasoning about unlabeled graphics or charts.
Windows, Linux and HarmonyOS do not yet have this OCR path. Their accessibility
state remains available with an explicit OCR-unavailable result.

A full same-task comparison of models with and without vision is still open;
local OCR and MCP tests do not establish equal completion rates by themselves.

## Host and direct-input limits

Codewhale currently attaches one image per tool result up to 5 MiB. Larger
images receive an explicit omission notice; use an app-scoped screenshot,
region or zoom and observe the new raster before selecting coordinates.
Multi-display, mixed-DPI and oversized-raster workflows need device testing.

On Linux and Windows, `hold_key`, `left_mouse_down` and `left_click_drag`
require a connected, session-owning Computer Use desktop helper. Direct mode
refuses these gestures before any pointer movement or key press and reports
`input_owner_required`; `request_access` exposes `held_input`. This prevents
an abruptly killed MCP client from leaving a persistent press behind. A
mouse-up also refuses when this session owns no press. The gate stays on
standalone Linux on purpose: X does not release a button or key that a crashed
client pressed through XTEST, so even an atomic drag can leave a stuck button
if the server dies mid-gesture. Linux held gestures require the helper and its
system approval setup. On Windows the helper route carries input once the backend names
the receiving window, and held input is released by Stop. UWP and Store apps
share one host process (`ApplicationFrameHost`); each is approved and blocked
under its own name, the host's name is refused, and the desktop belongs to
`explorer`. Ordinary one-shot and semantic operations remain available
according to the platform's capabilities.

Linux X11 recording runs ffmpeg `x11grab` as a child this server owns. The
recording is finished by `recording_stop`, by session close, and when the
server exits. Wayland and Windows recording stay unavailable:
`recording_start` there refuses with `owned_recording_unavailable` before
launching anything, and the capability probe says so. Screenshots and the
recording-file listing remain available on every platform.

## Known behavioral limitations (from the live runs)

- **Shared-desktop route interferes with the user session (Linux).** The shared
  run (DISPLAY=:0) moves the hardware pointer (median displacement 0px, with
  spikes up to ~700px on fixture launches) and changes the active window on
  most repetitions. The isolated route (`--isolated`, Xvfb :99) leaves the
  host untouched (0px, no active-window change).
- **There is no isolated route on macOS.** One login session owns the
  WindowServer, so the parity suite runs on the shared desktop and reports
  interference per task instead of engineering it away. Pointer displacement
  across the agent's own tool calls is 0px on every macOS task (the cursor is
  restored); the foreground is taken on the tasks whose gestures have no
  accessibility equivalent, and the matrix names them.
- **Related dialogs on X11.** Tk `simpledialog` is toolkit-modal
  (`WM_TRANSIENT_FOR` + `grab_set`, no `_NET_WM_STATE_MODAL`); on stacking
  window managers a parent click can steal focus even though the dialog's
  grab blocks the click. The current source refuses pointer and keyboard
  input to a window while a visible dialog explicitly names it as its parent.
  Interact with the dialog or close it before returning to the parent. Some
  non-modal dialogs have the same metadata and are refused too. Dialogs that
  lack that relationship or type are not covered, and X11 state can change
  between the check and input. Older 2026-10-11 receipts recorded the Tk task
  failing 0/5; the later isolated openbox candidate passed the direct route.
  Wayland retains the toolkit-modal limitation.
- **Tk posted menus do not receive synthetic key events.** `native.menu_command`
  was reworked to click the menu item with the pointer; keyboard traversal of
  a posted Tk menu is not achievable with XTEST input on this platform.
- **Element revalidation cannot detect an in-place replacement that keeps
  role + label + geometry.** Revalidation compares role, label (when both are
  non-empty), and geometry; a DOM swap that preserves all three is
  indistinguishable.
- **macOS floating panels** require an exact window ID from Accessibility,
  a matching owner and a matching frame. Computer Use does not guess a floating
  panel from its position. The screen-sharing indicator stays excluded.
- **macOS text selection** verifies the selected range before reporting success.
  If an app does not confirm the range, observe the field again before editing.
- **macOS zoom** has single-Retina live receipts; nested zoom and mixed-display
  child rasters remain untested.
- **macOS has an optional agent preview** with a drawn cursor. It stays hidden
  until requested with `preview(enabled:true)` and can be closed directly.
  It hides while the session is idle and expires if the session disappears. Other platforms
  have no equivalent preview.
- **Each MCP session has its own input binding.** Session protocol 2 separates
  backend state in the long-running daemon. New clients also require background
  protocol 1 so an older app cannot silently serve the preemption/scoping fixes.
  Bind explicitly at the start of a task.
- **Text recognition needs a minute after an install or update on macOS** — the
  system prepares its model once for each new version. The helper starts this in
  the background when it opens. Until it finishes, `include_ocr:true` can take up
  to 12 seconds and return `unavailable` with that reason. The accessibility data
  is still returned; other requests wait for that call to finish.
- **macOS `request_access`** uses the helper's noninteractive Accessibility and
  Screen Recording preflight checks. A missing or timed-out result is `unknown`.
  The checks take no screenshot. A grant does not guarantee that a specific
  window can be captured.
- **Mac regression checks.** Run `node --import ./tests/isolate.mjs --test tests/darwin-permissions.test.mjs tests/darwin-selection.test.mjs tests/v0171-native-macos.test.mjs tests/v0171-js-hardening.test.mjs tests/demo-mode.test.mjs` on macOS with Xcode Command Line Tools.
  These checks use controlled window metadata, accessibility fields and permission
  replies. To check a live panel, compare its `list_windows` entry with the
  `observed_window` ID and frame returned by `screenshot` and by
  `get_app_state` with `include_screenshot: true`.
- **`request_access` / `probe` now fail closed on Linux**: `no_session` when no
  X11/Wayland session is visible, `permissions_denied` when the input or
  screen-capture probe fails — this is intentional, but means headless Linux
  agents get an error rather than a capability table.

## Linux desktop control (X11)

- **Input follows the window, not the last observation.** Keys go to the
  active window; pointer events go to the topmost window under the point. An
  element target covered by another app's window is refused (`point_covered`);
  a coordinate target is not, and neither is one on Wayland. The
  consent ledger checks the app that owns that window, so input aimed at an
  app the user has not approved is refused before any event is sent. Without a
  window manager that publishes its stacking order, or on a Wayland compositor
  other than sway or Hyprland, the owner is unknown and input is refused
  (`input_owner_unknown`) rather than sent.
- **What an app identity is.** A window's app is its WM_CLASS instance name,
  its process name and its pid. The pid comes from `_NET_WM_PID` or, for
  toolkits that do not set it (Tk), from the X server's X-Resource extension;
  every window of one process is the same app. A decision recorded by name
  covers every process with that name: Tk names every Tkinter program's main
  window `tk`, so allowing `tk` allows all of them. A decision by pid covers
  one process and lasts for the session.
- **AT-SPI and X11 names can differ.** Chromium is `Chromium` in AT-SPI,
  `chromium-browser` or its `--app` profile in WM_CLASS and `chrome` as a
  process. All of them work in `app_ref`: the exact AT-SPI name is tried first,
  then the window or process name. Reads and element actions refuse a name
  shared by several processes; a screenshot takes the topmost of their windows.
  `kill_app` takes window and process names only. `list_apps` adds
  `accessibility_name` when it differs. A block on one name covers the others,
  joined by pid. Sandboxed apps (Flatpak) may report different pids to X11 and
  AT-SPI, so there the names may not be joined; block both. Not tried yet.
  While an app is blocked, input and reads are refused
  (`consent_identity_ambiguous`) if the names of the app cannot be read.
- **GTK 4 does not know where it is on the screen.** It reports 0,0 or a
  position inside its window. On X11 the screen position is worked out from the
  app's window and its shadow margins. A control has no position, and clicking
  it is refused with `element_no_geometry`, inside a GTK 4 popup, when no
  visible window has the same title and size, when several have the same title,
  and on Wayland. Use
  `perform_action`, or a point from a fresh screenshot. GTK 4.18 has been seen
  leaving open menu items out of the accessibility tree; use a screenshot there.
- **A bare Return, Enter or space presses the focused control.** It is judged
  like a click on that control (read through AT-SPI), so a focused Delete or
  Send button needs the user's confirmation. An app without AT-SPI has no
  control to recognize.
- **Menus take keys.** While a menu or popup item is showing in the target app,
  keystrokes are refused with `popup_open`; send Escape first, which is always
  allowed. Menus are seen through AT-SPI, so an app without accessibility
  support gets no such guard. A menu check that does not answer refuses the
  keystroke (`popup_unknown`).
- **Element focus does not activate windows by itself.** `focus` moves keyboard
  focus inside an app and reports `window_active`. Keys aimed at an element
  whose window is not active are refused (`window_not_active`) until the app is
  explicitly brought forward using its existing app permission. GTK 3 has been seen raising its own
  window and selecting an entry's text when an entry takes focus.
- **`app_ref` is an exact app name.** Screenshots and window listings crop to an
  app's frame. Windows stacked above it are named in `occluded_by`, and their
  pixels appear in the crop, so read that list before trusting the image.
- **`kill_app` closes the window first**, so the app can ask to save. It reports
  `still_running` if it does not quit. `force:true` sends SIGKILL and discards
  unsaved work. A name matching several processes is refused
  (`ambiguous_application`); pass the pid. Kernel process names are cut to 15
  bytes, so a longer name needs its pid.
- **GTK completions.** A Return sent right after typing waits about 300 ms so
  GTK's completion popups settle. Confirm a save or submit by reading the
  result rather than assuming it.
- **Keystroke loss is not ruled out.** Thirty controlled click-then-type pairs
  with exact read-back lost nothing, but two earlier mixed runs dropped a
  character that could not be reproduced. Earlier non-ASCII XTEST typing into
  Chromium dropped characters (30/40 exact under load, 35–37/40 idle). The X11
  path now holds a spare key mapping while input is sent and restores it on
  completion, cancellation or owner disconnect. It requires Python 3 and
  xmodmap; a force-killed helper or a conflicting keymap change may leave a
  mapping in place.
  Broader desktop qualification is still needed. For element targets, confirm
  the text with `get_value`.
- **AT-SPI needs a `python3` on PATH that imports pyatspi.** The tree walk stops
  at depth 10 and 500 elements.
- **`get_value` reads at most 4000 characters.** `select_text` with no
  selection present adds one (AT-SPI `addSelection`), so a second call replaces
  it.
- **Not exercised:** multi-monitor, HiDPI and Wayland desktops other than
  headless sway. The evidence
  comes from an Xvfb display with openbox, GTK 3 (Mousepad) and Chromium.

## Signed updates / bundle identity

`build:app` / `install:app` now sign with a stable identity when one is
present: `CODEWHALE_CU_SIGN_IDENTITY` if set (use `-` to force ad-hoc), else
the first "Developer ID Application" certificate in the keychain, else
"Apple Development", else ad-hoc. TCC grants (Accessibility, Screen
Recording) are keyed to the designated requirement — team + bundle id — so
Developer-ID-signed reinstalls keep their grants; ad-hoc builds re-hash on
every install and lose them (the build prints a warning when this happens).

`install:app` stops a running daemon before launching the new bundle. A daemon
that is already up keeps the modules it loaded at start, so leaving it running
makes every later check report the *previous* build's behaviour — which is how
one round of development receipts was once produced against stale code.

A helper reports a build fingerprint, a hash of the plugin's `src`, `app` and
`plugin.json` taken when it starts. `request_access` marks it `app.stale` when
its app on disk no longer matches that fingerprint (replaced after it
started), and `app.build_skew` when it and this plugin are different builds of
the same version. Helpers built before the fingerprint report none, so the
version number is all that can be compared with them: on 2026-10-21 an
installed 0.12.1 helper built from October 8 source was serving beside a
0.12.1 checkout with later server, tool and transport changes, and nothing
flagged it. With such a helper, compare the bundle's
`Contents/Resources/plugin` with the source before trusting a receipt.

Demonstrated 2026-09-06 (arm64, macOS): after a one-time grant, killing the
daemon and reinstalling a Developer-ID-signed bundle over the granted install
kept `probe.permissions.accessibility === "granted"` with no System Settings
action — the full `scripts/verify-macos.mjs` run passed immediately after
reinstall. The updater's apply path later replaced an installed notarized
0.3.0 with a notarized 0.3.1 build on the same Mac. Not covered: a
clean-machine install with fresh grants, and an update installed from a
published GitHub release, since none has been published.

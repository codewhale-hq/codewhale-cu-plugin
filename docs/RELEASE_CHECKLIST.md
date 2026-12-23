# Release checklist

Keyed to the release commit. Fill in results as steps run; a release is only
publishable when every applicable row has a recorded result. Steps marked
**human-only** are never performed by scripts.

Original checklist record: `e52a124f832f340330fd522cefc52e50363a8a96` — date: `2026-09-15` — operator: `Hunter Bown (build and packaging run by Devin)`. Per-version records below identify later candidates and releases.

## Qualification record

Release status is recorded in [CHANGELOG.md](../CHANGELOG.md). Records below
come from one maintainer Mac (arm64, Retina) and are evidence, not a
publication verdict.

### 0.17.7 — candidate, 2026-12-22

Signed, notarized and installed on the maintainer Mac; not tagged or
published. Contents: the Windows work in pull request
26, the macOS app-block fix in pull request 28, the Linux fixes for issues 29
and 30, the fixes from a review of the server, helper and platform code listed
in the changelog, and this version change.

Check of those last fixes on one Mac, macOS 27.3, 2026-12-22, suite run in
parts: 895 tests, 868 pass, 0 fail, 27 platform skips. In two earlier runs the
Apple Vision test failed while macOS was preparing text recognition for the
newly built test program, about 35 seconds; it passed when repeated. In a
Debian 13 container: 895 tests, 814 pass, 4 fail, 77 skips; the same 4 fail
there without these changes. The new tests fail on the code before the fixes.
A separate reviewer found three faults in the first versions of the fixes (two
in purchase approval, one in scripts that reach a blocked app); they were
corrected and rechecked. Shortcut keys were looked up in US, French, German,
Dvorak and Russian layouts without pressing them, and a full-length recording
was made of a still picture. Not tried: real typing with a non-US keyboard, a
recording interrupted by a display being unplugged, a purchase in a real shop,
and these fixes on a real Windows computer.

Linux check, X11 with Openbox, 2026-12-22: 15 checks through the real server
against Chromium 156 and GNOME Calculator, all passing on Debian 12 (GTK 4.8.3)
and Debian 13 (GTK 4.18.6). They cover reading and clicking by every listed
name, clicks by name that type 789, a refused click on a minimized window, and
a block under each name. The pop-up refusal was seen on GTK 4.8 only, because
4.18 did not list the menu items. Wayland and Flatpak apps were not tried live.
The final runs allowed 10 seconds per read. Earlier runs with the default 3
seconds, on a host with a load average above 90, missed controls. With the
calculator behind another window, clicks by name were refused.

Mac check of the app-block fix, macOS 27.3, 2026-12-22: `npm test` 793 tests,
758 pass, 0 fail, 35 platform skips (`tests/server-routes.test.mjs` run as its
own process; in one earlier whole-suite run two of its tests with a 2-second
deadline failed, and they passed alone on this tree and on the release branch).
Ad-hoc test builds of the native app, with their own state folder and a
throwaway keychain, ran 16 checks against Calculator and Dictionary: 16 pass
with the fix, 10 without it. They cover blocks made before the app starts and
across restarts, with and without saved trust, saving to and removing from a
Keychain, a block the app cannot store, and a locked Keychain. Without the fix
a blocked app was captured.

Signed build from `c72a83abdca3cc9c7b06250b0fe1fa8bf99a6b78`, runtime
`4aa37d49453ee3de`: [three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/51245104246)
passed (920 tests each; macOS 885 pass / 35 skip, Linux 850 / 70, Windows 832
/ 88 plus 12 controlled checks; zero failures). Apple accepted the app as
`02e27f04-3022-4f55-be0a-43065075c9e7`; it is stapled, universal and Gatekeeper
`Notarized Developer ID`. Mac ZIP `99d5566878ec…`. No disk image was made.
Installed on macOS 27.3: the app reports 0.17.7, both permissions carried over
and the block list was unchanged. Through the installed app, on a made-up shop
page on the same Mac in a visible browser: an ordinary button was pressed,
"Place order" was refused with `confirmation_required` and no order arrived,
and after the browser's only tab was closed a click gave `browser_tab_closed`
and `start` opened a new one.

It replaces an unpublished build from `1ed248b` (runtime `8804b359f3d3113e`,
Apple `02cf33de-12a3-47c6-8f8e-bad6db5226ce`), in which a purchase in the
built-in browser was not asked about, a closed browser window could not be
recovered and a saved block could not be lifted. Checks made only on that
build: Calculator read back 6 × 7 = 42 by button and 12 + 30 = 42 by key; in
TextEdit select all, typing accented and Chinese text and undo gave the
expected text; and a 5.9 second recording kept 4 seconds without movement.

Open: "Remove app blocks…" was checked in automated tests and in a picture of
the window, not by pressing it with Touch ID in the signed app.

A block that needs Touch ID was not tried in the signed app. In the Mac
check trust was seeded and restrictions were removed by a
test hook, so the Touch ID steps and the login Keychain were not exercised;
the ad-hoc builds had no Accessibility permission, so reads were checked by
screenshot. A block made with `remember` while the app is closed can still be
missed by later sessions (see [limitations](LIMITATIONS.md)). Windows was used on one
display at 100% scaling; other scaling, a second display, Office apps and the
notification-area Pause and Stop were not tried. The last fixes to app blocks
passed the automated and controlled desktop tests, but the pass through real
Windows apps and the parity suite were not repeated after them.

### 0.17.6 — published 2026-12-21 (PST)

Frozen release source `4502243d833301dd128d3380f906c244c20e133a`, runtime
`f3a09ab353447777`, published at 2026-12-22 04:39:28 UTC as Latest after a
draft whose 11 asset SHA-256 digests matched the local files. Exact-source
[three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/50971097568)
passed (macOS 706 pass / 31 skip, Linux 673 / 64, Windows 658 / 79 plus 12
controlled checks; zero failures) and
[CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/50971095733)
passed. The local `npm test`: 737 tests, 706 pass, 0 fail, 31 platform skips.
The CI-built portable archive equals a local `git archive` of the commit
(`e5b6691b19d9…`). The Windows preview is that CI run's artifact.

Apple accepted app `34edd966-68f3-4f63-a868-3a482e7061db` and disk image
`8cc8e19b-9a27-4c0c-920c-114a499e7ae0`; both are stapled and Gatekeeper
`Notarized Developer ID`. Mac ZIP `db018b9f6685…`, DMG `695c4bb48d2c…`.
Anonymous latest-URL downloads of the DMG, ZIP, portable archive and
`release.json` matched. The updater contract, run against the live release,
offers 0.17.6 to a 0.17.5 app.

Before publication the notarized app was installed on the maintainer Mac.
`scripts/background-input.mjs` reported AppKit, Chrome and VS Code verified
live, and a `run_actions` batch in Calculator read back 6 × 7 = 42.

Open: the parity suite was not rerun for this version; a real updater apply
from an installed 0.17.5, a clean-machine permission flow and a
Desktop-managed install were not run; the two fixes made after the
independent reviewer's clearance were tested but not reviewed again; Windows
was not run on a real desktop. 0.17.0 through 0.17.5 have no record here;
their release notes on GitHub carry their qualification.

### 0.16.3 — published 2026-11-12

Frozen release source `0f0ee2342b9d58439f8c40c72a1fa2edddb45387`, runtime
`364c70a90c6a84e4`, published at 2026-11-12 08:04:22 UTC as Latest after a
draft whose 11 asset SHA-256 digests matched the local receipt. Exact-source
[three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/43179370347)
passed (macOS 559 pass / 29 skip, Linux 540 / 48, Windows 521 / 67 plus 12
controlled checks; zero failures) and
[CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/43179371578)
passed. The local `npm test` on the same tree: 588 tests, 567 pass, 0 fail,
21 platform skips (Docker available). The CI-built portable archive equals a
local `git archive` of the commit (`3f358a6e…`).

Apple accepted app `77ff7f3a-8cfa-434d-9758-f6ba8ef031cf` and disk image
`202e2342-1f76-4ada-8708-3c565e62abda`; both are stapled and Gatekeeper
`Notarized Developer ID`. Mac ZIP `ca4f14390dfc…`, DMG `cbeacf7fd017…`.
Anonymous latest-URL downloads of the DMG, ZIP, portable archive and
`release.json` matched `SHA256SUMS.txt`; the downloaded ZIP's app reports
0.16.3, stapled and accepted, and the downloaded DMG is stapled and accepted.

Contents: the four findings of the 0.16.2 installed acceptance that belong
to this repository (CW-8095 caret placement, CW-8096 dimmed covered cursor,
CW-8097 run-file phase) plus the cursor no longer gliding for an action
refused up front.

Notarized-build check on macOS 26.1: an isolated instance of the notarized
app (own state directory; the installed 0.16.2 helper was not touched)
reported 0.16.3 with Accessibility granted. In a disposable TextEdit
instance launched behind the person's work, a click at the end of line two
then `type`, and a click at the start of line three then `type`, put the
text at both points (`caret_offset` 33 and 40); foreground and key focus
did not change. Source checks before the freeze: the cursor panel at alpha
1 where the target was the top app window and 0.35 when the point was
reported covered; a `hit_test` refused for an unbound app left no panel.

Open: not run through a desktop-managed install (codewhale-app pins
0.16.2); a point covered by a real second app window not shown live; the
run-file fix not observed after a real managed update and without a test;
caret placement tried in TextEdit only. Everything open under 0.16.2
remains open.

### 0.16.2 — published 2026-11-11

Frozen release source `283e2d3cc0b51d3e1fc67abe0372e3c29506a7df`, runtime
`416cf8a9cb999971`, published at 2026-11-12 06:59:03 UTC as Latest after a
draft whose 11 asset SHA-256 digests matched the local receipt. Exact-source
[three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/43171433783)
passed (macOS 558 pass / 29 skip, Linux 539 / 48, Windows 520 / 67 plus 12
controlled checks; zero failures) and
[CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/43171434335)
passed. The local `npm test` on the same tree: 587 tests, 566 pass, 0 fail,
21 platform skips (Docker available). The CI-built portable archive equals a
local `git archive` of the commit (`3e533220…`).

Apple accepted app `7fff1bb6-0deb-44a4-86ee-315c675d0919` and disk image
`7cfcd562-92ec-48e3-95aa-ce90ac5e00a3`; both are stapled and Gatekeeper
`Notarized Developer ID`. Mac ZIP `0d242bc18879…`, DMG `6ee14955a835…`.
Anonymous latest-URL downloads of the DMG, ZIP, portable archive and
`release.json` matched `SHA256SUMS.txt`; the downloaded ZIP's app reports
0.16.2, stapled and accepted, and the downloaded DMG is stapled and accepted.

Contents: the agent cursor (PR 5, rebased from 0.12.0 across 178 commits),
global-point region screenshots (PR 16) and unknown-geometry raster binding
(PR 17), both by asto18089. An independent review of the cursor port found no
memory or safety defect; its findings fixed before the freeze were the
ungated hide sent to older helpers, a double glide on fallback clicks, a
fade-out race and a dead, name-matched occlusion exemption.

Isolated checks on macOS 26.1 against an ad-hoc instance of the same source
(own state directory; the installed helper was not touched): the helper
advertises `agent_cursor`; the cursor panel sat at layer 1000, 96 by 96,
centred on the posted point with sharing state none; a plain `screencapture`
of the region was byte-identical with and without it; show, hide then show
200 ms later, and hide left it present, present at the new point, and gone.
On the same two-display Mac `screencapture -R` gave identical bytes with no
`-D`, `-D 1` and `-D 2`, and a region on the second display came back at 1x.

Installed acceptance, 2026-11-11 (PST), macOS 26.1, CW-8094. codewhale-app
`63edd8dc` pins this release (ZIP digest checked against GitHub's asset
record). An unsigned development desktop package built from that commit was
installed at `/Applications/Codewhale.app`; from the owner's click on
Settings, Environments, "Set up Computer Use on this Mac" it retired the
managed 0.16.1 helper and installed this one at
`~/.codewhale/computer-use/Codewhale Computer Use.app`. That copy passes
`codesign --verify --deep --strict` and Gatekeeper (Notarized Developer ID),
and its live `hello` reports 0.16.2, runtime `416cf8a9cb999971`, managed phase
idle. The 0.16.2 MCP server from the desktop bundle then drove the installed
helper against a disposable TextEdit document opened with `activate:false`,
with Chrome frontmost throughout:

- `request_access`: accessibility `granted`, screen capture `ok`, standard
  approval, served by the installed app. A window screenshot through
  ScreenCaptureKit returned the real document, so Screen Recording works.
- One coordinate click bound to its `raster_id`: `ok`, `strategy: a11y`,
  `pointer_moved: false`, foreground unchanged.
- One typed edit of 30 characters: `verified: true`, window-routed events,
  foreground unchanged. A window-targeted `cmd+s` saved it and the bytes on
  disk contain the typed text.
- Agent cursor on that accepted click: the window server listed a helper
  window at layer 1000, 96 by 96, centred on the click point (581, 184), alpha
  rising to 1 within about 100 ms, sharing state none, fading out about 8 s
  later. With it up, the helper's window screenshot, the helper's display
  screenshot and a plain `screencapture` of the region all showed no cursor.

Found in that run:

- The click put the cursor and the focus on the text area but did not place
  the caret: the receipt says `action: AXFocused`, and the typed text landed
  at the start of the document, not at the clicked end of line two.
- The cursor is drawn at the target point even where another app's window
  covers the target window there (a browser overlapped the lower part of the
  TextEdit window, including the click point).
- `app-run.json` kept `managed.phase: "retired"` after the update completed,
  while the live `hello` and `app.json` said idle with no pending update.
- Sessions whose MCP server started before the swap keep 0.16.1 server code
  until they restart, so they send no cursor.

Not verified: nobody watched the cursor by eye (the evidence is the window
list, since the panel is excluded from capture by design); glide, drag,
scroll and the click ring; a signed desktop package and its updater path (the
install was a hand-replaced unsigned package, then the in-app setup); Intel.
Receipts: `CW/artifacts/cu-0162-installed-acceptance-20261111/`.

Open: a negative-origin display layout; with unknown geometry a screenshot
receipt still carries the previous `raster_id`; refused actions still glide
the cursor before the refusal (fixed on `main` after this release). Everything
open under 0.16.1 remains open.

### 0.16.1 — published 2026-11-05

Frozen release source `5b2466aef68de52aa1b46e58446135adeb850e7c`, runtime
`4c743d2017143416`, published at 2026-11-06 03:58:05 UTC as Latest after a
draft whose 11 asset sizes and SHA-256 digests matched the local receipt.
Exact-source [three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/42157461728)
passed (macOS 550 pass / 29 skip, Linux 532 / 47, Windows 513 / 66 plus 12
controlled checks; zero failures) and
[CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/42157460794)
passed. The local `npm test` on the same commit: 579 tests, 550 pass, 0 fail,
29 platform skips. The CI-built portable archive equals a local `git archive`
of the commit (`f649c65e…`).

Apple accepted app `67b4a529-ca64-4f0c-ad6c-283d1a412d2f` and disk image
`427a462f-22b7-452b-abb7-b80d43279918`; both are stapled and Gatekeeper
`Notarized Developer ID`. Mac ZIP `1b52342414a8…` (the archive codewhale-app
pins), DMG `93f5b43e1dc5…`. Anonymous latest-URL downloads of the DMG, ZIP,
portable archive, `release.json` and `SHA256SUMS.txt` matched, and the
downloaded DMG's app reports 0.16.1, stapled and accepted.

Installed acceptance on macOS 26.1: a Developer ID-signed Codewhale
0.10.3-beta.1 (codewhale-app `1273fc07`, unreleased Engine `1d3bbdf`)
installed the helper at `~/.codewhale/computer-use/Codewhale Computer
Use.app` and pinned ownership. tccd attributed capture to
`net.codewhale.computer-use`; Accessibility granted and Screen Recording ok;
the managed pin survived a macOS-initiated helper restart. Through the
reinstalled Codewhale plugin: ScreenCaptureKit window capture, Calculator
1234 × 56 = 69,104 by keys, TextEdit replace and save of 76 exact Unicode
bytes, `launched:false` for the person's running TextEdit, and `kill_app`
quitting only the task-launched Calculator. Claude Desktop and Claude Code
reached the same helper. Before the separate install, the nested build was
denied Screen Recording because tccd matched the outer Codewhale app's
code requirement; that is the reason for this release.

Open: fresh-machine, non-admin and desktop updater-apply qualification of
the managed install; a published Codewhale desktop carrying it; other macOS
versions, off-Space, live-lock, revocation and VoiceOver. Windows remains an
unsigned experimental preview and Linux experimental.

### 0.16.0 — published 2026-11-02

Product work follows [Cua Driver’s interface principles](CUA_PARITY.md): copied
observation refs, narrow discovery/views, explicit text semantics, one existing
host composition runtime and independently verified saved results. No upstream
code, runtime or dependency was imported. The full target cache and native
identity, consent, cancellation and unknown-delivery guards remain.

Two goal-only DeepSeek Calc runs on the final native source passed all saved
values, formula relationships, seven currency formats and fresh-process reopen.
The first took 510.857 seconds / 119 requests and revealed an invalid repeated-key
restriction in the task hook. After removing duplicate native argument validation,
the next passed in 452.323 seconds / 72 requests. These are functional passes;
efficiency parity is unproven. The frozen C5-corrected development Engine and
published Engine are separate evidence. Failed journeys remain recorded.

A same-workbook observation check replaced 21 empty rows with useful controls
at an 80-row limit, retaining identical full and explicit-role views and saved
bytes. Its JSON grew from 12,829 to 13,613 bytes. Fifty-one affected existing
checks passed. Current native controls also cover a safe unconfirmed-focus
refusal, successful keyboard/field-focus editing, saved formulas, fresh Calc
reopen and exact Unicode TextEdit save/reopen.

Frozen release source `369b6141bdee59dc11db71cfaa196ae951c56bb3`, runtime
`f40cba077ff48ba5`, published at 2026-11-02 13:29:14 UTC. Exact-source
[three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/41451335528)
and [CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/41451336089)
passed. Each source suite ran 579 checks: Mac 550 pass/29 skip, Windows 513
pass/66 skip, Linux 532 pass/47 skip, zero failures. Windows also passed 12
hosted control/desktop checks; this is not physical-device qualification.

The local first pass ran 579 checks: 541 pass, nine failures and 29 skips.
The failures exposed stale Kimi metadata, old surface/export expectations,
a too-long macOS socket path and a space-containing Node shebang fixture path.
After correction, the five affected existing files passed 50 checks with one
platform skip. Unchanged passing evidence was retained; the full suite was
not repeated locally. All 66 packaged runtime files and the native source
were unchanged by that metadata/test correction. No new tests/comments.

The universal bundle contains Node 24.21.0, serves 37 tools and a 4,084-byte
root guide; all 66 runtime files match the frozen commit. Apple accepted app
`14c6cf91-4ab6-4402-9f7f-5bf93d5fbefc` and DMG
`32c6fd8b-d1ac-4031-a9ad-37d171bd9401`; both are Developer ID signed,
stapled and Gatekeeper accepted. DMG mounted-content verification passed.
The release has 11 assets, each remote size/digest matching its local file;
anonymous DMG, portable plugin and release-receipt downloads also match.
A draft-tag API lookup returned 404 before publication; its shell continued
after that error, so remote asset verification completed after publication.
The ordering defect and successful verification are retained in the local
publication receipt. Subsequent steps stopped on failure.

The notarized helper and enabled/trusted user plugin are globally installed
as 0.16.0. An installed Codewhale/DeepSeek task saved 246 exact Unicode bytes in
25.795 seconds / six provider requests, then passed independent file and
fresh-process accessibility reopen checks. Both task documents were closed;
the operator replayed no task edits. One malformed model batch was rejected
with zero attempted steps/no input before its corrected batch. Model execution
recorded 1,578 observer samples, zero target-foreground samples and physical
keys. The installed CLI is 0.10.2 development (SHA256
`52f86af4e9cda0f740084f360e2de01adf8fa19366feb07e38bc5f12d78554dc`),
not a published Engine 0.10.3. Five unrelated plugin state records were
preserved. Previous app/plugin/state are retained on the SSD. The task's
temporary loopback API was stopped and its ephemeral token removed.

Existing open platform, fresh-machine, permission, accessibility and updater
gates remain open. No universal-model, whole-desktop coexistence, matched
speedup or other-platform parity follows from these scoped observations.

### 0.15.0 — published 2026-11-01

Runtime fingerprint `2122f72b798af700`. The candidate adopts retained native
AX identity and the exact native-window bridge from the principles in
[the agent-desktop comparison](AGENT_DESKTOP.md), alongside the previously
landed Phase 3 runtime/input work and bounded MCP stdin framing.

Matched old/new AppKit observations established the stale-reference defect and
refusal with unchanged action counters. A fresh target remained usable. Native
object movement, reordering and owner restart had separate controls. TextEdit
completed a task-owned UTF-8 edit/save/close/reopen/read/close workflow through
the packaged MCP/helper path; the saved 87 bytes matched independently. This
found and repaired multiline value persistence and reopened-window routing.
Electron hover, pointer drag and HTML5 drop used fresh observations and
independent renderer effects. These are deterministic operator-driven
workflows, not unconstrained model-planning or broad coexistence qualification.

Published as latest at 2026-11-02 05:52:57 UTC (November 1 locally) from
`ec3bbb6821deb343758437f43312bd67d755157e`. Final local validation: 579 tests,
550 pass, zero failures, 29 platform skips; dependency audit and receipt
hygiene were clean. [Three-platform CI](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/41395752035)
and [CodeQL](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/41395751080)
passed on that exact source. All 66 packaged runtime files match it; the
universal bundled Node 24.21.0 served 38 tools and a 4,056-byte guide.

Native and workflow receipts were collected on `edd5900a33dd0085`. The final
runtime retains the same native source; its later change adds refusal of a
missing pointer target before the dedicated input owner starts. The unchanged
TextEdit and native-identity paths reuse those receipts. Final source/package
checks above cover `2122f72b798af700`; they are separate proof levels.

Apple accepted app submission `e37de165-ed08-4dc5-84e2-403a6e7d11bc` and
DMG submission `0e61c5d1-878c-4193-a9ec-2d00ca81616d`; both are signed,
stapled and Gatekeeper accepted. The DMG passed its mounted-content check.
[Release 0.15.0](https://github.com/codewhale-hq/codewhale-cu-plugin/releases/tag/v0.15.0)
contains 11 assets with matching remote sizes and SHA-256 digests. Anonymous
DMG, portable archive and release-receipt downloads match. The portable tar
matches the frozen git archive and the unsigned Windows preview identifies
the same source. Marketplace catalog `1db8c84` selects 0.15.0. This release
operation did not replace the installed 0.14.0 development helper/plugin. A later
founder-requested global 0.15.0 installation and real DeepSeek saved-document
qualification are recorded in [the post-install observations](AGENT_DESKTOP.md#end-to-end-efficiency-after-installation); local source patches remain separate
from the published release. Earlier invalid
argument, stale-oracle, response-budget, stale-snapshot and interrupted trials
are retained separately from accepted outcomes. No new tests or code comments
were added. Off-Space capture, live lock, other macOS versions, permission
revocation, fresh-machine/non-admin upgrades, VoiceOver and updater-apply
qualification remain open. Windows is an unsigned experimental preview;
Linux remains experimental.

### 0.14.0 — published 2026-10-31

Frozen release source: `8c9ed973fbb215a821b6f19c2410dbd26bb713b6`, runtime
fingerprint `94e2d6a55cff70e0`. Phase 2 commits `fa873d4` / `3a9336a` add
the resident agent, background menu focus release, self-activation recovery,
window-change receipts, locked-screen refusal, launch waits and new capture
routes. `60105e2` fixes read-only backup cleanup and setup guidance.

Final local validation: 580 tests, 551 pass, 0 fail, 29 platform skips;
dependency audit found no vulnerabilities and receipt hygiene was clean.
[Exact-commit CI run 41245842096](https://github.com/codewhale-hq/codewhale-cu-plugin/actions/runs/41245842096)
passed on Ubuntu, macOS and Windows. All 65 packaged runtime files match
the frozen source. Universal launcher, native helper, practice app and Node
24.21.0 include arm64 and x86_64. The bundled Node served 38 MCP tools and
the 4,069-byte guide without UI input.

Apple accepted app submission `9a043925-25eb-4b42-97ab-115f766180f6` and
DMG submission `eefeea72-ed5c-420e-8443-11646588b93e`; both are Developer
ID signed, stapled and accepted by Gatekeeper. The finished DMG passed its
read-only mounted-content check. GitHub release ID `430211759`
contains all 11 assets, each size and SHA-256 matching its local file.
The CI-produced portable archive matches the frozen git archive byte-for-byte.
Published as latest at 22:34:24Z after the founder-authorized installed test.
Anonymous portable archive, release receipt and DMG downloads match their
published digests. The live setup page offers the 0.14.0 DMG and ZIP.

The notarized helper is installed globally at
`/Applications/Codewhale Computer Use.app`, build `94e2d6a55cff70e0`, with
bundled Node. Older installed CU versions and the stale runtime cache were
removed; the old per-user app path resolves to this same global app. The
Engine lists one enabled, trusted, user-scope 0.14.0 plugin with 38 tools.

Native installed-helper checks passed 15/16: capture, text, click, drag,
chord, cursor preservation and refusals passed; a macOS system alert
interrupted the foreground baseline. After the person cleared it, a real
Codewhale 0.10.2 (`f510a59d94ab`) run using DeepSeek `deepseek-flash` typed
Unicode text, pressed Apply and verified the result. An independent fixture
oracle confirmed the exact text; 1,460 desktop samples over 23.85 s recorded
zero cursor movement and zero foreground changes. The first model attempt
had a restricted test allow-list without discovery; adding `tool_search`
enabled the normal deferred tools. No product code changed during these checks.

Off-Space capture, a live locked screen, Electron, other macOS versions and
inherited permission-revocation, non-admin upgrade, VoiceOver/keyboard and
real updater-apply gates remain unqualified. Windows is an unsigned
experimental preview; Linux remains experimental.

### 0.13.1 — published 2026-10-31

Published from `bd27f14` (runtime fingerprint `22524e2b57f414db`). Background
input no longer makes the target the front process: keys, chords, typing,
pixel clicks, drags and scroll are posted to the target's process with a
window focus record, and context menus are the one measured exception (a
background menu takes key focus; it is held at most 6 s and closed with
Escape). Exact-commit CI run 41240109169 passed on Ubuntu, macOS and Windows;
local `npm test` 580 tests, 551 pass, 0 fail, 29 platform skips. Apple accepted
the app (`4f4c079f-7703-4188-83a7-47c99a2fc2b9`) and disk image
(`8ec068ea-3b57-41a5-abe9-8312ddb627a1`), both stapled. The installed
notarized helper, measured with a key-focus watcher while the person was
actively using the Mac (HID idle 0 s), showed zero key-focus or front changes
for every non-menu action: installed-helper checks 15/16 (pointer-unmoved
failed because the person moved the mouse), no-lease proof 12/13 (the menu
step refused `user_busy` because the person was active), separate-Chrome
proof 10/10. After publication, anonymous downloads of `computer-use.tar.gz`,
`release.json` and the DMG matched the receipts, and the plugin installed from
the `releases/latest` marketplace URL in an isolated home. Not qualified:
Electron fixtures, other macOS versions, the background-menu key-focus guard,
and the items still open from 0.13.0.

### 0.13.0 — published 2026-10-31

Published from `8dfb783` (runtime fingerprint `9e0a62f22d68af92`). Exact-commit
CI run 41235898223 passed on Ubuntu, macOS and Windows; local `npm test` 581
tests, 552 pass, 0 fail, 29 platform skips at the parent `389f1d1`. Apple
accepted the app (`10d47cb5-3ad2-4f3b-a42b-26735d5fefd4`) and disk image
(`e47b4341-5d22-44f5-9a0b-db4d86c640af`), both stapled, Gatekeeper `Notarized
Developer ID`. The app installed from the release ZIP over the previous build
kept its grants and passed 16/16 installed-helper checks against disposable
fixtures, launched with the bundled Node; a Claude Code session drove
Calculator in the background through it. After publication, anonymous
downloads of `computer-use.tar.gz`, `release.json` and the DMG matched the
receipts, and the installed engine (`785f7d0d4458`) installed the plugin from
the `releases/latest` marketplace URL in an isolated home. Not qualified:
input refusal after a mid-session permission revocation, non-admin
/Applications upgrade, VoiceOver/keyboard review, a person typing during a
front lease, other macOS versions, and the updater apply from an installed
0.12.0.

Earlier source-candidate record, 2026-10-26: The independently installed plugin and signed
native helper are separate from Engine packaging.

- The host-pairing runtime checks passed **50/50** existing cases. After the
  native presentation changes, the existing consent and human-control suites
  passed **38/38**. These checks exercise refusals, session isolation,
  cancellation, saved exclusions and host revocation; they do not prove native
  input on every application or platform.
- A signed universal candidate on one maintainer Mac received actual human
  Touch ID/password approval, performed Unicode input, click, scroll and app
  capture, and recorded **115 observer samples with no pointer or foreground
  changes**. Saved access survived a helper restart and a new MCP process.
  Human revocation then removed saved access. Temporary approvals were revoked.
- The subsequently simplified native window was rebuilt and inspected at idle
  and in Settings. Previous revoked connections are hidden by default. The
  optional practice check completed input and capture with no pointer or
  foreground change, using only its owned process and no saved host grant.
- Remaining qualification includes the revised active controller and approval
  panel, keyboard/screen-reader behavior, small-display layout, the full frozen
  source suite and three-platform CI, notarized release assets, ordinary plugin
  installation in the released Engine, and the published website/download path.
  The earlier live host-trust receipt is not a blanket qualification of the
  later presentation changes.

### 0.12.0 — release qualification, 2026-09-22

The agent gets its own pointer on macOS: every click, hover, drag and scroll
is a window-routed event record addressed to the bound app's window, in both
background and `activate:true` modes, and the helper refuses any request to
drive the person's cursor (`real_pointer_refused`). Also ships the S3
shared-computer attach mode and the safety floor recorded in the CHANGELOG.

- Local source suite at the release commit `8435692`: **405 tests, 388
  passed, 0 failed, 17 platform skips**; receipt hygiene
  (`node scripts/check-receipts.mjs docs parity/results`) clean.
- Hosted CI on the release commit: three-platform run 35806096151 success
  (ubuntu, macos, windows). The Windows preview asset is that run's artifact.
- Live pointer check against an installed build of this source on the
  maintainer Mac, `activate:true`, the bundled practice window: a raw click
  (accessibility skipped) delivered Apply; hover, drag, scroll and the click
  reported `strategy:"window-record"`, `pointer_moved:false`; 133 samples of
  the real cursor during the run stayed within a 10 px box at the person's
  resting hand and never came within 421 px of any agent target. The practice
  window's own pointer counter was inconclusive because it counts any
  sub-pixel movement of a hand on the mouse.
- **Signed build:** universal (arm64 + x86_64) launcher and bundled Node
  24.21.0, `Developer ID Application: Hunter Bown (5RDNSHA5TY)` under the
  hardened runtime; all 50 packaged runtime files are byte-identical to the
  release commit; bundled plugin reports 0.12.0.
- **Notarization: complete.** Apple accepted app
  `57e98ea7-750d-4260-a9f1-dd2aa3ab29a6` and disk image
  `589fd26e-e2e1-4ee6-9080-c0aa5ea7d5a6`; both stapled; Gatekeeper assesses
  both as `source=Notarized Developer ID`.
- **Publication: performed.** `v0.12.0` is tagged on
  `843569235f15` and published as the latest release with 11 assets; the
  marketplace mirror is `c1aa7a9221455145758872e9b3d0458ec5cd02da`. Details
  in §5.

Windows and Linux raw pointer input is unchanged and still shares the
desktop; every open gate recorded for 0.11.2 stays open.

### 0.11.3 — release qualification, 2026-09-21

Protocol-conformance patch over
[v0.11.2](https://github.com/Hmbown/codewhale-cu-plugin/releases/tag/v0.11.2):
the MCP server answers `resources/templates/list` with an empty template list
instead of `-32601`, so a host that probes the method because the advertised
`resources` capability implies it stops recording a discovery warning at the
start of every session. The capability advertisement and every existing method
are unchanged; the dispatcher still refuses genuinely unknown methods. Users
on 0.11.2 lose no capability — the warning was log noise — but they keep seeing
it, because the installed bundle predates this fix.

- Local source suite at the 0.11.3 source commit: **383 tests, 366 passed,
  0 failed, 17 platform skips** in the CI ad-hoc signing posture
  (`CODEWHALE_CU_SIGN_IDENTITY=-`); receipt hygiene
  (`node scripts/check-receipts.mjs docs parity/results`) clean. Every skip is
  a Windows-PowerShell gate; the Docker-desktop tests ran against a live
  daemon.
- Hosted CI runs the same suite on macOS, Ubuntu and Windows for this commit.
- Fix verification against a rebuilt and installed bundle: `initialize`,
  `resources/templates/list`, `resources/list`, `resources/read`,
  `tools/list` and `skills/list` answered over stdio; a genuinely unknown
  method still returned `-32601`; a fresh interactive session logged no
  `resources/templates/list` warning, where the previous build logged one at
  connect.
- **Signed candidate: built and verified** from the release commit
  (`4968228`) — universal (arm64 + x86_64) launcher and bundled Node 24.21.0,
  `Developer ID Application: Hunter Bown (5RDNSHA5TY)` under the hardened
  runtime, `codesign --verify --deep --strict` valid, bundled plugin reports
  0.11.3. That candidate's MCP surface answered `initialize`,
  `resources/templates/list` (an empty list, no error), `resources/list`,
  `resources/read`, `tools/list` and `skills/list` over stdio, and a genuinely
  unknown method still returned `-32601`.
- **Notarization: complete.** The App Store Connect Team Issuer ID was
  recovered on the maintainer Mac and a `codewhale-cu` notarytool keychain
  profile now authenticates (`xcrun notarytool history` returns this team's
  submission history). Apple accepted both submissions —
  app `eeed7947-6ffd-4ae5-aa7e-d76e39029a5f` and
  disk image `ed5e88e0-88df-4e52-be9a-3bccb51f596f` — and both are stapled.
  Gatekeeper now assesses the app and the disk image as
  `source=Notarized Developer ID`. The 46 packaged runtime files are
  byte-identical to canonical source.
- **Publication: performed.** `v0.11.3` is tagged on
  `b06279b67abb856fcfab289d06120910fe7e85ff` and published as the latest
  release with 11 assets; the marketplace mirror is
  `1ad65160c63f92042243c522fea4a47cff717481`. Details in §5.

Windows and Linux are untouched by this patch and carry their 0.11.2
qualification; every open gate recorded there stays open.

### 0.11.2 — release qualification, 2026-09-19

The publication pass includes macOS background-focus refusal, verified Linux
semantic edits, orderly Docker restart, and Windows identity/input/packaging
hardening. Exact source, hosted CI and signed asset hashes are recorded in the
release assets. Windows is an unsigned experimental preview; no Windows
production-readiness or full Codex parity claim is made.

A real DeepSeek Engine trial observed, edited Unicode text, applied once and
verified the isolated GTK result. Core checkpoint14c64b5bdc additionally stopped
a pending write in0.373seconds, rejected a late approval, and reconnected after
Runtime restart without replay. These are isolated Linux/checkpoint receipts,
not physical Mac coexistence or final installed Core evidence. The final Core
installation is a separately coordinated check.

The older candidate qualification below is retained as historical evidence.


- Local source suite: **358 passed, 0 failed, 15 platform skips**.
  After switching foreground revalidation to the existing live WindowServer
  identity check, the focused native/cancellation suite passed **71/71**.
- Fixes: initialize typing's optional focus lease, refuse `user_busy` when
  the hardware-input quiet window never arrives, revalidate foreground before
  key-down, and include the Docker context/lockfile in app bundles.
- The new busy/idle/cancel checks use the real native wait with a simulated
  hardware clock. They do not prove coexistence with an actively typing user.
- Source version and all manifests are 0.11.2. The older local notarized
  0.11.1 candidate does not contain this source; never publish it as this fix.
- Publication remains pending exact-source artifact/CI receipts and the
  applicable human qualification below. The latest published installer before this publication pass was 0.6.0;
  no complete Codex parity is claimed.

### 0.6.0 — window-routed background pointer and web-area traversal

- Source suite at commit `e52a124f832f340330fd522cefc52e50363a8a96`:
  **260 passed, 0 failed, 15 platform skips**; darwin-aqua parity suite
  **28/28 tasks × 5 reps** (run `darwin-aqua-2026-09-15T15-45-34-087Z`,
  pointer drift 0 px, operator foreground preserved).
- Public build: produced 2026-09-15 from that commit on `main`. Signed with
  "Developer ID Application: Hunter Bown (5RDNSHA5TY)" under the hardened
  runtime; universal (arm64 and x86_64); bundled Node 24.21.0; macOS 13.5+.
- Notarization: submission `3f76ab14-74ff-4650-b668-1bb3ecefb795` Accepted;
  ticket stapled; `codesign --verify --deep --strict` ok; `spctl` accepted
  with source "Notarized Developer ID". Receipt:
  [releases/0.6.0.json](releases/0.6.0.json).
- Archive: `Codewhale-Computer-Use-0.6.0-macos-universal.zip`, 79,766,090
  bytes, SHA-256
  `c8f25537a16287d5397cb0c938e759746904d040edb2cd842bd6963c44a77ea2`.
- Disk image: `Codewhale-Computer-Use-0.6.0-macos-universal.dmg`, 88,300,064
  bytes, SHA-256
  `20d63bf43e40b9eaff97ab7294edc7296cf3d8317e1fd5f90c6b9f99b17a876c`;
  submission `27d89e49-4551-4b0e-aaa3-3245d56e989f` Accepted, stapled.
- Open gates, carried forward and recorded as open: clean-machine install
  with fresh Accessibility and Screen Recording grants; a model-driven task
  through an installed Codewhale Engine; the non-admin Applications-directory
  update; the real post-publication **Check for updates…** path from an
  installed older notarized build.

### 0.5.0 — stateful waits and persistent SSH sessions

- Source suite at commit `b25f11c8673667329af2d9172aa57b153b9cc49d`:
  **258 passed, 0 failed, 15 platform skips**; live smoke on the maintainer
  Mac 23/23 (`receipts/smoke-2026-09-15T04-13-17-742Z.json`).
- Public build: produced 2026-09-15 from that commit on `main`. Signed with
  "Developer ID Application: Hunter Bown (5RDNSHA5TY)" under the hardened
  runtime; universal (arm64 and x86_64); bundled Node 24.21.0; macOS 13.5+.
- Notarization: submission `bd1180c2-4661-401e-a5e5-4188917196d0` Accepted;
  ticket stapled; `codesign --verify --deep --strict` ok; `spctl` accepted
  with source "Notarized Developer ID". Receipt:
  [releases/0.5.0.json](releases/0.5.0.json).
- Archive: `Codewhale-Computer-Use-0.5.0-macos-universal.zip`, 79,730,597
  bytes, SHA-256
  `b5688ccbe117b23a533251275abc84a63ed397c20c5ba0dd87addd832133124a`.
- Disk image: `Codewhale-Computer-Use-0.5.0-macos-universal.dmg`, 88,260,407
  bytes, SHA-256
  `56aa7097e5ad57d6b4d37539750f71adb0d9713731a975930c442473b659b269`;
  submission `cc2fd378-84d8-4992-b0c8-5bd9b7db9885` Accepted, stapled.
- Open gates, carried forward and recorded as open: clean-machine install
  with fresh Accessibility and Screen Recording grants; a model-driven task
  through an installed Codewhale Engine; the non-admin Applications-directory
  update; the real post-publication **Check for updates…** path from an
  installed older notarized build.

### 0.4.0 — macOS beta

- Source suite at commit `249ae77fad9162c2af11d5460d91b2b5b909c06c`:
  **245 passed, 0 failed, 15 platform skips**. The hosted CI workflow runs the
  same suite and the receipt hygiene check on macOS and Ubuntu runners.
- Public build: produced 2026-09-13 from that commit on clean `main`. Signed
  with "Developer ID Application: Hunter Bown (5RDNSHA5TY)" under the hardened
  runtime; universal (arm64 and x86_64); bundled Node 24.21.0; macOS 13.5+.
  The build scripts ran with Node v25.8.0 on the maintainer Mac, while CI pins
  Node 22.
- Notarization: submission `08f574c9-e4d7-4ff7-b7e1-431136fd4262` Accepted;
  ticket stapled; `codesign --verify --deep --strict` ok; `spctl` accepted with
  source "Notarized Developer ID". Receipt:
  [releases/0.4.0.json](releases/0.4.0.json).
- Archive: `Codewhale-Computer-Use-0.4.0-macos-universal.zip`, 79,725,412
  bytes, SHA-256
  `753565134e9fa36ac1435b64af0613d4df8195503bad56b93c80fdee0df6a637`.
- Disk image: `Codewhale-Computer-Use-0.4.0-macos-universal.dmg`, 88,254,027
  bytes, SHA-256
  `3ee12be851a9f7a2feb43fa55eea0abbd5ea9ffc83472b20ccb2d0dab7aae4d8`;
  submission `0416455e-1798-4397-b0d0-c9b1bf5cb8dd` Accepted, stapled,
  `spctl --type open` accepted.
- Local install: the notarized 0.4.0 app was installed over the notarized
  0.3.1 app in the maintainer's `~/Applications` through `install-app.mjs`;
  Gatekeeper assessed the installed bundle as Notarized Developer ID.
- Open gates, carried forward from 0.3.1 and recorded as open: clean-machine
  install with fresh Accessibility and Screen Recording grants; a model-driven
  task through an installed Codewhale Engine; the non-admin
  Applications-directory update; the real post-publication
  **Check for updates…** path from an installed older notarized build.

### 0.3.1 — macOS beta

- Source suite at commit `9f6c39f738c0d8e8dcc93af11af5e00d19081b60`:
  **240 passed, 0 failed, 15 platform skips**. The hosted CI workflow runs the
  same suite and the receipt hygiene check on macOS and Ubuntu runners.
- Public build: produced 2026-09-13 from that commit on clean `main`; all 33
  packaged runtime files are byte-identical to it. Signed with
  "Developer ID Application: Hunter Bown (5RDNSHA5TY)" under the hardened
  runtime; universal (arm64 and x86_64); bundled Node 24.21.0; macOS 13.5+.
  The build scripts ran with Node v25.8.0 on the maintainer Mac, while CI pins
  Node 22.
- Notarization: submission `769ff14d-ee5c-4db5-a3b9-f733c2743e6e` Accepted;
  ticket stapled; `codesign --verify --deep --strict` ok; `spctl` accepted with
  source "Notarized Developer ID". Receipt:
  [releases/0.3.1.json](releases/0.3.1.json).
- Archive: `Codewhale-Computer-Use-0.3.1-macos-universal.zip`, 79,720,031
  bytes, SHA-256
  `76752d33fff60d62b5445452e5a7f21396eb5aace6dbf632fc2a172f75e4720a`.
- Signed native build (earlier 0.3.1 candidate on the same Mac): the menu-bar
  owner crash and reopen check passed with isolated state. The human-control
  fixture has request deadlines, channel-error handling and bounded teardown;
  its focused checks pass on macOS. Windows execution remains unqualified.
- Updater apply (earlier 0.3.1 candidate on the same Mac): the notarized 0.3.1
  build replaced an installed notarized 0.3.0 app through the real apply step.
  The previous bundle was retained, the helper restarted with controls
  stopped, and all 33 runtime files plus the 3 native executables in the
  installed bundle matched the build.
- Open gates, recorded as open: clean-machine install with fresh Accessibility
  and Screen Recording grants; a model-driven task through an installed
  Codewhale Engine; the non-admin Applications-directory update; the real
  post-publication **Check for updates…** path from an installed older
  notarized build.

### 0.3.0 — notarized locally, never published

The whale identity, native setup panel, permission actions, background check,
human Pause/Stop, bundled Node and verified-update path were implemented here.
The universal macOS archive was Developer ID signed and **Apple notarization
was accepted**; stapling, signature verification and Gatekeeper assessment
passed. The archive name, size, digest and notary submission are recorded in
[releases/0.3.0.json](releases/0.3.0.json). Verification accepts the notarized
Codewhale app and rejects a differently signed app.

The owned practice workflow verified the edit, Apply result and app
screenshot; 720 samples recorded zero foreground-app changes and zero pointer
changes. The installed setup-panel trial also verified edit/capture but
reported background isolation as inconclusive when movement occurred. Both
outcomes are retained; see [the reproducible demo](DEMO.md).

The installed notarized helper also passed the two-trial MCP check: 173
samples without foreground/pointer interference, then 212 samples around a
deliberate app switch during held input. The original target received key-up
after the switch; the decoy's contents/input counters and the pointer stayed
unchanged, with no focus reclaim. The standalone observer services the
NSWorkspace run loop so foreground changes are live; earlier watch-probe
receipts without that fix are superseded. See
[the opt-in command](DEMO.md#verify-an-installed-helper-through-mcp).

### Earlier development candidate (0.2.1)

- macOS repeated tasks: broad 26-task run 129/130; corrected dynamic fixture
  5/5; file upload 5/5; all three runs preserved in the matrix.
- Native and public-browser comparisons: 5/5 on each tool surface for each
  named workflow; different response shapes and browser engines, so no general
  speed or full parity claim.
- Installed helper: session protocol 2, Developer ID identity and hardened
  runtime verified; existing Accessibility and screen capture grants retained
  across a signed reinstall.
- Gatekeeper rejected that candidate; it had no notarization acceptance.
- Text observations: saved app-state payload 67% smaller with all app nodes
  and nonempty values retained. Local OCR passed on a generated image and a
  real background app-window capture, with no remote inference.
- Codewhale's built-in plugin review, trust, enable and task navigation were
  observed in a packaged internal build; a release-host model-triggered
  look/act/verify turn remains open.
- Non-Retina/mixed displays, Windows, Wayland, HarmonyOS, SSH and fresh
  external MCP hosts remain explicitly unqualified.

Use [the distribution workflow](DISTRIBUTION.md) to qualify the exact signed
bundle with an existing Apple notary Keychain profile. Do not describe a
signed local installation as a notarized public release. Track remaining
acceptance in this repository's issues; no private screenshots or raw desktop
receipts belong in a public issue.

## 1. Automated verification (all hosts that release)

| step | command | result |
|---|---|---|
| Unit tests | `npm test` | e52a124 on macOS: 260 passed, 0 failed, 15 platform skips |
| Parity suite | `npm run parity` (each supported platform) | `receipts/parity/darwin-aqua-2026-09-15T15-45-34-087Z` — 28/28 × 5 reps |
| Parity suite, isolated | `npm run parity -- --isolated` | not run this cycle; aqua session run recorded above |
| Matrix regenerated | `npm run parity:matrix -- --run <dir> [--run <dir>...]` | `docs/PARITY_MATRIX.md` regenerated against `darwin-aqua-2026-09-15T15-45-34-087Z` |
| Model comparison eligibility | `npm run parity:matrix -- --model-trials <trial-dir> --out <report-dir>` | complete valid fixture outcomes, exclusions retained; see `docs/PARITY.md` |
| Receipt hygiene | `node scripts/check-receipts.mjs parity/results docs` | clean |
| README claims match matrix | manual read of `docs/PARITY_MATRIX.md` vs README claims | ok / diff noted |

## 2. Bundle verification (macOS only — record "unavailable" elsewhere)

| step | command | result |
|---|---|---|
| Build app bundle | `node scripts/prepare-node-runtime.mjs && node scripts/build-app.mjs --platform macos --node-runtime dist/node` | e52a124: built and Developer ID-signed (hardened runtime, universal, Node 24.21.0) |
| Verify signature | `node scripts/verify-bundle.mjs dist/macos/"Codewhale Computer Use.app"` (runs `codesign --verify --deep --strict`, `codesign -dv`, `spctl --assess --type execute`) | e52a124: codesign ok, identifier net.codewhale.computer-use, team 5RDNSHA5TY; spctl rejected before notarization, accepted (Notarized Developer ID) after |
| Notarize and package | `node scripts/package-macos.mjs --notary-profile <profile>` | e52a124: notarized:true, submission 3f76ab14-74ff-4650-b668-1bb3ecefb795 Accepted, stapled; archive 79,766,090 bytes, sha256 c8f25537a16287d5397cb0c938e759746904d040edb2cd842bd6963c44a77ea2 |
| Disk image | `node scripts/package-dmg.mjs --notary-profile <profile>` | e52a124 app, 2026-09-15: dmgbuild layout (app, Applications shortcut, branded background), Developer ID signed, submission 27d89e49-4551-4b0e-aaa3-3245d56e989f Accepted, stapled; 88,300,064 bytes, sha256 20d63bf43e40b9eaff97ab7294edc7296cf3d8317e1fd5f90c6b9f99b17a876c |

## 3. Permission flow (manual on macOS)

| step | result |
|---|---|
| Clean install: install app, connect host, `request_access` shows Accessibility + Screen Recording granted to the app | |
| Upgrade: rebuild/reinstall over a granted install, verify TCC grants persist for the same bundle identity | |
| Revoke + re-grant: remove grants in System Settings, verify `request_access` reports them missing and the next call fails closed | |
| Notarized update: after publication, from an installed older notarized build, **Check for updates…** offers exactly **Install 0.3.1…**, downloads the GitHub asset, verifies the digest, keeps the previous bundle and restarts with controls stopped | | After publication (2026-09-13): the updater contract was exercised against the live release from a 0.3.0 identity and offers exactly `Install 0.3.1…` with the canonical URL, GitHub digest and size; the real apply from an installed notarized 0.3.0 is still open | Model-driven task: a Codewhale Engine task observes, acts and verifies through the installed helper | |

## 4. Cross-references

- The `issue` tags in `parity/tasks.json` group acceptance themes: #1
  reproducible parity evidence, #2 coordinate/element targeting, #3 input
  fidelity, #4 raster binding, #5 cancellation/stop, #6 permission probe and
  fail-closed behaviour, #7 this checklist, #8 documentation. They are theme
  labels, not links to issues in this repository.
- Matrix: `docs/PARITY_MATRIX.md` — every "untested" platform row must also
  appear in `docs/LIMITATIONS.md`.
- Suite usage: `docs/PARITY.md`.

## 5. Final actions — human-only, never scripted

- [x] **Publish release** — v0.17.6 published 2026-12-21 (PST) at Hunter Bown’s direction ("Publish 0.17.6") by Claude Opus 5.6 from the authenticated maintainer session. Tag `4502243`, runtime `f3a09ab353447777`; exact-source three-platform CI 50971097568 and CodeQL 50971095733 passed; app/DMG notarized, stapled and Gatekeeper accepted; all 11 asset digests verified on the draft before publication and anonymous downloads verified after.
- [x] **Publish release** — v0.16.3 published 2026-11-12 at Hunter Bown’s direction ("Release 0.16.3") by Claude Fable 5.2 from the authenticated maintainer session. Tag `0f0ee23`, runtime `364c70a90c6a84e4`; exact-source three-platform CI 43179370347 and CodeQL 43179371578 passed; app/DMG notarized, stapled and Gatekeeper accepted; all 11 asset digests verified on the draft before publication and anonymous downloads verified after.
- [x] **Publish release** — v0.16.2 published 2026-11-11 (PST) at Hunter Bown’s direction ("release an updated version") by Claude Fable 5.2 from the authenticated maintainer session. Tag `283e2d3`, runtime `416cf8a9cb999971`; exact-source three-platform CI 43171433783 and CodeQL 43171434335 passed; app/DMG notarized, stapled and Gatekeeper accepted; all 11 asset digests verified on the draft before publication and anonymous downloads verified after. No installed end-to-end task preceded publication; one ran afterwards the same day (see 0.16.2 above).
- [x] **Publish release** — v0.16.1 published 2026-11-05 (PST) at Hunter Bown’s direction ("Yes, release it") by Claude Opus 5.5 from the authenticated maintainer session. Tag `5b2466a`, runtime `4c743d2017143416`; exact-source three-platform CI 42157461728 and CodeQL 42157460794 passed; app/DMG notarized, stapled and Gatekeeper accepted; all 11 asset digests verified on the draft before publication and anonymous downloads verified after.
- [x] **Publish release** — v0.16.0 published 2026-11-02 at 13:29:14Z at Hunter Bown’s explicit direction to release the CU update. Tag `369b614`, runtime `f40cba077ff48ba5`; exact-source three-platform CI 41451335528 and CodeQL 41451336089 passed. App/DMG signed, notarized, stapled and Gatekeeper accepted. All 11 remote asset hashes and anonymous DMG/plugin/receipt downloads match. Installed global Codewhale/DeepSeek save/reopen passed; remaining limits and the publication-order defect are recorded above.

- [x] **Repository visibility change** — public since 2026-09-13 (human).
- [x] **Publish release** — v0.3.1 published 2026-09-13 by Hunter Bown (human); tag on `44bf9fcde4bebacf3d69d03d08972ba02b0d1bc5`; anonymous download verified (size 79,720,031, SHA-256 match, Gatekeeper accepted as Notarized Developer ID, stapled ticket valid).
- [x] **Publish release** — v0.4.0 published 2026-09-13 (PDT) at Hunter Bown's direction (GitHub release created and published by Claude Fable 5.1 from the human's authenticated `gh` session); tag on `e03e206b50ca5e52e72042e126d7afd08e85d49e`; GitHub's asset digests match the receipt (zip 753565134e9f…, dmg 3ee12be851a9…); anonymous download of `release.json` verified.
- [x] **Publish release** — v0.5.0 published 2026-09-15 (PDT) at Hunter Bown's direction (GitHub release created and published by Devin from the human's authenticated `gh` session); tag on `8a7b7dd`; GitHub's asset digests match the receipt (zip b5688ccbe117…, dmg 56aa7097e5ad…).
- [x] **Publish release** — v0.6.0 published 2026-09-15 at Hunter Bown's direction (GitHub release created and published by Devin from the human's authenticated `gh` session); tag on `c9d36d9`; GitHub's asset digests match the receipt (zip c8f25537a162…, dmg 20d63bf43e40…); anonymous `release.json` download verified.
- [x] **Publish release** — v0.11.3 published 2026-09-21 (PDT) at Hunter Bown's direction (GitHub release created and published by Claude Opus 5 from the human's authenticated `gh` session); tag on `b06279b67abb856fcfab289d06120910fe7e85ff`; exact-head three-platform CI run 35678169352 success (ubuntu, macos, windows); Apple accepted app `eeed7947-6ffd-4ae5-aa7e-d76e39029a5f` and disk image `ed5e88e0-88df-4e52-be9a-3bccb51f596f`, both stapled and Gatekeeper `Notarized Developer ID`; all 11 GitHub asset digests match the local receipt (zip 409ed976f58e…, dmg ddbbd037763b…); marketplace mirror `1ad65160c63f92042243c522fea4a47cff717481`.
- [x] **Publish release** — v0.12.0 published 2026-09-22 (PDT) at Hunter Bown's direction (GitHub release created and published by Claude Opus 5.5 from the human's authenticated `gh` session); tag on `843569235f15`; exact-head three-platform CI run 35806096151 success (ubuntu, macos, windows); Apple accepted app `57e98ea7-750d-4260-a9f1-dd2aa3ab29a6` and disk image `589fd26e-e2e1-4ee6-9080-c0aa5ea7d5a6`, both stapled and Gatekeeper `Notarized Developer ID`; all 11 GitHub asset digests match the local receipt (zip b3a8afe60604…, dmg 65957a23b541…); anonymous latest `release.json` download verified; marketplace mirror `c1aa7a9221455145758872e9b3d0458ec5cd02da`.
- [x] **Publish release** — v0.13.0 published 2026-10-31 (PDT) at Hunter Bown's direction (GitHub release published by Claude Opus 5.5 from the human's authenticated `gh` session); tag on `8dfb783047eeb1055c6a2d28a0952018ae0f3ffb`; exact-head three-platform CI run 41235898223 success; Apple accepted app `10d47cb5-3ad2-4f3b-a42b-26735d5fefd4` and disk image `e47b4341-5d22-44f5-9a0b-db4d86c640af`, both stapled and Gatekeeper `Notarized Developer ID`; all 11 GitHub asset digests match the local receipt (zip 150e3fe29f14…, dmg 63817bdfbfb5…, plugin archive c258dc569d52…); anonymous latest downloads verified.
- [x] **Publish release** — v0.13.1 published 2026-10-31 (PDT) at Hunter Bown's direction (GitHub release published by Claude Opus 5.5 from the human's authenticated `gh` session); tag on `bd27f14`; exact-head three-platform CI run 41240109169 success; Apple accepted app `4f4c079f-7703-4188-83a7-47c99a2fc2b9` and disk image `8ec068ea-3b57-41a5-abe9-8312ddb627a1`, both stapled; all 11 GitHub asset digests match the local receipt (zip dc84c05b1eb2…, dmg cefe20e8c0e3…, plugin archive 07fe2c17659c…); anonymous latest downloads and marketplace install verified.
- [x] **Publish release** — v0.14.0 published 2026-10-31 at 22:34:24Z at Hunter Bown's conditional direction after the installed Codewhale/DeepSeek task passed. Tag `8c9ed973fbb215a821b6f19c2410dbd26bb713b6`, runtime `94e2d6a55cff70e0`; three-platform CI run 41245842096 success; app and DMG Apple Accepted/stapled/Gatekeeper accepted. All 11 asset digests and anonymous portable archive, release receipt and DMG downloads verified. Mac ZIP `9c0323f0ac95…`, DMG `a237f67e0995…`, portable archive `80c12cb7975e…`. Prepared, installed, verified and published by Codex from the authenticated maintainer session; remaining gates above stay open.

---

## Filled example — a pre-publication linux-x11 run

| step | result |
|---|---|
| `npm test` | 51 passing |
| `npm run parity` (shared :0) | `receipts/parity/linux-x11-<ts>/` — see matrix |
| `npm run parity -- --isolated` (Xvfb :99) | `receipts/parity/linux-xvfb-<ts>/` — see matrix |
| `npm run parity:matrix` | regenerated `docs/PARITY_MATRIX.md` + `parity/results/*.json` |
| `check:receipts` on `parity/results docs` | clean |
| `npm run build:app` + `verify-bundle` | unavailable (codesign requires macOS) |
| macOS permission flows | unavailable (no macOS host) |
| Repository visibility / publish | not performed — human-only |

## Windows qualification follow-up (0.11.2 source candidate)

- Canonical CI includes Windows, including managed native input contracts and an
  opt-in real WinForms observe/value/invoke/capture test on the disposable runner.
- Semantic actions carry window and element runtime identities from observation;
  first-child paths are traversed rather than skipped. Changed identities refuse
  input. UIA ValuePattern reads are masked for password fields.
- Capture preserves virtual-screen origins, honors display/region selection,
  and rejects process failure or cancellation even if an old output file exists.
- Browser discovery covers Chrome, Edge, Chromium and Brave vendor folders.
- This is source qualification work. Earlier notarized macOS artifacts still
  represent their recorded source revision; rebuild before publishing revised
  source. No Windows signing, installed Engine, mixed-DPI, raw-input coexistence
  or fresh-machine acceptance is implied by CI.

## Native sharing-session UX requirement

The macOS purple window-sharing pill is system UI. ScreenCaptureKit streams and
SCContentSharingPicker provide native selection and sharing status; this is not
proof of any particular OpenAI implementation. Codewhale currently uses
ScreenCaptureKit for recording and separate still screenshots for ordinary
observation; it does not yet use the native sharing picker for a control session.

Acceptance for adopting that interaction: the user selects the app/window, the
session visibly names that target, and Stop Sharing/window closure/revocation
invalidates its capture handle and aborts queued and held input. Sharing grants
observation scope; it does not replace separate input consent. A cosmetic status
icon or an unrelated recording stream does not meet this requirement. Keep this
inside the existing helper/session ownership path. Native-picker integration
remains open and is not part of the Windows CI qualification claim.

Reference: [Apple ScreenCaptureKit overview](https://developer.apple.com/videos/play/wwdc2023/10136/).

## Keyboard coexistence release blocker (2026-09-19)

The user reported keyboard takeover during concurrent use. Background
window-record routes borrowed the front process, including Unicode typing and
web replacement. Source now refuses these paths before focus/input; the native
lease boundary independently enforces foreground authorization. Background
text requires the new native guard capability, so older helpers fail closed.
Routine consent tests use recording fixtures, never the user's Calculator.

This source change does not update an already installed app or plugin. Qualify
the exact helper and matching plugin through the installation path used by
Connectors, and verify continuous human keyboard ownership in an authorized
isolated trial before claiming coexistence.
The native sharing picker alone cannot supply input isolation.

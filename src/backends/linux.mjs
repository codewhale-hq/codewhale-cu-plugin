// Linux backend — X11 first (resident native X11/AT-SPI agent with
// xdotool/wmctrl/scrot/xclip fallbacks). Wayland sessions on sway and
// Hyprland go through linux-wayland.mjs (grim, wl-clipboard, swaymsg/hyprctl,
// wayland-input.py). Chromium/Electron apps with a loopback debugging port
// route pointer and text input through the pooled CDP engine.
// Everything probes at call time and fails closed with the missing tool named.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run as nativeRun, startAgent as nativeStartAgent, ExecError, tryJson, have as nativeHave, withSignal, currentSignal, throwIfAborted, wait } from "../exec.mjs";
import { pngSize } from "../png-size.mjs";
import { createBrowser } from "../browser-cdp.mjs";
import { recordingsDir, recordingsOutputPath, defaultMaxDimension } from "../recordings.mjs";
import { createWayland } from "./linux-wayland.mjs";
import { windowClientPid } from "../x11-res.mjs";
import { effectiveDemoMode, effectiveUnbranded, effectiveReduceMotion } from "../settings.mjs";
import { withStepPacing, pacingFromArgs, currentStepPacing, resolveReportMs, resolveGlideCapMs, shouldPaceDemo, noteRecordingActive } from "../step-pacing.mjs";
import { linuxChromiumPointer, linuxChromiumInsertText, clearLinuxCdpPool } from "./linux-chromium.mjs";

const LINUX_AGENT_SCRIPT = fileURLToPath(new URL("./linux-agent.py", import.meta.url));

const XKEYS = {
  return: "Return", enter: "Return", tab: "Tab", escape: "Escape", esc: "Escape",
  space: "space", backspace: "BackSpace", delete: "Delete", home: "Home", end: "End",
  pageup: "Page_Up", pagedown: "Page_Down", left: "Left", right: "Right", up: "Up",
  down: "Down", capslock: "Caps_Lock", menu: "Menu", print: "Print",
};

/** Resolves once the process has started; a missing or unrunnable executable rejects instead of crashing the server. */
function spawnDetached(cmd, args, stdinText = "", quiet = true) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: stdinText ? ["pipe", "ignore", quiet ? "ignore" : "pipe"] : ["ignore", "ignore", quiet ? "ignore" : "pipe"],
      detached: true,
    });
    child.once("error", (err) => reject(Object.assign(
      new ExecError(err.code === "ENOENT" ? `"${cmd}" was not found on PATH` : `could not start "${cmd}": ${err.message}`),
      { code: err.code === "ENOENT" ? "app_not_found" : "launch_failed" })));
    child.once("spawn", () => {
      child.stdin?.on("error", () => {});
      if (stdinText) child.stdin.end(stdinText);
      child.unref();
      resolve(child);
    });
  });
}

/** Coordinate clicks on this backend are always raw pointer events; strategy="a11y" must fail closed rather than silently degrade. */
function assertEventStrategy(strategy) {
  if (strategy != null && strategy !== "auto" && strategy !== "event") {
    throw new ExecError(`strategy "${strategy}" is macOS-only; this backend dispatches coordinate clicks as raw pointer events — use an element target for a semantic action`);
  }
}

function appName(ref) {
  if (ref === undefined) return "";
  if (!ref || typeof ref !== "object" || Array.isArray(ref) || Object.keys(ref).length !== 1 || typeof ref.name !== "string" || !ref.name.trim()) {
    throw Object.assign(new ExecError("Linux accessibility targeting supports only a nonblank app_ref.name; PID and bundle selectors are unavailable"), { code: "unsupported_selector" });
  }
  return ref.name;
}

/** Linux selects windows by exact app name (app_ref.name); numeric window ids are not exposed. */
function rejectWindowSelectors(args) {
  if (Object.hasOwn(args, "window_id")) throw Object.assign(new ExecError("Linux window selection is by app_ref.name only; window_id is unavailable"), { code: "unsupported_selector" });
}

function wmInstance(wmClass) {
  const parts = wmClass.split(".");
  const half = parts.length / 2;
  const instance = parts.slice(0, half).join(".");
  return Number.isInteger(half) && instance.toLowerCase() === parts.slice(half).join(".").toLowerCase() ? instance : parts[0] || wmClass;
}

/** Exact, case-insensitive app-name match used everywhere a name is compared. */
function sameName(a, b) {
  return typeof a === "string" && typeof b === "string" && a.trim().length > 0 && a.trim().replace(/\.app$/i, "").toLowerCase() === b.trim().replace(/\.app$/i, "").toLowerCase();
}

function assertAppRootWindow(index, windowId) {
  if (windowId !== undefined || (index !== undefined && index !== 0)) throw Object.assign(new ExecError("Linux accessibility paths start at the app root; window selectors are unavailable"), { code: "unsupported_selector" });
}

function outputPath(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0")) throw new ExecError("output path must be an absolute filename");
  return file;
}

/**
 * ffmpeg arguments for an x11grab H.264 recording of one rectangle. H.264 with
 * yuv420p needs even dimensions, so the rectangle is trimmed to even sizes.
 * stdin stays open: 'q' on it is how the recorder finishes the file.
 */
export function x11GrabArgs({ display, rect, fps, file, durationSec = null, demoMode = false }) {
  const w = rect[2] - (rect[2] % 2);
  const h = rect[3] - (rect[3] % 2);
  if (w < 2 || h < 2) throw Object.assign(new ExecError("the recording area must be at least 2x2 pixels"), { code: "bad_args" });
  return [
    "-y", "-loglevel", "error",
    "-f", "x11grab", "-framerate", String(fps), "-video_size", `${w}x${h}`,
    "-i", `${display}+${rect[0]},${rect[1]}`,
    ...(durationSec ? ["-t", String(durationSec)] : []),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", demoMode ? "18" : "23",
    "-pix_fmt", "yuv420p",
    ...(demoMode ? ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"] : []),
    "-movflags", "+faststart",
    file,
  ];
}

export function create({ exec } = {}) {
  const run = exec?.run ?? nativeRun;
  const have = exec?.have ?? nativeHave;
  const hasCustomRun = Boolean(exec && exec.run && exec.run !== nativeRun);
  const startAgentFn = typeof exec?.startAgent === "function"
    ? exec.startAgent
    : (!hasCustomRun ? nativeStartAgent : null);
  const allowAgent = Boolean(startAgentFn) && process.env.CODEWHALE_CU_AGENT !== "off";
  const allowCdp = exec?.chromiumCdp === true || (!hasCustomRun && process.env.CODEWHALE_CU_LINUX_CDP !== "off");
  const browser = createBrowser({ platform: "linux" });
  function requireInputOwner() {
    if (exec?.persistentInputOwner !== true) throw Object.assign(new ExecError(
      "This held-input gesture requires a connected Codewhale Computer Use desktop helper so a disconnected client cannot leave keys or buttons pressed. Start the helper and reconnect before retrying."
    ), { code: "input_owner_required" });
  }

  const tools = {};
  let pythonBin = "python3";
  let session = null; // "x11" | "wayland"
  let sessionReason = null;
  let probed = false;
  let lastRaster = null;
  let rasters = new Map();
  let activeDisplay = null;
  let mouseHeld = false;
  let mouseHeldByAgent = false;
  const heldKeys = new Map();
  let lastTypedAt = 0;
  let lastClickAt = 0;
  let lastCursor = null;
  const recordings = new Map(); // id -> { child, file, rect, fps, startedAt, stderr }
  const pidCache = new Map();
  let agentLink = null;
  let agentInit = null;
  let atspiBusReady = null;
  let agentCaps = { x11: false, xtest: false, pyatspi: false, atspi_ready: false };
  const wl = createWayland({ run, need, tools, fs, keyName: (k) => xdotoolKey(k), inputClient: exec?.waylandInput });

  async function ensureAgent() {
    if (!allowAgent || !tools.python3) return null;
    if (agentLink?.alive) return agentLink;
    if (agentInit) return agentInit;
    agentInit = (async () => {
      try {
        const link = startAgentFn(pythonBin, ["-B", LINUX_AGENT_SCRIPT]);
        if (!link) return null;
        const pong = await link.request("ping", {}, 5_000);
        if (!pong?.ok) {
          try { link.close(); } catch {}
          return null;
        }
        agentLink = link;
        const hasAtspiBus = pong.atspi_ready === true || (pong.pyatspi === true && atspiBusReady === true);
        agentCaps = {
          x11: pong.x11 === true,
          xtest: pong.xtest === true,
          pyatspi: hasAtspiBus,
          atspi_ready: hasAtspiBus,
        };
        if (hasAtspiBus) tools.pyatspi = true;
        return link;
      } catch {
        return null;
      } finally {
        agentInit = null;
      }
    })();
    return agentInit;
  }

  async function agentCall(cmd, body = {}, timeoutMs = 10_000) {
    const link = await ensureAgent();
    if (!link?.alive) return null;
    const res = await link.request(cmd, body, timeoutMs, { signal: currentSignal() });
    throwIfAborted();
    if (res === null) {
      agentLink = null;
      agentCaps = { x11: false, xtest: false, pyatspi: false, atspi_ready: false };
    }
    return res;
  }

  function closeAgent() {
    if (agentLink) {
      const cur = agentLink;
      agentLink = null;
      agentCaps = { x11: false, xtest: false, pyatspi: false, atspi_ready: false };
      try { cur.close(); } catch {}
    }
  }

  function isDemoPacing() {
    return effectiveDemoMode() && shouldPaceDemo();
  }

  function computeGlideMs(x, y) {
    if (!isDemoPacing() || effectiveReduceMotion()) return 0;
    const from = lastCursor;
    const dist = from ? Math.hypot(x - from.x, y - from.y) : 260;
    const raw = Math.round(Math.max(120, Math.min(380, 110 + Math.sqrt(Math.max(0, dist)) * 11)));
    return resolveGlideCapMs(raw);
  }

  async function settleAfterTyping() {
    const budget = resolveReportMs(300);
    if (budget <= 0) return;
    const since = Date.now() - lastTypedAt;
    if (lastTypedAt && since < budget) await wait(budget - since);
  }

  async function releaseMouse() {
    if (!mouseHeld) return;
    const viaAgent = mouseHeldByAgent;
    mouseHeldByAgent = false;
    await withSignal(null, async () => {
      if (session === "x11") {
        if (viaAgent && agentLink?.alive) {
          const r = await agentLink.request("x11_button", { button: 1, down: false }, 2_000);
          if (r?.ok) return;
        }
        await xdotool(["mouseup", "1"], { timeoutMs: 2_000 });
      } else {
        await wl.mouseUp();
      }
    });
    mouseHeld = false;
  }

  async function releaseKey(key) {
    if (!heldKeys.has(key)) return;
    const viaAgent = heldKeys.get(key) === "agent";
    await withSignal(null, async () => {
      if (viaAgent && agentLink?.alive) {
        const r = await agentLink.request("x11_key", { text: key, up_only: true }, 2_000);
        if (r?.ok) return;
      }
      await xdotool(["keyup", key], { timeoutMs: 2_000 });
    });
    heldKeys.delete(key);
  }

  async function releaseInput() {
    await releaseMouse();
    for (const key of [...heldKeys.keys()]) await releaseKey(key);
  }

  async function probeSession() {
    if (probed) return session;
    throwIfAborted();
    // A Wayland session usually also exports DISPLAY for XWayland, whose X11
    // tools see only XWayland windows. Wayland wins whenever the session says
    // so or its socket exists.
    const sock = process.env.WAYLAND_DISPLAY;
    const sockPath = sock && (path.isAbsolute(sock) ? sock : process.env.XDG_RUNTIME_DIR ? path.join(process.env.XDG_RUNTIME_DIR, sock) : null);
    let socketExists = false;
    try { socketExists = !!sockPath && fs.statSync(sockPath).isSocket(); } catch {}
    const x11 = !!(process.env.DISPLAY || process.env.XDG_SESSION_TYPE === "x11");
    if (process.env.XDG_SESSION_TYPE === "wayland") { session = "wayland"; sessionReason = "XDG_SESSION_TYPE=wayland"; }
    else if (socketExists) { session = "wayland"; sessionReason = `Wayland socket ${sock} exists`; }
    else if (sock && !x11) { session = "wayland"; sessionReason = "WAYLAND_DISPLAY is set and DISPLAY is not"; }
    else if (x11) { session = "x11"; sessionReason = process.env.DISPLAY ? `DISPLAY=${process.env.DISPLAY}` : "XDG_SESSION_TYPE=x11"; }
    else session = null;
    if (session === null) {
      const e = new ExecError("no X11 ($DISPLAY) or Wayland ($WAYLAND_DISPLAY) session visible to this process — set DISPLAY or run inside the desktop session");
      e.code = "no_session";
      throw e;
    }
    for (const t of ["xdotool", "wmctrl", "scrot", "import", "grim", "slurp", "wtype", "ydotool", "wf-recorder", "ffmpeg", "magick", "convert", "xclip", "xsel", "xmodmap", "wl-copy", "wl-paste", "python3", "xrandr", "swaymsg", "hyprctl"]) {
      tools[t] = await have(t);
    }
    tools.pyatspi = false;
    if (tools.python3) {
      const primary = await run("python3", ["-c", "import pyatspi"], { timeoutMs: 10_000 });
      if (primary.code === 0) {
        tools.pyatspi = true;
      } else if (!hasCustomRun && fs.existsSync("/usr/bin/python3")) {
        const sysPy = await run("/usr/bin/python3", ["-c", "import pyatspi"], { timeoutMs: 10_000 });
        if (sysPy.code === 0) {
          pythonBin = "/usr/bin/python3";
          tools.pyatspi = true;
        }
      }
      if (tools.pyatspi && !hasCustomRun) {
        const bus = await run(pythonBin, ["-c", "import pyatspi; pyatspi.Registry.getDesktop(0).childCount"], { timeoutMs: 5_000 });
        atspiBusReady = bus.code === 0;
      }
    }
    throwIfAborted();
    probed = true;
    if (allowAgent && tools.python3) {
      await ensureAgent();
    }
    return session;
  }

  function need(tool, purpose) {
    if (!tools[tool]) throw new ExecError(`linux backend needs "${tool}" for ${purpose} — install it and retry`);
  }

  // ---------- X11 windows: stacking, frames and owner identity ----------
  // Input lands on the active window (keys) or the topmost window under the
  // point (pointer). Consent must be checked against that window's app, not
  // against whichever app the agent last observed. The window manager
  // publishes both facts through EWMH; without it we cannot attribute input,
  // so callers fail closed.
  async function softRun(cmd, args) {
    const r = await run(cmd, args, { timeoutMs: 5_000 });
    if (r.aborted) throwIfAborted();
    return r.code === 0 ? r.stdout : "";
  }

  function normWindowId(value) {
    const n = Number(String(value ?? "").trim());
    return Number.isFinite(n) && n > 0 ? `0x${n.toString(16).padStart(8, "0")}` : null;
  }

  function procComm(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    try { return fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim() || null; } catch { return null; }
  }

  async function cachedWindowClientPid(id) {
    const cached = pidCache.get(id);
    if (cached && Date.now() < cached.expiresAt) return cached.pid;
    const pid = (await windowClientPid(id)) ?? 0;
    pidCache.set(id, { pid, expiresAt: Date.now() + 10_000 });
    if (pidCache.size > 256) pidCache.clear();
    return pid;
  }

  function parseFrameExtents(text) {
    const m = /_NET_FRAME_EXTENTS\(CARDINAL\) = ([\d,\s-]+)/.exec(text);
    const v = m ? m[1].split(",").map((s) => Number(s.trim()) || 0) : [0, 0, 0, 0];
    return { left: v[0], right: v[1], top: v[2], bottom: v[3] };
  }

  /** Client rectangle and mapping state from `xwininfo -id`; null when the window vanished. */
  function parseXwininfo(text) {
    const x = /Absolute upper-left X:\s+(-?\d+)/.exec(text);
    const y = /Absolute upper-left Y:\s+(-?\d+)/.exec(text);
    const w = /Width:\s+(\d+)/.exec(text);
    const h = /Height:\s+(\d+)/.exec(text);
    if (!x || !y || !w || !h) return null;
    const map = /Map State:\s+(\S+)/.exec(text);
    return { x: Number(x[1]), y: Number(y[1]), w: Number(w[1]), h: Number(h[1]), viewable: map ? map[1] === "IsViewable" : true };
  }

  async function x11Snapshot() {
    if (!agentCaps.x11) return null;
    const snap = await agentCall("x11_snapshot", {}, 5_000);
    if (!snap?.ok) return null;
    if (snap.cursor) lastCursor = snap.cursor;
    if (Array.isArray(snap.windows)) {
      for (const w of snap.windows) {
        if (!(w.pid > 0) && session === "x11") {
          w.pid = await cachedWindowClientPid(w.id);
          if (w.pid > 0 && !w.comm) w.comm = procComm(w.pid);
        }
      }
    }
    return snap;
  }

  /** Every managed window with its owner (wmctrl -lpx), in no particular order. */
  async function wmctrlWindows() {
    const snap = await x11Snapshot();
    if (snap?.has_ewmh && Array.isArray(snap.windows)) {
      return snap.windows.map((w) => ({ id: w.id, pid: w.pid, wm_class: w.wm_class, name: w.name || w.wm_class, title: w.title }));
    }
    const out = [];
    for (const line of (await softRun("wmctrl", ["-lpx"])).split("\n")) {
      const m = /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+\S+\s+(.*)$/i.exec(line.trim());
      if (!m) continue;
      const wm_class = m[4];
      const id = normWindowId(m[1]);
      // Tk and other toolkits set no _NET_WM_PID; the X server knows the client.
      const pid = Number(m[3]) > 0 ? Number(m[3]) : (session === "x11" ? await windowClientPid(id) : null) ?? 0;
      out.push({ id, pid, wm_class, name: wmInstance(wm_class), title: m[5] });
    }
    return out;
  }

  /** Managed windows bottom to top: id, owner (wm class, process, pid), client and frame rectangles. Null without a window manager. */
  async function x11Windows({ requireMetadata = false } = {}) {
    const snap = await x11Snapshot();
    if (snap) {
      if (!snap.has_ewmh || !Array.isArray(snap.windows)) return null;
      return snap.windows;
    }
    const stack = await softRun("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"]);
    if (!/_NET_CLIENT_LIST_STACKING\(WINDOW\)/.test(stack)) return null;
    const order = [...stack.matchAll(/0x[0-9a-f]+/gi)].map((m) => normWindowId(m[0])).filter(Boolean);
    const listed = new Map((await wmctrlWindows()).map((w) => [w.id, w]));
    const windows = [];
    for (const id of order) {
      const meta = listed.get(id);
      if (!meta) { if (requireMetadata) return null; continue; }
      const client = parseXwininfo(await softRun("xwininfo", ["-id", id]));
      const ext = parseFrameExtents(await softRun("xprop", ["-id", id, "_NET_FRAME_EXTENTS"]));
      const frame = client ? {
        x: client.x - ext.left, y: client.y - ext.top,
        w: client.w + ext.left + ext.right, h: client.h + ext.top + ext.bottom,
      } : null;
      windows.push({
        id, ...meta,
        comm: procComm(meta.pid), viewable: client?.viewable ?? false, client, extents: ext, frame,
      });
    }
    return windows;
  }

  /** The window's app. Its process's other windows (Tk names each toplevel separately) are aliases of the same app. */
  function identityOf(win, windows = []) {
    const aliases = win.pid > 0 ? [...new Set(windows.filter((w) => w.pid === win.pid && w.name !== win.name).map((w) => w.name))] : [];
    return { name: win.name, comm: win.comm, pid: win.pid, wm_class: win.wm_class, title: win.title, window: win.id, ...(aliases.length ? { aliases } : {}) };
  }

  const ownerUnknown = (message) => Object.assign(new ExecError(message), { code: "input_owner_unknown" });

  async function assertNoRelatedDialog(win, windows) {
    if (!win) return;
    for (const candidate of windows) {
      if (candidate.id === win.id) continue;
      if (!candidate.frame) throw ownerUnknown("a window's geometry could not be read while checking for an open dialog; observe the desktop and retry");
      if (!candidate.viewable) continue;
      if (candidate.transient_for !== undefined) {
        if (candidate.transient_for === win.id && candidate.is_dialog) {
          throw Object.assign(new ExecError("A related dialog is open. Interact with the dialog, or close it before interacting with its parent window."), { code: "window_blocked_by_dialog" });
        }
        continue;
      }
      const result = await run("xprop", ["-id", candidate.id, "WM_TRANSIENT_FOR", "_NET_WM_WINDOW_TYPE"], { timeoutMs: 5_000 });
      throwIfAborted();
      if (result.code !== 0) throw ownerUnknown("a window changed while checking for an open dialog; observe the desktop and retry");
      const parent = /WM_TRANSIENT_FOR\(WINDOW\):\s*window id #\s*(0x[0-9a-f]+)/i.exec(result.stdout)?.[1];
      if (normWindowId(parent) === win.id && /_NET_WM_WINDOW_TYPE_DIALOG\b/.test(result.stdout)) {
        throw Object.assign(new ExecError("A related dialog is open. Interact with the dialog, or close it before interacting with its parent window."), { code: "window_blocked_by_dialog" });
      }
    }
  }

  async function assertPointerWindowReady(x, y) {
    await probeSession();
    if (session !== "x11") return null;
    const windows = await x11Windows({ requireMetadata: true });
    if (!windows) throw ownerUnknown("the window manager's stacking order or window metadata could not be read; observe the desktop and retry");
    let win = null;
    for (const candidate of [...windows].reverse()) {
      if (!candidate.frame) throw ownerUnknown("a window's geometry could not be read while checking for an open dialog");
      if (!candidate.viewable) continue;
      const f = candidate.frame;
      if (x >= f.x && y >= f.y && x < f.x + f.w && y < f.y + f.h) { win = candidate; break; }
    }
    await assertNoRelatedDialog(win, windows);
    return win;
  }

  async function activeX11Window() {
    for (let attempt = 0; attempt < 6; attempt++) {
      const snap = await x11Snapshot();
      if (snap) {
        if (!snap.has_ewmh || !Array.isArray(snap.windows)) return { snap, windows: null, win: null };
        const win = snap.active ? snap.windows.find((w) => w.id === snap.active) : null;
        if (win || Date.now() - lastClickAt >= 250 || attempt === 5) return { snap, windows: snap.windows, win };
        await wait(25);
        continue;
      }
      const windows = await x11Windows({ requireMetadata: true });
      if (!windows) return { snap: null, windows: null, win: null };
      const active = normWindowId((await softRun("xdotool", ["getactivewindow"])).trim());
      const win = active ? windows.find((w) => w.id === active) : null;
      if (win || Date.now() - lastClickAt >= 250 || attempt === 5) return { snap: null, windows, win };
      await wait(25);
    }
    return { snap: null, windows: null, win: null };
  }

  /** The app whose window has keyboard focus. Fails closed: never guesses. */
  async function keyboardOwner() {
    await probeSession();
    if (session !== "x11") return withAccessibleName(await wl.keyboardOwner());
    const { windows, win } = await activeX11Window();
    if (!windows) throw ownerUnknown("the window manager does not publish its stacking order, so Codewhale cannot tell which app would receive keys");
    if (!win) throw ownerUnknown("no managed application window has keyboard focus; click the target app's window first, then retry");
    return withAccessibleName(identityOf(win, windows));
  }

  /** The app whose window is topmost under a screen point, or null when the point is on the desktop. */
  async function pointOwner(x, y) {
    await probeSession();
    if (session !== "x11") return withAccessibleName(await wl.pointOwner(x, y));
    const windows = await x11Windows();
    if (!windows) throw ownerUnknown("the window manager does not publish its stacking order, so Codewhale cannot tell which app a pointer target belongs to");
    for (let i = windows.length - 1; i >= 0; i--) {
      const win = windows[i];
      if (!win.viewable) continue;
      if (!win.frame) throw ownerUnknown(`the geometry of window "${win.title}" could not be read, so this pointer target cannot be attributed`);
      const f = win.frame;
      if (x >= f.x && y >= f.y && x < f.x + f.w && y < f.y + f.h) return withAccessibleName(identityOf(win, windows));
    }
    return null;
  }

  async function assertUncovered(target) {
    const app = target?.strategy === "a11y-center" ? target.app_ref?.name : null;
    if (!app) return;
    await probeSession();
    if (session !== "x11") return;
    const windows = await x11Windows();
    const under = (windows ?? []).filter((w) => w.viewable && w.frame && target.x >= w.frame.x && target.y >= w.frame.y && target.x < w.frame.x + w.frame.w && target.y < w.frame.y + w.frame.h);
    const top = under.at(-1);
    if (under.length < 2) return;
    const owned = await windowsNamed(windows, app);
    if (!under.some((w) => owned.includes(w)) || owned.some((w) => w === top || (w.pid > 0 && w.pid === top.pid))) return;
    throw Object.assign(new ExecError(`a window of ${top.name ?? "another application"} covers this point of ${app}, so nothing was sent; use perform_action on the control, or ask the person to move that window`), { code: "point_covered" });
  }

  async function cursorPoint() {
    await probeSession();
    if (session !== "x11") return wl.cursorPoint();
    const snap = await x11Snapshot();
    if (snap?.cursor) return snap.cursor;
    const out = await xdotool(["getmouselocation"]);
    const m = /x:(-?\d+)\s+y:(-?\d+)/.exec(out);
    if (!m) throw ownerUnknown(`could not read the pointer location (${out.slice(0, 80)})`);
    return { x: Number(m[1]), y: Number(m[2]) };
  }

  /** Geometry of an app's topmost viewable window, plus the windows stacked above it that overlap it. */
  async function appFrame(name) {
    if (session !== "x11") return wl.appFrame(name, (windows) => windowsNamed(windows, name));
    const windows = await x11Windows();
    if (!windows) throw Object.assign(new ExecError("the window manager does not publish window geometry; start one, or capture the whole display"), { code: "no_window_manager" });
    const owned = await windowsNamed(windows, name);
    if (!owned.length) throw Object.assign(new ExecError(`no window belongs to "${name}" — call list_apps and check the name`), { code: "app_not_found" });
    const win = [...owned].reverse().find((w) => w.viewable && w.frame);
    if (!win) throw Object.assign(new ExecError(`"${name}" has no visible window to capture (it may be minimized)`), { code: "no_window" });
    const top = windows.indexOf(win);
    const f = win.frame;
    const occludedBy = windows.slice(top + 1)
      .filter((w) => w.viewable && w.frame && w.frame.x < f.x + f.w && f.x < w.frame.x + w.frame.w && w.frame.y < f.y + f.h && f.y < w.frame.y + w.frame.h)
      .map((w) => ({ name: w.name, title: w.title }));
    return { win, rect: [f.x, f.y, f.w, f.h], occludedBy };
  }

  /**
   * Whether the window owner is the AT-SPI app named `name`. Names differ
   * between the two (Chromium is "Chromium" in AT-SPI, chromium-browser or
   * its --app profile in WM_CLASS, chrome as a process), so the AT-SPI
   * app's pid decides when the names do not match.
   */
  async function ownerIsApp(owner, name) {
    if (!owner || !name) return false;
    if (sameName(owner.name, name) || sameName(owner.comm, name)) return true;
    if (!(owner.pid > 0) || !tools.pyatspi) return false;
    if (agentCaps.pyatspi) {
      const res = await agentCall("atspi_app_pid", { app_name: name }, 10_000);
      if (res?.ok) return res.pid === owner.pid;
    }
    const r = await run(pythonBin, ["-c", PYATSPI_APP_PID, name], { timeoutMs: 10_000 });
    throwIfAborted();
    return tryJson(r.stdout.trim().split("\n").pop() ?? "", null)?.pid === owner.pid;
  }

  /** Refuse keystrokes when an open menu would take them, or when the element's window is not the active one. */
  async function assertKeyboardReady({ target, allowEscape = false } = {}) {
    let activeWin = null;
    let owner = null;
    if (session === "x11") {
      const { windows, win } = await activeX11Window();
      if (!windows) throw ownerUnknown("the window manager's stacking order or window metadata could not be read; observe the desktop and retry");
      if (!win?.frame || !win.viewable) throw ownerUnknown("no readable, visible managed application window has keyboard focus; click the target app's window first, then retry");
      await assertNoRelatedDialog(win, windows);
      activeWin = win;
      owner = identityOf(win, windows);
    }
    if (target?.app_ref?.name) {
      owner = owner ?? await keyboardOwner();
      if (!(await ownerIsApp(owner, target.app_ref.name))) {
        throw Object.assign(new ExecError(`the keystrokes would go to "${owner.name}", not "${target.app_ref.name}" — the element is focused but its window is not the active one. Bring the app forward (open_application activate:true needs foreground consent) or ask the user to focus it, then retry.`), { code: "window_not_active" });
      }
    }
    if (allowEscape || !tools.pyatspi) return { owner, activeWin };
    // Without an owner the server already refused this keystroke, so there
    // is no menu to probe for.
    owner = owner ?? await keyboardOwner().catch(() => null);
    if (!owner) return { owner: null, activeWin };
    let out = null;
    if (agentCaps.pyatspi) {
      const res = await agentCall("atspi_popup", { app_name: owner.name, pid: owner.pid > 0 ? owner.pid : 0 }, 10_000);
      if (res?.ok) out = res;
    }
    if (!out) {
      const r = await run(pythonBin, ["-c", PYATSPI_POPUP, owner.name, String(owner.pid > 0 ? owner.pid : 0)], { timeoutMs: 10_000 });
      throwIfAborted();
      out = tryJson(r.stdout.trim().split("\n").pop() ?? "", null);
    }
    // An app with no AT-SPI presence has no menus to see (found:false); a
    // probe that did not answer cannot vouch that no menu is open.
    if (!out) throw Object.assign(new ExecError(`could not check ${owner.name} for an open menu (the AT-SPI probe did not answer), so keystrokes are refused; retry, or send Escape first`), { code: "popup_unknown" });
    if (out.popup) {
      throw Object.assign(new ExecError(`a ${out.popup.role}${out.popup.label ? ` "${out.popup.label}"` : ""} is open in ${owner.name}, and keystrokes would go into it. Send key Escape (allowed while a menu is open), observe the app, then retry.`), { code: "popup_open" });
    }
    return { owner, activeWin };
  }

  async function shotTool() {
    if (session === "wayland") return wl.shotTool();
    if (session === "x11") {
      if (tools.scrot) return { cmd: "scrot", base: ["-z"] };
      need("import", "screenshots on X11 (imagemagick)");
      return { cmd: "import", base: ["-window", "root"] };
    }
    throw new ExecError("no X11 ($DISPLAY) or Wayland ($WAYLAND_DISPLAY) session visible to this process");
  }

  /** Capture a PNG to `file`, optionally cropped to region [x,y,w,h] points. */
  async function scaleRaster(file, maxDimension, { optional = false } = {}) {
    if (maxDimension === undefined) return;
    if (!Number.isInteger(maxDimension) || maxDimension < 256 || maxDimension > 8192) {
      throw Object.assign(new ExecError("max_dimension must be an integer between 256 and 8192"), { code: "bad_args" });
    }
    if (!tools.magick && !tools.convert && !tools.ffmpeg) {
      if (optional) return;
      throw new ExecError("max_dimension needs imagemagick (magick or convert) or ffmpeg on this desktop");
    }
    const dims = pngSize(file);
    if (!dims) {
      if (optional) return;
      throw new ExecError("the capture is not a PNG, so max_dimension cannot be applied");
    }
    const longest = Math.max(dims.w, dims.h);
    if (longest <= maxDimension) return;
    const factor = maxDimension / longest;
    const w = Math.max(1, Math.round(dims.w * factor));
    const h = Math.max(1, Math.round(dims.h * factor));
    const temporary = `${file}.resize.png`;
    let r;
    if (tools.magick) r = await run("magick", [file, "-resize", `${w}x${h}!`, temporary], { timeoutMs: 20_000 });
    else if (tools.convert) r = await run("convert", [file, "-resize", `${w}x${h}!`, temporary], { timeoutMs: 20_000 });
    else if (tools.ffmpeg) r = await run("ffmpeg", ["-y", "-loglevel", "error", "-i", file, "-vf", `scale=${w}:${h}`, temporary], { timeoutMs: 20_000 });
    if (r.code !== 0 || !fs.existsSync(temporary)) throw new ExecError(`scaling the capture failed: ${r.stderr.trim().slice(0, 300)}`, r);
    fs.renameSync(temporary, file);
  }

  async function takeShot(file, region) {
    outputPath(file);
    const { cmd, base } = await shotTool();
    let args = [...base];
    if (cmd === "grim") {
      args.push(...wl.shotArgs(region, file));
    } else if (cmd === "scrot") {
      if (region) args.push("-a", `${Math.round(region[0])},${Math.round(region[1])},${Math.round(region[2])},${Math.round(region[3])}`);
      args.push(file);
    } else {
      if (region) args.push("-crop", `${Math.round(region[2])}x${Math.round(region[3])}+${Math.round(region[0])}+${Math.round(region[1])}`);
      args.push(file);
    }
    const r = await run(cmd, args, { timeoutMs: 10_000 });
    if (r.code !== 0) throw new ExecError(`${cmd} exited ${r.code}: ${r.stderr.trim().slice(0, 300)}`, r);
  }

  async function xdotool(args, opts = {}) {
    need("xdotool", "input on X11");
    throwIfAborted();
    const r = await run("xdotool", args, opts);
    throwIfAborted();
    if (r.code !== 0) throw new ExecError(`xdotool ${args[0]} exited ${r.code}: ${r.stderr.trim().slice(0, 200)}`, r);
    return r.stdout.trim();
  }

  function xdotoolKey(text) {
    return String(text).split("+").map((p) => {
      const k = p.trim().toLowerCase();
      if (XKEYS[k]) return XKEYS[k];
      if (/^f\d{1,2}$/.test(k)) return k.toUpperCase();
      return p.trim(); // pass through names already in xdotool form
    }).join("+");
  }

  function assertNum(v, name) {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new ExecError(`${name} must be a finite number`);
    return n;
  }

  // ---------- AT-SPI tree ----------
  const PYATSPI_APP = `def resolve_app(desktop, app_name, pid=0):
    if pid:
        return resolve_app_pid(desktop, pid)
    apps = [desktop.getChildAtIndex(i) for i in range(desktop.childCount)]
    if app_name:
        matches = [app for app in apps if app and app_name.casefold() == (app.name or "").casefold()]
        return matches[0] if len(matches) == 1 else None
    return next((app for app in apps if app and app.childCount), None)

def resolve_app_pid(desktop, pid):
    matches = []
    for i in range(desktop.childCount):
        app = desktop.getChildAtIndex(i)
        try:
            if app and app.get_process_id() == pid:
                matches.append(app)
        except Exception:
            pass
    return matches[0] if len(matches) == 1 else None

def unpack_path(text):
    value = json.loads(text)
    return (value["path"], value["pid"]) if isinstance(value, dict) else (value, 0)

def extents(node, coords):
    try:
        return node.queryComponent().getExtents(getattr(pyatspi, coords))
    except Exception:
        return None

def in_popup(node):
    try:
        return int(node.queryComponent().getLayer()) == 5
    except NotImplementedError:
        return False
    except Exception:
        return True

def app_facts(app):
    facts = {"pid": 0, "gtk4": None}
    try:
        facts["pid"] = app.get_process_id()
    except Exception:
        pass
    try:
        toolkit = app.get_toolkit_name()
        if toolkit:
            facts["gtk4"] = toolkit.lower() == "gtk" and int(app.get_toolkit_version().split(".")[0]) >= 4
    except Exception:
        pass
    return facts

def unplaced_surface(app, facts, index):
    if facts["gtk4"] is False:
        return None
    top, name = None, ""
    try:
        top = app.getChildAtIndex(index)
        name = top.name or ""
    except Exception:
        pass
    ext = extents(top, "DESKTOP_COORDS")
    if facts["gtk4"] is None and (ext is None or ext.x != 0 or ext.y != 0):
        return None
    return {"name": name, "w": ext.width if ext else None, "h": ext.height if ext else None}

def window_position(node, popup):
    ext = None if popup else extents(node, "WINDOW_COORDS")
    return {"x": ext.x, "y": ext.y} if ext else None

def named_apps(desktop):
    apps = []
    for i in range(desktop.childCount):
        entry = {"name": None, "pid": 0}
        try:
            app = desktop.getChildAtIndex(i)
            if app is None:
                continue
            entry["pid"] = app.get_process_id()
        except Exception:
            pass
        try:
            entry["name"] = app.name or ""
        except Exception:
            pass
        apps.append(entry)
    return apps
`;
  const PYATSPI_APPS = `import json, pyatspi
${PYATSPI_APP}
print(json.dumps({"apps": named_apps(pyatspi.Registry.getDesktop(0))}))`;
  // The popup probe looks for menu items and popup menus that are showing.
  // Menu-bar entries stay "showing" while closed, so only items count.
  const PYATSPI_POPUP = `import json, sys, pyatspi
${PYATSPI_APP}
desktop = pyatspi.Registry.getDesktop(0)
pid = int(sys.argv[2]) if len(sys.argv) > 2 else 0
root = (resolve_app_pid(desktop, pid) if pid > 0 else None) or resolve_app(desktop, sys.argv[1] if len(sys.argv) > 1 else None)
if root is None:
    print(json.dumps({"found": False, "popup": None}))
    sys.exit(0)
popup = None
seen = 0
queue = [(root, 0)]
while queue and popup is None and seen < 1000:
    node, depth = queue.pop(0)
    if depth > 8:
        continue
    try:
        count = node.childCount
    except Exception:
        continue
    for i in range(count):
        try:
            child = node.getChildAtIndex(i)
        except Exception:
            continue
        if child is None:
            continue
        seen += 1
        role = child.getRoleName() or ""
        if role in ("menu item", "popup menu"):
            try:
                showing = child.getState().contains(pyatspi.STATE_SHOWING)
            except Exception:
                showing = False
            if showing:
                popup = {"role": role, "label": (child.name or "").strip() or None}
                break
        queue.append((child, depth + 1))
print(json.dumps({"found": True, "popup": popup, "visited": seen}))`;

  const PYATSPI_APP_PID = `import json, sys, pyatspi
${PYATSPI_APP}
app = resolve_app(pyatspi.Registry.getDesktop(0), sys.argv[1])
pid = None
try:
    pid = app.get_process_id() if app else None
except Exception:
    pass
print(json.dumps({"pid": pid}))`;

  // The control holding keyboard focus inside the app, so a bare Return or
  // space is judged by what it would press.
  const PYATSPI_FOCUSED = `import json, sys, pyatspi
${PYATSPI_APP}
desktop = pyatspi.Registry.getDesktop(0)
pid = int(sys.argv[2]) if len(sys.argv) > 2 else 0
root = (resolve_app_pid(desktop, pid) if pid > 0 else None) or resolve_app(desktop, sys.argv[1] if len(sys.argv) > 1 else None)
if root is None:
    print(json.dumps({"found": False, "control": None}))
    sys.exit(0)
control = None
seen = 0
queue = [(root, 0)]
while queue and control is None and seen < 2000:
    node, depth = queue.pop(0)
    if depth > 12:
        continue
    try:
        count = node.childCount
    except Exception:
        continue
    for i in range(count):
        try:
            child = node.getChildAtIndex(i)
            state = child.getState()
        except Exception:
            continue
        seen += 1
        if not state.contains(pyatspi.STATE_SHOWING):
            continue
        if state.contains(pyatspi.STATE_FOCUSED):
            control = {"role": child.getRoleName() or "", "label": (child.name or "").strip() or None, "description": (child.description or "").strip() or None}
            break
        queue.append((child, depth + 1))
print(json.dumps({"found": True, "control": control, "visited": seen}))`;

  const PYATSPI_WALK = `import collections, json, sys, time, pyatspi
${PYATSPI_APP}
PASSIVE = {"panel","filler","section","grouping","scroll pane","viewport","document frame","document web","layered pane","split pane","page tab list","unknown","redundant object","paragraph","static","internal frame","glass pane","root pane","frame"}
FALLBACK = {"push button","check box","radio button","toggle button","text","entry","password text","combo box","slider","spin button","menu item","page tab","link","switch"}
app_name = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None
opts = json.loads(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].startswith("{") else {}
desktop = pyatspi.Registry.getDesktop(0)
target_pid = int(opts.get("pid") or 0)
root = resolve_app(desktop, app_name, target_pid)
if root is None:
    print(json.dumps({"found": False}))
    sys.exit(0)
base_path = [int(k) for k in opts.get("root_path", [])] if isinstance(opts.get("root_path"), list) else []
start = root
start_popup = False
for k in base_path:
    nxt = None
    try:
        if 0 <= k < start.childCount:
            nxt = start.getChildAtIndex(k)
    except Exception:
        nxt = None
    if nxt is None:
        print(json.dumps({"found": False, "code": "element_stale"}))
        sys.exit(0)
    start = nxt
    start_popup = start_popup or in_popup(start)
detail = opts.get("detail") or "summary"
interactive = bool(opts.get("interactive"))
include_hidden = bool(opts.get("include_hidden"))
has_filter = bool(opts.get("query") or opts.get("role"))
if detail == "full":
    max_el, max_visited, depth_max, timeout_s = 1500, 3000, 36, 3.0
elif has_filter:
    max_el, max_visited, depth_max, timeout_s = 1200, 3200, 32, 2.5
elif interactive:
    max_el, max_visited, depth_max, timeout_s = 500, 2400, 28, 2.0
else:
    max_el, max_visited, depth_max, timeout_s = 300, 1800, 16, 1.5
if isinstance(opts.get("max_elements"), int):
    max_el = max(1, min(2000, opts["max_elements"]))
if isinstance(opts.get("max_depth"), int):
    depth_max = max(1, min(40, opts["max_depth"]))
if isinstance(opts.get("timeout_ms"), (int, float)):
    timeout_s = max(0.2, min(10.0, float(opts["timeout_ms"]) / 1000.0))
deadline = time.monotonic() + timeout_s
els = []
truncated = False
visited = 0
surfaces = {}
facts = app_facts(root)
queue = collections.deque([(start, base_path, 0, start_popup)])
def fb_label(node, role):
    if role not in FALLBACK:
        return None
    try:
        d = (getattr(node, "description", None) or "").strip()
        if d:
            return d
    except Exception:
        pass
    try:
        rt = getattr(pyatspi, "RELATION_LABELLED_BY", None)
        if rt is not None and hasattr(node, "getRelationSet"):
            for rel in node.getRelationSet():
                if rel.getRelationType() == rt:
                    for i in range(rel.getNTargets()):
                        t = rel.getTarget(i)
                        tn = (getattr(t, "name", None) or "").strip() if t else ""
                        if tn:
                            return tn
    except Exception:
        pass
    return None
while queue:
    if len(els) >= max_el or visited >= max_visited:
        truncated = True
        break
    if (visited & 15) == 0 and time.monotonic() >= deadline:
        truncated = True
        break
    e, npath, d, popup = queue.popleft()
    if npath and npath[0] not in surfaces:
        surfaces[npath[0]] = unplaced_surface(root, facts, npath[0])
    unplaced = bool(npath) and surfaces[npath[0]] is not None
    if unplaced and not popup:
        popup = in_popup(e)
    visited += 1
    try: role = e.getRoleName() or ""
    except Exception: role = ""
    try: name = (e.name or "").strip()
    except Exception: name = ""
    focused = False
    enabled = True
    try:
        st = e.getState()
        if hasattr(pyatspi, "STATE_FOCUSED"):
            focused = bool(st.contains(pyatspi.STATE_FOCUSED))
        if hasattr(pyatspi, "STATE_ENABLED") or hasattr(pyatspi, "STATE_SENSITIVE"):
            enabled = bool((hasattr(pyatspi, "STATE_ENABLED") and st.contains(pyatspi.STATE_ENABLED)) or (hasattr(pyatspi, "STATE_SENSITIVE") and st.contains(pyatspi.STATE_SENSITIVE)))
    except Exception: pass
    try: cc = e.childCount
    except Exception: cc = 0
    skip_passive = interactive and detail != "full" and not focused and not name and cc > 0 and role in PASSIVE and not (getattr(e, "description", None) or "").strip()
    if not skip_passive:
        ext = None
        try: ext = e.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
        except Exception: pass
        collapsed = interactive and detail != "full" and not focused and not include_hidden and ext is not None and (ext.width <= 1 or ext.height <= 1)
        if not collapsed:
            txt = None
            try:
                q = e.queryText()
                n = min(160, q.characterCount)
                if n > 0: txt = q.getText(0, n)
            except Exception: pass
            acts = []
            try:
                a = e.queryAction()
                acts = [a.getName(i) for i in range(a.nActions)]
            except Exception: pass
            els.append({"index": len(els), "path": npath, "role": role or None,
                        "label": (name or fb_label(e, role)) or None, "value": txt,
                        "focused": focused, "enabled": enabled,
                        "position": {"x": ext.x, "y": ext.y} if ext else None,
                        "size": {"w": ext.width, "h": ext.height} if ext else None,
                        "actions": acts,
                        **({"window_position": window_position(e, popup)} if unplaced else {})})
    if d < depth_max and cc > 0:
        for i in range(cc):
            try: c = e.getChildAtIndex(i)
            except Exception: continue
            if c is not None: queue.append((c, npath + [i], d + 1, popup))
    elif cc > 0:
        truncated = True
out = {"found": True, "name": root.name, "elements": els, "truncated": truncated, "visited": visited}
if base_path: out["root_path"] = base_path
unplaced = {str(k): v for k, v in surfaces.items() if v is not None}
if unplaced: out["surfaces"] = {**facts, "windows": unplaced}
print(json.dumps(out))`;

  async function atspiApps() {
    if (agentCaps.pyatspi) {
      const res = await agentCall("atspi_apps", {}, 10_000);
      if (res?.ok && Array.isArray(res.apps)) { atspiBusReady = true; return res.apps; }
    }
    if (!tools.pyatspi) return null;
    const r = await run(pythonBin, ["-c", PYATSPI_APPS], { timeoutMs: 10_000 });
    throwIfAborted();
    const out = tryJson(r.stdout?.trim().split("\n").pop() ?? "", null);
    if (!Array.isArray(out?.apps)) return null;
    atspiBusReady = true;
    return out.apps;
  }

  const sameAccessibleName = (app, name) => String(app.name ?? "").toLowerCase() === name.toLowerCase();

  async function desktopWindows() {
    if (session === "wayland") return ((await wl.windows()) ?? []).map((w) => ({ ...w, name: w.wm_class, comm: w.process }));
    return (await x11Windows()) ?? (await wmctrlWindows()).map((w) => ({ ...w, comm: procComm(w.pid) }));
  }

  async function windowsNamed(windows, name) {
    const apps = ((await atspiApps()) ?? []).filter((a) => sameAccessibleName(a, name));
    const accessible = apps.length === 1 && apps[0].pid > 0 ? windows.filter((w) => w.pid === apps[0].pid) : [];
    return accessible.length ? accessible : windows.filter((w) => sameName(w.name, name) || sameName(w.comm, name));
  }

  async function byAppName(name, attempt, missing) {
    const first = await attempt(0);
    if (!name || !missing(first)) return first;
    const apps = (await atspiApps()) ?? [];
    if (apps.some((a) => sameAccessibleName(a, name))) return first;
    const pids = new Set((await desktopWindows()).filter((w) => w.pid > 0 && (sameName(w.name, name) || sameName(w.comm, name))).map((w) => w.pid));
    const [pid] = pids;
    if (pids.size !== 1 || !apps.some((a) => a.pid === pid)) return first;
    return attempt(pid);
  }

  async function appNotFound() {
    const names = ((await atspiApps()) ?? []).map((a) => a.name).filter(Boolean);
    const usable = names.filter((n) => names.filter((other) => other.toLowerCase() === n.toLowerCase()).length === 1).slice(0, 12);
    return new ExecError(`application not found or name is ambiguous in the AT-SPI tree — ${usable.length ? `names that work now: ${usable.map((n) => `"${n}"`).join(", ")}; or use a name from list_apps that belongs to one process` : "use a unique exact app_ref.name"}`);
  }

  const accessibleNames = new Map();
  async function accessibleName(pid) {
    const cached = accessibleNames.get(pid);
    if (cached && Date.now() < cached.expiresAt) return { name: cached.name };
    const apps = await atspiApps().catch(() => { throwIfAborted(); return null; });
    if (!apps) return { name: null, unreadable: accessibilityExpected() };
    accessibleNames.clear();
    for (const app of apps) if (app.name) accessibleNames.set(app.pid, { name: app.name, expiresAt: Date.now() + 10_000 });
    const name = accessibleNames.get(pid)?.name ?? null;
    return { name, unreadable: !name && apps.some((a) => a.name == null && (a.pid === pid || !(a.pid > 0))) };
  }

  const accessibilityExpected = () => agentCaps.pyatspi === true || atspiBusReady === true;

  async function withAccessibleName(owner) {
    if (!owner) return owner;
    const { name, unreadable } = owner.pid > 0 ? await accessibleName(owner.pid) : { name: null };
    const known = [owner.name, ...(owner.aliases ?? [])];
    const aliases = name && !known.some((other) => sameName(other, name)) ? [...(owner.aliases ?? []), name] : owner.aliases;
    return {
      ...owner,
      ...(aliases?.length ? { aliases } : {}),
      titles: [...new Set([owner.name, owner.comm, ...(aliases ?? [])].filter(Boolean))],
      ...(unreadable ? { aliases_unreadable: "accessibility" } : {}),
    };
  }

  async function withAccessibleNames(entries) {
    const names = new Map(((await atspiApps()) ?? []).map((a) => [a.pid, a.name]));
    return entries.map((entry) => {
      const name = names.get(entry.pid);
      return name && !sameName(name, entry.name) ? { ...entry, accessibility_name: name } : entry;
    });
  }

  async function windowShadow(win) {
    if (win.shadow !== undefined) return win.shadow;
    const m = /_GTK_FRAME_EXTENTS\(CARDINAL\) = (\d+), (\d+), (\d+), (\d+)/.exec(await softRun("xprop", ["-id", win.id, "_GTK_FRAME_EXTENTS"]));
    return m ? { left: Number(m[1]), right: Number(m[2]), top: Number(m[3]), bottom: Number(m[4]) } : null;
  }

  async function surfaceInset(win, surface) {
    if (surface.w == null || surface.h == null) return null;
    const dw = win.client.w - surface.w;
    const dh = win.client.h - surface.h;
    const shadow = await windowShadow(win);
    if (shadow && dw === shadow.left + shadow.right && dh === shadow.top + shadow.bottom) return { x: shadow.left, y: shadow.top };
    return dw >= 0 && dw <= 64 && dw === dh && dw % 2 === 0 ? { x: dw / 2, y: dh / 2 } : null;
  }

  async function surfaceOrigin(surface, { pid, gtk4 }, windows) {
    const own = (windows ?? []).filter((w) => w.pid > 0 && w.pid === pid);
    const atOrigin = (rect) => rect?.x === 0 && rect.y === 0;
    if (!gtk4 && (!own.length || own.some((w) => atOrigin(w.client) || atOrigin(w.frame)))) return "trusted";
    const titled = own.filter((w) => w.title === surface.name);
    if (titled.length !== 1 || !titled[0].viewable || !titled[0].client) return null;
    const inset = await surfaceInset(titled[0], surface);
    return inset && { x: titled[0].client.x + inset.x, y: titled[0].client.y + inset.y };
  }

  async function placeOnScreen(surfaces, elements) {
    if (!surfaces) return;
    const windows = session === "x11" ? await x11Windows() : null;
    const origins = new Map();
    for (const [index, surface] of Object.entries(surfaces.windows)) origins.set(Number(index), await surfaceOrigin(surface, surfaces, windows));
    for (const el of elements) {
      if (!Object.hasOwn(el, "window_position")) continue;
      const at = el.window_position;
      delete el.window_position;
      const origin = origins.get(el.path[0]);
      if (origin === "trusted") continue;
      el.position = origin && at && el.size ? { x: origin.x + at.x, y: origin.y + at.y } : null;
    }
  }

  async function atspiResolve(target, pythonBody, extraArg = null, agentPayload = null) {
    const name = appName(target.app_ref);
    assertAppRootWindow(target.windowIndex, target.window_id);
    await probeSession();
    need("python3", "semantic element actions (AT-SPI)");
    return byAppName(name, (pid) => atspiAttempt(name, pid, target.path ?? [], pythonBody, extraArg, agentPayload), (out) => out.code === "app_not_found");
  }

  async function atspiAttempt(name, pid, targetPath, pythonBody, extraArg, agentPayload) {
    if (agentPayload && agentCaps.pyatspi) {
      const res = await agentCall("atspi_action", {
        app_name: name,
        ...(pid ? { pid } : {}),
        path: targetPath,
        ...agentPayload,
      }, 30_000);
      if (res) return res;
    }
    const script = `import json, sys, pyatspi
${PYATSPI_APP}
desktop = pyatspi.Registry.getDesktop(0)
app_name = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None
target_path, target_pid = unpack_path(sys.argv[2])
extra = sys.argv[3] if len(sys.argv) > 3 else None
node = resolve_app(desktop, app_name, target_pid)
if node is None:
    print(json.dumps({"ok": False, "code": "app_not_found"}))
    sys.exit(0)
found = node
for k in target_path:
    nxt = None
    try:
        if 0 <= k < found.childCount:
            nxt = found.getChildAtIndex(k)
    except Exception:
        nxt = None
    if nxt is None:
        found = None
        break
    found = nxt
if found is None:
    print(json.dumps({"ok": False, "code": "element_stale"}))
    sys.exit(0)
try:
${pythonBody}
except Exception as e:
    print(json.dumps({"ok": False, "code": str(e)}))`;
    const argv = ["-c", script, name, JSON.stringify(pid ? { path: targetPath, pid } : targetPath)];
    if (extraArg != null) argv.push(String(extraArg));
    const r = await run(pythonBin, argv, { timeoutMs: 30_000 });
    const out = tryJson((r.stdout.trim().split("\n").pop() ?? ""), null);
    if (!out) throw new ExecError(`AT-SPI action failed: ${(r.stderr || r.stdout).slice(0, 250)}`, r);
    return out;
  }

  async function resolveAttempt(name, pid, targetPath) {
    if (agentCaps.pyatspi) {
      const res = await agentCall("atspi_resolve", { app_name: name, ...(pid ? { pid } : {}), path: targetPath }, 30_000);
      if (res?.ok) return { found: res.found, reason: res.reason ?? null, element: res.element ?? null, ...(res.surfaces ? { surfaces: res.surfaces } : {}) };
    }
    const script = `import json, sys, pyatspi
${PYATSPI_APP}
desktop = pyatspi.Registry.getDesktop(0)
app_name = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else None
target_path, target_pid = unpack_path(sys.argv[2])
root = resolve_app(desktop, app_name, target_pid)
if root is None:
    print(json.dumps({"found": False, "element": None, "reason": "app_not_found"}))
    sys.exit(0)
node = root
popup = False
ok = True
for k in target_path:
    found = None
    try:
        if 0 <= k < node.childCount:
            found = node.getChildAtIndex(k)
    except Exception:
        found = None
    if found is None:
        ok = False
        break
    node = found
    popup = popup or in_popup(node)
if not ok:
    print(json.dumps({"found": True, "element": None, "reason": "element_stale"}))
    sys.exit(0)
ext = extents(node, "DESKTOP_COORDS")
facts = app_facts(root)
surface = unplaced_surface(root, facts, target_path[0]) if target_path else None
print(json.dumps({"found": True, "reason": None, **({"surfaces": {**facts, "windows": {str(target_path[0]): surface}}} if surface else {}), "element": {
    "role": node.getRoleName() or None, "label": node.name or None,
    "position": {"x": ext.x, "y": ext.y} if ext else None,
    "size": {"w": ext.width, "h": ext.height} if ext else None,
    **({"window_position": window_position(node, popup)} if surface else {})}}))`;
    const r = await run(pythonBin, ["-c", script, name, JSON.stringify(pid ? { path: targetPath, pid } : targetPath)], { timeoutMs: 30_000 });
    const out = tryJson(r.stdout.trim().split("\n").pop() ?? "", null);
    if (!out) throw new ExecError(`AT-SPI resolve failed: ${(r.stderr || r.stdout).slice(0, 250)}`, r);
    return out;
  }

  async function tryLinuxChromiumPointer(win, steps) {
    if (!allowCdp || !win || !(win.pid > 0) || !win.frame) return null;
    const context = {
      pid: win.pid,
      window: { ...win.frame, id: win.id },
      client: win.client ?? win.frame,
      title: win.title ?? "",
    };
    try {
      return await linuxChromiumPointer(context, steps, {
        run,
        demoMode: isDemoPacing(),
        extra: { cacheNegative: true, procFs: exec?.procFs, poolKey: exec?.procFs ?? api },
      });
    } catch (err) {
      if (err?.code === "chromium_pointer_unavailable" && !err.inputMayHaveBeenSent) return null;
      throw err;
    }
  }

  async function tryLinuxChromiumType(win, text) {
    if (!allowCdp || !win || !(win.pid > 0) || !win.frame) return null;
    const context = {
      pid: win.pid,
      window: { ...win.frame, id: win.id },
      client: win.client ?? win.frame,
      title: win.title ?? "",
    };
    const paced = isDemoPacing();
    try {
      return await linuxChromiumInsertText(context, text, {
        run,
        demoMode: paced,
        paced,
        extra: { cacheNegative: true, procFs: exec?.procFs, poolKey: exec?.procFs ?? api },
      });
    } catch (err) {
      if (err?.code === "chromium_pointer_unavailable" && !err.inputMayHaveBeenSent) return null;
      throw err;
    }
  }

  function clickStepsForCdp(x, y, button, clicks) {
    const cdpBtn = button === 3 ? 1 : button === 2 ? 2 : 0;
    const downType = button === 3 ? 3 : button === 2 ? 25 : 1;
    const upType = button === 3 ? 4 : button === 2 ? 26 : 2;
    const steps = [{ type: 5, x, y, button: 0 }];
    for (let c = 1; c <= clicks; c++) {
      steps.push({ type: downType, x, y, button: cdpBtn, clickState: c });
      steps.push({ type: upType, x, y, button: cdpBtn, clickState: c });
    }
    return steps;
  }

  // ---------- input helpers ----------
  function clickButton(button, clicks) {
    if (session === "x11") {
      const args = ["click"];
      if (clicks > 1) args.push("--repeat", String(clicks), "--delay", currentStepPacing().batched ? "35" : "80");
      args.push(String(button));
      return xdotool(args);
    }
    return wl.click(button, clicks);
  }

  /** The display with this 1-based index from list_displays, or a bad_args error naming the indexes that exist. */
  async function displayByIndex(index) {
    if (!Number.isInteger(index) || index < 1) throw Object.assign(new ExecError("display must be a whole number from list_displays, starting at 1"), { code: "bad_args" });
    const displays = await api.list_displays();
    const d = displays.find((x) => x.index === index);
    if (!d) throw Object.assign(new ExecError(`no display ${index}; have [${displays.map((x) => x.index).join(", ")}]`), { code: "bad_args" });
    return d;
  }

  async function liveFrame({ max_dimension = 960, if_none_match } = {}) {
    const maxDim = Number.isInteger(max_dimension) ? Math.min(1280, Math.max(256, max_dimension)) : 960;
    const ifNoneMatch = typeof if_none_match === "string" && if_none_match.length > 0 && if_none_match.length <= 128 ? if_none_match : null;
    const base = {
      ok: true,
      data_url: null,
      target: null,
      container: null,
      parked: false,
      virtual_display_id: 0,
      streaming: false,
      mode: "background",
      reduce_motion: effectiveReduceMotion(),
      unbranded: effectiveUnbranded(),
      demo_mode: effectiveDemoMode(),
      pointer: null,
    };
    await probeSession();
    if (session === "x11" && agentCaps.x11) {
      const snap = await x11Snapshot();
      const activeWin = snap?.active && Array.isArray(snap.windows) ? snap.windows.find((w) => w.id === snap.active) : null;
      const res = await agentCall("x11_capture", {
        max_dimension: maxDim,
        ...(ifNoneMatch ? { if_none_match: ifNoneMatch } : {}),
      }, 5_000);
      if (res?.ok) {
        const target = activeWin ? { name: activeWin.name, pid: activeWin.pid } : null;
        if (res.unchanged === true) {
          return {
            ...base,
            target,
            unchanged: true,
            frame_hash: res.frame_hash ?? null,
            frame: res.frame ?? null,
            pixels: res.pixels ?? null,
            streaming: true,
            source: "x11_getimage",
            pointer: snap?.cursor ?? null,
          };
        }
        if (res.data) {
          return {
            ...base,
            target,
            data_url: `data:${res.mime || "image/png"};base64,${res.data}`,
            mime: res.mime || "image/png",
            frame_hash: res.frame_hash ?? null,
            frame: res.frame ?? null,
            pixels: res.pixels ?? null,
            streaming: true,
            source: "x11_getimage",
            pointer: snap?.cursor ?? null,
          };
        }
      }
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-live-"));
    const tmp = path.join(dir, "frame.png");
    try {
      await takeShot(tmp, null);
      const origDims = pngSize(tmp);
      await scaleRaster(tmp, maxDim, { optional: true });
      const dims = pngSize(tmp);
      const bytes = fs.readFileSync(tmp);
      const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 24);
      const frame = origDims ? { x: 0, y: 0, w: origDims.w, h: origDims.h } : null;
      if (ifNoneMatch && ifNoneMatch === hash) {
        return { ...base, unchanged: true, frame_hash: hash, frame, pixels: dims, streaming: true, source: session === "wayland" ? "grim" : "scrot" };
      }
      return {
        ...base,
        data_url: `data:image/png;base64,${bytes.toString("base64")}`,
        mime: "image/png",
        frame_hash: hash,
        frame,
        pixels: dims,
        streaming: true,
        source: session === "wayland" ? "grim" : "scrot",
      };
    } catch {
      return base;
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }

  const rawApi = {
    platform: "linux",
    releaseInput,
    liveFrame,
    browser_start: browser.start,
    browser_status: browser.status,
    browser_navigate: browser.navigate,
    browser_snapshot: browser.snapshot,
    browser_click: browser.click,
    browser_control: browser.control,
    browser_type: browser.type,
    browser_key: browser.key,
    browser_scroll: browser.scroll,
    browser_wait: browser.wait,
    browser_screenshot: browser.screenshot,
    browser_stop: browser.stop,
    closeSession: async () => {
      for (const id of recordings.keys()) noteRecordingActive(id, false);
      await Promise.all([...recordings.values()].map((entry) => stopRecording(entry, 3_000)));
      recordings.clear();
      clearLinuxCdpPool(exec?.procFs ?? api);
      closeAgent();
      await browser.close().catch(() => {});
      wl.close();
    },
    probe: async () => {
      const s = await probeSession();
      const wlInput = s === "wayland" ? await wl.inputStatus() : null;
      const x11ShotReady = session === "x11" && (agentCaps.x11 || tools.scrot || tools.import);
      const x11InputReady = session === "x11" && (agentCaps.xtest || tools.xdotool);
      const caps = {
        screenshot: !!((session === "wayland" && tools.grim) || x11ShotReady),
        clipboard: !!(tools.xclip || tools.xsel || (tools["wl-copy"] && tools["wl-paste"])),
        recording: session === "x11" && !!tools.ffmpeg,
        accessibility_tree: tools.pyatspi,
        held_input: exec?.persistentInputOwner === true && (session === "x11" ? x11InputReady : !!wlInput?.ok),
        raw_input: session === "x11" ? x11InputReady : !!wlInput?.ok,
        resident_agent: Boolean(agentLink?.alive),
        chromium_cdp: allowCdp,
      };
      const missing = [];
      if (exec?.persistentInputOwner !== true) missing.push("connected Computer Use desktop helper (held keys, held buttons and drag)");
      if (session === "x11" && !x11InputReady) missing.push("xdotool (input)");
      if (session === "wayland" && !tools.grim) missing.push("grim (screenshots)");
      if (session === "x11" && !x11ShotReady) missing.push("scrot or imagemagick (screenshots)");
      if (!(session === "x11" && tools.ffmpeg)) missing.push("ffmpeg with x11grab (screen recording; X11 only)");
      if (!tools.pyatspi) missing.push("python3-pyatspi (accessibility tree)");
      // Real permission probes, not just `have()`: each check is bounded to 10s.
      const permissions = { input: "failed", screen_capture: "failed", accessibility: "unavailable" };
      if (session === "x11" && agentCaps.xtest) {
        const snap = await x11Snapshot();
        permissions.input = snap?.display_size?.w > 0 ? "ok" : "failed";
      } else if (session === "x11" && tools.xdotool) {
        const r = await run("xdotool", ["getdisplaygeometry"], { timeoutMs: 10_000 });
        permissions.input = r.code === 0 ? "ok" : "failed";
      } else if (session === "wayland") {
        // Input needs a compositor that names the receiving app and offers
        // the virtual keyboard and pointer protocols; otherwise it is refused.
        permissions.input = wlInput.ok ? "ok" : "refused";
      }
      if (session === "x11" && agentCaps.x11) {
        const cap = await agentCall("x11_capture", { x: 0, y: 0, w: 2, h: 2 }, 5_000);
        if (cap?.ok) permissions.screen_capture = "ok";
      }
      if (permissions.screen_capture !== "ok") {
        try {
          const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-probe-"));
          try {
            await takeShot(path.join(dir, "probe.png"), [0, 0, 2, 2]);
            permissions.screen_capture = "ok";
          } finally {
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
          }
        } catch {}
      }
      if (tools.pyatspi) {
        if (atspiBusReady !== null) {
          permissions.accessibility = atspiBusReady ? "ok" : "failed";
        } else if (agentCaps.pyatspi) {
          permissions.accessibility = agentCaps.atspi_ready ? "ok" : "failed";
        } else {
          const r = await run(pythonBin, ["-c", "import pyatspi; pyatspi.Registry.getDesktop(0).childCount"], { timeoutMs: 10_000 });
          permissions.accessibility = r.code === 0 ? "ok" : "failed";
        }
      }
      if (permissions.screen_capture === "failed" || permissions.input === "failed") {
        const bad = [];
        if (permissions.input === "failed") bad.push("input (xdotool getdisplaygeometry)");
        if (permissions.screen_capture === "failed") bad.push(`screen_capture (${session === "wayland" ? "grim" : "scrot/import"} probe shot)`);
        const e = new ExecError(`permission checks failed: ${bad.join("; ")} — permissions ${JSON.stringify(permissions)}`);
        e.code = "permissions_denied";
        throw e;
      }
      return { platform: "linux", session: s, session_reason: sessionReason, capabilities: caps, permissions, missing,
        ...(wlInput && !wlInput.ok ? { input_reason: wlInput.reason } : {}),
        note: s !== "wayland" ? "Every capability probes at call time and fails closed naming the missing tool."
          : wlInput.ok ? "Wayland session: input goes through virtual keyboard and pointer devices, and the compositor names the app that receives it."
          : "Wayland session: screenshots, clipboard and the AT-SPI tree only. Keyboard and pointer input are refused because this compositor does not tell Codewhale which app would receive them." };
    },
    list_displays: async () => {
      await probeSession();
      if (session === "x11" && tools.xrandr) {
        const r = await run("xrandr", ["--query"], { timeoutMs: 15_000 });
        if (r.code !== 0) throw new ExecError(`xrandr exited ${r.code}: ${r.stderr.trim().slice(0, 200)}`, r);
        const displays = [];
        let i = 1;
        for (const m of r.stdout.matchAll(/^(\S+) connected (?:primary )?(\d+)x(\d+)\+(\d+)\+(\d+)/gm)) {
          displays.push({ index: i++, name: m[1], points: { x: Number(m[4]), y: Number(m[5]), w: Number(m[2]), h: Number(m[3]) }, pixels: { w: Number(m[2]), h: Number(m[3]) }, scale: 1, main: /primary/.test(m[0]) });
        }
        // Without a primary output (Xvfb has none) the first one is main.
        if (displays.length && !displays.some((d) => d.main)) displays[0].main = true;
        if (displays.length) return displays;
      }
      if (session === "x11" && agentCaps.x11) {
        const snap = await x11Snapshot();
        if (snap?.display_size?.w > 0 && snap?.display_size?.h > 0) {
          return [{ index: 1, name: process.env.DISPLAY || "x11", points: { x: 0, y: 0, w: snap.display_size.w, h: snap.display_size.h }, pixels: { w: snap.display_size.w, h: snap.display_size.h }, scale: 1, main: true }];
        }
      }
      if (session === "wayland") {
        const displays = await wl.displays();
        if (displays) return displays;
      }
      throw new ExecError("display enumeration needs xrandr (X11) or swaymsg/hyprctl (Wayland) — install one and retry");
    },
    switch_display: async ({ index } = {}) => {
      const d = await displayByIndex(index ?? 1);
      activeDisplay = d.index;
      return { activeDisplay, display: d, note: "later screenshots without display, region or app_ref capture this display; the default stays the whole virtual screen until a display is chosen" };
    },
    identify_app: async (ref = {}) => {
      const name = typeof ref.name === "string" && ref.name.trim() ? ref.name.trim() : null;
      const pid = Number.isInteger(ref.pid) && ref.pid > 0 ? ref.pid : null;
      if (!name && !pid) return null;
      try { await probeSession(); } catch (err) {
        if (err?.code === "no_session") return null;
        throw err;
      }
      const windows = await desktopWindows();
      const apps = await atspiApps();
      const ownWindow = (w) => pid ? w.pid === pid : sameName(w.name, name) || sameName(w.comm, name);
      const pids = new Set(pid ? [pid] : [...windows.filter(ownWindow), ...(apps ?? []).filter((a) => sameName(a.name, name))].map((entry) => entry.pid).filter((id) => id > 0));
      const unread = (apps ?? []).filter((a) => a.name == null);
      if (apps ? unread.some((a) => !pids.size || !(a.pid > 0) || pids.has(a.pid)) : accessibilityExpected()) {
        throw Object.assign(new ExecError("the app's accessibility name could not be read, so it cannot be checked against blocked apps; retry"), { code: "consent_identity_ambiguous" });
      }
      const own = windows.filter((w) => w.pid > 0 ? pids.has(w.pid) : ownWindow(w));
      const names = [...new Set([...own.flatMap((w) => [w.name, w.comm]), ...(apps ?? []).filter((a) => pids.has(a.pid)).map((a) => a.name), ...[...pids].map(procComm)].filter(Boolean))];
      if (!names.length) return null;
      return { name: names[0], pid: pids.size === 1 ? [...pids][0] : null, aliases: names.slice(1), titles: names };
    },
    list_apps: async () => {
      await probeSession();
      if (session === "x11" && (agentCaps.x11 || tools.wmctrl)) {
        // One entry per process: the pid is what lets a consent decision or
        // kill_app name exactly one of several instances of the same program.
        const seen = new Map();
        for (const w of await wmctrlWindows()) {
          const key = `${w.pid}|${w.wm_class}`;
          const entry = seen.get(key) ?? { name: w.name, wm_class: w.wm_class, pid: w.pid, process: procComm(w.pid), windows: 0 };
          entry.windows++;
          seen.set(key, entry);
        }
        return { apps: await withAccessibleNames([...seen.values()]) };
      }
      if (session === "wayland" && (tools.swaymsg || tools.hyprctl)) {
        const seen = new Map();
        for (const w of (await wl.windows()) ?? []) {
          const key = `${w.pid}|${w.wm_class}`;
          const entry = seen.get(key) ?? { name: w.wm_class, wm_class: w.wm_class, pid: w.pid, process: w.process, windows: 0 };
          entry.windows++;
          seen.set(key, entry);
        }
        return { apps: await withAccessibleNames([...seen.values()]) };
      }
      throw new ExecError("list_apps needs wmctrl (X11) or swaymsg/hyprctl (Wayland)");
    },
    list_windows: async (args = {}) => {
      rejectWindowSelectors(args);
      const app = Object.hasOwn(args, "app_ref") ? appName(args.app_ref) : null;
      await probeSession();
      if (session === "x11" && (agentCaps.x11 || tools.wmctrl)) {
        // Top-most first. Frames include decorations, the same rectangles the
        // screenshot and recording paths crop to.
        const all = (await x11Windows()) ?? (await wmctrlWindows()).map((w) => ({ ...w, frame: null, viewable: null, comm: procComm(w.pid) }));
        const windows = (app ? await windowsNamed(all, app) : [...all]).reverse().map((w) => ({
          id: w.id, title: w.title, wm_class: w.wm_class, pid: w.pid, process: w.comm ?? null,
          position: w.frame ? { x: w.frame.x, y: w.frame.y } : null,
          size: w.frame ? { w: w.frame.w, h: w.frame.h } : null,
          viewable: w.viewable,
        }));
        return { windows };
      }
      if (session === "wayland") {
        const windows = await wl.windows();
        if (windows && app) {
          const ids = new Set((await windowsNamed(await desktopWindows(), app)).map((w) => w.id));
          return { windows: windows.filter((w) => ids.has(w.id)) };
        }
        if (windows) return { windows };
      }
      throw new ExecError("list_windows needs wmctrl (X11), swaymsg (sway) or hyprctl (hyprland)");
    },
    set_window_frame: async ({ app_ref, window_id, frame } = {}) => {
      if (!frame || !Number.isFinite(frame.x) || !Number.isFinite(frame.y) || !Number.isFinite(frame.w) || !Number.isFinite(frame.h) || frame.w <= 0 || frame.h <= 0) {
        throw Object.assign(new ExecError("set_window_frame needs frame {x,y,w,h} with positive w/h"), { code: "bad_args" });
      }
      if (!Number.isSafeInteger(window_id) || window_id < 0) {
        throw Object.assign(new ExecError("set_window_frame needs window_id (a non-negative window index or id from list_windows)"), { code: "bad_args" });
      }
      const filterApp = app_ref !== undefined ? appName(app_ref) : null;
      await probeSession();
      if (session === "wayland") {
        const all = await desktopWindows();
        const list = filterApp ? await windowsNamed(all, filterApp) : all;
        const win = list.find((w) => Number(w.id) === window_id) ?? list[window_id];
        if (!win) throw Object.assign(new ExecError(`no window matches window_id ${window_id}`), { code: "window_not_found" });
        const res = await wl.setWindowFrame(win, frame);
        return { window_id, ...res };
      }
      const all = await x11Windows();
      if (!all) throw Object.assign(new ExecError("the window manager does not publish window geometry"), { code: "no_window_manager" });
      const topFirst = (filterApp ? await windowsNamed(all, filterApp) : [...all]).reverse();
      const win = topFirst.find((w) => parseInt(w.id, 16) === window_id) ?? topFirst[window_id];
      if (!win) throw Object.assign(new ExecError(`no window matches window_id ${window_id}`), { code: "window_not_found" });
      const ix = Math.round(frame.x);
      const iy = Math.round(frame.y);
      const iw = Math.round(frame.w);
      const ih = Math.round(frame.h);
      const waitMs = resolveReportMs(60);
      if (agentCaps.x11) {
        const res = await agentCall("x11_set_window_frame", { window_id: win.id, x: ix, y: iy, w: iw, h: ih, wait_ms: waitMs }, 10_000);
        if (res?.ok) return { window_id, id: res.id, title: res.title, before: res.before, after: res.after, requested: res.requested, verified: res.verified === true };
      }
      const ext = win.extents ?? { left: 0, right: 0, top: 0, bottom: 0 };
      const cw = Math.max(1, iw - ext.left - ext.right);
      const ch = Math.max(1, ih - ext.top - ext.bottom);
      if (tools.wmctrl) {
        await softRun("wmctrl", ["-i", "-r", win.id, "-b", "remove,maximized_vert,maximized_horz"]);
        const r = await run("wmctrl", ["-i", "-r", win.id, "-e", `0,${ix},${iy},${cw},${ch}`], { timeoutMs: 5_000 });
        if (r.code !== 0) throw new ExecError(`wmctrl set_window_frame failed: ${r.stderr.trim().slice(0, 160)}`, r);
      } else {
        const decId = String(parseInt(win.id, 16));
        await xdotool(["windowmove", "--sync", decId, String(ix), String(iy)]);
        await xdotool(["windowsize", "--sync", decId, String(cw), String(ch)]);
      }
      if (waitMs > 0) await wait(waitMs);
      const updated = (await x11Windows())?.find((w) => w.id === win.id);
      const after = updated?.frame ?? null;
      const requested = { x: ix, y: iy, w: iw, h: ih };
      const verified = Boolean(
        after
        && Math.abs(after.x - requested.x) <= 12
        && Math.abs(after.y - requested.y) <= 36
        && Math.abs(after.w - requested.w) <= 12
        && Math.abs(after.h - requested.h) <= 36
      );
      return { window_id, id: win.id, title: win.title, before: win.frame ?? null, after, requested, verified };
    },
    open_application: async ({ name, bundle_id: bid, url: urlArg, activate } = {}) => {
      const target = name ?? bid;
      if (!target || !/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(target)) throw new ExecError("open_application needs a plain executable/desktop name");
      // activate defaults to background: on X11 a new window grabs focus, so
      // remember the active window and hand focus back after the launch.
      let prevWindow = null;
      if (activate !== true) {
        try {
          await probeSession();
          if (session === "x11") {
            const snap = await x11Snapshot();
            if (snap?.active) prevWindow = snap.active;
            else if (tools.xdotool) {
              const active = await run("xdotool", ["getactivewindow"], { timeoutMs: 3_000 });
              if (active.code === 0 && /^\d+$/.test(active.stdout.trim())) prevWindow = active.stdout.trim();
            }
          } else if (session === "wayland") prevWindow = await wl.focusedWindow();
        } catch { /* no session/tools — the launch itself is still fine */ }
      }
      await spawnDetached(target, urlArg ? [urlArg] : [], "", true);
      const settleMs = resolveReportMs(500);
      if (settleMs > 0) await wait(settleMs);
      let focusRestored = false;
      if (prevWindow) {
        try {
          if (session === "wayland") {
            focusRestored = await wl.focusWindow(prevWindow);
          } else if (agentCaps.x11) {
            focusRestored = (await agentCall("x11_activate_window", { window_id: prevWindow }, 3_000))?.ok === true;
          } else {
            focusRestored = (await run("xdotool", ["windowactivate", prevWindow], { timeoutMs: 3_000 })).code === 0;
          }
        } catch { /* best-effort */ }
      }
      return { launched: true, name: target, url: urlArg ?? null, activate: activate === true, ...(activate === true ? {} : { focus_restored: focusRestored }) };
    },
    get_app_state: async ({ app_ref, window_id, detail, compact, interactive, query, role, root_path, root_window_index, max_elements, max_depth, timeout_ms, include_hidden } = {}) => {
      const name = appName(app_ref);
      if (window_id !== undefined) throw Object.assign(new ExecError("Linux app-state window_id selection is unavailable"), { code: "unsupported_selector" });
      if (root_window_index !== undefined && root_window_index !== 0) {
        throw Object.assign(new ExecError("Linux accessibility paths start at the app root; window selectors are unavailable"), { code: "unsupported_selector" });
      }
      const walkOpts = {
        ...(detail ? { detail } : {}),
        ...(compact === true ? { compact: true } : {}),
        ...(interactive === true ? { interactive: true } : {}),
        ...(typeof query === "string" && query ? { query } : {}),
        ...(typeof role === "string" && role ? { role } : {}),
        ...(Array.isArray(root_path) && root_path.length ? { root_path } : {}),
        ...(Number.isInteger(max_elements) ? { max_elements } : {}),
        ...(Number.isInteger(max_depth) ? { max_depth } : {}),
        ...(Number.isFinite(timeout_ms) ? { timeout_ms } : {}),
        ...(include_hidden === true ? { include_hidden: true } : {}),
      };
      if (allowAgent) {
        try { await probeSession(); } catch {}
      }
      const walk = async (pid) => {
        const opts = { ...walkOpts, ...(pid ? { pid } : {}) };
        let t = null;
        if (allowAgent && agentCaps.pyatspi) {
          const res = await agentCall("atspi_walk", { app_name: name, ...opts }, 45_000);
          if (res?.ok) t = res;
          else if (res?.code === "element_stale") throw Object.assign(new ExecError("root_ref element is no longer present in the accessibility tree"), { code: "element_stale" });
        }
        t ??= await run(pythonBin, ["-c", PYATSPI_WALK, name, JSON.stringify(opts)], { timeoutMs: 45_000 }).then((r) =>
          tryJson((r.stdout.trim().split("\n").pop() ?? ""), null));
        if (!t) throw new ExecError("AT-SPI walk failed — is python3-pyatspi installed and the desktop running an accessibility bus (AT_SPI_BUS)?");
        if (t.code === "element_stale") throw Object.assign(new ExecError("root_ref element is no longer present in the accessibility tree"), { code: "element_stale" });
        return t.found && pid ? { ...t, name, accessibility_name: t.name } : t;
      };
      if (name) await probeSession().catch(() => {});
      const { surfaces, ...t } = await byAppName(name, walk, (out) => !out.found);
      if (!t.found) throw await appNotFound();
      await placeOnScreen(surfaces, t.elements);
      return t;
    },
    screenshot: async (args = {}) => {
      rejectWindowSelectors(args);
      const appRef = Object.hasOwn(args, "app_ref") ? appName(args.app_ref) : null;
      const { region } = args;
      const outPath = recordingsOutputPath(args.path);
      if (args.max_dimension !== undefined && (!Number.isInteger(args.max_dimension) || args.max_dimension < 256 || args.max_dimension > 8192)) {
        throw Object.assign(new ExecError("max_dimension must be an integer between 256 and 8192"), { code: "bad_args" });
      }
      await probeSession();
      const dir = recordingsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = outPath ?? path.join(dir, `shot-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(3).toString("hex")}.png`);
      // app_ref crops to the app's window frame. The crop is the screen
      // there, so anything stacked above the window appears in it; the
      // receipt names those windows rather than pretending they are absent.
      let shotRegion = region;
      let windowInfo = null;
      let occludedBy = null;
      const wantedDisplay = args.display === "all" ? null : args.display ?? (appRef === null && !region ? activeDisplay : null);
      if (wantedDisplay != null) {
        if (region || appRef !== null) throw Object.assign(new ExecError("choose display, region or app_ref, not a combination"), { code: "bad_args" });
        const d = await displayByIndex(wantedDisplay);
        shotRegion = [d.points.x, d.points.y, d.points.w, d.points.h];
      }
      if (appRef !== null) {
        if (region) throw Object.assign(new ExecError("choose app_ref or region, not both"), { code: "bad_args" });
        const frame = await appFrame(appRef);
        shotRegion = frame.rect;
        windowInfo = { id: frame.win.id, title: frame.win.title, wm_class: frame.win.wm_class, pid: frame.win.pid };
        occludedBy = frame.occludedBy;
      }
      const effectiveMaxDim = args.max_dimension !== undefined ? args.max_dimension : (outPath ? undefined : defaultMaxDimension());
      let origDims = null;
      let capturedByAgent = false;
      if (session === "x11" && agentCaps.x11) {
        outputPath(file);
        const cap = await agentCall("x11_capture", {
          ...(shotRegion ? { x: Math.round(shotRegion[0]), y: Math.round(shotRegion[1]), w: Math.round(shotRegion[2]), h: Math.round(shotRegion[3]) } : {}),
          ...(effectiveMaxDim ? { max_dimension: effectiveMaxDim } : {}),
          file,
        }, 10_000);
        if (cap?.ok && fs.existsSync(file)) {
          capturedByAgent = true;
          origDims = cap.orig_pixels ?? null;
        }
      }
      if (!capturedByAgent) {
        await takeShot(file, shotRegion);
        origDims = pngSize(file);
        await scaleRaster(file, effectiveMaxDim, { optional: args.max_dimension === undefined });
      }
      const dims = pngSize(file);
      const points = shotRegion ? { x: shotRegion[0], y: shotRegion[1], w: shotRegion[2], h: shotRegion[3] } : origDims ? { x: 0, y: 0, w: origDims.w, h: origDims.h } : null;
      lastRaster = {
        file,
        bytes: fs.statSync(file).size,
        // Region rasters describe the region; full shots get geometry from the
        // PNG itself. `scale` is derived below because max_dimension can make
        // pixels differ from screen points.
        points,
        pixels: dims ?? (shotRegion ? { w: Math.round(shotRegion[2]), h: Math.round(shotRegion[3]) } : null),
        scale: points?.w && dims ? dims.w / points.w : 1,
        capturedAt: new Date().toISOString(),
      };
      rasters = new Map([[file, lastRaster]]);
      return { ...lastRaster, ...(windowInfo ? { window: windowInfo, occluded_by: occludedBy, occlusion_note: occludedBy.length ? "windows listed in occluded_by are stacked above this window and appear in the crop" : null } : {}) };
    },
    resolve_element: async ({ app_ref, windowIndex, window_id, path: pathArr } = {}) => {
      const name = appName(app_ref);
      assertAppRootWindow(windowIndex, window_id);
      await probeSession();
      need("python3", "element resolution (AT-SPI)");
      const resolved = await byAppName(name, (pid) => resolveAttempt(name, pid, pathArr ?? []), (out) => out.reason === "app_not_found");
      const { surfaces, ...out } = resolved;
      if (out.element) {
        await placeOnScreen(surfaces, [Object.assign(out.element, { path: pathArr ?? [] })]);
        delete out.element.path;
      }
      return out;
    },
    // Crops a backend-owned raster (the requested server-bound source if known,
    // otherwise the latest raster); an untrusted caller-named path is ignored.
    zoom: async ({ region, path: outPath, source } = {}) => {
      // Validate the caller's output path before anything else runs.
      const explicitOut = recordingsOutputPath(outPath);
      need("ffmpeg", "zoom/crop");
      const parent = (typeof source === "string" && rasters.has(source)) ? rasters.get(source) : lastRaster;
      const src = parent?.file;
      if (!src) throw new ExecError("no screenshot taken yet on this computer — call screenshot first");
      const out = outputPath(explicitOut ?? path.join(recordingsDir(), `zoom-${crypto.randomBytes(4).toString("hex")}.png`));
      const cropped = await run("ffmpeg", ["-y", "-loglevel", "error", "-i", src, "-vf", `crop=${Math.round(region[2])}:${Math.round(region[3])}:${Math.round(region[0])}:${Math.round(region[1])}`, out], { timeoutMs: 20_000 });
      if (cropped.aborted) throw Object.assign(new ExecError("computer request cancelled", cropped), { code: "cancelled" });
      if (cropped.timedOut) throw new ExecError("timeout after 20000ms: ffmpeg", cropped);
      if (cropped.code !== 0) throw new ExecError(`ffmpeg exited ${cropped.code}: ${(cropped.stderr || cropped.stdout || "").trim().slice(0, 300)}`, cropped);
      const [x, y, w, h] = region.map(Math.round);
      const child = { file: out, bytes: fs.statSync(out).size, region, source: src,
        points: { x: (parent.points?.x ?? 0) + x / parent.scale, y: (parent.points?.y ?? 0) + y / parent.scale, w: w / parent.scale, h: h / parent.scale },
        pixels: { w, h }, scale: parent.scale, capturedAt: new Date().toISOString() };
      rasters.set(out, child);
      if (rasters.size > 16) {
        for (const k of rasters.keys()) {
          if (k !== src && k !== out) {
            rasters.delete(k);
            if (rasters.size <= 16) break;
          }
        }
      }
      lastRaster = child;
      return { ...child };
    },
    left_click: async ({ target, strategy }) => { assertNum(target.x, "x"); assertNum(target.y, "y"); assertEventStrategy(strategy); await assertUncovered(target); return inputChain(target.x, target.y, () => clickButton(1, 1), { button: 1, clicks: 1 }); },
    double_click: async ({ target }) => { await assertUncovered(target); return inputChain(target.x, target.y, () => clickButton(1, 2), { button: 1, clicks: 2 }); },
    triple_click: async ({ target }) => { await assertUncovered(target); return inputChain(target.x, target.y, () => clickButton(1, 3), { button: 1, clicks: 3 }); },
    right_click: async ({ target }) => { await assertUncovered(target); return inputChain(target.x, target.y, () => clickButton(3, 1), { button: 3, clicks: 1 }); },
    middle_click: async ({ target }) => { await assertUncovered(target); return inputChain(target.x, target.y, () => clickButton(2, 1), { button: 2, clicks: 1 }); },
    mouse_move: async ({ target }) => {
      await assertUncovered(target);
      const nx = Math.round(assertNum(target.x, "x"));
      const ny = Math.round(assertNum(target.y, "y"));
      await probeSession();
      if (allowCdp && session === "x11") {
        const windows = await x11Windows();
        const win = windows ? [...windows].reverse().find((w) => w.viewable && w.frame && nx >= w.frame.x && ny >= w.frame.y && nx < w.frame.x + w.frame.w && ny < w.frame.y + w.frame.h) : null;
        if (win) {
          const cdpRes = await tryLinuxChromiumPointer(win, [{ type: 5, x: nx, y: ny, button: 0 }]);
          if (cdpRes) return { ...cdpRes, at: { x: nx, y: ny } };
        }
      }
      await inputMove(nx, ny);
      return { action_sent: true, at: { x: nx, y: ny } };
    },
    left_click_drag: async ({ from_target: from, to }) => {
      await assertUncovered(from);
      await assertUncovered(to);
      requireInputOwner();
      const fromWin = await assertPointerWindowReady(from.x, from.y);
      const toWin = await assertPointerWindowReady(to.x, to.y);
      if (allowCdp && fromWin && toWin && fromWin.id === toWin.id) {
        const steps = [{ type: 5, x: from.x, y: from.y, button: 0 }, { type: 1, x: from.x, y: from.y, button: 0, clickState: 1 }];
        const segs = isDemoPacing() ? 10 : 5;
        for (let i = 1; i <= segs; i++) {
          steps.push({ type: 6, x: from.x + ((to.x - from.x) * i) / segs, y: from.y + ((to.y - from.y) * i) / segs, button: 0 });
        }
        steps.push({ type: 2, x: to.x, y: to.y, button: 0, clickState: 1 });
        const cdpRes = await tryLinuxChromiumPointer(fromWin, steps);
        if (cdpRes) return { ...cdpRes, from, to };
      }
      await inputMove(from.x, from.y);
      throwIfAborted();
      mouseHeld = true;
      try {
        if (session === "x11") {
          if (agentCaps.xtest) {
            const r = await agentCall("x11_button", { button: 1, down: true }, 5_000);
            if (r?.ok) mouseHeldByAgent = true;
            else await xdotool(["mousedown", "1"]);
          } else {
            await xdotool(["mousedown", "1"]);
          }
        } else {
          await wl.mouseDown();
        }
        const fastBatched = currentStepPacing().batched && !isDemoPacing();
        const stepsCount = isDemoPacing() ? 18 : fastBatched ? 5 : 10;
        const stepDelay = isDemoPacing() ? 14 : fastBatched ? 6 : 20;
        for (let i = 1; i <= stepsCount; i++) {
          await wait(stepDelay);
          await inputMove(from.x + ((to.x - from.x) * i) / stepsCount, from.y + ((to.y - from.y) * i) / stepsCount, { instant: true });
        }
      } finally { await releaseMouse(); }
      return { action_sent: true, from, to };
    },
    left_mouse_down: async ({ target } = {}) => {
      await assertUncovered(target);
      requireInputOwner();
      await probeSession();
      const at = target ?? await cursorPoint();
      await assertPointerWindowReady(at.x, at.y);
      if (target) await inputMove(target.x, target.y);
      throwIfAborted();
      mouseHeld = true;
      try {
        if (session === "x11") {
          if (agentCaps.xtest) {
            const r = await agentCall("x11_button", { button: 1, down: true }, 5_000);
            if (r?.ok) mouseHeldByAgent = true;
            else await xdotool(["mousedown", "1"]);
          } else {
            await xdotool(["mousedown", "1"]);
          }
        } else {
          await wl.mouseDown();
        }
      } catch (err) { await releaseMouse(); throw err; }
      return { action_sent: true };
    },
    left_mouse_up: async ({ target } = {}) => {
      if (!mouseHeld) throw Object.assign(new ExecError("no agent pointer press to release"), { code: "input_not_held" });
      if (target) await assertUncovered(target);
      const at = target ? { x: Math.round(assertNum(target.x, "x")), y: Math.round(assertNum(target.y, "y")) } : null;
      try { if (at) await inputMove(at.x, at.y); }
      catch (error) {
        error.inputMayHaveBeenSent = true;
        throw error;
      } finally { await releaseMouse(); }
      return { action_sent: true, ...(at ? { at } : {}) };
    },
    scroll: async ({ target, direction = "down", amount = 3 }) => {
      await assertUncovered(target);
      await assertPointerWindowReady(target.x, target.y);
      const nx = Math.round(assertNum(target.x, "x"));
      const ny = Math.round(assertNum(target.y, "y"));
      if (session === "x11" && agentCaps.xtest) {
        const fastBatched = currentStepPacing().batched && !isDemoPacing();
        const res = await agentCall("x11_scroll", {
          x: nx, y: ny, direction, amount: Math.max(1, Math.min(30, Number(amount) || 3)),
          glide_ms: computeGlideMs(nx, ny),
          delay_ms: isDemoPacing() ? 24 : fastBatched ? 8 : 20,
        }, 15_000);
        if (res?.ok) {
          lastCursor = { x: nx, y: ny };
          return { action_sent: true, direction, amount };
        }
      }
      await inputMove(nx, ny);
      if (session === "x11") {
        const buttons = { down: 5, up: 4, right: 7, left: 6 };
        const delayMs = currentStepPacing().batched && !isDemoPacing() ? "15" : "60";
        await xdotool(["click", "--repeat", String(Math.max(1, Math.min(30, amount))), "--delay", delayMs, String(buttons[direction] ?? 5)]);
        return { action_sent: true, direction, amount };
      }
      return wl.scroll({ direction, amount });
    },
    type: async ({ text, target }) => {
      if (!text) return { action_sent: false, note: "empty text" };
      await probeSession();
      const { owner, activeWin } = await assertKeyboardReady({ target });
      if (activeWin) {
        const cdpRes = await tryLinuxChromiumType(activeWin, text);
        if (cdpRes) {
          lastTypedAt = Date.now();
          return { ...cdpRes, chars: text.length };
        }
      }
      if (session === "x11") {
        if (/[^\x00-\x7f]/u.test(text)) {
          need("python3", "Unicode input on X11");
          need("xmodmap", "Unicode input on X11");
          const kbOwner = owner ?? await keyboardOwner();
          const helper = fileURLToPath(new URL("./x11-unicode.py", import.meta.url));
          if (!fs.existsSync(helper)) throw Object.assign(new ExecError("Update Computer Use to send Unicode on X11."), { code: "app_upgrade_required" });
          const nonAscii = [...String(text)].filter((ch) => ch.codePointAt(0) > 127).length;
          const timeoutMs = Math.min(120_000, 20_000 + text.length * 15 + nonAscii * 400);
          const result = await run(pythonBin, [helper], {
            ownerPipe: true, timeoutMs,
            onSpawn: (child) => child.stdin.write(JSON.stringify({ text, window: kbOwner.window }) + "\n"),
          });
          const reply = tryJson(result.stdout.trim().split("\n").pop() ?? "", null);
          if (!reply?.ok || result.aborted || result.timedOut) {
            throw Object.assign(new ExecError("Unicode input did not complete; observe the target before retrying."), {
              code: reply?.error ?? (result.aborted ? "cancelled" : "input_outcome_unknown"),
              requestDispatched: reply?.action_sent !== false,
            });
          }
          lastTypedAt = Date.now();
          return { action_sent: true, chars: text.length, strategy: "x11-keymap", verified: false, verification_required: "observation" };
        }
        if (agentCaps.xtest) {
          const demo = isDemoPacing();
          const fast = currentStepPacing().batched && !demo;
          const timeoutMs = Math.min(120_000, 10_000 + text.length * (demo ? 120 : 25));
          const res = await agentCall("x11_type_ascii", { text, delay_ms: fast ? 1 : 6, demo_mode: demo }, timeoutMs);
          if (res?.ok) {
            lastTypedAt = Date.now();
            return { action_sent: true, chars: text.length };
          }
        }
        await xdotool(["type", "--delay", currentStepPacing().batched && !isDemoPacing() ? "2" : "12", "--", text]);
        lastTypedAt = Date.now();
        return { action_sent: true, chars: text.length };
      }
      await wl.type(text);
      return { action_sent: true, chars: text.length };
    },
    key: async ({ text, repeat = 1, target }) => {
      await probeSession();
      const k = xdotoolKey(text);
      const n = Math.max(1, Math.min(100, Number(repeat) || 1));
      await assertKeyboardReady({ target, allowEscape: k === "Escape" });
      if (session === "x11") {
        // Return right after typing races GTK's async completion popups (the
        // file-chooser location bar swallows the first Return to accept a
        // completion), so give the app a moment to settle first.
        if (/^(Return|KP_Enter)$/.test(k)) await settleAfterTyping();
        throwIfAborted();
        if (agentCaps.xtest) {
          const fast = currentStepPacing().batched && !isDemoPacing();
          heldKeys.set(k, "agent");
          try {
            const res = await agentCall("x11_key", { text: k, repeat: n, delay_ms: fast ? 12 : 35 }, 10_000 + n * 100);
            if (res?.ok) {
              heldKeys.delete(k);
              return { action_sent: true, key: k };
            }
            heldKeys.delete(k);
          } catch (err) {
            await releaseKey(k);
            throw err;
          }
        }
        heldKeys.set(k, "xdotool");
        try {
          await xdotool(["key", "--repeat", String(n), "--delay", currentStepPacing().batched && !isDemoPacing() ? "20" : "60", k]);
          heldKeys.delete(k);
        } finally { await releaseKey(k); }
      } else await wl.key(text, { repeat: n });
      return { action_sent: true, key: k };
    },
    hold_key: async ({ text, duration }) => {
      requireInputOwner();
      await probeSession();
      await assertKeyboardReady({});
      const k = xdotoolKey(text);
      const d = Math.max(0.05, Math.min(30, Number(duration) || 1));
      if (session === "x11") {
        throwIfAborted();
        if (agentCaps.xtest) {
          const res = await agentCall("x11_key", { text: k, down_only: true }, 5_000);
          if (res?.ok) {
            heldKeys.set(k, "agent");
            try { await wait(d * 1000); } finally { await releaseKey(k); }
            return { action_sent: true, key: k, heldSec: d };
          }
        }
        heldKeys.set(k, "xdotool");
        try {
          await xdotool(["keydown", k]);
          await wait(d * 1000);
        } finally { await releaseKey(k); }
      } else await wl.key(text, { holdMs: Math.round(d * 1000), hold: wait });
      return { action_sent: true, key: k, heldSec: d };
    },
    set_value: async ({ target, value }) => {
      // Select a supported interface before sending input. A refused write or
      // failed readback must never trigger a second, ambiguously applied edit.
      const out = await atspiResolve(target, `    state = found.getState()
    if not state.contains(pyatspi.STATE_ENABLED):
        raise RuntimeError("element_disabled")
    try:
        editor = found.queryEditableText()
    except NotImplementedError:
        editor = None
    if editor is not None:
        if not state.contains(pyatspi.STATE_EDITABLE):
            raise RuntimeError("element_read_only")
        if not editor.setTextContents(extra):
            raise RuntimeError("value_rejected")
        text = found.queryText()
        after = text.getText(0, text.characterCount)
        if after != extra:
            raise RuntimeError("value_verification_failed")
    else:
        import math
        desired = float(extra)
        if not math.isfinite(desired):
            raise RuntimeError("invalid_value")
        numeric = found.queryValue()
        numeric.currentValue = desired
        after = numeric.currentValue
        if after != desired:
            raise RuntimeError("value_verification_failed")
    print(json.dumps({"ok": True, "after": after}))`, String(value), { op: "set_value", value: String(value) });
      if (!out.ok) throw new ExecError(`set_value failed: ${out.code}`);
      return { action_sent: true, strategy: "a11y", verified: true, after: out.after };
    },
    focus: async ({ target }) => {
      const out = await atspiResolve(target, `    if not found.getState().contains(pyatspi.STATE_FOCUSABLE):
        raise RuntimeError("element_not_focusable")
    if not found.queryComponent().grabFocus():
        raise RuntimeError("focus_refused")
    print(json.dumps({"ok": True}))`, null, { op: "focus" });
      if (!out.ok) throw Object.assign(new ExecError(`focus failed: ${out.code}`), { code: "focus_failed", reason: out.code });
      // Focusing an element inside a background window does not make that
      // window active. Report it honestly: keystrokes would still go to the
      // active window, so type and key refuse with this target until it is.
      const owner = await keyboardOwner().catch(() => null);
      const targetApp = target.app_ref?.name ?? "";
      const windowActive = await ownerIsApp(owner, targetApp);
      return { action_sent: true, strategy: "a11y", focused: true, window_active: windowActive,
        ...(windowActive ? {} : { note: `the element is focused inside ${targetApp || "its app"}, but that window is not the active one, so keystrokes would go elsewhere` }) };
    },
    get_value: async ({ target }) => {
      const out = await atspiResolve(target, `    result = {"ok": False, "code": "no_value_interface"}
    try:
        text = found.queryText()
        total = text.characterCount
        result = {"ok": True, "kind": "text", "value": text.getText(0, min(total, 4000)), "characters": total, "truncated": total > 4000}
    except Exception:
        try:
            numeric = found.queryValue()
            result = {"ok": True, "kind": "numeric", "value": numeric.currentValue}
        except Exception:
            pass
    print(json.dumps(result))`, null, { op: "get_value" });
      if (!out.ok) throw Object.assign(new ExecError(`get_value failed: ${out.code}`), { code: out.code === "no_value_interface" ? "no_value" : "get_value_failed" });
      return { strategy: "a11y", kind: out.kind, value: out.value, characters: out.characters ?? null, truncated: out.truncated ?? false };
    },
    select_text: async ({ target, text_range }) => {
      const range = text_range == null ? null : text_range.map((n) => Math.trunc(Number(n)));
      if (range && (range.length !== 2 || range.some((n) => !Number.isFinite(n) || n < 0))) {
        throw Object.assign(new ExecError("text_range must be [start, length] with non-negative integers"), { code: "bad_args" });
      }
      const out = await atspiResolve(target, `    text = found.queryText()
    total = text.characterCount
    rng = None if extra in (None, "null") else json.loads(extra)
    if rng is None:
        if not text.setCaretOffset(total):
            raise RuntimeError("caret_rejected")
        print(json.dumps({"ok": True, "caret": total, "characters": total}))
    else:
        start, length = rng
        if start + length > total:
            raise RuntimeError("range_out_of_bounds")
        # AT-SPI replaces an existing selection with setSelection, but a widget
        # with none (GTK's usual state) only accepts addSelection.
        if text.getNSelections() == 0:
            selected = text.addSelection(start, start + length)
        else:
            selected = text.setSelection(0, start, start + length)
        if not selected:
            raise RuntimeError("selection_rejected")
        begin, end = text.getSelection(0)
        print(json.dumps({"ok": True, "selected": {"start": begin, "end": end}, "text": text.getText(begin, end)[:500]}))`, range ? JSON.stringify(range) : "null", { op: "select_text", range });
      if (!out.ok) throw Object.assign(new ExecError(`select_text failed: ${out.code}`), { code: "select_text_failed", reason: out.code });
      return { action_sent: true, strategy: "a11y", ...(range ? { selected: out.selected, text: out.text } : { caret: out.caret, characters: out.characters }) };
    },
    /** The focused control of the app with keyboard focus, or null when it has none or no AT-SPI presence. */
    focused_control: async () => {
      const owner = await keyboardOwner();
      if (!tools.pyatspi) return null; // without AT-SPI no control is recognized, as with an app that has none
      let out = null;
      if (agentCaps.pyatspi) {
        const res = await agentCall("atspi_focused", { app_name: owner.name, pid: owner.pid > 0 ? owner.pid : 0 }, 10_000);
        if (res?.ok) out = res;
      }
      if (!out) {
        const r = await run(pythonBin, ["-c", PYATSPI_FOCUSED, owner.name, String(owner.pid > 0 ? owner.pid : 0)], { timeoutMs: 10_000 });
        throwIfAborted();
        out = tryJson(r.stdout.trim().split("\n").pop() ?? "", null);
      }
      if (!out) throw Object.assign(new ExecError(`could not read the focused control in ${owner.name} (the AT-SPI probe did not answer)`), { code: "focused_control_unknown" });
      return out.control ? { ...out.control, app: { name: owner.name, pid: owner.pid } } : null;
    },
    input_owner: async ({ kind, point } = {}) => {
      if (kind === "keyboard") return keyboardOwner();
      if (kind !== "pointer") throw new ExecError('input_owner kind must be "keyboard" or "pointer"');
      await probeSession();
      const at = point ?? (await cursorPoint());
      return pointOwner(assertNum(at.x, "x"), assertNum(at.y, "y"));
    },
    list_sessions: async () => {
      const owner = await keyboardOwner().catch(() => null);
      return {
        via: "direct", count: 1,
        sessions: [{
          target: owner ? { name: owner.name, pid: owner.pid } : null,
          mode: "background", action: null, ageSec: 0,
          inputHeld: mouseHeld || heldKeys.size > 0,
        }],
      };
    },
    kill_app: async ({ name, bundle_id, pid, force = false } = {}) => {
      if (bundle_id) throw Object.assign(new ExecError("bundle_id is unavailable on Linux; kill by name or pid"), { code: "unsupported_selector" });
      if (!name && pid == null) throw Object.assign(new ExecError("kill_app needs name or pid"), { code: "bad_args" });
      await probeSession();
      const guarded = protectedPids();
      let target;
      if (pid != null) {
        target = Math.trunc(Number(pid));
        if (guarded.has(target)) throw Object.assign(new ExecError("refusing to terminate the Computer Use server or one of its parents"), { code: "bad_args" });
        if (!alive(target)) throw Object.assign(new ExecError(`no running process has pid ${target}`), { code: "app_not_found" });
      } else {
        const want = String(name).replace(/\.app$/i, "");
        const pids = new Set(processesNamed(want));
        for (const w of await wmctrlWindows()) if (sameName(w.name, want) && w.pid) pids.add(w.pid);
        const found = [...pids].filter((p) => !guarded.has(p) && alive(p));
        if (!found.length) throw Object.assign(new ExecError(`no running application matches "${want}"`), { code: "app_not_found" });
        if (found.length > 1) throw Object.assign(new ExecError(`${found.length} running processes match "${want}" (pids ${found.join(", ")}); pass pid to choose one`), { code: "ambiguous_application", pids: found });
        target = found[0];
      }
      if (force === true) {
        try { process.kill(target, "SIGKILL"); } catch { /* already gone */ }
        return { killed: await waitGone(target, 3_000), pid: target, method: "sigkill", forced: true };
      }
      const windows = (await wmctrlWindows()).filter((w) => w.pid === target);
      let method;
      if (windows.length) {
        // A window close is the app's own quit: it can ask to save, which is
        // what keeps unsaved work safe.
        for (const w of windows) {
          if (agentCaps.x11) {
            const r = await agentCall("x11_close_window", { window_id: w.id }, 3_000);
            if (r?.ok) continue;
          }
          await softRun("wmctrl", ["-i", "-c", w.id]);
        }
        method = "window_close";
      } else {
        try { process.kill(target, "SIGTERM"); } catch { /* already gone */ }
        method = "sigterm";
      }
      if (await waitGone(target, 5_000)) return { killed: true, pid: target, method, forced: false };
      return {
        killed: false, pid: target, method, forced: false, still_running: true,
        note: method === "window_close"
          ? "the app received a close request and is still running; it may be asking whether to save. Ask the user; retry with force:true only if unsaved work can be discarded."
          : "the process ignored SIGTERM; retry with force:true to terminate it",
      };
    },
    perform_action: async ({ target, action }) => {
      const body = `    a = found.queryAction()
    names = [a.getName(i) for i in range(a.nActions)]
    want = (extra or "click").lower()
    match = next((n for n in names if n.lower() == want), None)
    if match is None and want == "click":
        match = next((n for n in names if n.lower() in ("click", "press", "activate")), None)
    if match is None:
        print(json.dumps({"ok": False, "code": "action_not_found: " + ",".join(names)}))
    else:
        a.doAction(names.index(match))
        print(json.dumps({"ok": True, "sent": True}))`;
      const out = await atspiResolve(target, body, String(action), { op: "perform_action", action: String(action) });
      if (!out.ok) throw new ExecError(`perform_action failed: ${out.code}`);
      return { action_sent: true, strategy: "a11y", action };
    },
    read_clipboard: async () => {
      await probeSession();
      const cmd = session === "x11"
        ? (tools.xclip ? ["xclip", "-selection", "clipboard", "-o"] : ["xsel", "--clipboard", "--output"])
        : wl.clipboardRead();
      need(cmd[0], "clipboard read");
      const r = await run(cmd[0], cmd.slice(1), { timeoutMs: 10_000 });
      if (r.code !== 0) throw new ExecError("clipboard read failed", r);
      return { text: r.stdout, encoding: "utf8" };
    },
    write_clipboard: async ({ text }) => {
      await probeSession();
      const cmd = session === "x11"
        ? (tools.xclip ? ["xclip", "-selection", "clipboard"] : ["xsel", "--clipboard", "--input"])
        : wl.clipboardWrite();
      need(cmd[0], "clipboard write");
      await spawnDetached(cmd[0], cmd.slice(1), String(text ?? ""), true);
      return { written: String(text ?? "").length };
    },
    cursor_position: async () => {
      await probeSession();
      if (session === "x11") {
        const snap = await x11Snapshot();
        if (snap?.cursor) return snap.cursor;
        const out = await xdotool(["getmouselocation"]);
        const m = /x:(-?\d+)\s+y:(-?\d+)/.exec(out);
        if (!m) throw new ExecError(`could not parse xdotool getmouselocation output: ${out}`);
        return { x: Number(m[1]), y: Number(m[2]) };
      }
      throw new ExecError("cursor position needs an X11 session in this build");
    },
    // Session-owned recording: the ffmpeg child belongs to this server. It is
    // stopped by recording_stop, by session close, and by process exit.
    recordingStart: async ({ fps, durationSec, region, app_ref } = {}) => {
      if (app_ref !== undefined) appName(app_ref);
      await probeSession();
      if (session !== "x11") throw Object.assign(new ExecError("Linux screen recording needs an X11 session in this build"), { code: "owned_recording_unavailable" });
      need("ffmpeg", "screen recording");
      if (region && app_ref) throw Object.assign(new ExecError("choose app_ref or region, not both"), { code: "bad_args" });
      if (durationSec != null && !(Number(durationSec) > 0)) throw Object.assign(new ExecError("durationSec must be positive"), { code: "bad_args" });
      const demo = effectiveDemoMode();
      const defaultFps = demo ? 30 : 15;
      const rate = Math.max(1, Math.min(60, Math.round(Number(fps) || defaultFps)));
      let rect;
      let windowInfo = null;
      let occludedBy = null;
      if (app_ref !== undefined) {
        const frame = await appFrame(appName(app_ref));
        rect = frame.rect;
        windowInfo = { id: frame.win.id, title: frame.win.title, wm_class: frame.win.wm_class, pid: frame.win.pid };
        occludedBy = frame.occludedBy;
      } else if (region) {
        if (!Array.isArray(region) || region.length !== 4 || region.some((n) => !Number.isFinite(Number(n)))) throw Object.assign(new ExecError("region must be [x, y, w, h]"), { code: "bad_args" });
        rect = region.map((n) => Math.round(Number(n)));
      } else {
        rect = await displayRect();
      }
      const id = crypto.randomBytes(4).toString("hex");
      const dir = recordingsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `rec-${id}.mp4`);
      const display = process.env.DISPLAY;
      const args = x11GrabArgs({ display, rect, fps: rate, file, durationSec: durationSec == null ? null : Math.ceil(Number(durationSec)), demoMode: demo });
      const child = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
      const startedAtMs = Date.now();
      const entry = { id, child, file, rect, fps: rate, startedAt: new Date(startedAtMs).toISOString(), startedAtMs, stderr: "" };
      child.stdin.on("error", () => {});
      child.stderr.on("data", (chunk) => { entry.stderr = (entry.stderr + chunk).slice(-4000); });
      const killOnExit = () => { try { if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL"); } catch { /* gone */ } };
      process.once("exit", killOnExit);
      child.once("close", () => {
        process.off("exit", killOnExit);
        noteRecordingActive(id, false);
      });
      recordings.set(id, entry);
      noteRecordingActive(id, true);
      try {
        await wait(500);
      } catch (err) {
        noteRecordingActive(id, false);
        await stopRecording(entry, 2_000);
        recordings.delete(id);
        throw err;
      }
      if (child.exitCode != null || child.signalCode != null) {
        noteRecordingActive(id, false);
        recordings.delete(id);
        throw Object.assign(new ExecError(`ffmpeg could not start the recording: ${entry.stderr.trim().slice(-300) || `exit ${child.exitCode}`}`), { code: "recording_failed" });
      }
      return {
        id, pid: child.pid, file, display, region: rect, durationSec: durationSec ?? null, fps: rate, mode: "x11grab", startedAt: entry.startedAt, demo_mode: demo,
        ...(windowInfo ? { window: windowInfo, occluded_by: occludedBy, note: "Recording the app's window frame as it was at start; it does not follow moves or resizes." } : {}),
      };
    },
    recordingStop: async ({ id }) => {
      const entry = recordings.get(id);
      if (!entry) throw new ExecError(`unknown or already-finished recording "${id}"`);
      noteRecordingActive(id, false);
      const result = await stopRecording(entry, 20_000);
      recordings.delete(id);
      if (result.code !== 0) throw Object.assign(new ExecError(`ffmpeg exited ${result.code}: ${result.error.slice(-300) || "partial file retained"}`), { code: "recording_failed", file: entry.file });
      const bytes = fs.existsSync(entry.file) ? fs.statSync(entry.file).size : 0;
      if (!bytes) throw new ExecError("the recorder produced no video");
      const stoppedAtMs = Date.now();
      const durationSec = Number(((stoppedAtMs - entry.startedAtMs) / 1000).toFixed(3));
      return { id, file: entry.file, bytes, durationSec, mode: "x11grab", startedAt: entry.startedAt, stoppedAt: new Date(stoppedAtMs).toISOString() };
    },
    recordingStatus: ({ id }) => {
      const entry = recordings.get(id);
      if (!entry) return { id, running: false };
      const running = entry.child.exitCode == null && entry.child.signalCode == null;
      return { id, running, pid: entry.child.pid, file: entry.file, bytes: fs.existsSync(entry.file) ? fs.statSync(entry.file).size : 0, startedAt: entry.startedAt };
    },
    recordingList: async () => {
      const dir = recordingsDir();
      const out = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => /\.(mp4|mkv|png|jpe?g)$/i.test(f)).map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { file: path.join(dir, f), bytes: st.size, modifiedAt: st.mtime.toISOString() };
          }).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 50)
        : [];
      return { dir, recordings: out, running: [...recordings.keys()] };
    },
  };

  const api = { platform: "linux" };
  for (const [key, value] of Object.entries(rawApi)) {
    if (key === "platform") continue;
    if (typeof value !== "function") {
      api[key] = value;
      continue;
    }
    api[key] = (args, ...rest) => {
      const { pacing, cleanArgs } = pacingFromArgs(args);
      if (!pacing) return value(cleanArgs, ...rest);
      return withStepPacing(pacing, () => value(cleanArgs, ...rest));
    };
  }
  return api;

  /** Process state from /proc: state letter and parent pid, or null when the process is gone. */
  function procStat(pid) {
    try {
      const raw = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = raw.slice(raw.lastIndexOf(")") + 2).split(" ");
      return { state: fields[0], ppid: Number(fields[1]) };
    } catch { return null; }
  }

  /** Running, not a zombie: a process that exited but was not yet reaped is gone. */
  function alive(pid) {
    const st = procStat(pid);
    return !!st && st.state !== "Z" && st.state !== "X";
  }

  /** The server and its ancestors: kill_app must never end the process that is serving the request. */
  function protectedPids() {
    const set = new Set([0, 1, process.pid]);
    let pid = process.pid;
    for (let i = 0; i < 64; i++) {
      const st = procStat(pid);
      if (!st || st.ppid <= 0) break;
      set.add(st.ppid);
      pid = st.ppid;
    }
    return set;
  }

  /** Processes whose kernel name (comm, 15 bytes at most) equals the requested app name. */
  function processesNamed(name) {
    const want = String(name).toLowerCase().slice(0, 15);
    let entries = [];
    try { entries = fs.readdirSync("/proc"); } catch { return []; }
    return entries.filter((e) => /^\d+$/.test(e)).map(Number).filter((pid) => (procComm(pid) ?? "").toLowerCase() === want);
  }

  async function waitGone(pid, ms) {
    const until = Date.now() + ms;
    while (alive(pid)) {
      if (Date.now() >= until) return false;
      await wait(100);
    }
    return true;
  }

  async function displayRect() {
    if (agentCaps.x11) {
      const snap = await x11Snapshot();
      if (snap?.display_size?.w > 0 && snap?.display_size?.h > 0) {
        return [0, 0, snap.display_size.w, snap.display_size.h];
      }
    }
    const out = (await xdotool(["getdisplaygeometry"])).trim().split(/\s+/).map(Number);
    if (out.length !== 2 || out.some((n) => !Number.isFinite(n) || n <= 0)) throw new ExecError("could not read the display size for recording");
    return [0, 0, out[0], out[1]];
  }

  /** Stop a recorder: ask ffmpeg to finish the file ('q'), kill it if it does not. */
  function stopRecording(entry, timeoutMs) {
    return new Promise((resolve) => {
      const { child } = entry;
      if (child.exitCode != null || child.signalCode != null) {
        resolve({ code: child.exitCode, error: entry.stderr.trim() });
        return;
      }
      const killer = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, timeoutMs);
      child.once("close", (code) => { clearTimeout(killer); resolve({ code, error: entry.stderr.trim() }); });
      try { child.stdin.write("q"); child.stdin.end(); } catch { /* already exiting */ }
    });
  }

  async function inputChain(x, y, act, { button = 1, clicks = 1 } = {}) {
    const win = await assertPointerWindowReady(x, y);
    if (win) {
      const cdpRes = await tryLinuxChromiumPointer(win, clickStepsForCdp(x, y, button, clicks));
      if (cdpRes) return { ...cdpRes, at: { x: Number(x), y: Number(y) } };
    }
    const nx = Math.round(assertNum(x, "x"));
    const ny = Math.round(assertNum(y, "y"));
    if (session === "x11" && agentCaps.xtest) {
      const demo = isDemoPacing();
      const fast = currentStepPacing().batched && !demo;
      const res = await agentCall("x11_click", {
        x: nx, y: ny, button, clicks,
        glide_ms: computeGlideMs(nx, ny),
        dwell_ms: demo ? 65 : 0,
        repeat_delay_ms: fast ? 35 : 70,
      }, 15_000);
      if (res?.ok) {
        lastCursor = { x: nx, y: ny };
        lastClickAt = Date.now();
        return { action_sent: true, at: { x: Number(x), y: Number(y) } };
      }
    }
    await inputMove(nx, ny);
    await act();
    lastClickAt = Date.now();
    return { action_sent: true, at: { x: Number(x), y: Number(y) } };
  }

  async function inputMove(x, y, { instant = false } = {}) {
    await probeSession();
    const nx = Math.round(assertNum(x, "x"));
    const ny = Math.round(assertNum(y, "y"));
    if (session === "x11") {
      if (agentCaps.x11) {
        const res = await agentCall("x11_pointer_move", { x: nx, y: ny, glide_ms: instant ? 0 : computeGlideMs(nx, ny) }, 10_000);
        if (res?.ok) {
          lastCursor = { x: nx, y: ny };
          return;
        }
      }
      await xdotool(["mousemove", "--sync", String(nx), String(ny)]);
      lastCursor = { x: nx, y: ny };
    } else {
      await wl.move(nx, ny);
    }
  }
}

export default { create };

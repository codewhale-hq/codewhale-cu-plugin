// macOS backend. Zero third-party dependencies:
//  - observation and input: native Accessibility and CoreGraphics APIs
//  - stills:      /usr/sbin/screencapture
//  - video:       ScreenCaptureKit in the signed helper (macOS 13+, no overlay)
//  - crop:         sips   - clipboard: pbcopy/pbpaste
// Helper requests use structured JSON over the resident pipe or one process argument.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { AsyncLocalStorage } from "node:async_hooks";
import { runOk, ExecError, tryJson, withSignal, wait, throwIfAborted, currentSignal } from "../exec.mjs";
import { stateDir } from "../registry.mjs";
import { isStrict } from "../approval-mode.mjs";
import { effectiveContainerMode, effectiveAgentCursor, effectiveReduceMotion, effectiveUnbranded, effectiveDemoMode } from "../settings.mjs";
import * as consent from "../consent.mjs";
import { browserMethods, createBrowser } from "../browser-cdp.mjs";
import { chromiumPointer, clearCdpPool, hasCachedNegativeEndpoint } from "./darwin-chromium.mjs";
import { liveMarker, isPromptProcess } from "../native-prompt.mjs";
import { recordingsDir, recordingsOutputPath, defaultMaxDimension } from "../recordings.mjs";
import { withStepPacing, pacingFromArgs, resolveReportMs, resolveGlideCapMs, shouldPaceDemo, noteRecordingActive } from "../step-pacing.mjs";

/** Base64 expands 3 bytes to 4, padded to a multiple of 4. */
const encodedSize = (bytes) => Math.ceil(bytes / 3) * 4;

/**
 * Largest base64 payload a single JSON-RPC message may carry. Stdio hosts cap
 * what a server may write between message boundaries (Claude Code disconnects
 * at 16MB) and model image APIs cap well below that. Mirrors
 * CODEWHALE_CU_MAX_IMAGE_BYTES in mcp/server.mjs, which keeps the hard guard.
 */
const rasterByteBudget = () => (Number(process.env.CODEWHALE_CU_MAX_IMAGE_BYTES) > 0
  ? Number(process.env.CODEWHALE_CU_MAX_IMAGE_BYTES)
  : 5_000_000);

/**
 * Pixel dimensions from a PNG IHDR or a JPEG frame header, reading only the
 * bytes that carry them rather than the whole raster.
 */
function imagePixels(file) {
  const fd = fs.openSync(file, "r");
  try {
    const head = Buffer.alloc(24);
    fs.readSync(fd, head, 0, 24, 0);
    if (head[0] === 0x89 && head.toString("ascii", 1, 4) === "PNG") {
      return { w: head.readUInt32BE(16), h: head.readUInt32BE(20) };
    }
    if (head[0] !== 0xff || head[1] !== 0xd8) throw new ExecError(`unrecognized raster format: ${file}`);
    // Walk JPEG segments to the frame header. SOF0/1/2/3/5..7/9..11/13..15
    // carry the dimensions; DHT/DQT and the rest are skipped by their length.
    const size = fs.fstatSync(fd).size;
    const seg = Buffer.alloc(9);
    for (let at = 2; at + 9 <= size; ) {
      fs.readSync(fd, seg, 0, 9, at);
      if (seg[0] !== 0xff) throw new ExecError(`malformed JPEG at byte ${at}: ${file}`);
      const marker = seg[1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { w: seg.readUInt16BE(7), h: seg.readUInt16BE(5) };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd9)) { at += 2; continue; }
      at += 2 + seg.readUInt16BE(2);
    }
    throw new ExecError(`JPEG carries no frame header: ${file}`);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Shrink a raster until it fits the single-message budget.
 *
 * A 5K display captures to ~22MB of PNG, which is ~29MB of base64 — past every
 * host limit, so the alternative is handing back a receipt with no picture and
 * a screenshot tool that never shows anything. Downscaling here, before the
 * caller reads the PNG header, keeps coordinates exact by construction:
 * `pixels` comes from the header, `points` stays in screen points, and `scale`
 * is derived from the two, so raster-to-point conversion follows automatically.
 *
 * PNG bytes track pixel count, so the long edge shrinks by the square root of
 * the overshoot. The estimate is verified rather than trusted — screen content
 * compresses unevenly — and gives up rather than shrinking past legibility.
 */
async function fitRasterToBudget(file) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const budget = rasterByteBudget();
    const size = fs.statSync(file).size;
    if (encodedSize(size) <= budget) return;
    const { w, h } = imagePixels(file);
    const longest = Math.max(w, h);
    if (longest <= 640) return;
    const overshoot = encodedSize(size) / budget;
    const target = Math.max(640, Math.floor((longest / Math.sqrt(overshoot)) * 0.9));
    if (target >= longest) return;
    await runOk("sips", ["-Z", String(target), file], { timeoutMs: 20_000 });
  }
}

async function fitRasterToDimension(file, maxDimension) {
  if (maxDimension === undefined) return;
  const { w, h } = imagePixels(file);
  if (Math.max(w, h) <= maxDimension) return;
  await runOk("sips", ["-Z", String(maxDimension), file], { timeoutMs: 20_000 });
}

const KEY_CODES = {
  return: 36, enter: 36, tab: 48, space: 49, escape: 53, esc: 53, delete: 51,
  backspace: 51, forwarddelete: 117, home: 115, end: 119, pageup: 116, pagedown: 121,
  left: 123, right: 124, down: 125, up: 126, clear: 71, capslock: 57, f1: 122,
  f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109,
  f11: 103, f12: 111, volumeup: 72, volumedown: 73, mute: 74, help: 114,
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12,
  w: 13, e: 14, r: 15, y: 16, t: 17, "1": 18, "2": 19, "3": 20, "4": 21,
  "5": 23, "6": 22, "7": 26, "8": 28, "9": 25, "0": 29, "-": 27, "=": 24,
  "[": 33, "]": 30, "\\": 42, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "`": 50,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
};
// Shifted symbols on a US layout, sent as shift plus their base key.
const SHIFTED = {
  "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
  "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`",
};
const CLIPBOARD_ENV = { LC_ALL: "en_US.UTF-8" };
const MODIFIERS = {
  cmd: 1 << 20, command: 1 << 20, win: 1 << 20, meta: 1 << 20,
  shift: 1 << 17, ctrl: 1 << 18, control: 1 << 18, alt: 1 << 19, opt: 1 << 19, option: 1 << 19,
  fn: 1 << 23, function: 1 << 23,
};
const KEY_ALIASES = {
  pgdn: "pagedown", pgup: "pageup", arrowleft: "left", arrowright: "right",
  arrowup: "up", arrowdown: "down", del: "forwarddelete", kpenter: "enter",
};
// CGEventType values (CGEventTypes.h). The dragged codes are easy to get
// wrong: 6 is LeftMouseDragged and 7 is RightMouseDragged, so a left drag sent
// as 7 is delivered as a right-button drag and no view ever sees it.
const MOUSE = {
  left: { down: 1, up: 2, dragged: 6 },
  right: { down: 3, up: 4, dragged: 7 },
  middle: { down: 25, up: 26, dragged: 27 },
};
const MOUSE_MOVED = 5;

/**
 * Native refusals carry exception reasons; these map to stable codes so
 * receipts and callers can branch without parsing prose. Unknown reasons stay
 * uncoded (the message is the contract there).
 */
export function nativeErrorCode(message) {
  const m = String(message ?? "");
  if (/^background_focus_required:/.test(m)) return "background_focus_required";
  if (/^user_busy:/.test(m)) return "user_busy";
  if (/^screen_locked:/.test(m)) return "screen_locked";
  if (/^element_stale:/.test(m)) return "element_stale";
  if (/^editor_focus_unconfirmed:/.test(m)) return "editor_focus_unconfirmed";
  if (/^select_text_failed:/.test(m)) return "select_text_failed";
  if (/^selection_not_verified:/.test(m)) return "selection_not_verified";
  for (const code of ["pointer_reading_toolkit", "window_minimized", "chromium_pointer_unavailable", "drag_session_active", "drag_session_detected", "menu_item_not_found", "menu_item_disabled", "menu_item_ambiguous", "key_window_unconfirmed", "text_focus_unconfirmed", "sharing_stopped", "screen_recording_missing"]) if (m.startsWith(`${code}:`)) return code;
  if (/ambiguous/i.test(m)) return "window_ambiguous";
  if (/not capturable/i.test(m)) return "window_not_capturable";
  if (/several running applications match/i.test(m)) return "ambiguous_application";
  if (/cannot be terminated by this plugin|Computer Use safety controls belong to the user/i.test(m)) return "protected_application";
  if (/refused the window frame change/i.test(m)) return "frame_refused";
  if (/no accessibility geometry/i.test(m)) return "window_target_not_found";
  if (/window blocked by modal sheet/i.test(m)) return "window_blocked_by_modal_sheet";
  if (/no longer available|\belement changed\b/i.test(m)) return "element_stale";
  if (/degenerate/i.test(m)) return "degenerate_frame";
  if (/application not found|no running application|is no longer running/i.test(m)) return "app_not_found";
  if (/window-routed background (?:pointer|keys) (?:is|are) unavailable/i.test(m)) return "bg_dispatch_unavailable";
  if (/^focused_control_unknown:/.test(m)) return "focused_control_unknown";
  return null;
}

/**
 * Regular apps are what "open an app" means; accessories and daemons answer
 * menu-bar and background questions. Keep the signal, drop the XPC soup.
 * A helper that predates the activation_policy field returns the list whole.
 */
export function selectApps(apps, all) {
  if (all || !apps.some((a) => a.activation_policy)) return apps;
  return apps.filter((a) => a.activation_policy === "regular" || a.frontmost === true);
}

const OBSERVE_RETRY_TOOLS = new Set(["get_app_state", "list_windows", "window_info", "list_apps", "displays"]);
const GUARDED_TOOLS = new Set(["type", "key_event", "bg_pointer", "bg_key", "set_value", "select_text", "perform_action", "click_element", "scroll_element", "focus_element", "invoke_menu"]);
const callChanges = new AsyncLocalStorage();
let sharedAgent = null;
let sharedAgentGen = 0;
let agentStarting = null;
let agentRetryAt = 0;

export function displayAwakeSeconds(value = process.env.CODEWHALE_CU_KEEP_DISPLAY_AWAKE) {
  if (value === undefined || value === "") return 600;
  if (/^(0|off|false|no)$/i.test(String(value).trim())) return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 86_400) : 600;
}

export function mergeWindowChanges(list) {
  const seen = new Set();
  const windows = (key) => list.flatMap((c) => c[key] ?? []).filter((w) => !seen.has(`${key}:${w.window_id}`) && seen.add(`${key}:${w.window_id}`));
  const sum = (key) => list.reduce((n, c) => n + (c[key] ?? 0), 0);
  const out = {
    observed: list.every((c) => c.observed),
    new_windows: windows("new_windows"),
    foreground_changed: list.some((c) => c.foreground_changed),
    key_focus_guard: list.some((c) => c.key_focus_guard),
    key_focus_kept: list.every((c) => c.key_focus_kept !== false),
  };
  const earlier = windows("earlier_new_windows");
  if (earlier.length) out.earlier_new_windows = earlier;
  for (const key of ["key_focus_released", "self_activation_reverted", "window_order_restored"]) if (sum(key)) out[key] = sum(key);
  return out;
}

export function windowChanges(armed, settled) {
  if (!armed?.ok || !settled?.ok) return { observed: false };
  const pick = (w) => ({ window_id: w.window_id, pid: w.pid, app: w.app, title: w.title || null, layer: w.layer, ...(w.layer === 101 ? { menu: true } : {}) });
  return {
    observed: true,
    new_windows: (settled.new_windows ?? []).map(pick),
    earlier_new_windows: (settled.earlier_new_windows ?? []).map(pick),
    foreground_changed: settled.foreground_changed === true,
    key_focus_guard: armed.key_focus_guard === true,
    key_focus_kept: !(armed.key_focus_pid > 0) || settled.key_focus_pid === armed.key_focus_pid,
    key_focus_released: settled.key_focus_released ?? 0,
    self_activation_reverted: settled.self_activation_reverted ?? 0,
    window_order_restored: settled.window_order_restored ?? 0,
  };
}

// Tools that act at a point and so move the agent's drawn cursor there.
const AGENT_CURSOR_TOOLS = new Set(["bg_pointer", "hit_test", "click_element", "perform_action", "scroll_element", "focus_element", "set_value", "select_text", "type"]);
const AGENT_CURSOR_GLIDE_MS = Math.min(600, Math.max(0, Number(process.env.CODEWHALE_CU_AGENT_CURSOR_GLIDE_MS ?? 180) || 0));
const MOUSE_DOWN_TYPES = new Set(Object.values(MOUSE).map((m) => m.down));
function agentCursorMeta(tool, args) {
  if (tool === "bg_pointer" || tool === "hid_pointer") {
    const steps = Array.isArray(args.steps) ? args.steps : [];
    const drag = steps.some((s) => s?.type === 6 || s?.type === 7 || s?.type === 27);
    if (drag) {
      const origin = steps.find((s) => MOUSE_DOWN_TYPES.has(s?.type) && Number.isFinite(s?.x) && Number.isFinite(s?.y))
        ?? steps.find((s) => Number.isFinite(s?.x) && Number.isFinite(s?.y));
      return { click: true, clicks: 1, kind: "drag", ...(origin ? { from_x: origin.x, from_y: origin.y } : {}) };
    }
    const scrollSteps = steps.filter((s) => Array.isArray(s?.scroll));
    if (scrollSteps.length) {
      let scroll_dx = 0;
      let scroll_dy = 0;
      for (const s of scrollSteps) {
        scroll_dx += Number(s.scroll[0]) || 0;
        scroll_dy += Number(s.scroll[1]) || 0;
      }
      return { click: false, kind: "scroll", scroll_dx, scroll_dy };
    }
    const downs = steps.filter((s) => MOUSE_DOWN_TYPES.has(s?.type));
    if (downs.length) {
      const clicks = Math.max(downs.length, ...downs.map((s) => Number(s.clickState) || 1));
      const right = downs.some((s) => s.type === MOUSE.right.down || s.button === 1);
      return { click: true, clicks, kind: right ? "right_click" : clicks >= 2 ? "double_click" : "click" };
    }
    return { click: false, kind: "move" };
  }
  if (tool === "hit_test") {
    if (args.direction) {
      const amt = Number(args.amount) || 1;
      const scroll_dx = args.direction === "left" ? amt : args.direction === "right" ? -amt : 0;
      const scroll_dy = args.direction === "up" ? amt : args.direction === "down" ? -amt : 0;
      return { click: false, kind: "scroll", scroll_dx, scroll_dy };
    }
    return { click: true, clicks: 1, kind: args.operation === "context" ? "right_click" : "click" };
  }
  if (tool === "scroll_element") {
    const amt = Number(args.amount) || 1;
    const scroll_dx = args.direction === "left" ? amt : args.direction === "right" ? -amt : 0;
    const scroll_dy = args.direction === "up" ? amt : args.direction === "down" ? -amt : 0;
    return { click: false, kind: "scroll", scroll_dx, scroll_dy };
  }
  if (tool === "click_element") return { click: true, clicks: 1, kind: args.context ? "right_click" : "click" };
  if (tool === "perform_action") return { click: true, clicks: 1, kind: "click" };
  return { click: false, kind: "move" };
}

export function create({ exec }) {
  const runL = (cmd, args, opts) => exec.run(cmd, args, opts);
  const ownerId = crypto.randomUUID();
  const state = { activeDisplay: 1, lastRaster: null, rasters: new Map(), inputApp: null, foregroundInput: false, priorFrontApp: null, previewEnabled: false, pointer: null, pointerMeta: null, pointerSeq: 0, heldDrag: null, container: null, residentStreamWindowId: null, sharingStopped: false, sharingStoppedMessage: null, agentCursor: process.env.CODEWHALE_CU_AGENT_CURSOR !== "0", lastWindowBounds: null, nonChromiumPids: new Set() };
  let lastDemoActionAt = 0;
  const demoActive = () => effectiveDemoMode();
  const demoHumanize = () => effectiveDemoMode() && (!isStrict() || state.foregroundInput);
  const demoCleanStageEnabled = () => {
    const raw = String(process.env.CODEWHALE_CU_DEMO_CLEAN_STAGE ?? "").trim().toLowerCase();
    return demoActive() && (raw === "1" || raw === "true");
  };
  function rememberWindowBounds(rect) {
    if (!rect || typeof rect !== "object") return;
    const x = rect.x ?? rect.position?.x;
    const y = rect.y ?? rect.position?.y;
    const w = rect.w ?? rect.size?.w;
    const h = rect.h ?? rect.size?.h;
    if (Number.isFinite(x) && Number.isFinite(y) && w > 40 && h > 40) {
      state.lastWindowBounds = { x, y, w, h };
    }
  }
  function demoEntryOrigin(point) {
    const wb = state.lastWindowBounds;
    if (wb) {
      const pad = 16;
      const minX = wb.x + pad;
      const maxX = Math.max(minX, wb.x + wb.w - pad);
      const minY = wb.y + pad;
      const maxY = Math.max(minY, wb.y + wb.h - pad);
      const anchorX = point.x < wb.x + wb.w * 0.65 ? wb.x + wb.w * 0.78 : wb.x + wb.w * 0.25;
      const anchorY = point.y < wb.y + wb.h * 0.65 ? wb.y + wb.h * 0.78 : wb.y + wb.h * 0.28;
      let vx = anchorX - point.x;
      let vy = anchorY - point.y;
      const len = Math.hypot(vx, vy);
      const step = Math.min(210, Math.max(140, len > 1 ? len * 0.55 : 165));
      if (len < 1) { vx = 145; vy = 95; }
      else { vx = (vx / len) * step; vy = (vy / len) * step; }
      const ex = Math.min(maxX, Math.max(minX, point.x + vx));
      const ey = Math.min(maxY, Math.max(minY, point.y + vy));
      if (Math.hypot(ex - point.x, ey - point.y) >= 40) {
        return { x: Math.round(ex), y: Math.round(ey) };
      }
    }
    return { x: Math.round(point.x + 145), y: Math.round(point.y + 95) };
  }
  async function demoBeat() {
    if (!demoActive() || !shouldPaceDemo()) return;
    const elapsed = Date.now() - lastDemoActionAt;
    if (lastDemoActionAt > 0 && elapsed < 140) {
      const gap = 110 + Math.floor(Math.random() * 80);
      await wait(Math.max(20, gap - elapsed));
    }
    lastDemoActionAt = Date.now();
  }
  function noteDemoActionDone() {
    if (demoActive()) lastDemoActionAt = Date.now();
  }
  function pointFromElementLike(el) {
    if (!el || typeof el !== "object") return null;
    if (Number.isFinite(el.x) && Number.isFinite(el.y)) return { x: el.x, y: el.y };
    if (el.position && el.size && Number.isFinite(el.position.x) && Number.isFinite(el.position.y) && el.size.w > 0 && el.size.h > 0) {
      return { x: el.position.x + el.size.w / 2, y: el.position.y + el.size.h / 2 };
    }
    if (el.frame && Number.isFinite(el.frame.x) && Number.isFinite(el.frame.y) && el.frame.w > 0 && el.frame.h > 0) {
      return { x: el.frame.x + el.frame.w / 2, y: el.frame.y + el.frame.h / 2 };
    }
    return null;
  }
  async function demoPointForElement(target) {
    const direct = pointFromElementLike(target);
    if (direct) return direct;
    if (Array.isArray(target?.path) && Number.isInteger(target.windowIndex) && target.windowIndex >= 0) {
      const appRef = target.app_ref ?? state.inputApp;
      if (appRef) {
        const res = await native("resolve_element", { app_ref: appRef, windowIndex: target.windowIndex, path: target.path }).catch(() => null);
        return pointFromElementLike(res?.element);
      }
    }
    return null;
  }
  let containerAgentGen = 0;
  function syncContainerGeneration() {
    if (state.container && containerAgentGen && (!sharedAgent?.alive || containerAgentGen !== sharedAgentGen)) {
      state.container = null;
      state.residentStreamWindowId = null;
      containerAgentGen = 0;
    }
  }
  function matchesContainerPid(appRef) {
    syncContainerGeneration();
    const c = state.container;
    if (!c || !(c.pid > 0)) return false;
    if (appRef === undefined) return Boolean(state.inputApp && c.pid === state.inputApp.pid);
    if (!appRef || typeof appRef !== "object") return false;
    if (Number.isInteger(appRef.pid)) return appRef.pid === c.pid;
    if (state.inputApp && c.pid === state.inputApp.pid) {
      if (appRef.bundle_id && state.inputApp.bundle_id && String(appRef.bundle_id).toLowerCase() === String(state.inputApp.bundle_id).toLowerCase()) return true;
      if (appRef.name && state.inputApp.name && consent.normalizeAppName(appRef.name).toLowerCase() === consent.normalizeAppName(state.inputApp.name).toLowerCase()) return true;
    }
    return false;
  }
  function preferredWindowIdFor(appRef) {
    syncContainerGeneration();
    const c = state.container;
    if (!c || !(c.window_id > 0)) return undefined;
    return matchesContainerPid(appRef) ? c.window_id : undefined;
  }
  function pointInRect(x, y, rect) {
    return Boolean(rect && Number.isFinite(x) && Number.isFinite(y)
      && Number.isFinite(rect.x) && Number.isFinite(rect.y) && Number.isFinite(rect.w) && Number.isFinite(rect.h)
      && rect.w > 0 && rect.h > 0
      && x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h);
  }
  const awakeSeconds = displayAwakeSeconds();
  const settleMs = Math.max(0, Number(process.env.CODEWHALE_CU_SETTLE_MS ?? 80) || 0);
  const containerMode = () => effectiveContainerMode();
  const currentYieldArgs = (foreground = false) => ({
    yield_gap_ms: process.env.CODEWHALE_CU_YIELD_GAP_MS !== undefined ? Number(process.env.CODEWHALE_CU_YIELD_GAP_MS) : (isStrict() || foreground ? 450 : 0),
    yield_wait_ms: Number(process.env.CODEWHALE_CU_YIELD_WAIT_MS ?? 2500),
  });
  const canForegroundFallback = () => {
    syncContainerGeneration();
    if (isStrict()) return false;
    const fg = consent.foregroundDecision("local");
    if (fg.state === "denied") return false;
    if (state.foregroundInput === true) return true;
    return process.env.CODEWHALE_CU_ALLOW_TAKEOVER === "1" && state.container?.parked !== true;
  };
  const RECOVERABLE_BG_CODES = new Set([
    "pointer_reading_toolkit", "chromium_pointer_unavailable", "bg_dispatch_unavailable",
    "app_upgrade_required", "window_off_space", "key_window_unconfirmed",
    "text_focus_unconfirmed", "background_focus_required", "background_scroll_unavailable",
  ]);
  const NON_FALLBACK_ELEMENT_CODES = new Set([
    "cancelled", "screen_locked", "protected_application", "element_stale", "window_minimized",
    "degenerate_frame", "window_blocked_by_modal_sheet", "user_busy", "input_busy",
    "app_denied", "foreground_denied", "control_paused", "control_stopped",
    "app_not_found", "app_upgrade_required", "sharing_stopped",
  ]);
  const isRecoverableBackgroundError = (error) => RECOVERABLE_BG_CODES.has(error?.code)
    || /no window of the bound application covers|every pointer step must remain inside|window-routed text requires|no focused window for a window-routed key|open_application first to bind/i.test(String(error?.message ?? ""));
  let previewLoop = null;
  let previewBusy = false;
  let previewActiveAt = 0;
  let previewOwner = null;
  let previewVisible = false;
  let previewWork = Promise.resolve();
  function stopPreviewLoop() { if (previewLoop) { clearInterval(previewLoop); previewLoop = null; } }
  const previewPath = (owner, extension) => path.join(stateDir(), "preview", `${owner}.${extension}`);
  const previewDismissed = (owner) => owner && fs.existsSync(previewPath(owner, "dismissed"));
  async function retirePreview(disable = false) {
    const owner = previewOwner;
    previewOwner = null;
    previewVisible = false;
    if (disable) state.previewEnabled = false;
    stopPreviewLoop();
    if (!owner) return;
    try { await native("preview_notify", { enabled: false, owner }); }
    finally {
      for (const ext of ["png", "next.png", "dismissed"]) fs.rmSync(previewPath(owner, ext), { force: true });
    }
  }
  const browser = createBrowser();
  function startPreviewLoop() {
    if (previewLoop) return;
    const ms = Number(process.env.CODEWHALE_CU_PREVIEW_REFRESH_MS ?? 1000);
    const refreshMs = Number.isFinite(ms) && ms > 0 ? Math.max(50, ms) : 0;
    const idleMs = Math.max(5_000, Number(process.env.CODEWHALE_CU_PREVIEW_IDLE_MS) || 60_000);
    let refreshedAt = Date.now();
    previewLoop = setInterval(() => {
      if (previewBusy || !state.previewEnabled || !state.inputApp) return;
      if (previewDismissed(previewOwner)) { retirePreview(true).catch(() => {}); return; }
      if (Date.now() - previewActiveAt > idleMs) { retirePreview().catch(() => {}); return; }
      if (!refreshMs || Date.now() - refreshedAt < refreshMs) return;
      refreshedAt = Date.now();
      previewBusy = true;
      updatePreview(false).catch(() => {}).finally(() => { previewBusy = false; });
    }, refreshMs ? Math.min(refreshMs, 1000) : 1000);
    previewLoop.unref?.();
  }

  async function nativeHelper() {
    if (process.env.CODEWHALE_CU_HELPER_BIN && fs.existsSync(process.env.CODEWHALE_CU_HELPER_BIN)) {
      return process.env.CODEWHALE_CU_HELPER_BIN;
    }
    let helper = process.env.CODEWHALE_CU_APP_BUNDLE
      ? path.join(process.env.CODEWHALE_CU_APP_BUNDLE, "Contents", "MacOS", "accessibility") : null;
    if (!helper || !fs.existsSync(helper)) {
      const packaged = fileURLToPath(new URL("../../bin/darwin/accessibility", import.meta.url));
      if (fs.existsSync(packaged)) helper = packaged;
    }
    // A source checkout (plugin installs in other hosts) self-compiles an
    // unsigned helper, which has no TCC grant. Prefer the installed app's
    // signed helper so accessibility and screen-recording grants carry over.
    if (!helper || !fs.existsSync(helper)) {
      const installed = path.join(os.homedir(), "Applications", "Codewhale Computer Use.app", "Contents", "MacOS", "accessibility");
      if (fs.existsSync(installed)) helper = installed;
    }
    if (!helper || !fs.existsSync(helper)) {
      const source = fileURLToPath(new URL("./darwin-accessibility.m", import.meta.url));
      const hash = crypto.createHash("sha256").update(fs.readFileSync(source)).update(fs.readFileSync(new URL("./darwin-recording.h", import.meta.url))).update(fs.readFileSync(new URL("./darwin-ocr.h", import.meta.url))).update(fs.readFileSync(new URL("./darwin-container.h", import.meta.url))).digest("hex").slice(0, 16);
      const dir = path.join(os.homedir(), ".codewhale-cu", "bin");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      helper = path.join(dir, `accessibility-${hash}`);
      if (!fs.existsSync(helper)) {
        const tmp = `${helper}-${process.pid}`;
        const r = await runL("clang", ["-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "ApplicationServices", "-framework", "ImageIO", "-framework", "ScreenCaptureKit", "-framework", "AVFoundation", "-framework", "CoreMedia", "-framework", "Vision", source, "-o", tmp], { timeoutMs: 60_000 });
        if (r.code !== 0) throw new ExecError(`native accessibility helper needs a built app or Xcode Command Line Tools: ${r.stderr}`, r);
        fs.renameSync(tmp, helper);
      }
    }
    return helper;
  }

  async function agent() {
    if (!exec.startAgent || process.env.CODEWHALE_CU_AGENT === "off") return null;
    if (sharedAgent?.alive) return sharedAgent;
    if (agentStarting) return agentStarting;
    if (Date.now() < agentRetryAt) return null;
    agentRetryAt = Date.now() + 30_000;
    agentStarting = (async () => {
      const link = exec.startAgent(await nativeHelper(), [JSON.stringify({ tool: "agent", args: {} })]);
      const hello = link ? await link.request("hello", {}, 3000) : null;
      if (hello?.agent !== 1) { link?.close(); return null; }
      link.nativeRpc = hello.native_rpc === 1;
      link.container = hello.container === 1;
      link.virtualDisplay = hello.virtual_display === 1;
      link.windowStream = hello.window_stream === 1;
      link.streamFrame = hello.stream_frame === 1;
      sharedAgent = link;
      sharedAgentGen += 1;
      agentRetryAt = 0;
      return link;
    })().finally(() => { agentStarting = null; });
    return agentStarting;
  }

  const SHARING_EXEMPT_TOOLS = new Set(["input_capabilities", "permissions", "displays", "list_apps", "installed_apps", "preview_notify", "agent_cursor", "cursor_position"]);
  const BOUND_CLEANUP_OR_META_TOOLS = new Set(["input_capabilities", "permissions", "displays", "list_apps", "installed_apps", "preview_notify", "agent_cursor", "cursor_position", "input_owner", "app_info", "kill_app", "recognize_text"]);
  const EXPLICIT_APP_REF_TOOLS = new Set(["get_app_state", "list_windows", "window_info", "set_window_frame"]);

  function latchSharingStopped(message) {
    state.sharingStopped = true;
    state.sharingStoppedMessage = String(message || "sharing_stopped: Screen sharing was stopped by the user; no input was sent");
    state.inputApp = null;
    state.foregroundInput = false;
    state.priorFrontApp = null;
    state.heldDrag = null;
  }

  function assertSharingActive(tool) {
    if (!state.sharingStopped || (tool && SHARING_EXEMPT_TOOLS.has(tool))) return;
    throw Object.assign(new ExecError(state.sharingStoppedMessage || "sharing_stopped: Screen sharing was stopped by the user; no input was sent"), { code: "sharing_stopped" });
  }

  async function checkAgentSharingRevoked() {
    assertSharingActive();
    if (exec.persistentInputOwner || !sharedAgent?.alive || !sharedAgent?.windowStream) return;
    const cs = await sharedAgent.request("container_status", {}, 2_000).catch(() => null);
    if (cs?.stream?.revoked) {
      const msg = `sharing_stopped: ${cs.stream.revoke_reason || "Screen sharing was stopped by the user"}; no input was sent`;
      latchSharingStopped(msg);
      await withSignal(null, () => detachContainer()).catch(() => {});
      throw Object.assign(new ExecError(msg), { code: "sharing_stopped" });
    }
  }

  function assertBoundNotDenied(tool, safeArgs, owner = state.inputApp) {
    if (BOUND_CLEANUP_OR_META_TOOLS.has(tool)) return;
    const ref = (EXPLICIT_APP_REF_TOOLS.has(tool) && safeArgs?.app_ref && typeof safeArgs.app_ref === "object")
      ? safeArgs.app_ref
      : owner;
    if (!ref) return;
    const keys = consent.appKeys(ref);
    if (keys.length && consent.decisionFor("local", keys, { pidName: ref.name ?? null }).state === "denied") {
      const desc = ref.name ?? ref.bundle_id ?? `pid ${ref.pid}`;
      throw Object.assign(new ExecError(`the user denied access to ${desc} on this computer`), { code: "app_denied" });
    }
  }

  async function attachContainer(pid, { windowId = 0, allowVirtual = true, retryNoWindow = false } = {}) {
    assertSharingActive("container");
    syncContainerGeneration();
    const mode = containerMode();
    if (mode === "off" || !Number.isInteger(pid) || pid <= 0) return null;
    const link = await agent();
    if (!link?.container) return null;
    const attempts = retryNoWindow ? 3 : 1;
    let res = null;
    for (let i = 0; i < attempts; i += 1) {
      res = await link.request("container_park", { pid, window_id: windowId || 0, virtual_display: allowVirtual && mode === "virtual", owner_id: ownerId }, 8_000).catch(() => null);
      if (!res?.ok || res.parked === true || res.reason !== "no_window" || i === attempts - 1) break;
      await wait(200);
    }
    if (!res?.ok) return null;
    const resolvedWid = res.reason === "no_window" ? 0 : (res.window_id || windowId || 0);
    const info = {
      pid,
      mode: res.mode ?? (res.parked ? "virtual" : "window"),
      window_id: resolvedWid,
      parked: res.parked === true,
      virtual_display_id: res.virtual_display_id || 0,
      virtual_bounds: res.virtual_bounds ?? null,
      orig_frame: res.orig_frame ?? null,
      parked_frame: res.parked_frame ?? null,
      ...(res.reason ? { reason: res.reason } : {}),
    };
    state.container = info;
    containerAgentGen = sharedAgentGen;
    if (!exec.persistentInputOwner && link.windowStream && info.window_id > 0) {
      const streamRes = await link.request("stream_attach", { window_id: info.window_id, pid }, 6_000).catch(() => null);
      if (streamRes && !streamRes.ok && nativeErrorCode(streamRes.error) === "sharing_stopped") {
        latchSharingStopped(streamRes.error);
        await withSignal(null, () => detachContainer()).catch(() => {});
        throw Object.assign(new ExecError(streamRes.error), { code: "sharing_stopped" });
      }
      if (streamRes?.ok) {
        info.streaming = streamRes.streaming === true;
        if (streamRes.streaming) state.residentStreamWindowId = info.window_id;
        else if (streamRes.reason) info.stream_reason = streamRes.reason;
      }
    }
    return info;
  }

  async function unparkContainer({ keepDisplay = false, force = true, keepDisplayTtlMs } = {}) {
    syncContainerGeneration();
    const pid = state.container?.pid ?? state.inputApp?.pid ?? 0;
    const windowId = state.container?.window_id ?? 0;
    if (!sharedAgent?.alive || !sharedAgent?.container || (!pid && !windowId)) {
      if (state.container) {
        state.container = { ...state.container, parked: false, mode: "window", virtual_display_id: 0, virtual_bounds: null };
      }
      return { unparked: true, restored: [] };
    }
    const ttlMs = Number.isInteger(keepDisplayTtlMs) && keepDisplayTtlMs >= 0 ? Math.min(60_000, keepDisplayTtlMs) : undefined;
    const res = await sharedAgent.request("container_unpark", {
      ...(pid ? { pid } : {}),
      ...(windowId ? { window_id: windowId } : {}),
      owner_id: ownerId,
      force: force === true,
      keep_display: keepDisplay,
      ...(ttlMs !== undefined ? { keep_display_ttl_ms: ttlMs } : {}),
    }, 6_000).catch(() => null);
    const restoredList = Array.isArray(res?.restored) ? res.restored : [];
    const itemStillParked = (r) => {
      if (typeof r?.kept === "boolean") return r.kept === true;
      if (typeof r?.removed === "boolean") return r.removed === false;
      return r?.restored === false;
    };
    const stillParked = res?.virtual_display_active === true && (
      restoredList.length > 0
        ? restoredList.some(itemStillParked)
        : !keepDisplay && state.container?.parked === true
    );
    if (state.container && !stillParked) {
      state.container = { ...state.container, parked: false, mode: "window", virtual_display_id: 0, virtual_bounds: null };
    }
    return { unparked: !stillParked, stillParked, restored: restoredList };
  }

  async function focusBoundApp() {
    syncContainerGeneration();
    assertSharingActive("app_info");
    if (state.inputApp?.pid) {
      const front = await native("input_owner", {}).catch(() => null);
      if (front && Number.isInteger(front.pid) && front.pid > 0 && front.pid !== state.inputApp.pid && front.bundle_id !== "net.codewhale.computer-use") {
        state.priorFrontApp = {
          pid: front.pid,
          ...(front.bundle_id ? { bundle_id: front.bundle_id } : {}),
          ...(front.name ? { name: front.name } : {}),
        };
      }
    }
    let unparkRes = { unparked: false, stillParked: state.container?.parked === true, restored: [] };
    if (state.container?.parked === true) {
      unparkRes = await unparkContainer({ force: false, keepDisplayTtlMs: 15_000 });
    }
    const link = await agent();
    if (link?.alive) await link.request("intent", {}, 2_000).catch(() => {});
    let activated = false;
    let app = state.inputApp ? { ...state.inputApp } : null;
    if (state.inputApp) {
      const info = await native("app_info", { app_ref: state.inputApp, activate: true });
      if (info?.found) {
        activated = true;
        app = { name: info.name ?? state.inputApp.name, pid: info.pid ?? state.inputApp.pid, bundle_id: info.bundle_id ?? state.inputApp.bundle_id, frontmost: info.frontmost === true };
      }
    }
    return {
      focused: activated,
      unparked: unparkRes.unparked === true,
      stillParked: unparkRes.stillParked === true,
      parked: unparkRes.stillParked === true,
      mode: state.container?.mode ?? containerMode(),
      restored: unparkRes.restored ?? [],
      target: app,
    };
  }

  async function parkContainer() {
    syncContainerGeneration();
    assertSharingActive("container");
    if (!state.inputApp?.pid) return { parked: false, container: null, virtual_display_id: 0, window_id: 0, reason: "no_bound_app" };
    const mode = containerMode();
    state.foregroundInput = false;
    if (mode === "virtual") {
      const container = await attachContainer(state.inputApp.pid, { windowId: state.container?.window_id || 0, allowVirtual: true, retryNoWindow: true });
      if (container?.parked === true) {
        return {
          parked: true,
          mode: container.mode ?? "virtual",
          container: { ...container },
          virtual_display_id: container.virtual_display_id || 0,
          window_id: container.window_id || 0,
        };
      }
    }
    const prior = state.priorFrontApp;
    let returnedFocus = false;
    let restoredApp = null;
    if (prior?.pid && prior.pid !== state.inputApp.pid) {
      const link = await agent();
      if (link?.alive) await link.request("intent", {}, 2_000).catch(() => {});
      const info = await native("app_info", { app_ref: { pid: prior.pid }, activate: true }).catch(() => null);
      if (info?.found) {
        returnedFocus = true;
        restoredApp = {
          pid: info.pid ?? prior.pid,
          ...(info.name ? { name: info.name } : {}),
          ...(info.bundle_id ? { bundle_id: info.bundle_id } : {}),
        };
      }
    }
    if (!state.container && mode === "window") {
      await attachContainer(state.inputApp.pid, { windowId: 0, allowVirtual: false, retryNoWindow: true }).catch((err) => {
        if (err?.code === "sharing_stopped") throw err;
        return null;
      });
    }
    return {
      parked: false,
      backgrounded: true,
      mode: state.container?.mode ?? mode,
      returned_focus: returnedFocus,
      ...(restoredApp ? { restored_app: restoredApp } : {}),
      container: state.container ? { ...state.container } : null,
      virtual_display_id: 0,
      window_id: state.container?.window_id || 0,
    };
  }

  async function detachContainer({ keepDisplay = false } = {}) {
    syncContainerGeneration();
    const c = state.container;
    const streamWid = state.residentStreamWindowId;
    state.container = null;
    state.residentStreamWindowId = null;
    containerAgentGen = 0;
    if (sharedAgent?.alive && sharedAgent?.container) {
      if (streamWid) {
        await sharedAgent.request("stream_detach", { window_id: streamWid }, 4_000).catch(() => {});
      }
      if (c && (c.pid || c.window_id)) {
        await sharedAgent.request("container_unpark", {
          ...(c.pid ? { pid: c.pid } : {}),
          ...(c.window_id ? { window_id: c.window_id } : {}),
          owner_id: ownerId,
          ...(keepDisplay ? { keep_display: true } : {}),
        }, 6_000).catch(() => {});
      }
    }
  }

  async function liveFrame({ max_dimension = 960, if_none_match } = {}) {
    syncContainerGeneration();
    await checkAgentSharingRevoked();
    if (state.inputApp) assertBoundNotDenied("window_info", { app_ref: state.inputApp });
    const base = {
      ok: true,
      data_url: null,
      target: state.inputApp ? { ...state.inputApp } : null,
      container: state.container ? { ...state.container } : null,
      parked: state.container?.parked === true,
      virtual_display_id: state.container?.virtual_display_id || 0,
      streaming: state.container?.streaming === true,
      mode: state.foregroundInput ? "foreground" : "background",
      reduce_motion: effectiveReduceMotion(),
      unbranded: effectiveUnbranded(),
      demo_mode: effectiveDemoMode(),
      pointer: null,
    };
    const exitedReply = async () => {
      await withSignal(null, () => detachContainer()).catch(() => {});
      state.inputApp = null;
      state.foregroundInput = false;
      state.heldDrag = null;
      return { ...base, target: null, container: null, parked: false, virtual_display_id: 0, streaming: false, target_exited: true };
    };
    const checkTargetAlive = async () => {
      if (!state.inputApp?.pid) return true;
      try {
        const info = await native("app_info", { app_ref: { pid: state.inputApp.pid }, activate: false });
        if (info && info.found === false) return false;
        return true;
      } catch (err) {
        if (err?.code === "app_not_found") return false;
        if (err?.code === "screen_locked" || err?.code === "screen_recording_missing" || err?.code === "sharing_stopped") throw err;
        return true;
      }
    };
    const liveErrorCode = (errStr) => {
      const s = String(errStr ?? "");
      if (s === "screen_locked" || /^screen_locked:/i.test(s)) return "screen_locked";
      if (s === "screen_recording_missing" || /^screen_recording_missing:/i.test(s) || /screen recording permission/i.test(s)) return "screen_recording_missing";
      return nativeErrorCode(s);
    };
    if (!state.container?.window_id && !state.residentStreamWindowId && !state.inputApp) return base;
    const link = await agent();
    if (!link?.streamFrame) return base;
    let wid = state.container?.window_id || state.residentStreamWindowId || 0;
    if (!wid && state.inputApp) {
      const prefWid = preferredWindowIdFor(state.inputApp);
      let win = null;
      try {
        win = await native("window_info", { app_ref: state.inputApp, ...(prefWid ? { preferred_window_id: prefWid } : {}), allow_off_space: true });
      } catch (err) {
        if (err?.code === "app_not_found") return exitedReply();
        if (err?.code === "screen_locked" || err?.code === "screen_recording_missing" || err?.code === "sharing_stopped") throw err;
        win = null;
      }
      if (win?.window_id > 0) wid = win.window_id;
    }
    if (!wid) {
      if (state.inputApp && !(await checkTargetAlive())) return exitedReply();
      return base;
    }
    const maxDim = Number.isInteger(max_dimension) ? Math.min(1280, Math.max(256, max_dimension)) : 960;
    const ifNoneMatch = typeof if_none_match === "string" && if_none_match.length > 0 && if_none_match.length <= 128 ? if_none_match : null;
    const res = await link.request("stream_frame", { window_id: wid, max_dimension: maxDim, ...(ifNoneMatch ? { if_none_match: ifNoneMatch } : {}) }, 4_000).catch(() => null);
    if (res && !res.ok) {
      const errCode = liveErrorCode(res.error);
      if (errCode === "sharing_stopped") {
        latchSharingStopped(res.error);
        await withSignal(null, () => detachContainer()).catch(() => {});
        throw Object.assign(new ExecError(res.error), { code: "sharing_stopped" });
      }
      if (errCode === "screen_locked" || errCode === "screen_recording_missing") {
        throw Object.assign(new ExecError(res.error || errCode), { code: errCode });
      }
      if (errCode === "app_not_found") return exitedReply();
    }
    const buildPointer = (f) => {
      const p = state.pointer;
      if (!f || !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !(f.w > 0) || !(f.h > 0) ||
          p.x < f.x || p.x > f.x + f.w || p.y < f.y || p.y > f.y + f.h) {
        return null;
      }
      const out = { nx: (p.x - f.x) / f.w, ny: (p.y - f.y) / f.h };
      const pm = state.pointerMeta;
      if (pm && pm.x === p.x && pm.y === p.y) {
        if (pm.kind) out.kind = pm.kind;
        if (pm.click) out.click = true;
        if (pm.clicks) out.clicks = pm.clicks;
        if (pm.seq) out.seq = pm.seq;
        if (Number.isFinite(pm.from_x) && Number.isFinite(pm.from_y)) {
          out.from_nx = Math.max(0, Math.min(1, (pm.from_x - f.x) / f.w));
          out.from_ny = Math.max(0, Math.min(1, (pm.from_y - f.y) / f.h));
        }
        if (pm.kind === "scroll") {
          const dx = Number(pm.scroll_dx) || 0;
          const dy = Number(pm.scroll_dy) || 0;
          out.scroll_dir = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? "up" : "down") : (dx > 0 ? "left" : "right");
        }
      }
      return out;
    };
    if (res?.ok && res.unchanged === true) {
      const liveParked = res.parked === true;
      const liveVdisp = liveParked ? (res.virtual_display_id || 0) : 0;
      if (state.container && state.container.window_id === (res.window_id || wid)) {
        state.container.parked = liveParked;
        state.container.virtual_display_id = liveVdisp;
        state.container.streaming = res.streaming === true;
      }
      const f = res.frame ?? null;
      return {
        ...base,
        container: state.container ? { ...state.container } : base.container,
        unchanged: true,
        frame_hash: typeof res.frame_hash === "string" ? res.frame_hash : null,
        window_id: res.window_id || wid,
        frame: f,
        parked: liveParked,
        virtual_display_id: liveVdisp,
        streaming: res.streaming === true,
        source: res.source ?? "stream",
        pointer: buildPointer(f),
      };
    }
    if (!res?.ok || !res.data) {
      if (state.inputApp && !(await checkTargetAlive())) return exitedReply();
      return base;
    }
    const liveParked = res.parked === true;
    const liveVdisp = liveParked ? (res.virtual_display_id || 0) : 0;
    if (state.container && state.container.window_id === (res.window_id || wid)) {
      state.container.parked = liveParked;
      state.container.virtual_display_id = liveVdisp;
      state.container.streaming = res.streaming === true;
    }
    const f = res.frame;
    return {
      ...base,
      container: state.container ? { ...state.container } : base.container,
      data_url: `data:${res.mime || "image/jpeg"};base64,${res.data}`,
      frame_hash: typeof res.frame_hash === "string" ? res.frame_hash : null,
      mime: res.mime || "image/jpeg",
      pixels: res.pixels ?? null,
      window_id: res.window_id || wid,
      frame: f ?? null,
      parked: liveParked,
      virtual_display_id: liveVdisp,
      streaming: res.streaming === true,
      source: res.source ?? "stream",
      pointer: buildPointer(f),
    };
  }

  async function rollbackBinding() {
    state.inputApp = null;
    state.foregroundInput = false;
    state.priorFrontApp = null;
    state.heldDrag = null;
    await detachContainer().catch(() => {});
  }

  async function autoBindElement(target) {
    assertSharingActive("input_owner");
    if (state.inputApp || isStrict() || target?.type !== "element") return null;
    const ref = target.app_ref;
    if (!ref || typeof ref !== "object" || !Number.isInteger(ref.pid) || ref.pid <= 0) return null;
    const info = await native("app_info", { app_ref: { pid: ref.pid }, activate: false }).catch(() => null);
    if (!info?.found) {
      throw Object.assign(new ExecError(`no running application with pid ${ref.pid}; call list_apps for the current processes`), { code: "app_not_found" });
    }
    const owner = {
      pid: info.pid ?? ref.pid,
      ...(info.bundle_id ? { bundle_id: info.bundle_id } : {}),
      ...(info.name ? { name: info.name } : {}),
    };
    if (owner.bundle_id === "net.codewhale.computer-use" || ref.bundle_id === "net.codewhale.computer-use") {
      throw Object.assign(new ExecError("Computer Use safety controls belong to the user."), { code: "protected_application" });
    }
    assertNotPrompt(owner, ref);
    const keys = [...new Set([...consent.appKeys(owner), ...consent.appKeys(ref)])];
    if (consent.decisionFor("local", keys, { pidName: owner.name ?? null }).state === "denied") {
      const desc = owner.name ?? owner.bundle_id ?? `pid ${owner.pid}`;
      throw Object.assign(new ExecError(`the user denied access to ${desc} on this computer`), { code: "app_denied" });
    }
    state.inputApp = { pid: owner.pid, ...(owner.bundle_id ? { bundle_id: owner.bundle_id } : {}), ...(owner.name ? { name: owner.name } : {}) };
    state.foregroundInput = false;
    let container = null;
    try {
      const winInfo = await native("window_info", { app_ref: { pid: owner.pid }, ...(Number.isInteger(target.windowIndex) && target.windowIndex >= 0 ? { window_id: target.windowIndex } : {}) }).catch(() => null);
      container = await attachContainer(owner.pid, { windowId: winInfo?.window_id || 0, allowVirtual: false }).catch((err) => {
        if (err?.code === "sharing_stopped") throw err;
        return null;
      });
      if (currentSignal()?.aborted) {
        throw Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" });
      }
    } catch (err) {
      await withSignal(null, () => rollbackBinding()).catch(() => {});
      throw err;
    }
    return { app: state.inputApp, ...(container ? { container } : {}) };
  }

  async function autoBindPoint(x, y, target = null) {
    assertSharingActive("input_owner");
    if (state.inputApp || isStrict() || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    let owner = null;
    const observed = target?.coordinate_space === "raster" && state.lastRaster?.app_ref ? state.lastRaster.observed_window : null;
    if (observed && Number.isInteger(observed.pid) && observed.pid > 0) {
      const ref = state.lastRaster.app_ref;
      owner = {
        pid: observed.pid,
        window_id: observed.id || 0,
        ...(ref && typeof ref === "object" && ref.bundle_id ? { bundle_id: ref.bundle_id } : {}),
        ...(ref && typeof ref === "object" && ref.name ? { name: ref.name } : {}),
      };
      if (!owner.bundle_id || !owner.name) {
        const info = await native("app_info", { app_ref: { pid: observed.pid }, activate: false }).catch(() => null);
        if (info?.found) {
          if (info.bundle_id) owner.bundle_id = info.bundle_id;
          if (info.name) owner.name = info.name;
        }
      }
    } else {
      const caps = await native("input_capabilities");
      if (caps?.input_owner !== 1) return null;
      owner = await native("input_owner", { kind: "pointer", point: { x, y } });
    }
    if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0) return null;
    if (owner.bundle_id === "net.codewhale.computer-use") {
      throw Object.assign(new ExecError("Computer Use safety controls belong to the user."), { code: "protected_application" });
    }
    assertNotPrompt(owner);
    const keys = consent.appKeys({ bundle_id: owner.bundle_id, name: owner.name, pid: owner.pid });
    if (consent.decisionFor("local", keys, { pidName: owner.name ?? null }).state === "denied") {
      const desc = owner.name ?? owner.bundle_id ?? `pid ${owner.pid}`;
      throw Object.assign(new ExecError(`the user denied access to ${desc} on this computer`), { code: "app_denied" });
    }
    state.inputApp = { pid: owner.pid, ...(owner.bundle_id ? { bundle_id: owner.bundle_id } : {}), ...(owner.name ? { name: owner.name } : {}) };
    state.foregroundInput = false;
    const container = await attachContainer(owner.pid, { windowId: owner.window_id || 0, allowVirtual: false }).catch((err) => {
      if (err?.code === "sharing_stopped") throw err;
      return null;
    });
    if (currentSignal()?.aborted) {
      await withSignal(null, () => rollbackBinding());
      throw Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" });
    }
    return { app: state.inputApp, ...(container ? { container } : {}) };
  }

  async function captureWindowFile(windowId, file, maxDimension) {
    assertSharingActive("capture");
    const link = await agent();
    const format = /\.png$/i.test(file) ? "png" : "jpg";
    const capArgs = {
      window_id: windowId,
      file,
      format,
      ...(Number.isInteger(maxDimension) && maxDimension > 0 ? { max_dimension: maxDimension } : {}),
    };
    const cap = link ? await link.request("capture", capArgs, 12_000) : null;
    if (cap?.ok) return { route: cap.route, on_current_space: cap.on_current_space, ...(cap.pixels ? { pixels: cap.pixels } : {}) };
    if (cap?.error === "sharing_stopped" || nativeErrorCode(cap?.error) === "sharing_stopped") {
      const msg = cap?.message || cap?.error || "sharing_stopped: Screen sharing was stopped by the user; no input was sent";
      latchSharingStopped(msg);
      await withSignal(null, () => detachContainer()).catch(() => {});
      throw Object.assign(new ExecError(msg), { code: "sharing_stopped" });
    }
    if (cap?.error === "screen_locked") throw Object.assign(new ExecError("screen_locked: the Mac is locked; apps cannot be read or controlled until the person unlocks it. No input was sent."), { code: "screen_locked" });
    const r = await runL("screencapture", ["-x", "-t", format, "-o", "-l", String(windowId), file], { timeoutMs: 8000 });
    if (r.code !== 0) throw Object.assign(new ExecError(`window capture failed: ${(cap?.tried ?? []).map((t) => `${t.route}: ${t.reason}`).join("; ") || r.stderr.trim().slice(0, 300)}`, r), { code: "window_not_capturable" });
    return { route: "screencapture", ...(cap ? { agent_tried: cap.tried } : {}) };
  }

  async function refuseLocked() {
    const status = await (await agent())?.request("status");
    if (status?.screen_locked) throw Object.assign(new ExecError("screen_locked: the Mac is locked; apps cannot be read or controlled until the person unlocks it. No input was sent."), { code: "screen_locked" });
  }

  function requireForegroundInput() {
    if (!state.foregroundInput) throw Object.assign(new ExecError("This action would take keyboard focus and was not sent in background mode. Use an accessibility action, browser control, or a separate computer."), { code: "background_focus_required" });
  }

  function requireFocusControl() {
    if (!isStrict()) return;
    requireForegroundInput();
  }

  function assertNotPrompt(...refs) {
    const pids = liveMarker({ fs, dir: stateDir() })?.pids ?? [];
    if (refs.some((ref) => isPromptProcess(ref, pids))) {
      throw Object.assign(new ExecError("osascript and the Computer Use approval dialog belong to the person; this plugin does not bind to, observe or operate them."), { code: "protected_application" });
    }
  }

  function stripInternalArgs(args) {
    if (!args || typeof args !== "object") return {};
    const {
      input_app_ref: _a, foreground_input: _f, activate_if_needed: _act,
      allow_frontmost: _af, focus_lease: _fl, owner_pipe: _op,
      yield_gap_ms: _yg, yield_wait_ms: _yw, agent_pointer: _ap, input_lease: _il,
      demo_mode: _dm, demo_clean_stage: _dcs,
      _step_pacing: _sp, post_action_wait: _paw,
      ...rest
    } = args;
    return rest;
  }

  async function buildAgentPointer(tool, safeArgs) {
    const t = safeArgs?.target;
    let point = pointFromElementLike(t);
    if (tool === "hit_test" && safeArgs.perform && Number.isFinite(safeArgs.x) && Number.isFinite(safeArgs.y)) point = { x: safeArgs.x, y: safeArgs.y };
    if (tool === "bg_pointer" || tool === "hid_pointer") {
      const last = [...(safeArgs.steps ?? [])].reverse().find((s) => Number.isFinite(s?.x) && Number.isFinite(s?.y));
      if (last) point = { x: last.x, y: last.y };
    }
    const cursorMeta = point ? agentCursorMeta(tool, safeArgs) : null;
    if (point) {
      state.pointer = point;
      state.pointerMeta = { ...cursorMeta, x: point.x, y: point.y, seq: ++state.pointerSeq, at: Date.now() };
    }
    let agentPointer;
    if (point && effectiveAgentCursor() && AGENT_CURSOR_TOOLS.has(tool) && (tool !== "hit_test" || safeArgs.perform)) {
      const caps = await native("input_capabilities");
      if (caps?.agent_cursor === 1) {
        const last = state.agentCursorAt;
        const demo = demoActive();
        const waking = !last || (demo && Date.now() - last.at >= 14_000);
        const same = !waking && last && last.x === point.x && last.y === point.y;
        const parkedNow = state.container?.parked === true;
        if (!same || cursorMeta.click || cursorMeta.kind === "drag" || cursorMeta.kind === "scroll" || Date.now() - last.at > 500) {
          let fromX = Number.isFinite(cursorMeta.from_x) ? cursorMeta.from_x : undefined;
          let fromY = Number.isFinite(cursorMeta.from_y) ? cursorMeta.from_y : undefined;
          if (demo && waking && fromX === undefined && fromY === undefined) {
            const entry = demoEntryOrigin(point);
            fromX = entry.x;
            fromY = entry.y;
          }
          let glideMs = 0;
          if (!same && !parkedNow && !effectiveReduceMotion()) {
            if (demo) {
              const dist = !waking && last
                ? Math.hypot(point.x - last.x, point.y - last.y)
                : (Number.isFinite(fromX) && Number.isFinite(fromY)
                  ? Math.hypot(point.x - fromX, point.y - fromY)
                  : 240);
              glideMs = Math.round(Math.min(460, Math.max(150, 120 + 115 * Math.log2(1 + dist / 35))));
            } else {
              glideMs = AGENT_CURSOR_GLIDE_MS;
            }
            glideMs = resolveGlideCapMs(glideMs);
          }
          agentPointer = {
            ...point,
            click: cursorMeta.click,
            glide_ms: glideMs,
            ...(demo ? { demo_mode: true } : {}),
            ...(demo && Number.isFinite(fromX) && Number.isFinite(fromY) ? { from_x: fromX, from_y: fromY } : {}),
            ...(caps?.container === 1 ? {
              ...(cursorMeta.clicks ? { clicks: cursorMeta.clicks } : {}),
              ...(cursorMeta.kind ? { kind: cursorMeta.kind } : {}),
              ...(Number.isFinite(fromX) && Number.isFinite(fromY) ? { from_x: fromX, from_y: fromY } : {}),
              ...(Number.isFinite(cursorMeta.scroll_dx) ? { scroll_dx: cursorMeta.scroll_dx } : {}),
              ...(Number.isFinite(cursorMeta.scroll_dy) ? { scroll_dy: cursorMeta.scroll_dy } : {}),
            } : {}),
          };
        }
        state.agentCursorAt = { ...point, at: Date.now() };
      }
    }
    return agentPointer;
  }

  let nativeCapabilities;
  const invalidateCapabilitiesCheck = () => { if (nativeCapabilities) nativeCapabilities.checkedAt = 0; };
  async function native(tool, args = {}, opts = {}) {
    assertSharingActive(tool);
    const safeArgs = stripInternalArgs(args);
    assertNotPrompt(safeArgs?.app_ref, safeArgs?.target?.app_ref, safeArgs?.from_target?.app_ref, safeArgs?.to?.app_ref, tool === "kill_app" ? safeArgs : null, state.inputApp);
    const inputOwner = state.inputApp ?? (tool === "select_text" ? safeArgs.target?.app_ref : null);
    assertBoundNotDenied(tool, safeArgs, inputOwner);
    if (["bg_pointer", "hid_pointer", "bg_key"].includes(tool)) requireFocusControl();
    const effectiveForeground = opts.foreground_input === true || state.foregroundInput;
    if (tool === "type" && !effectiveForeground && isStrict() && (await native("input_capabilities"))?.background_focus_guard !== 1) {
      invalidateCapabilitiesCheck();
      throw Object.assign(new ExecError("Update the Computer Use helper before background typing; this helper may borrow keyboard focus."), { code: "app_upgrade_required" });
    }
    const agentPointer = await buildAgentPointer(tool, safeArgs);
    if (safeArgs.observed_window && (await native("input_capabilities"))?.observed_window_input !== 1) {
      invalidateCapabilitiesCheck();
      throw Object.assign(new ExecError("Update Computer Use before acting on a captured window; this helper cannot preserve its identity"), { code: "app_upgrade_required" });
    }
    const helper = await nativeHelper();
    let capabilityKey;
    if (tool === "input_capabilities") {
      const now = Date.now();
      if (nativeCapabilities && nativeCapabilities.helper === helper && now - nativeCapabilities.checkedAt < 10_000) {
        return { ...nativeCapabilities.value };
      }
      const stat = fs.statSync(helper);
      capabilityKey = `${helper}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
      if (nativeCapabilities?.key === capabilityKey) {
        nativeCapabilities.checkedAt = now;
        return { ...nativeCapabilities.value };
      }
    }
    const inputTool = GUARDED_TOOLS.has(tool) || (tool === "hit_test" && safeArgs.perform);
    const guarded = inputTool && inputOwner && !effectiveForeground;
    const intentional = (inputTool && effectiveForeground) || (tool === "app_info" && safeArgs.activate) || tool === "hid_pointer";
    const link = tool === "permissions" && !sharedAgent?.alive ? null : await agent();
    if (intentional) await link?.request("intent");
    const armed = guarded ? await link?.request("arm", { target_pid: inputOwner.pid, awake_s: awakeSeconds }) : null;
    let r;
    let helperStopped = false;
    try {
      const wantsYield = effectiveForeground || opts.activate_if_needed === true || tool === "hid_pointer" || (tool === "app_info" && safeArgs.activate === true);
      const input = {
        ...safeArgs,
        ...currentYieldArgs(wantsYield),
        ...(agentPointer ? { agent_pointer: agentPointer } : {}),
        ...(inputOwner ? { input_app_ref: inputOwner } : {}),
        foreground_input: effectiveForeground,
        ...(opts.activate_if_needed ? { activate_if_needed: true } : {}),
        ...(opts.allow_frontmost ? { allow_frontmost: true } : {}),
        ...(opts.demo_mode ? { demo_mode: true } : {}),
        ...(opts.demo_clean_stage ? { demo_clean_stage: true } : {}),
        focus_lease: !isStrict(),
        owner_pipe: true,
      };
      const rpcTimeoutMs = opts.demo_mode && tool === "type"
        ? Math.min(120_000, Math.max(25_000, String(safeArgs?.text ?? "").length * 140 + 10_000))
        : opts.demo_mode && (tool === "bg_pointer" || tool === "hid_pointer")
          ? 45_000
          : tool === "recognize_text" ? 12_000 : tool === "permissions" ? 750 : 20_000;
      if (link?.nativeRpc && tool !== "recognize_text") {
        let reply = await link.request("execute", { tool, args: input }, rpcTimeoutMs, { signal: currentSignal() });
        if (!reply && !link.alive) {
          const fresh = OBSERVE_RETRY_TOOLS.has(tool) ? await agent() : null;
          if (fresh?.nativeRpc) reply = await fresh.request("execute", { tool, args: input }, rpcTimeoutMs, { signal: currentSignal() });
          helperStopped = !reply;
        }
        r = { code: reply?.ok ? 0 : 1, stdout: reply?.ok ? JSON.stringify(reply.data) : "", stderr: reply?.error ?? "native command owner disconnected",
          aborted: reply?.aborted === true, timedOut: !reply || reply.timed_out === true, spawned: reply?.request_dispatched !== false };
      } else {
        if (!SHARING_EXEMPT_TOOLS.has(tool)) await checkAgentSharingRevoked();
        r = await runL(helper, [JSON.stringify({ tool, args: input })], { timeoutMs: rpcTimeoutMs, ownerPipe: true });
      }
    } finally {
      const changes = callChanges.getStore();
      if (armed?.ok) {
        const baseReportMs = changes?.length ? Math.min(settleMs, 50) : settleMs;
        const reportMs = resolveReportMs(baseReportMs);
        const settled = await link.request("settle", { action: armed.action, report_ms: reportMs }, reportMs + 2000);
        changes?.push(windowChanges(armed, settled));
      } else if (guarded && link) changes?.push({ observed: false });
    }
    if (r.aborted || r.timedOut || r.code !== 0) {
      const error = new ExecError(r.aborted ? "computer request cancelled" : r.timedOut ? (tool === "recognize_text" ? "Text recognition took too long. macOS prepares it once after Computer Use is installed or updated; try again in a minute" : helperStopped ? "The Computer Use helper stopped unexpectedly. It restarts on the next request" : "native accessibility helper timed out") : r.stderr.trim() || "native accessibility helper failed", r);
      if (r.aborted) error.code = "cancelled";
      else error.code = nativeErrorCode(error.message) ?? undefined;
      if (error.code === "sharing_stopped") {
        latchSharingStopped(error.message);
        await withSignal(null, () => detachContainer()).catch(() => {});
      }
      const postsPress = (tool === "key_event" && safeArgs.down) || ["type", "perform_action", "click_element", "scroll_element", "set_value", "focus_element", "select_text", "bg_pointer", "hid_pointer", "bg_key", "invoke_menu"].includes(tool) || (tool === "hit_test" && safeArgs.perform);
      error.inputMayHaveBeenSent = error.code === "selection_not_verified" || (postsPress && r.spawned === true && (r.aborted || r.timedOut || /^drag_session_detected:|^(?:menu )?accessibility .+ failed: -25204\b/.test(r.stderr)));
      if (error.inputMayHaveBeenSent) error.message += "; input may already have been sent — observe the target before doing anything else";
      throw error;
    }
    const result = tryJson(r.stdout, null);
    if (capabilityKey && result) nativeCapabilities = { helper, key: capabilityKey, checkedAt: Date.now(), value: { ...result } };
    if (tool === "get_app_state" || tool === "window_info") {
      assertNotPrompt(result);
      if (tool === "window_info") rememberWindowBounds(result?.points);
      if (tool === "get_app_state") {
        const winEl = Array.isArray(result?.elements) ? result.elements.find((e) => e?.role === "AXWindow" && e?.position && e?.size) : null;
        rememberWindowBounds(result?.window?.frame ?? result?.windows?.[0] ?? winEl);
      }
    }
    if (tool === "list_windows") rememberWindowBounds(result?.windows?.[0]);
    if (state.previewEnabled && state.inputApp && ["type", "key_event", "bg_pointer", "hid_pointer", "bg_key", "set_value", "select_text", "perform_action", "hit_test", "click_element", "scroll_element", "focus_element"].includes(tool)) {
      previewActiveAt = Date.now();
      try { await updatePreview(!previewVisible); } catch (error) { result.preview_error = error.message; }
    }
    return result;
  }

  async function selectTextRange(target, text_range) {
    const pid = target.app_ref?.pid;
    if (!Number.isInteger(pid) || pid <= 0 || (state.inputApp && pid !== state.inputApp.pid)) {
      throw new ExecError("element does not belong to the bound application — open_application and observe again");
    }
    const result = await native("select_text", { target, text_range });
    if (result?.verified !== true || !Array.isArray(result.text_range) || result.text_range.length !== 2
        || result.text_range.some((n, i) => n !== text_range[i])) {
      throw Object.assign(new ExecError("The selection was dispatched but the requested range could not be confirmed. Observe the field before editing or selecting again."), {
        code: "selection_not_verified", inputMayHaveBeenSent: true,
      });
    }
    return result;
  }

  async function readTextValue(target) {
    const result = await native("get_value", { target });
    if (result?.ok === false || typeof result?.value !== "string") {
      throw Object.assign(new ExecError("The field's text could not be read. Observe the control before editing again."), { code: "text_value_unavailable" });
    }
    return result.value;
  }

  async function requireBackgroundActions() {
    if ((await native("input_capabilities"))?.background_actions !== 1) {
      invalidateCapabilitiesCheck();
      throw Object.assign(new ExecError("Update the Computer Use helper to use background focus, selection, context menus and scrolling."), { code: "app_upgrade_required" });
    }
  }

  function assertBoundElement(target) {
    if (!state.inputApp || target.app_ref?.pid !== state.inputApp.pid) throw new ExecError("element does not belong to the bound application — open_application and observe again");
    if (!Array.isArray(target.path) || !Number.isInteger(target.windowIndex) || !target.role) throw new ExecError("element has no resolved accessibility identity");
  }

  async function nativeLease(tool, args = {}, opts = {}) {
    await checkAgentSharingRevoked();
    if (!exec.runInputLease) throw new ExecError("This executor cannot safely own held input; update Computer Use");
    if ((await native("input_capabilities"))?.input_lease !== 1) throw new ExecError("The native helper needs an update for disconnect-safe held input");
    const helper = await nativeHelper();
    let safeArgs = stripInternalArgs(args);
    assertBoundNotDenied(tool, safeArgs);
    if (safeArgs.target?.native_ref) {
      const resolved = await native("resolve_element", { ...safeArgs.target });
      if (!resolved?.found) throw Object.assign(new ExecError("the observed native target no longer resolves; observe again before pointer input"), { code: "element_stale" });
      const { native_ref, ...target } = safeArgs.target;
      safeArgs = { ...safeArgs, target };
    }
    const effectiveForeground = opts.foreground_input === true || state.foregroundInput;
    if (effectiveForeground || opts.activate_if_needed) {
      await (await agent())?.request("intent");
    }
    try {
      const wantsYield = effectiveForeground || opts.activate_if_needed === true;
      const input = {
        ...safeArgs,
        ...currentYieldArgs(wantsYield),
        ...(state.inputApp ? { input_app_ref: state.inputApp } : {}),
        foreground_input: effectiveForeground,
        ...(opts.activate_if_needed ? { activate_if_needed: true } : {}),
        ...(opts.allow_frontmost ? { allow_frontmost: true } : {}),
        focus_lease: !isStrict(),
        owner_pipe: true,
        input_lease: true,
      };
      return await exec.runInputLease(helper, [JSON.stringify({ tool, args: input })]);
    } catch (error) {
      error.code = nativeErrorCode(error.message) ?? error.code;
      throw error;
    }
  }

  function updatePreview(show = false) {
    if (effectiveDemoMode()) return Promise.resolve({ enabled: false });
    if (!state.previewEnabled || !state.inputApp) return Promise.resolve({ enabled: false });
    if (previewDismissed(previewOwner)) return retirePreview(true).then(() => ({ enabled: false }));
    previewOwner ??= crypto.randomUUID();
    const owner = previewOwner;
    const work = previewWork.catch(() => {}).then(async () => {
      const current = () => state.previewEnabled && previewOwner === owner && !previewDismissed(owner);
      if (!current()) return { enabled: false };
      const dir = path.join(stateDir(), "preview");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = previewPath(owner, "next.png"), file = previewPath(owner, "png");
      try {
        const prefWid = preferredWindowIdFor(state.inputApp);
        const win = await native("window_info", { app_ref: state.inputApp, ...(prefWid ? { preferred_window_id: prefWid } : {}) });
        if (!current()) return { enabled: false };
        await captureWindowFile(win.window_id, temp, 1120);
        if (!current()) return { enabled: false };
        fs.renameSync(temp, file);
        const p = state.pointer;
        let userCursor = null;
        try { userCursor = await native("cursor_position"); } catch {}
        if (!current()) return { enabled: false };
        const previewTitle = effectiveUnbranded()
          ? `${win.name} · ${state.foregroundInput ? "Shared desktop control" : "Background app control"}`
          : `Codewhale · ${win.name} · ${state.foregroundInput ? "Shared desktop control" : "Background app control"}`;
        await native("preview_notify", { enabled: true, show, owner, title: previewTitle, x: p ? (p.x-win.points.x)/win.points.w : -1, y: p ? (p.y-win.points.y)/win.points.h : -1,
          user_x: userCursor && Number.isFinite(userCursor.x) ? (userCursor.x-win.points.x)/win.points.w : -1,
          user_y: userCursor && Number.isFinite(userCursor.y) ? (userCursor.y-win.points.y)/win.points.h : -1 });
        if (!current()) return { enabled: false };
        if (show) previewVisible = true;
        startPreviewLoop();
        return { enabled: true, file, app: state.inputApp, pointer: p };
      } finally {
        fs.rmSync(temp, { force: true });
        if (!current()) fs.rmSync(file, { force: true });
      }
    });
    previewWork = work.catch(() => {});
    return work;
  }

  // ---------- pointer input ----------
  function mouseName(button) { return { left: "left", right: "right", middle: "middle" }[button] ?? "left"; }

  function assertInScreen(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new ExecError("coordinates must be finite numbers");
  }

  function buttonCode(button) { return button === "middle" ? 2 : button === "right" ? 1 : 0; }

  const autoBoundFields = (bound) => bound ? { auto_bound: bound.app, ...(bound.container ? { container: bound.container } : {}) } : {};

  function sameApp(ref, app) {
    if (!ref || !app) return false;
    if (Number.isInteger(ref.pid)) return ref.pid === app.pid;
    if (ref.bundle_id && app.bundle_id) return ref.bundle_id.toLowerCase() === app.bundle_id.toLowerCase();
    return Boolean(ref.name && app.name) && consent.normalizeAppName(ref.name).toLowerCase() === consent.normalizeAppName(app.name).toLowerCase();
  }

  function pointerBinding(target) {
    if (target?.coordinate_space === "raster" && state.lastRaster?.minimized) throw Object.assign(new ExecError("window_minimized: this raster shows a minimized window, which has no place on screen to point at. No input was sent; use element refs or keys, or ask the person to restore it."), { code: "window_minimized" });
    if (!state.inputApp) return {};
    if (target?.coordinate_space !== "raster") return target?.type === "element" ? { target } : {};
    const observed = state.lastRaster?.observed_window;
    if (state.lastRaster && !state.lastRaster.app_ref) return {};
    if (!observed || observed.pid !== state.inputApp?.pid) {
      if (observed && !sameApp(state.lastRaster.app_ref, state.inputApp)) {
        throw Object.assign(new ExecError(`this screenshot shows ${observed.name ?? state.lastRaster.app_ref.name ?? `pid ${observed.pid}`}, but input goes to ${state.inputApp.name ?? `pid ${state.inputApp.pid}`}; nothing was sent. Call open_application for the app in the screenshot, or capture the app you are working in again.`), { code: "raster_wrong_app" });
      }
      if (isStrict()) throw new ExecError("raster has no window identity for the bound application — capture its window again");
      return {};
    }
    if (state.lastRaster.off_space) {
      if (isStrict()) throw Object.assign(new ExecError("this raster shows a window on another Space; input to it is not supported. Ask the person to bring it to this desktop, or use an element action."), { code: "window_off_space" });
      return { off_space: true };
    }
    return { observed_window: observed };
  }

  async function assertPointsNotDenied(steps) {
    if (!consent.anyDenied("local")) return;
    if ((await native("input_capabilities"))?.input_owner !== 1) return;
    const seen = new Set();
    for (const step of steps) {
      if (!Number.isFinite(step?.x) || !Number.isFinite(step?.y)) continue;
      const key = `${Math.round(step.x)},${Math.round(step.y)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const owner = await native("input_owner", { kind: "pointer", point: { x: step.x, y: step.y } });
      if (!owner || typeof owner !== "object") continue;
      const keys = consent.appKeys({ bundle_id: owner.bundle_id, name: owner.name, pid: owner.pid });
      if (consent.decisionFor("local", keys, { pidName: owner.name ?? null }).state === "denied") {
        const desc = owner.name ?? owner.bundle_id ?? `pid ${owner.pid}`;
        throw Object.assign(new ExecError(`the user denied access to ${desc} on this computer`), { code: "app_denied" });
      }
    }
  }

  async function hidPointer(steps, extra = {}) {
    syncContainerGeneration();
    const vb = state.container?.virtual_bounds;
    const targetsVirtual = Boolean(vb && steps.some((s) => pointInRect(s?.x, s?.y, vb)));
    if ((state.container?.parked === true || targetsVirtual) && !state.foregroundInput) {
      throw Object.assign(new ExecError("HID pointer input is refused on a parked container window or virtual display; unpark the window or use open_application with activate:true."), { code: "background_focus_required" });
    }
    if (targetsVirtual) {
      throw Object.assign(new ExecError("HID pointer input cannot target virtual display coordinates; unpark the window first."), { code: "background_focus_required" });
    }
    const useDemo = Boolean(extra.demo_mode || demoHumanize());
    const wantActivate = Boolean(extra.activate);
    if (wantActivate && state.inputApp) {
      await native("app_info", { app_ref: state.inputApp, activate: true });
    }
    await assertPointsNotDenied(steps);
    const r = await native("hid_pointer", { steps, ...(wantActivate ? { activate: true } : {}) }, { foreground_input: true, demo_mode: useDemo });
    return { action_sent: true, strategy: r?.strategy ?? (useDemo ? "hid-demo" : "hid-fallback"), input_scope: "shared-desktop", pointer_moved: true, front_lease: false,
      ...(useDemo ? { demo_mode: true } : {}),
      ...(Number.isFinite(r?.yield_ms) ? { yield_ms: r.yield_ms } : {}) };
  }

  function assertUnboundAllowed() {
    if (!state.inputApp && !state.foregroundInput && consent.foregroundDecision("local").state === "denied") {
      throw Object.assign(new ExecError("the user denied shared-desktop (foreground) control on this computer"), { code: "foreground_denied" });
    }
  }

  async function runChromiumPointer(steps, binding, caps, { autoBound = null, context: prefetchedContext = null, cacheNegative = false } = {}) {
    const link = await agent();
    if (!link) throw Object.assign(new ExecError("Chromium pointer control needs the resident native guard; update the helper and plugin together."), { code: "app_upgrade_required" });
    const armed = await link.request(state.foregroundInput ? "intent" : "arm", { target_pid: state.inputApp.pid, awake_s: awakeSeconds });
    if (!armed?.ok) throw new ExecError("The resident guard could not prepare the Chromium gesture");
    let lease;
    let dispatched = false;
    try {
      let prepared;
      let validate;
      if (link.nativeRpc) {
        prepared = prefetchedContext ?? await native("pointer_context", { steps, ...binding });
      } else {
        lease = await nativeLease("bg_pointer", { steps, ...binding, prepare_only: true });
        prepared = lease.receipt;
        const expected = JSON.stringify({ window: prepared.window, web: prepared.web });
        const observed_window = { pid: prepared.pid, id: prepared.window.id, frame: { x: prepared.window.x, y: prepared.window.y, w: prepared.window.w, h: prepared.window.h } };
        validate = async () => {
          if (caps.pointer_owner_validation === 1) {
            const checked = await lease.send({ validate: true });
            if (checked.validated !== true) throw Object.assign(new ExecError(checked.error ?? "The native pointer owner refused further input"), { code: nativeErrorCode(checked.error) ?? "element_stale" });
            return;
          }
          const current = await native("pointer_context", { steps, observed_window });
          if (JSON.stringify({ window: current.window, web: current.web }) !== expected) throw new ExecError("The bound web window changed during the gesture; observe before retrying");
        };
      }
      rememberWindowBounds(prepared?.window);
      const useDemo = demoHumanize();
      const paceDemo = useDemo && shouldPaceDemo();
      const res = await chromiumPointer(prepared, steps, {
        run: runL,
        demoMode: paceDemo,
        extra: cacheNegative ? { cacheNegative: true } : { bypassNegative: true },
        onReady: async () => {
          const ap = await buildAgentPointer("bg_pointer", { steps });
          if (ap) await native("agent_cursor", ap, ap.demo_mode ? { demo_mode: true } : {}).catch(() => {});
        },
        validate,
      });
      dispatched = true;
      if (useDemo) noteDemoActionDone();
      return { ...res, ...(demoActive() ? { demo_mode: true } : {}), ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
    } catch (err) {
      if (err?.inputMayHaveBeenSent) dispatched = true;
      throw err;
    } finally {
      try { await lease?.release(); }
      finally {
        if (!state.foregroundInput) {
          const reportMs = dispatched ? resolveReportMs(settleMs) : 0;
          const settled = await link.request("settle", { action: armed.action, report_ms: reportMs }, reportMs + 2000);
          callChanges.getStore()?.push(windowChanges(armed, settled));
        }
      }
    }
  }

  async function tryChromiumDemoClick(button, x, y, clicks, binding, autoBound = null) {
    if (!demoHumanize() || !state.inputApp?.pid || state.nonChromiumPids.has(state.inputApp.pid)) return null;
    if (hasCachedNegativeEndpoint(state.inputApp.pid, runL)) return null;
    const caps = await native("input_capabilities");
    const link = await agent();
    if (!link) return null;
    if (caps?.pointer_context !== 1 || caps?.window_record !== 1) return null;
    if (!link.nativeRpc && (caps?.input_lease !== 1 || !exec.runInputLease)) return null;
    const steps = clickSteps(button, x, y, clicks);
    let context;
    try {
      context = await native("pointer_context", { steps, ...binding });
    } catch (err) {
      if (err?.code === "cancelled" || err?.code === "sharing_stopped" || err?.code === "screen_locked" || err?.code === "app_denied" || err?.code === "element_stale") throw err;
      return null;
    }
    if (!context?.chromium) {
      state.nonChromiumPids.add(state.inputApp.pid);
      return null;
    }
    if (!context?.web) return null;
    try {
      const res = await runChromiumPointer(steps, binding, caps, { autoBound, context, cacheNegative: true });
      return { ...res, at: { x, y }, button, clicks };
    } catch (err) {
      if (!err?.inputMayHaveBeenSent && err?.code === "chromium_pointer_unavailable") return null;
      throw err;
    }
  }

  async function windowPointer(steps, extra = {}, binding = {}, rawTarget = null) {
    requireFocusControl();
    let autoBound = null;
    if (!state.inputApp) {
      if (canForegroundFallback()) {
        assertUnboundAllowed();
        const caps = await native("input_capabilities");
        if (caps?.hid_pointer === 1) return hidPointer(steps);
      } else {
        const first = steps.find((s) => Number.isFinite(s?.x) && Number.isFinite(s?.y));
        if (first) {
          autoBound = await autoBindPoint(first.x, first.y, rawTarget);
          if (autoBound && rawTarget) binding = pointerBinding(rawTarget);
        }
      }
    }
    if (!state.inputApp) assertUnboundAllowed();
    if (binding.off_space && canForegroundFallback()) {
      const caps = await native("input_capabilities");
      if (caps?.hid_pointer === 1) return { ...(await hidPointer(steps, { activate: true })), fallback_from: "window_off_space" };
    }
    try {
      const caps = await native("input_capabilities");
      if (caps?.window_record !== 1) {
        throw Object.assign(new ExecError("Pointer input needs the window-routed pointer, which this helper cannot resolve; update Computer Use or use an accessibility action. The user's cursor is never used instead."), { code: "bg_dispatch_unavailable" });
      }
      if (!state.foregroundInput && caps?.pid_input !== 1) {
        invalidateCapabilitiesCheck();
        throw Object.assign(new ExecError("Background pointer input needs a helper that posts to the app's process; update the Codewhale Computer Use app, or use an accessibility action."), { code: "app_upgrade_required" });
      }
      if (caps.pointer_context === 1 && (steps.every(s => s.type === MOUSE_MOVED) || steps.some(s => [6, 7, 27].includes(s.type)))) {
        const context = await native("pointer_context", { steps, ...binding });
        if (context.chromium) {
          return await runChromiumPointer(steps, binding, caps, { autoBound, context });
        } else if (state.inputApp?.pid) {
          state.nonChromiumPids.add(state.inputApp.pid);
        }
      }
      const useDemo = demoHumanize();
      const paceDemo = useDemo && shouldPaceDemo();
      if (paceDemo && state.foregroundInput && canForegroundFallback() && process.env.CODEWHALE_CU_DEMO_HOVER_HID === "1" && steps.every(s => s.type === MOUSE_MOVED) && caps?.hid_pointer === 1) {
        await demoBeat();
        const res = await hidPointer(steps, { activate: false, demo_mode: true });
        noteDemoActionDone();
        return res;
      }
      if (paceDemo && steps.some((s) => Array.isArray(s?.scroll))) await demoBeat();
      const r = await native("bg_pointer", { steps, ...extra, ...binding }, paceDemo ? { demo_mode: true } : {});
      if (useDemo) noteDemoActionDone();
      return { action_sent: true, strategy: r.strategy ?? "pid-routed", input_scope: "application-window", pointer_moved: false,
               ...(r.before != null && r.after != null ? { before: r.before, after: r.after, ...(typeof r.moved === "boolean" ? { moved: r.moved } : {}), ...(r.note ? { note: r.note } : {}) } : {}),
               ...(useDemo || demoActive() ? { demo_mode: true } : {}),
               ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}),
               ...(r.drag_session_detected !== undefined ? { drag_session_detected: r.drag_session_detected } : {}),
               ...(typeof r.verified === "boolean" ? { verified: r.verified, verification_required: r.verification_required } : {}),
               front_lease: false, window: r.window ?? null,
               ...(Number.isFinite(r.yield_ms) ? { yield_ms: r.yield_ms } : {}),
               ...(r.menu_lease_held ? { menu_lease_held: true, menu_holds_key_focus: true } : {}) };
    } catch (error) {
      if (canForegroundFallback() && isRecoverableBackgroundError(error) && (await native("input_capabilities"))?.hid_pointer === 1) {
        const outsideBound = /no window of the bound application covers|every pointer step must remain inside/i.test(String(error?.message ?? ""));
        return { ...(await hidPointer(steps, { activate: !outsideBound && Boolean(state.inputApp) && !state.foregroundInput })), fallback_from: error.code ?? "background_unavailable" };
      }
      if (autoBound) await withSignal(null, () => rollbackBinding());
      throw error;
    }
  }

  function clickSteps(button, x, y, clicks) {
    const m = MOUSE[button] ?? MOUSE.left;
    const b = buttonCode(button);
    const steps = [{ type: MOUSE_MOVED, x, y, button: b, clickState: 0 }];
    for (let i = 1; i <= clicks; i++) {
      steps.push({ type: m.down, x, y, button: b, clickState: i });
      steps.push({ type: m.up, x, y, button: b, clickState: i });
    }
    return steps;
  }

  /**
   * Coordinate pointer click. A single click on a bound app first tries
   * accessibility hit-testing, then window-routed delivery; foreground HID
   * fallback requires foreground mode (activate:true) or explicit takeover.
   */
  async function pointerClick(button, x, y, clicks, strategy = "auto", target) {
    assertInScreen(x, y);
    if (!["auto", "a11y", "event", "app"].includes(strategy)) throw new ExecError(`strategy must be auto, a11y, app or event (got ${JSON.stringify(strategy)})`);
    let autoBound = null;
    if (!state.inputApp && !canForegroundFallback()) {
      autoBound = await autoBindPoint(x, y, target);
    }
    try {
      const binding = pointerBinding(target);
      if (strategy === "auto" && state.inputApp) {
        const cdpClick = await tryChromiumDemoClick(button, x, y, clicks, binding, autoBound);
        if (cdpClick) return cdpClick;
      }
      let a11yReason = null;
      if (state.inputApp && strategy !== "event" && ["left", "right"].includes(button) && clicks === 1) {
        if (button === "right") await requireBackgroundActions();
        let hit = null;
        try {
          hit = await native("hit_test", { x, y, perform: true, ...binding, ...(button === "right" ? { operation: "context" } : {}) });
        } catch (error) {
          if (strategy !== "a11y" && canForegroundFallback() && isRecoverableBackgroundError(error)) {
            a11yReason = error.code ?? "background_unavailable";
          } else throw error;
        }
        if (hit?.action_sent) {
          if (demoActive()) noteDemoActionDone();
          return { action_sent: true, strategy: "a11y", action: hit.action, pointer_moved: false, at: { x, y }, button, clicks,
                   ...(demoActive() ? { demo_mode: true } : {}),
                   ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}),
                   element: { role: hit.element?.role ?? null, label: hit.element?.label ?? null },
                   ...(Number.isFinite(hit.yield_ms) ? { yield_ms: hit.yield_ms } : {}),
                   ...(typeof hit.caret_placed === "boolean" ? { caret_placed: hit.caret_placed, ...(Number.isFinite(hit.caret_offset) ? { caret_offset: hit.caret_offset } : {}),
                     ...(hit.caret_placed ? {} : { note: "The text control took focus but its insertion point was not moved to the clicked point; typing lands wherever the caret already was. Use select_text or set_value to choose the position." }) } : {}),
                   ...(hit.menu_lease_held ? { menu_lease_held: true, menu_holds_key_focus: true } : {}) };
        }
        a11yReason ??= hit?.reason ?? "not_found";
        if (strategy === "a11y") {
          throw new ExecError(`no supported accessibility click at (${x}, ${y}) in the bound application (${a11yReason}) — observe the available actions, use strategy "app" for a window-routed pointer click, or a separate computer`);
        }
      } else if (strategy === "a11y") {
        throw new ExecError(`strategy "a11y" is only available for a left single click on this backend; ${mouseName(button)} x${clicks} has no accessibility equivalent`);
      }
      const r = await windowPointer(clickSteps(button, x, y, clicks),
        a11yReason === "web_popup_requires_real_click" ? { menu_poll_ms: 1500 } : {}, binding);
      return { ...r, at: { x, y }, button, clicks, ...(autoBound && !r.auto_bound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}), ...(a11yReason ? { a11y_reason: a11yReason } : {}) };
    } catch (error) {
      if (autoBound) await withSignal(null, () => rollbackBinding());
      throw error;
    }
  }

  async function withPressedKey(code, flags, char, action, opts = {}) {
    const lease = await nativeLease("key_event", { code, flags, ...char, down: true }, opts);
    try {
      await action();
      return lease.receipt;
    } finally {
      await withSignal(null, () => lease.release());
    }
  }

  function parseChord(text) {
    const raw = String(text);
    const tokens = raw === "+" ? ["+"] : raw.endsWith("++") ? [...raw.slice(0, -2).split("+"), "+"] : raw.split("+");
    const parts = tokens.map((s) => {
      const key = s.trim().toLowerCase();
      const normalized = key.length > 1 ? key.replace(/[\s_-]/g, "") : key;
      return KEY_ALIASES[normalized] ?? normalized;
    }).filter(Boolean);
    if (!parts.length) throw new ExecError("empty key text");
    let flags = 0;
    let key = null, char = null, spelled = false;
    for (const p of parts) {
      if (MODIFIERS[p] != null) {
        flags |= MODIFIERS[p];
        if (MODIFIERS[p] === MODIFIERS.shift) spelled = false;
      }
      else if (KEY_CODES[p] != null || SHIFTED[p] != null) {
        if (key) throw new ExecError(`multiple non-modifier keys in "${text}"`);
        if ([...p].length === 1) char = p;
        if (SHIFTED[p] != null) {
          spelled = (flags & MODIFIERS.shift) === 0;
          flags |= MODIFIERS.shift;
          key = SHIFTED[p];
        } else key = p;
      }
      else throw new ExecError(`unknown key "${p}" (supported: ${Object.keys(KEY_CODES).join(", ")}, ${Object.keys(SHIFTED).join(" ")} + modifiers cmd/ctrl/alt/shift/fn)`);
    }
    if (key == null) throw new ExecError(`no non-modifier key in "${text}"`);
    return { flags, code: KEY_CODES[key], key, char: char == null ? {} : { char, ...(spelled ? { char_shift: true } : {}) } };
  }

  // ---------- displays ----------
  async function displayInfo() { return native("displays"); }

  // ---------- screenshots ----------
  async function screenshot({ display, region, app_ref, window_id, path: outPath, max_dimension } = {}) {
    await checkAgentSharingRevoked();
    await refuseLocked();
    if (max_dimension !== undefined && (!Number.isInteger(max_dimension) || max_dimension < 256 || max_dimension > 8192)) {
      throw new ExecError("max_dimension must be an integer between 256 and 8192");
    }
    if (window_id != null && (display !== undefined || region !== undefined)) {
      throw Object.assign(new ExecError("choose window_id or display/region, not both"), { code: "bad_args" });
    }
    // Once an app is selected, ordinary observations follow it behind the
    // user's work. An explicit display/region remains a deliberate desktop capture.
    if (app_ref === undefined && display === undefined && region === undefined) app_ref = state.inputApp ?? undefined;
    if (window_id != null && app_ref === undefined) {
      throw Object.assign(new ExecError("screenshot with window_id requires app_ref or an open_application binding"), { code: "bad_args" });
    }
    const dir = recordingsDir();
    fs.mkdirSync(dir, { recursive: true });
    // JPEG, not PNG. A screen is photographic content — gradients, wallpaper,
    // antialiased text — and lossless compression of it is enormous: the same
    // 5760x3240 frame is 21.8MB as PNG and 2.1MB as JPEG, at full resolution
    // and with terminal text still crisp. PNG stays available by asking for a
    // `.png` path, which is what a pixel-exact comparison wants.
    const file = recordingsOutputPath(outPath) ?? path.join(dir, `shot-${new Date().toISOString().replace(/[:.]/g, "-")}-${crypto.randomBytes(3).toString("hex")}.jpg`);
    const args = ["-x", "-t", /\.png$/i.test(file) ? "png" : "jpg"];
    const disp = display ?? state.activeDisplay;
    // An explicit app reference resolves first and alone: nothing may run
    // before it and redirect the capture to another target.
    const prefWid = window_id == null ? preferredWindowIdFor(app_ref) : undefined;
    const window = app_ref !== undefined ? await native("window_info", { app_ref, window_id, ...(prefWid ? { preferred_window_id: prefWid } : {}), allow_off_space: true, settle: true }) : null;
    if (window && region) throw new ExecError("choose app_ref or region, not both");
    // On the display path, resolve displays before capturing so an unknown
    // index is a clean error instead of a raster silently labelled with another
    // display's geometry — list_displays reports `index` and `id` separately,
    // and a caller passing the id would otherwise get points and scale that
    // mis-target every later coordinate. A window capture ignores `display`.
    let displays = null;
    if (!window) {
      displays = await displayInfo();
      if (disp != null && disp !== "all" && !displays.some((x) => x.index === disp)) {
        throw new ExecError(`no display ${disp}; have [${displays.map((x) => x.index).join(", ")}] — screenshot takes the display index from list_displays, not its id`);
      }
    }
    // A region pins the crop itself in global screen points — x and y may be
    // negative where a display sits left of or above the main one — so it is
    // never combined with -D: together they would reinterpret the same
    // capture against one display instead of the arranged desktop.
    if (region) {
      if (region.length !== 4 || !region.every((n) => Number.isFinite(n)) || region[2] < 1 || region[3] < 1) {
        throw new ExecError("region must be [x, y, w, h] in global screen points (x and y may be negative) and a positive size");
      }
      args.push("-R", region.join(","));
    }
    else if (disp && disp !== "all" && !window) args.push("-D", String(disp));
    args.push(file);
    const dim = max_dimension !== undefined ? max_dimension : (/\.png$/i.test(file) ? undefined : defaultMaxDimension());
    let capture = null;
    if (window) capture = await captureWindowFile(window.window_id, file, dim);
    else {
      const r = await runL("screencapture", args, { timeoutMs: 20_000 });
      if (r.code !== 0) throw new ExecError(`screencapture exited ${r.code}: ${r.stderr.trim().slice(0, 300)}`, r);
    }
    await fitRasterToBudget(file);
    const capFits = capture?.pixels && Number.isFinite(capture.pixels.w) && Number.isFinite(capture.pixels.h)
      && dim !== undefined && Math.max(capture.pixels.w, capture.pixels.h) <= dim;
    if (!capFits) await fitRasterToDimension(file, dim);
    const stat = fs.statSync(file);
    if (!window?.points) displays ??= await displayInfo();
    const holds = (x) => x.points && region[0] + region[2] / 2 >= x.points.x && region[0] + region[2] / 2 < x.points.x + x.points.w
      && region[1] + region[3] / 2 >= x.points.y && region[1] + region[3] / 2 < x.points.y + x.points.h;
    const d = displays ? ((region && displays.find(holds)) ?? displays.find((x) => x.index === (disp === "all" ? 1 : disp)) ?? displays[0]) : null;
    const raster = {
      file,
      ...(window ? {
        app_ref,
        window_index: Number.isInteger(window.window_index) ? window.window_index : (window_id ?? 0),
        ...(Number.isInteger(window.window_count) ? { window_count: window.window_count } : {}),
        observed_window: { id: window.window_id, pid: window.pid ?? state.inputApp?.pid, frame: window.points },
      } : {}),
      ...(capture ? { capture_route: capture.route } : {}),
      ...(window?.minimized ? { minimized: true, note: "This window is minimized; it was captured without restoring it. Coordinates on it are refused (window_minimized); element refs and keys still work." } : {}),
      ...(window?.off_space ? { off_space: true, note: "This window is on another Space; it was captured without switching Spaces. Coordinates on it are refused (window_off_space)." } : {}),
      bytes: stat.size,
      display: region ? d?.index ?? disp ?? 1 : disp ?? 1,
      // Region and window rasters describe that rect, not the whole display.
      // The PNG header is the pixel ground truth; scale is derived from
      // pixels/points below so Retina and mixed-DPI stay exact.
      points: window?.points ?? (region ? { x: region[0], y: region[1], w: region[2], h: region[3] } : d?.points ?? null),
      pixels: imagePixels(file),
      scale: d?.scale ?? 1,
      capturedAt: new Date().toISOString(),
    };
    if (window && Number.isInteger(window.window_count) && window.window_count > 1 && window.is_standard_window === false && Number.isInteger(window.largest_standard_window_index)) {
      raster.note = [raster.note, `Captured a non-standard/auxiliary window (${window.window_count} windows total); pass window_id: ${window.largest_standard_window_index} or call list_windows for the main standard window.`].filter(Boolean).join(" ");
    }
    if (raster.points?.w) raster.scale = raster.pixels.w / raster.points.w;
    // A capture whose geometry is unknown must not re-anchor coordinate
    // targets at a guessed origin: the previous raster stays the frame zoom
    // crops, and the receipt says so instead of staying silent.
    if (raster.points) {
      state.lastRaster = raster;
      state.rasters = new Map([[raster.file, raster]]);
    } else raster.note = [raster.note, "display geometry unknown; coordinates not re-anchored"].filter(Boolean).join(" ");
    return { ...raster, path: file };
  }

  // Crops a backend-owned raster (the requested server-bound source if known,
  // otherwise the latest raster); an untrusted caller-named path is ignored.
  async function zoom({ region, path: outPath, source } = {}) {
    // Validate the caller's output path before anything else runs.
    const explicitOut = recordingsOutputPath(outPath);
    const parent = (typeof source === "string" && state.rasters?.has(source)) ? state.rasters.get(source) : state.lastRaster;
    if (!parent) throw new ExecError("no screenshot taken yet on this computer — call screenshot first");
    const [x, y, w, h] = region;
    if (![x, y, w, h].every((n) => Number.isInteger(n) && n >= 0) || !w || !h || x + w > parent.pixels.w || y + h > parent.pixels.h) throw new ExecError("region must be [x, y, w, h] in last-raster pixels");
    const src = parent.file;
    const dir = recordingsDir();
    fs.mkdirSync(dir, { recursive: true });
    const out = explicitOut ?? path.join(dir, `zoom-${crypto.randomBytes(4).toString("hex")}.png`);
    const rx = Math.round(x), ry = Math.round(y), rw = Math.round(w), rh = Math.round(h);
    let cropped = false;
    try {
      const res = await native("crop_image", { source: src, path: out, region: [rx, ry, rw, rh] });
      cropped = res?.ok === true && fs.existsSync(out);
    } catch (error) {
      if (error?.code === "cancelled") throw error;
    }
    if (!cropped) {
      await runOk("sips", ["-s", "format", "png", "--cropOffset", String(ry), String(rx), "-c", String(rh), String(rw), src, "--out", out], { timeoutMs: 15_000 });
    }
    const child = { ...parent, file: out, bytes: fs.statSync(out).size, source: src, region,
      points: { x: (parent.points?.x ?? 0) + x / parent.scale, y: (parent.points?.y ?? 0) + y / parent.scale, w: w / parent.scale, h: h / parent.scale },
      pixels: { w, h }, scale: parent.scale, capturedAt: new Date().toISOString() };
    state.rasters ??= new Map([[parent.file, parent]]);
    state.rasters.set(out, child);
    if (state.rasters.size > 16) {
      for (const k of state.rasters.keys()) {
        if (k !== parent.file && k !== out) {
          state.rasters.delete(k);
          if (state.rasters.size <= 16) break;
        }
      }
    }
    state.lastRaster = child;
    return { ...child };
  }

  // ---------- recording ----------
  const rec = new Map(); // Includes starting children so session close owns them too.

  function requestRecordingStop(r) {
    if (r.child.exitCode == null && r.child.signalCode == null) {
      r.child.stdin.end();
      r.child.kill("SIGINT");
    }
  }

  async function waitForRecordingStop(r, timeoutMs) {
    let timer;
    try {
      return await Promise.race([r.completion, new Promise(resolve => {
        timer = setTimeout(async () => {
          r.child.kill("SIGKILL");
          let reapTimer;
          const terminated = await Promise.race([r.completion.then(() => true), new Promise(done => { reapTimer = setTimeout(() => done(false), 500); })]);
          clearTimeout(reapTimer);
          resolve({ code: -1, terminated, error: terminated ? "screen recorder finalization timed out; partial file retained" : "screen recorder could not be terminated; recording ownership retained for retry" });
        }, timeoutMs);
      })]);
    } finally { clearTimeout(timer); }
  }

  async function recordingStart({ display, durationSec, region, app_ref, window_id, fps, scale } = {}) {
    await checkAgentSharingRevoked();
    const dir = recordingsDir();
    fs.mkdirSync(dir, { recursive: true });
    const id = crypto.randomBytes(4).toString("hex");
    const file = path.join(dir, `rec-${id}.mov`);
    const displays = await displayInfo();
    // app_ref scopes the recording to the app's window rect: resolved once at
    // start through the same window_info the AX path uses, so a background
    // window records behind the user's work. The rect is fixed at start —
    // it does not track later moves or resizes.
    if (app_ref === undefined && display === undefined && region === undefined) app_ref = state.inputApp ?? undefined;
    let window = null;
    let resolvedRef = null;
    if (app_ref !== undefined || window_id != null) {
      resolvedRef = app_ref === undefined ? state.inputApp ?? undefined : app_ref;
      const prefWid = window_id == null ? preferredWindowIdFor(resolvedRef) : undefined;
      window = await native("window_info", { app_ref: resolvedRef, window_id, ...(prefWid ? { preferred_window_id: prefWid } : {}) });
      if (!window?.points || !(window.points.w > 0) || !(window.points.h > 0)) throw new ExecError("the selected application has no capturable window — call list_windows");
      if (region) throw new ExecError("choose app_ref or region, not both");
      region = [window.points.x, window.points.y, window.points.w, window.points.h];
    }
    let disp = display ?? state.activeDisplay;
    if (region && display == null) {
      const cx = region[0] + region[2] / 2, cy = region[1] + region[3] / 2;
      const host = displays.find(d => d.points && cx >= d.points.x && cx < d.points.x + d.points.w && cy >= d.points.y && cy < d.points.y + d.points.h);
      if (host) disp = host.index;
    }
    const selected = displays.find(d => d.index === disp);
    if (!selected) throw new ExecError("choose one available display for recording");
    if (durationSec != null && (!Number.isFinite(durationSec) || durationSec <= 0)) throw new ExecError("durationSec must be positive");
    const effectiveFps = fps == null ? 30 : Math.round(Number(fps));
    if (!Number.isFinite(effectiveFps) || effectiveFps < 1 || effectiveFps > 60) throw new ExecError("fps must be a number between 1 and 60");
    if (scale != null && (!Number.isFinite(Number(scale)) || Number(scale) < 1 || Number(scale) > 2)) throw new ExecError("scale must be a number between 1 and 2");
    const effectiveScale = scale != null
      ? Number(scale)
      : effectiveDemoMode()
        ? Math.max(1, Math.min(2, Number(selected?.scale) || 2))
        : 1;
    const targetPid = window ? (window.pid ?? resolvedRef?.pid ?? null) : null;
    const capabilities = await native("input_capabilities");
    if (capabilities?.record_owner_pipe !== 1) throw new ExecError("native screen recorder cannot own its client lifetime; update Computer Use before recording");
    const helper = await nativeHelper();
    throwIfAborted();
    const recordArgs = {
      file,
      displayID: selected.id,
      region,
      durationSec,
      fps: effectiveFps,
      scale: effectiveScale,
      ...(Number.isInteger(targetPid) && targetPid > 0 ? { targetPid, includeAgentCursor: effectiveDemoMode() && effectiveAgentCursor() } : {}),
      owner_pipe: true,
    };
    const child = spawn(helper, [JSON.stringify({ tool: "record", args: recordArgs })], { stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    const startedAt = new Date().toISOString();
    let stderr = "", output = "", ready = false, readyInfo = {};
    const completion = new Promise(resolve => {
      child.once("error", error => resolve({ code: -1, error: error.message }));
      child.once("close", code => resolve({ code, error: stderr.trim() }));
    });
    completion.finally(() => noteRecordingActive(id, false));
    child.stderr.setEncoding("utf8");
    child.stdout.setEncoding("utf8");
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    const recording = { child, completion, pid: child.pid, file, startedAt, mode: "ScreenCaptureKit", display: disp, interrupted: null };
    rec.set(id, recording);
    const signal = currentSignal();
    let timer, abort;
    try {
      await new Promise((resolve, reject) => {
        abort = () => { requestRecordingStop(recording); reject(Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" })); };
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) { abort(); return; }
        timer = setTimeout(() => reject(new ExecError("screen recorder startup timed out")), 20_000);
        child.stdout.on("data", chunk => {
          output += chunk;
          let i;
          while ((i = output.indexOf("\n")) >= 0) {
            const line = output.slice(0, i); output = output.slice(i + 1);
            try {
              const parsed = JSON.parse(line);
              if (parsed.ready) { ready = true; readyInfo = parsed; resolve(); }
              if (parsed.interrupted) recording.interrupted = String(parsed.interrupted);
            } catch {}
          }
        });
        completion.then(result => { if (!ready) reject(new ExecError(result.error || "screen recorder exited before capture started")); });
      });
      throwIfAborted();
      noteRecordingActive(id, true);
      const outFps = Number.isFinite(readyInfo.fps) ? readyInfo.fps : effectiveFps;
      const outScale = Number.isFinite(readyInfo.scale) ? readyInfo.scale : effectiveScale;
      const unobstructed = typeof readyInfo.unobstructed === "boolean" ? readyInfo.unobstructed : (Number.isInteger(targetPid) && targetPid > 0);
      return { id, pid: child.pid, file, display: disp, durationSec: durationSec ?? null, region: region ?? null, fps: outFps, scale: outScale,
        ...(Number.isFinite(readyInfo.width) && Number.isFinite(readyInfo.height) ? { pixels: { w: readyInfo.width, h: readyInfo.height } } : {}),
        ...(unobstructed ? { unobstructed: true } : {}),
        mode: "ScreenCaptureKit", startedAt,
        ...(window ? { window: { id: window.window_id ?? null, name: window.name ?? null }, note: "Recording the window's rect as it was at start; it does not track moves or resizes." } : {}) };
    } catch (error) {
      noteRecordingActive(id, false);
      requestRecordingStop(recording);
      const result = await waitForRecordingStop(recording, 2_000);
      if (result.terminated !== false) rec.delete(id);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  async function recordingStop({ id }) {
    const r = rec.get(id);
    if (!r) throw new ExecError(`unknown or already-finished recording "${id}"`);
    requestRecordingStop(r);
    try {
      const result = await waitForRecordingStop(r, 20_000);
      if (result.code !== 0) throw new ExecError(result.error || "screen recorder failed; partial file retained");
      const size = fs.existsSync(r.file) ? fs.statSync(r.file).size : 0;
      if (!size) throw new ExecError("screen recorder produced no video");
      rec.delete(id);
      return { id, file: r.file, mp4: null, bytes: size, mode: r.mode, startedAt: r.startedAt, stoppedAt: new Date().toISOString(),
        ...(r.interrupted ? { interrupted: r.interrupted, note: "The capture ended before it was stopped. The file holds everything recorded up to that point." } : {}) };
    } finally {
      noteRecordingActive(id, false);
    }
  }

  async function closeSession() {
    state.priorFrontApp = null;
    state.lastWindowBounds = null;
    state.nonChromiumPids.clear();
    clearCdpPool(runL);
    await retirePreview(true).catch(() => {});
    await detachContainer().catch(() => {});
    await browser.close().catch(() => {});
    const owned = [...rec.entries()];
    for (const [id, recording] of owned) {
      noteRecordingActive(id, false);
      requestRecordingStop(recording);
    }
    const results = await Promise.all(owned.map(async ([id, recording]) => {
      const result = await waitForRecordingStop(recording, 2_000);
      if (result.terminated !== false) rec.delete(id);
      return result;
    }));
    const failed = results.find(result => result.code !== 0);
    if (state.agentCursorAt) {
      state.agentCursorAt = null;
      try { await native("agent_cursor", { hide: true }); } catch {}
    }
    if (failed) throw new ExecError(failed.error || "screen recorder failed; partial file retained");
  }

  async function recordingStatus({ id }) {
    const r = rec.get(id);
    if (!r) return { id, running: false };
    const alive = r.child.exitCode == null && r.child.signalCode == null;
    return { id, running: alive, pid: r.pid, file: r.file, bytes: fs.existsSync(r.file) ? fs.statSync(r.file).size : 0, startedAt: r.startedAt };
  }

  async function recordingList() {
    const dir = recordingsDir();
    const out = [];
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      const full = path.join(dir, f);
      const st = fs.statSync(full);
      if (st.isFile() && /\.(mov|mp4|png|jpe?g)$/i.test(f)) out.push({ file: full, bytes: st.size, modifiedAt: st.mtime.toISOString() });
    }
    out.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return { dir, recordings: out.slice(0, 50), running: [...rec.keys()] };
  }

  // ---------- apps / windows ----------
  async function listApps(args = {}) {
    if (args?.installed === true) {
      const r = await native("installed_apps", {});
      const apps = Array.isArray(r?.apps) ? r.apps : [];
      return {
        apps,
        total: apps.length,
        installed: true,
        note: "Installed catalog from /Applications, /System/Applications and ~/Applications; running flags reflect this moment. This scan takes a moment.",
      };
    }
    const r = await native("list_apps");
    const apps = Array.isArray(r?.apps) ? r.apps : [];
    const shown = selectApps(apps, args?.all === true);
    return {
      apps: shown,
      total: apps.length,
      filtered: args?.all === true ? "all" : "regular",
      ...(shown.length !== apps.length ? { note: "Regular (user-facing) apps only — pass all:true to include menu-bar helpers and background processes." } : {}),
    };
  }

  async function listWindows({ app_ref } = {}) { return native("list_windows", { app_ref: app_ref === undefined ? state.inputApp ?? undefined : app_ref }); }

  async function openApplication({ name, bundle_id: bid, pid, url: urlArg, activate = false } = {}) {
    await checkAgentSharingRevoked();
    syncContainerGeneration();
    const rawName = typeof name === "string" ? name.trim() : "";
    const normalizedName = rawName ? consent.normalizeAppName(rawName) : "";
    if (!normalizedName && !bid && !pid) throw new ExecError("open_application needs name, bundle_id or pid");
    const shouldActivate = Boolean(activate);
    const prevContainer = state.container;
    const prevAgentGen = containerAgentGen;
    state.foregroundInput = false;
    state.inputApp = null;
    state.priorFrontApp = null;
    state.heldDrag = null;
    state.lastWindowBounds = null;
    state.nonChromiumPids.clear();
    const cleanStage = shouldActivate && demoCleanStageEnabled();
    const find = {};
    if (pid) find.pid = pid; else if (bid) find.bundle_id = bid; else find.name = normalizedName;
    let p;
    let launched = false;
    let link = null, armed = null, firstWindow;
    try {
      let running;
      const probeOnly = Boolean(urlArg || (shouldActivate && (prevContainer?.parked === true || (sharedAgent?.alive && sharedAgent?.container))));
      try { running = await native("app_info", { app_ref: find, activate: probeOnly ? false : shouldActivate }, !probeOnly && cleanStage ? { demo_clean_stage: true } : {}); }
      catch (error) {
        if (!error.message.includes("application not found")) throw error;
      }
      if (!urlArg) p = running;
      if (p?.found && shouldActivate && probeOnly) {
        if (prevContainer && prevContainer.pid === p.pid) {
          await detachContainer().catch(() => {});
        } else if (sharedAgent?.alive && sharedAgent?.container) {
          await sharedAgent.request("container_unpark", { pid: p.pid, owner_id: ownerId, force: true }, 6_000).catch(() => {});
        }
        p = await native("app_info", { app_ref: { pid: p.pid }, activate: true }, cleanStage ? { demo_clean_stage: true } : {});
      }
      if (!p?.found) {
        const openBid = bid ?? (rawName ? null : running?.bundle_id);
        const openName = rawName || running?.name;
        if (!openBid && !openName) throw Object.assign(new ExecError(`no running application with pid ${pid}; call list_apps for the current processes`), { code: "app_not_found" });
        const args = [];
        if (urlArg) args.push(urlArg);
        if (openBid) args.unshift("-b", openBid); else args.unshift("-a", openName);
        if (!shouldActivate) args.unshift("-g");
        link = await agent();
        if (shouldActivate) await link?.request("intent");
        else armed = await link?.request("arm", { target_pid: 0, awake_s: awakeSeconds });
        let r = await runL("open", args, { timeoutMs: 25_000 });
        for (let retry = 0; retry < 10 && r.code !== 0 && /error -600\b/.test(r.stderr ?? ""); retry += 1) {
          await wait(200);
          r = await runL("open", args, { timeoutMs: 25_000 });
        }
        if (r.code !== 0 && armed?.ok) link.request("settle", { action: armed.action, report_ms: 0 }).catch(() => {});
        if (r.code !== 0) {
          const stderr = (r.stderr ?? "").trim();
          const code = /Unable to find application|failed while trying to determine the application/i.test(stderr)
            ? "app_not_found" : undefined;
          throw Object.assign(new ExecError(`open failed: ${stderr.slice(0, 200)}`), { code });
        }
        launched = !running?.found;
        if (link) {
          const deadline = Date.now() + 10_000;
          for (;;) {
            try { p = await native("app_info", { app_ref: find, activate: false }); }
            catch (error) { if (!error.message.includes("application not found")) throw error; }
            if (p?.found || Date.now() >= deadline) break;
            await wait(150);
          }
          if (armed?.ok) {
            const reportMs = p?.found ? resolveReportMs(settleMs) : 0;
            const settled = await link.request("settle", { action: armed.action, report_ms: reportMs, ...(p?.found ? { target_pid: p.pid } : {}) }, reportMs + 2000);
            callChanges.getStore()?.push(windowChanges(armed, settled));
          }
          if (!p?.found) throw Object.assign(new ExecError(`${find.name ?? find.bundle_id} did not start within 10 s of launching`), { code: "app_not_found" });
          const shown = await link.request("wait_window", { pid: p.pid, timeout_ms: Math.max(500, deadline - Date.now()) }, 12_000);
          firstWindow = shown?.window ? { window_id: shown.window.window_id, title: shown.window.title || null } : null;
          if (shouldActivate && sharedAgent?.alive && sharedAgent?.container) {
            await sharedAgent.request("container_unpark", { pid: p.pid, owner_id: ownerId, force: true }, 6_000).catch(() => {});
          }
          p = await native("app_info", { app_ref: { pid: p.pid }, activate: shouldActivate }, cleanStage ? { demo_clean_stage: true } : {});
        } else {
          await new Promise((res) => setTimeout(res, 600));
          p = await native("app_info", { app_ref: find, activate: shouldActivate }, cleanStage ? { demo_clean_stage: true } : {});
        }
      }
      if (shouldActivate && p?.frontmost === false) throw Object.assign(new ExecError("The selected application did not become frontmost; no input mode was enabled. Continue with background control or wait for the user."), { code: "activation_not_confirmed" });
      if (p?.bundle_id === "net.codewhale.computer-use") throw Object.assign(new ExecError("The Computer Use setup and safety controls belong to the user and cannot be operated by this plugin."), { code: "protected_application" });
      assertNotPrompt(p);
      const mode = containerMode();
      const sameParked = !shouldActivate
        && prevContainer?.parked === true
        && prevContainer.pid === p.pid
        && prevContainer.window_id > 0
        && mode === "virtual"
        && sharedAgent?.alive
        && prevAgentGen === sharedAgentGen;
      state.inputApp = { pid: p.pid, ...(p.bundle_id ? { bundle_id: p.bundle_id } : {}), ...(p.name ? { name: p.name } : {}) };
      state.foregroundInput = !!shouldActivate;
      let container = null;
      if (shouldActivate) {
        if (state.container) await detachContainer().catch(() => {});
      } else if (sameParked) {
        container = await attachContainer(p.pid, {
          windowId: prevContainer.window_id,
          allowVirtual: true,
          retryNoWindow: true,
        }).catch((err) => {
          if (err?.code === "sharing_stopped") throw err;
          return state.container;
        });
      } else {
        const keepDisplay = mode === "virtual" && prevContainer?.parked === true && prevContainer.pid !== p.pid;
        if (state.container) await detachContainer({ keepDisplay }).catch(() => {});
        container = await attachContainer(p.pid, {
          windowId: firstWindow?.window_id ?? 0,
          allowVirtual: true,
          retryNoWindow: Boolean(running?.found && !launched),
        }).catch((err) => {
          if (err?.code === "sharing_stopped") throw err;
          return null;
        });
      }
      if (currentSignal()?.aborted) {
        await withSignal(null, () => rollbackBinding());
        throw Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" });
      }
      if (state.previewEnabled) {
        previewActiveAt = Date.now();
        updatePreview(true).catch(() => {});
      }
      noteDemoActionDone();
      return { launched, ...(firstWindow !== undefined ? { first_window: firstWindow } : {}), activate: shouldActivate, keyboard_delivery: shouldActivate ? "foreground-guarded" : "process", input_scope: shouldActivate ? "shared-desktop" : "application", shared_pointer: false, pointer_route: "pid-routed", ...(demoActive() ? { demo_mode: true } : {}), ...(Number.isInteger(p?.hidden_apps) && p.hidden_apps > 0 ? { hidden_apps: p.hidden_apps } : {}), isolated_desktop: container?.parked === true, ...(container ? { container } : {}), url: urlArg ?? null, resolved: p?.found ? { name: p.name, pid: p.pid, bundle_id: p.bundle_id, frontmost: p.frontmost } : null,
        ...(Number.isFinite(p?.yield_ms) && p.yield_ms > 0 ? { yield_ms: p.yield_ms } : {}) };
    } catch (error) {
      if (state.container) await withSignal(null, () => detachContainer()).catch(() => {});
      throw error;
    }
  }

  async function invokeMenu(menuPath) {
    if (!state.inputApp) throw new ExecError("open_application first — invoke_menu acts on the bound application");
    if (!Array.isArray(menuPath) || menuPath.length < 1 || menuPath.some(s => typeof s !== "string" || !s.trim())) throw new ExecError('invoke_menu needs a non-empty path of menu titles, e.g. ["File","New"]');
    if ((await native("input_capabilities"))?.menu_path !== 1) throw Object.assign(new ExecError("Update the helper and plugin together for nested menu commands."), { code: "app_upgrade_required" });
    return native("invoke_menu", { app_ref: state.inputApp, path: menuPath.map(s => s.trim()) });
  }

  // ---------- clipboard / cursor / waits ----------
  async function readClipboard() {
    await checkAgentSharingRevoked();
    const r = await runL("pbpaste", [], { timeoutMs: 5_000, maxBuffer: 4 * 1024 * 1024, env: CLIPBOARD_ENV });
    if (r.code !== 0) throw new ExecError(r.timedOut ? "the clipboard did not answer within 5 s" : `the clipboard could not be read: ${(r.stderr || "pbpaste failed").trim()}`);
    return { text: r.stdout, encoding: "utf8" };
  }
  async function writeClipboard({ text }) {
    await checkAgentSharingRevoked();
    const child = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"], env: { ...process.env, ...CLIPBOARD_ENV } });
    child.stdin.on("error", () => {});
    child.stdin.end(String(text ?? ""));
    let timer;
    const code = await new Promise((res, rej) => {
      timer = setTimeout(() => { child.kill("SIGKILL"); rej(new ExecError("the clipboard did not answer within 5 s, so the text may not have been written")); }, 5_000);
      child.on("close", res); child.on("error", rej);
    }).finally(() => clearTimeout(timer));
    if (code !== 0) throw new ExecError("the clipboard could not be written");
    return { written: String(text ?? "").length };
  }
  async function cursorPosition() { return native("cursor_position"); }

  // ---------- app scripting ----------
  // The programmatic interface into apps that ship a scripting dictionary:
  // osascript runs AppleScript (default) or JXA. It never moves the pointer,
  // needs no Accessibility grant, and returns values instead of "sent"
  // receipts — which is why it ranks above clicking wherever a dictionary
  // exists. The script travels as one argv entry; no shell ever parses it.
  async function appScript({ script, language = "applescript", timeout } = {}) {
    await checkAgentSharingRevoked();
    if (typeof script !== "string" || !script.trim()) {
      throw Object.assign(new ExecError("app_script needs a non-empty script string"), { code: "bad_args" });
    }
    const lang = language === "javascript" ? ["-l", "JavaScript"] : language === "applescript" ? [] : null;
    if (!lang) throw Object.assign(new ExecError('app_script language must be "applescript" or "javascript"'), { code: "bad_args" });
    const timeoutMs = Math.min(Math.max(Number(timeout) > 0 ? Number(timeout) : 30, 1), 120) * 1000;
    const r = await runL("osascript", [...lang, "-e", script], { timeoutMs, maxBuffer: 8 * 1024 * 1024 });
    if (r.aborted) throw Object.assign(new ExecError("computer request cancelled", r), { code: "cancelled" });
    if (r.timedOut) throw Object.assign(new ExecError(`app_script timed out after ${Math.round(timeoutMs / 1000)}s — the script or a consent dialog was still open`, r), { code: "script_timeout" });
    if (r.code !== 0) {
      const stderr = (r.stderr || r.stdout || "").trim();
      if (/-1743|not authorized to send apple events|not permitted/i.test(stderr)) {
        throw Object.assign(new ExecError(`${stderr} — Automation consent was refused or is missing; allow the responsible app to control the target in System Settings → Privacy & Security → Automation`, r), { code: "automation_denied" });
      }
      if (/\(-?128\)|user canceled/i.test(stderr)) {
        throw Object.assign(new ExecError(stderr || "the script was cancelled by the user", r), { code: "script_cancelled" });
      }
      throw Object.assign(new ExecError(stderr || `osascript exited ${r.code}`, r), { code: "script_error" });
    }
    return { language, result: r.stdout.trim(), stderr: r.stderr.trim() || null };
  }

  // ---------- probe ----------
  async function probe() {
    let grants;
    try {
      grants = await native("permissions");
    } catch (error) {
      if (error?.code === "cancelled") throw error;
    }
    const status = (value, granted) => value === true ? granted : value === false ? "denied" : "unknown";
    const perms = { accessibility: status(grants?.trusted, "granted"), screen_capture: status(grants?.screen_recording, "ok") };
    const ax = perms.accessibility === "granted";
    const capture = perms.screen_capture === "ok";
    const caps = { screenshot: capture, recording: capture, accessibility_tree: ax, raw_input: ax, clipboard: true, displays: true, app_script: true };
    const bundles = perms.screen_capture === "denied" ? process.execPath.split(path.sep).filter((part) => part.endsWith(".app")) : [];
    const screenRecordingApp = bundles[0]?.slice(0, -4);
    const setup = screenRecordingApp ? { screen_recording_app: screenRecordingApp, setup_hint: `Ask the person to turn on ${screenRecordingApp} in System Settings > Privacy & Security > Screen & System Audio Recording${bundles.length > 1 ? `. macOS grants screen capture to ${screenRecordingApp} because Computer Use runs inside it` : ""}, then quit and reopen it.` } : {};
    const missing = [];
    if (perms.accessibility === "denied") missing.push("Accessibility");
    if (perms.screen_capture === "denied") missing.push("Screen & System Audio Recording");
    const notes = [];
    if (ax && capture) notes.push("Ready. Apps are read and controlled in the background. The person keeps their pointer and front app unless you pass activate:true.");
    if (missing.length) notes.push(`Grant ${missing.join(" and ")} access in System Settings > Privacy & Security.`);
    if (Object.values(perms).includes("unknown")) notes.push("The helper could not check all permissions. Retry request_access to check the unknown status.");
    return { platform: "darwin", capabilities: caps, permissions: perms, ...setup, note: notes.join(" ") };
  }

  const api = {
    platform: "darwin",
    probe,
    list_displays: displayInfo,
    async switch_display({ index }) {
      const ds = await displayInfo();
      if (!ds.some((d) => d.index === index)) throw new ExecError(`no display ${index}; have [${ds.map((d) => d.index).join(", ")}]`);
      state.activeDisplay = index;
      return { activeDisplay: index };
    },
    list_apps: listApps,
    set_window_frame: async ({ app_ref, window_id, frame } = {}) => {
      syncContainerGeneration();
      if (!frame || !Number.isFinite(frame.x) || !Number.isFinite(frame.y) || !Number.isFinite(frame.w) || !Number.isFinite(frame.h) || frame.w <= 0 || frame.h <= 0) {
        throw Object.assign(new ExecError("set_window_frame needs frame {x,y,w,h} with positive w/h"), { code: "bad_args" });
      }
      if (!Number.isSafeInteger(window_id) || window_id < 0) {
        throw Object.assign(new ExecError("set_window_frame needs window_id (a non-negative window index from list_windows)"), { code: "bad_args" });
      }
      const targetAppRef = app_ref === undefined ? state.inputApp ?? undefined : app_ref;
      let effectiveFrame = frame;
      let clampedToContainer = false;
      const vb = state.container?.parked === true ? state.container.virtual_bounds : null;
      const exactParkedWindow = Boolean(vb && matchesContainerPid(targetAppRef) && state.container.window_id > 0 && window_id === state.container.window_id);
      if (exactParkedWindow && Number.isFinite(vb.x) && Number.isFinite(vb.y) && vb.w > 0 && vb.h > 0) {
        const w = Math.min(frame.w, vb.w);
        const h = Math.min(frame.h, vb.h);
        const insideVirtual = frame.x >= vb.x && frame.x < vb.x + vb.w && frame.y >= vb.y && frame.y < vb.y + vb.h;
        const rawX = insideVirtual ? frame.x : vb.x + Math.max(0, frame.x);
        const rawY = insideVirtual ? frame.y : vb.y + Math.max(0, frame.y);
        const x = Math.min(Math.max(rawX, vb.x), vb.x + vb.w - w);
        const y = Math.min(Math.max(rawY, vb.y), vb.y + vb.h - h);
        effectiveFrame = { x, y, w, h };
        clampedToContainer = x !== frame.x || y !== frame.y || w !== frame.w || h !== frame.h;
      }
      const r = await native("set_window_frame", { app_ref: targetAppRef, window_id, frame: effectiveFrame });
      const wasParkedClamped = clampedToContainer || r?.parked_clamped === true;
      if (state.container && (exactParkedWindow || (r?.cg_window_id > 0 && r.cg_window_id === state.container.window_id) || r?.parked_clamped === true)) {
        state.container.parked_frame = r?.after ?? effectiveFrame;
      }
      return { ...r, ...(wasParkedClamped ? { parked_clamped: true } : {}), verified: r?.verified === true, note: r?.note ?? "the after frame is the app's own readback; cross-check with list_windows before relying on it" };
    },
    list_windows: listWindows,
    input_owner: async (query = {}) => {
      if (state.inputApp) return undefined;
      if ((await native("input_capabilities"))?.input_owner !== 1) return undefined;
      return native("input_owner", query);
    },
    focused_control: async () => {
      if (!state.focusedControl) {
        state.focusedControl = (await native("input_capabilities"))?.focused_control === 1;
        if (!state.focusedControl) return null;
      }
      const r = await native("focused_control", {}, state.inputApp ? {} : { allow_frontmost: true });
      return r?.control ? { ...r.control, app: state.inputApp ? { ...state.inputApp } : (r.app ?? null) } : null;
    },
    open_application: openApplication,
    get_app_state: async ({ app_ref, detail, window_id, query, role, interactive, root_window_index, root_path, max_elements, max_depth, timeout_ms, include_hidden, include_ocr = false, ocr_region } = {}) => {
      const t0 = Date.now();
      const t = await native("get_app_state", {
        app_ref: app_ref === undefined ? state.inputApp ?? undefined : app_ref,
        detail,
        window_id,
        query: query?.trim() || undefined,
        role: role || undefined,
        ...(interactive === true ? { interactive: true } : {}),
        ...(Number.isInteger(root_window_index) && Array.isArray(root_path) ? { root_window_index, root_path } : {}),
        ...(Number.isInteger(max_elements) ? { max_elements } : {}),
        ...(Number.isInteger(max_depth) ? { max_depth } : {}),
        ...(Number.isFinite(timeout_ms) ? { timeout_ms } : {}),
        ...(include_hidden === true ? { include_hidden: true } : {}),
      });
      if (process.env.CODEWHALE_CU_DEBUG_OBSERVE) console.error(`observe ${Date.now() - t0}ms elements=${t.elements?.length} truncated=${t.truncated}`);
      if (!t.found) throw new ExecError("application not found — call list_apps for exact names/pids");
      if (include_ocr) {
        // Resolve once through AX, then capture only that exact application's
        // selected window. A changing foreground cannot redirect this image.
        let raster;
        try {
          if (!Number.isSafeInteger(t.pid) || t.pid <= 0) throw new ExecError("The observed application did not provide an exact process identity for OCR");
          if ((await native("input_capabilities"))?.window_ocr !== 1) throw new ExecError("The native helper needs an update for selected-window text recognition");
          // PNG here, against the JPEG default: this raster is fed to text
          // recognition, not to a viewer, and lossless glyph edges are what
          // Vision reads. A single window is small enough that the size the
          // JPEG default exists to solve does not arise.
          const ocrDir = path.join(recordingsDir(), "captures");
          fs.mkdirSync(ocrDir, { recursive: true });
          raster = await screenshot({
            ...(ocr_region
              ? { region: ocr_region }
              : { app_ref: { pid: t.pid, ...(t.bundle_id ? { bundle_id: t.bundle_id } : {}) }, window_id }),
            path: path.join(ocrDir, `ocr-${crypto.randomBytes(4).toString("hex")}.png`),
          });
          const ocr = await native("recognize_text", { file: raster.file });
          if (ocr?.status === "ok" && ocr.pixels?.w === raster.pixels.w && ocr.pixels?.h === raster.pixels.h && Array.isArray(ocr.blocks)) {
            t.ocr = { ...ocr, raster, blocks: ocr.blocks.map(block => ({ ...block, target: {
              type: "coordinate", x: Math.floor(block.bounds.x + block.bounds.w / 2), y: Math.floor(block.bounds.y + block.bounds.h / 2),
            } })) };
          } else {
            t.ocr = { status: "unavailable", engine: "apple_vision", reason: ocr?.reason ?? "The native OCR helper needs an update or returned mismatched image dimensions", blocks: [], raster };
          }
        } catch (error) {
          throwIfAborted();
          if (error.code === "cancelled") throw error;
          t.ocr = { status: "unavailable", engine: "apple_vision", reason: error.message, blocks: [], ...(raster ? { raster } : {}) };
        }
      }
      return t;
    },
    resolve_element: async ({ app_ref, windowIndex, path: pathArr, native_ref, role, label } = {}) => {
      const r = await native("resolve_element", { app_ref: app_ref === undefined ? state.inputApp ?? undefined : app_ref, windowIndex: windowIndex ?? 0, path: pathArr ?? [], native_ref, role, label });
      return { found: !!r?.found, element: r?.element ?? null, reason: r?.reason ?? null };
    },
    preview: async ({ enabled = true } = {}) => {
      if (!enabled) { await retirePreview(true); return { enabled: false }; }
      if (!state.inputApp) throw new ExecError("open_application first to choose the preview app");
      await retirePreview();
      state.previewEnabled = true;
      previewActiveAt = Date.now();
      return updatePreview(true);
    },
    screenshot,
    zoom,
    left_click: async ({ target, strategy = "auto" } = {}) => {
      if (target?.type !== "element" || strategy === "event" || strategy === "app") return pointerClick("left", target?.x, target?.y, 1, strategy, target);
      if (!["auto", "a11y"].includes(strategy)) throw new ExecError(`strategy must be auto, a11y, app or event (got ${JSON.stringify(strategy)})`);
      let autoBound = null;
      try {
        if (!state.inputApp) autoBound = await autoBindElement(target);
        assertBoundElement(target);
        if ((await native("input_capabilities"))?.element_identity !== 1) throw new ExecError("native helper needs an update for element identity validation");
        const semantic = ["AXTextField", "AXTextArea", "AXComboBox", "AXRow", "AXCell", "AXMenuItem"].includes(target.role);
        if (semantic) await requireBackgroundActions();
        let cursorTarget = target;
        let resolvedPt = null;
        if (demoActive()) {
          resolvedPt = await demoPointForElement(target);
          if (resolvedPt) cursorTarget = { ...target, x: resolvedPt.x, y: resolvedPt.y };
        }
        if (strategy === "auto" && resolvedPt && target.role !== "AXMenuItem") {
          const cdpClick = await tryChromiumDemoClick("left", resolvedPt.x, resolvedPt.y, 1, pointerBinding(target), autoBound);
          if (cdpClick) {
            return { ...cdpClick, element: { role: target.role, label: target.label ?? null } };
          }
        }
        const receipt = await native(semantic ? "click_element" : "perform_action", { target: cursorTarget, action: "AXPress" });
        if (!receipt?.action_sent) throw new ExecError("element press was not acknowledged");
        if (demoActive()) noteDemoActionDone();
        return { ...receipt, action: receipt.action ?? "AXPress", strategy: "a11y", pointer_moved: false,
          ...(demoActive() ? { demo_mode: true } : {}),
          element: { role: target.role, label: target.label ?? null }, verified: receipt.verified ?? false, verification_required: "observation",
          ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
      } catch (error) {
        const rollback = async () => { if (autoBound) await withSignal(null, () => rollbackBinding()).catch(() => {}); };
        const canElementFallback = !isStrict() && strategy === "auto"
          && Number.isFinite(target?.x) && Number.isFinite(target?.y)
          && !error?.inputMayHaveBeenSent
          && !NON_FALLBACK_ELEMENT_CODES.has(error?.code)
          && (RECOVERABLE_BG_CODES.has(error?.code)
            || /action is not advertised|no supported accessibility click|accessibility .+ failed|element press was not acknowledged/i.test(String(error?.message ?? "")));
        if (canElementFallback) {
          try {
            const fallback = await pointerClick("left", target.x, target.y, 1, "event", target);
            return { ...fallback, fallback_from: error.code ?? "a11y_failed", ...autoBoundFields(autoBound) };
          } catch (fallbackError) {
            await rollback();
            throw fallbackError;
          }
        }
        await rollback();
        error.message += ' — no coordinate fallback was sent; take a fresh screenshot or OCR observation and choose an advertised action or a separate computer';
        throw error;
      }
    },
    double_click: ({ target } = {}) => pointerClick("left", target?.x, target?.y, 2, "auto", target),
    triple_click: ({ target } = {}) => pointerClick("left", target?.x, target?.y, 3, "auto", target),
    right_click: async ({ target } = {}) => {
      if (target?.type !== "element") return pointerClick("right", target?.x, target?.y, 1, "auto", target);
      const autoBound = !state.inputApp ? await autoBindElement(target) : null;
      try {
        assertBoundElement(target);
        await requireBackgroundActions();
        let cursorTarget = target;
        if (demoActive()) {
          const pt = await demoPointForElement(target);
          if (pt) cursorTarget = { ...target, x: pt.x, y: pt.y };
        }
        const res = await native("click_element", { target: cursorTarget, context: true });
        if (demoActive()) noteDemoActionDone();
        return { ...res, ...(demoActive() ? { demo_mode: true } : {}), ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
      } catch (error) {
        const rollback = async () => { if (autoBound) await withSignal(null, () => rollbackBinding()).catch(() => {}); };
        if (!isStrict() && Number.isFinite(target?.x) && Number.isFinite(target?.y) && !error?.inputMayHaveBeenSent
          && !NON_FALLBACK_ELEMENT_CODES.has(error?.code) && /no supported accessibility click/i.test(String(error?.message ?? ""))) {
          try {
            return { ...(await pointerClick("right", target.x, target.y, 1, "event", target)), fallback_from: error.code ?? "a11y_failed", ...autoBoundFields(autoBound) };
          } catch (fallbackError) {
            await rollback();
            throw fallbackError;
          }
        }
        await rollback();
        throw error;
      }
    },
    middle_click: ({ target } = {}) => pointerClick("middle", target?.x, target?.y, 1, "auto", target),
    // Hover moves only the Codewhale pointer: a mouse-moved record to the
    // window under it. While a button is held the point joins the drag path,
    // and the whole drag is delivered to the window on left_mouse_up.
    mouse_move: async ({ target } = {}) => {
      assertInScreen(target?.x, target?.y);
      if (state.heldDrag) {
        if (state.heldDrag.path.length >= 64) throw new ExecError("a held drag takes at most 64 intermediate points; release it with left_mouse_up");
        state.heldDrag.path.push({ x: target.x, y: target.y });
        state.pointer = { x: target.x, y: target.y };
        return { action_sent: false, deferred: true, strategy: "pid-routed", at: state.pointer, pointer_moved: false,
                 note: "the button is held on the Codewhale pointer; the drag reaches the window on left_mouse_up" };
      }
      const r = await windowPointer([{ type: MOUSE_MOVED, x: target.x, y: target.y, button: 0, clickState: 0 }], {}, pointerBinding(target), target);
      return { ...r, at: { x: target.x, y: target.y } };
    },
    left_mouse_down: async ({ target } = {}) => {
      assertInScreen(target?.x, target?.y);
      requireFocusControl();
      assertUnboundAllowed();
      if (state.heldDrag) throw new ExecError("this session already holds the left pointer button; release it first");
      const caps = await native("input_capabilities");
      if (caps?.window_record !== 1 && !(canForegroundFallback() && caps?.hid_pointer === 1)) {
        throw Object.assign(new ExecError("Pointer input needs the window-routed pointer, which this helper cannot resolve; update Computer Use. The user's cursor is never used instead."), { code: "bg_dispatch_unavailable" });
      }
      state.heldDrag = { from: { x: target.x, y: target.y }, path: [], app: state.inputApp, binding: pointerBinding(target) };
      state.pointer = { x: target.x, y: target.y };
      return { action_sent: false, deferred: true, strategy: "pid-routed", at: state.pointer, pointer_moved: false,
               note: "the button is held on the Codewhale pointer; the press reaches the window with the rest of the drag on left_mouse_up" };
    },
    left_mouse_up: async ({ target } = {}) => {
      const held = state.heldDrag;
      if (!held) throw new ExecError("no agent pointer button is held by this session");
      state.heldDrag = null;
      const loc = target ?? state.pointer ?? held.from;
      assertInScreen(loc.x, loc.y);
      if (isStrict() && held.app?.pid !== state.inputApp?.pid) throw new ExecError("the bound application changed while the button was held; nothing was sent");
      const { from } = held;
      const steps = [
        { type: MOUSE_MOVED, x: from.x, y: from.y, button: 0, clickState: 0 },
        { type: MOUSE.left.down, x: from.x, y: from.y, button: 0, clickState: 1, delayMs: 60 },
      ];
      let last = from;
      const points = [...held.path, loc];
      const perPoint = Math.min(12, Math.floor(390 / points.length));
      for (const p of points) {
        const n = Math.max(1, Math.min(perPoint, Math.ceil(Math.hypot(p.x - last.x, p.y - last.y) / 20)));
        for (let i = 1; i <= n; i++) steps.push({ type: MOUSE.left.dragged, x: last.x + ((p.x - last.x) * i) / n, y: last.y + ((p.y - last.y) * i) / n, button: 0, clickState: 1, delayMs: 30 });
        last = p;
      }
      steps.push({ type: MOUSE.left.up, x: loc.x, y: loc.y, button: 0, clickState: 1, delayMs: 80 });
      const r = await windowPointer(steps, {}, held.binding);
      state.pointer = { x: loc.x, y: loc.y };
      return { ...r, from, to: state.pointer, at: state.pointer };
    },
    left_click_drag: async ({ from_target: from, to } = {}) => {
      assertInScreen(from?.x, from?.y); assertInScreen(to?.x, to?.y);
      const steps = [
        { type: MOUSE_MOVED, x: from.x, y: from.y, button: 0, clickState: 0 },
        { type: MOUSE.left.down, x: from.x, y: from.y, button: 0, clickState: 1, delayMs: 60 },
      ];
      const n = 12;
      for (let i = 1; i <= n; i++) {
        steps.push({ type: MOUSE.left.dragged, x: from.x + ((to.x - from.x) * i) / n, y: from.y + ((to.y - from.y) * i) / n, button: 0, clickState: 1, delayMs: 45 });
      }
      steps.push({ type: MOUSE.left.up, x: to.x, y: to.y, button: 0, clickState: 1, delayMs: 80 });
      return { ...(await windowPointer(steps, {}, pointerBinding(from), from)), from, to };
    },
    scroll: async ({ target, direction = "down", amount = 5 } = {}) => {
      if (target?.type !== "element") assertInScreen(target?.x, target?.y);
      let autoBound = null;
      if (!state.inputApp && target?.type === "element") {
        autoBound = await autoBindElement(target);
      } else if (!state.inputApp && !canForegroundFallback()) {
        autoBound = await autoBindPoint(target.x, target.y, target);
      }
      try {
        if (demoHumanize() && shouldPaceDemo()) {
          if (target?.type === "element") assertBoundElement(target);
          const pt = target?.type === "element" ? await demoPointForElement(target) : (Number.isFinite(target?.x) && Number.isFinite(target?.y) ? { x: target.x, y: target.y } : null);
          if (pt) {
            assertInScreen(pt.x, pt.y);
            const dx = direction === "left" ? amount : direction === "right" ? -amount : 0;
            const dy = direction === "up" ? amount : direction === "down" ? -amount : 0;
            const notches = Math.max(1, Math.min(100, Math.round(amount)));
            const steps = [];
            for (let i = 0; i < notches; i++) steps.push({ scroll: [Math.sign(dx), Math.sign(dy)], x: pt.x, y: pt.y, delayMs: 15 });
            try {
              const res = await windowPointer(steps, {}, pointerBinding(target), target);
              return { ...res, ...(autoBound && !res.auto_bound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}), direction, amount, ...(res?.verified === true ? {} : { verified: false, verification_required: "observation" }) };
            } catch (scrollErr) {
              if (target?.type === "element" && !scrollErr?.inputMayHaveBeenSent && !NON_FALLBACK_ELEMENT_CODES.has(scrollErr?.code) && (isRecoverableBackgroundError(scrollErr) || /outside the visible part of its window/.test(String(scrollErr?.message ?? "")))) {
                await requireBackgroundActions();
                const res = await native("scroll_element", { target: { ...target, x: pt.x, y: pt.y }, direction, amount });
                noteDemoActionDone();
                return { ...res, demo_mode: true, ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
              }
              if (target?.type === "element" || scrollErr?.inputMayHaveBeenSent || !state.inputApp || state.foregroundInput || scrollErr?.code !== "pointer_reading_toolkit") throw scrollErr;
            }
          }
        }
        if (!state.foregroundInput && state.inputApp) {
          await requireBackgroundActions();
          if (target?.type === "element") {
            assertBoundElement(target);
            const pt = demoActive() ? await demoPointForElement(target) : null;
            const res = await native("scroll_element", { target: pt ? { ...target, x: pt.x, y: pt.y } : target, direction, amount });
            return { ...res, ...(demoActive() ? { demo_mode: true } : {}), ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
          }
          let receipt = null;
          try {
            receipt = await native("hit_test", { x: target.x, y: target.y, perform: true, direction, amount, ...pointerBinding(target),
              operation: ["left", "right"].includes(direction) ? "scroll-horizontal" : "scroll-vertical" });
          } catch (error) {
            if (!(canForegroundFallback() && isRecoverableBackgroundError(error))) throw error;
          }
          if (receipt?.action_sent || typeof receipt?.moved === "boolean") return { ...receipt, ...(demoActive() ? { demo_mode: true } : {}), ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
          const caps = await native("input_capabilities");
          if (caps?.window_record !== 1 && !(canForegroundFallback() && caps?.hid_pointer === 1)) {
            throw Object.assign(new ExecError(`No background scrollbar at this point (${receipt?.reason ?? "not_found"}); choose an observed scroll area or a separate computer.`), { code: "background_scroll_unavailable" });
          }
        }
        const pt = target?.type === "element" ? await demoPointForElement(target) : target;
        assertInScreen(pt?.x, pt?.y);
        const dx = direction === "left" ? amount : direction === "right" ? -amount : 0;
        const dy = direction === "up" ? amount : direction === "down" ? -amount : 0;
        const notches = Math.max(1, Math.min(100, Math.round(amount)));
        const steps = [];
        for (let i = 0; i < notches; i++) steps.push({ scroll: [Math.sign(dx), Math.sign(dy)], x: pt.x, y: pt.y, delayMs: 15 });
        const res = await windowPointer(steps, {}, pointerBinding(target));
        return { ...res, ...(autoBound && !res.auto_bound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}), direction, amount, ...(res?.verified === true ? {} : { verified: false, verification_required: "observation" }) };
      } catch (error) {
        if (autoBound) await withSignal(null, () => rollbackBinding()).catch(() => {});
        throw error;
      }
    },
    type: async ({ text, delivery, target } = {}) => {
      assertUnboundAllowed();
      let cursorTarget = target;
      if (demoActive() && target?.type === "element" && !pointFromElementLike(target)) {
        const pt = await demoPointForElement(target);
        if (pt) cursorTarget = { ...target, x: pt.x, y: pt.y };
      }
      const useDemo = demoHumanize();
      const paceDemo = useDemo && shouldPaceDemo();
      const effectiveDelivery = paceDemo ? "events" : delivery;
      const safe = { text, ...(effectiveDelivery !== undefined ? { delivery: effectiveDelivery } : {}), ...(cursorTarget !== undefined ? { target: cursorTarget } : {}) };
      if (effectiveDelivery === "events" && !state.foregroundInput && isStrict() && (await native("input_capabilities"))?.window_text_input !== 1) {
        invalidateCapabilitiesCheck();
        throw Object.assign(new ExecError("Update Computer Use before requesting confirmed window-routed text events."), { code: "app_upgrade_required" });
      }
      const demoOpts = paceDemo ? { demo_mode: true } : {};
      if (paceDemo) await demoBeat();
      if (!state.inputApp && canForegroundFallback()) {
        const res = await native("type", safe, { foreground_input: true, allow_frontmost: true, ...demoOpts });
        if (useDemo) noteDemoActionDone();
        return res;
      }
      try {
        const res = await native("type", safe, demoOpts);
        if (useDemo) noteDemoActionDone();
        if (res?.verification_scope === "editor-value" && res.verified !== true) {
          const detail = res.interrupted ? `Input stopped after ${res.chars} UTF-16 units.` : "Editor text could not be confirmed.";
          throw Object.assign(new ExecError(`${detail} Observe before continuing. Do not repeat text that already arrived.`), {
            code: "editor_focus_unconfirmed", inputMayHaveBeenSent: true,
          });
        }
        return res;
      } catch (error) {
        if (!state.foregroundInput && canForegroundFallback() && isRecoverableBackgroundError(error)) {
          const fallback = await native("type", safe, { foreground_input: true, activate_if_needed: Boolean(state.inputApp), allow_frontmost: !state.inputApp, ...demoOpts });
          if (useDemo) noteDemoActionDone();
          return { ...fallback, fallback_from: error.code ?? "background_unavailable" };
        }
        throw error;
      }
    },
    key: async ({ text, repeat = 1, target, expected_editor } = {}) => {
      assertUnboundAllowed();
      const { flags, code, key, char } = parseChord(text);
      const n = Math.max(1, Math.min(100, repeat));
      const useDemo = demoHumanize();
      const paceDemo = useDemo && shouldPaceDemo();
      if (paceDemo) await demoBeat();
      const repeatGap = () => (paceDemo ? 55 + Math.floor(Math.random() * 35) : 30);
      if (expected_editor && (!state.inputApp || state.foregroundInput || isStrict() || n !== 1 || code !== 36 || flags !== 0)) {
        throw Object.assign(new ExecError("The editor binding changed before Return. Observe before continuing."), { code: "editor_focus_unconfirmed" });
      }
      if (!state.inputApp && canForegroundFallback()) {
        let yieldMs = 0;
        let receipt = {};
        for (let i = 0; i < n; i++) {
          const press = await withPressedKey(code, flags, char, () => (paceDemo ? wait(18 + Math.floor(Math.random() * 18)) : undefined), { foreground_input: true, allow_frontmost: true }) ?? {};
          receipt = press;
          if (Number.isFinite(press?.yield_ms)) yieldMs = Math.max(yieldMs, press.yield_ms);
          if (i < n - 1) await wait(repeatGap());
        }
        if (useDemo) noteDemoActionDone();
        return { ...receipt, action_sent: true, key, code: receipt.code ?? code, keyboard_delivery: "foreground-fallback", ...(useDemo ? { demo_mode: true } : {}), repeat: n, ...(yieldMs > 0 ? { yield_ms: yieldMs } : {}) };
      }
      const routed = target != null || (!state.foregroundInput && (flags !== 0 || !isStrict()));
      if (routed) requireFocusControl();
      if (routed && !state.foregroundInput && isStrict() && (await native("input_capabilities"))?.pid_input !== 1) {
        invalidateCapabilitiesCheck();
        throw Object.assign(new ExecError("Update the Codewhale Computer Use app before sending a modified key to a background app."), { code: "app_upgrade_required" });
      }
      if (target != null) {
        assertBoundElement(target);
        if ((await native("input_capabilities"))?.targeted_keys !== 1) {
          invalidateCapabilitiesCheck();
          throw Object.assign(new ExecError("Update Computer Use before sending a key to an explicit element"), { code: "app_upgrade_required" });
        }
      }
      let yieldMs = 0;
      let receipt = {};
      let usedFallback = false;
      let fallbackFrom = null;
      for (let i = 0; i < n; i++) {
        let press;
        if (routed && !usedFallback) {
          try {
            press = await native("bg_key", { code, flags, ...char, ...(target != null ? { target } : {}), ...(expected_editor ? { expected_editor } : {}) });
          } catch (error) {
            if (!expected_editor && !state.foregroundInput && canForegroundFallback() && isRecoverableBackgroundError(error)) {
              usedFallback = true;
              fallbackFrom = error.code ?? "background_unavailable";
              press = await withPressedKey(code, flags, char, () => (paceDemo ? wait(18 + Math.floor(Math.random() * 18)) : undefined), { foreground_input: true, activate_if_needed: Boolean(state.inputApp), allow_frontmost: !state.inputApp });
            } else throw error;
          }
        } else {
          press = await withPressedKey(code, flags, char, () => (paceDemo ? wait(18 + Math.floor(Math.random() * 18)) : undefined), usedFallback ? { foreground_input: true, activate_if_needed: Boolean(state.inputApp), allow_frontmost: !state.inputApp } : {});
        }
        receipt = press ?? {};
        if (Number.isFinite(press?.yield_ms)) yieldMs = Math.max(yieldMs, press.yield_ms);
        if (receipt.verified === false && ["editor-opened", "editor-closed"].includes(receipt.verification_scope)) {
          if (useDemo) noteDemoActionDone();
          return { ...receipt, action_sent: true, key, repeat: i + 1 };
        }
        if (i < n - 1) await wait(repeatGap());
      }
      if (useDemo) noteDemoActionDone();
      return { ...receipt, action_sent: true, key, code: receipt.code ?? code, keyboard_delivery: usedFallback ? "foreground-fallback" : routed ? "process" : state.foregroundInput ? "foreground-guarded" : "process", ...(useDemo ? { demo_mode: true } : {}), repeat: n,
        ...(fallbackFrom ? { fallback_from: fallbackFrom } : {}),
        ...(yieldMs > 0 ? { yield_ms: yieldMs } : {}) };
    },
    hold_key: async ({ text, duration } = {}) => {
      assertUnboundAllowed();
      const { flags, code, key, char } = parseChord(text);
      const needsForeground = flags !== 0 && !state.foregroundInput;
      if (needsForeground && !canForegroundFallback()) requireForegroundInput();
      const d = Math.max(0.05, Math.min(30, Number(duration) || 1));
      const useFallback = needsForeground || (!state.inputApp && canForegroundFallback());
      const opts = useFallback ? { foreground_input: true, activate_if_needed: Boolean(state.inputApp), allow_frontmost: !state.inputApp } : {};
      const press = await withPressedKey(code, flags, char, () => wait(d * 1000), opts);
      return { action_sent: true, key, keyboard_delivery: opts.foreground_input ? "foreground-fallback" : state.foregroundInput ? "foreground-guarded" : "process", heldSec: d,
        ...(Number.isFinite(press?.yield_ms) && press.yield_ms > 0 ? { yield_ms: press.yield_ms } : {}) };
    },
    set_value: async ({ target, value, direct } = {}) => {
      if (target?.type !== "element") throw new ExecError("set_value needs an element target — {type:'element',index} from get_app_state");
      const autoBound = !state.inputApp ? await autoBindElement(target) : null;
      try {
        assertBoundElement(target);
        let cursorTarget = target;
        if (demoActive()) {
          const pt = await demoPointForElement(target);
          if (pt) cursorTarget = { ...target, x: pt.x, y: pt.y };
        }
        if (direct !== true && demoHumanize() && shouldPaceDemo() && typeof value === "string" && ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXWebArea"].includes(target.role)) {
          let clicked = false;
          try {
            await demoBeat();
            await requireBackgroundActions();
            await native("click_element", { target: cursorTarget });
            clicked = true;
            const existing = await readTextValue(target);
            if (existing.length > 0) {
              await wait(55 + Math.floor(Math.random() * 45));
              await selectTextRange(target, [0, existing.length]);
            }
            if (value.length === 0) {
              if (existing.length > 0) {
                if (state.foregroundInput) await withPressedKey(KEY_CODES.backspace, 0, {}, () => wait(20));
                else await native("bg_key", { code: KEY_CODES.backspace, flags: 0, target });
              }
            } else {
              await native("type", { text: value, delivery: "events", target: cursorTarget }, { demo_mode: true });
            }
            noteDemoActionDone();
            const after = await readTextValue(target);
            const verified = after === value;
            return {
              action_sent: true,
              strategy: state.foregroundInput ? "foreground-demo" : "window-routed",
              demo_mode: true,
              pointer_moved: false,
              role: target.role,
              after,
              verified,
              verification_scope: "control-value",
              ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}),
            };
          } catch (demoErr) {
            if (clicked) demoErr.inputMayHaveBeenSent = true;
            if (demoErr?.inputMayHaveBeenSent || NON_FALLBACK_ELEMENT_CODES.has(demoErr?.code) || !isRecoverableBackgroundError(demoErr)) {
              throw demoErr;
            }
          }
        }
        const res = await native("set_value", { target: cursorTarget, value });
        return { ...res, ...(demoActive() ? { demo_mode: true } : {}), ...(autoBound ? { auto_bound: autoBound.app, ...(autoBound.container ? { container: autoBound.container } : {}) } : {}) };
      } catch (error) {
        if (autoBound) await withSignal(null, () => rollbackBinding()).catch(() => {});
        if (error.inputMayHaveBeenSent || !/web area/i.test(error.message)) throw error;
        requireForegroundInput();
        throw Object.assign(new ExecError("Update Computer Use for literal web text replacement; the installed helper cannot preserve and verify the requested text"), { code: "app_upgrade_required" });
      }
    },
    focus: async ({ target } = {}) => {
      if (!target || typeof target !== "object") throw new ExecError("focus needs an element target");
      const hasAppRef = target.app_ref && typeof target.app_ref === "object" && Object.keys(target.app_ref).length > 0;
      const bound = hasAppRef ? target : (state.inputApp ? { ...target, app_ref: state.inputApp } : null);
      if (!bound) throw new ExecError("element does not belong to the bound application — open_application and observe again");
      let cursorTarget = bound;
      if (demoActive()) {
        const pt = await demoPointForElement(bound);
        if (pt) cursorTarget = { ...bound, x: pt.x, y: pt.y };
      }
      const res = await native("focus_element", { target: cursorTarget });
      if (demoActive()) noteDemoActionDone();
      return demoActive() ? { ...res, demo_mode: true } : res;
    },
    get_value: ({ target } = {}) => {
      if (!target || typeof target !== "object") throw new ExecError("get_value needs an element target");
      const hasAppRef = target.app_ref && typeof target.app_ref === "object" && Object.keys(target.app_ref).length > 0;
      const bound = hasAppRef ? target : (state.inputApp ? { ...target, app_ref: state.inputApp } : null);
      if (!bound) throw new ExecError("element does not belong to the bound application — open_application and observe again");
      return native("get_value", { target: bound });
    },
    select_text: async ({ target, text_range } = {}) => {
      if (target?.type !== "element") throw new ExecError("select_text needs an element target — {type:'element',index} from get_app_state");
      const hasAppRef = target.app_ref && typeof target.app_ref === "object" && Object.keys(target.app_ref).length > 0;
      const bound = hasAppRef ? target : (state.inputApp ? { ...target, app_ref: state.inputApp } : null);
      if (!bound) throw new ExecError("element does not belong to the bound application — open_application and observe again");
      return selectTextRange(bound, text_range);
    },
    perform_action: async ({ target, action } = {}) => {
      if (target?.type !== "element") throw new ExecError("perform_action needs an element target — {type:'element',index} from get_app_state");
      const hasAppRef = target.app_ref && typeof target.app_ref === "object" && Object.keys(target.app_ref).length > 0;
      const bound = hasAppRef ? target : (state.inputApp ? { ...target, app_ref: state.inputApp } : null);
      if (!bound) throw new ExecError("element does not belong to the bound application — open_application and observe again");
      return native("perform_action", { target: bound, action });
    },
    invoke_menu: async ({ path: menuPath } = {}) => invokeMenu(menuPath),
    app_script: appScript,
    read_clipboard: readClipboard,
    write_clipboard: writeClipboard,
    cursor_position: cursorPosition,
    recordingStart,
    recordingStop,
    recordingStatus,
    recordingList,
    closeSession,
    unparkContainer,
    focusBoundApp,
    parkContainer,
    liveFrame,
    rollbackBinding,
    containerStatus: async () => {
      syncContainerGeneration();
      return sharedAgent?.alive && sharedAgent?.container ? sharedAgent.request("container_status", {}, 4_000) : { ok: true, virtual_display_active: false, parked_windows: [] };
    },
    list_sessions: async () => ({
      via: "direct",
      count: 1,
      sessions: [{
        target: state.inputApp ? { pid: state.inputApp.pid, ...(state.inputApp.bundle_id ? { bundle_id: state.inputApp.bundle_id } : {}), ...(state.inputApp.name ? { name: state.inputApp.name } : {}) } : null,
        mode: state.foregroundInput ? "foreground" : "background",
        action: null,
        ageSec: 0,
        inputHeld: !!state.heldDrag,
      }],
    }),
    kill_app: async (args = {}) => {
      const { name, bundle_id, pid, force } = args;
      const normalizedName = typeof name === "string" ? consent.normalizeAppName(name) : "";
      if (name !== undefined && !normalizedName) throw Object.assign(new ExecError("kill_app needs a non-empty name"), { code: "bad_args" });
      if (!normalizedName && !bundle_id && pid == null) throw Object.assign(new ExecError("kill_app needs name, bundle_id or pid"), { code: "bad_args" });
      const res = await native("kill_app", { ...(normalizedName ? { name: normalizedName } : {}), bundle_id, pid, force: force === true });
      if (res?.killed !== true) return { ...res, note: res?.force_used ? "The app has not exited yet. Check again before retrying." : "The app is still open. It may be asking the person to save changes; force: true discards unsaved work." };
      syncContainerGeneration();
      const killedPid = Number.isInteger(res?.pid) ? res.pid : (Number.isInteger(pid) ? pid : null);
      const killedBundle = typeof (res?.bundle_id ?? bundle_id) === "string" ? String(res?.bundle_id ?? bundle_id).trim().toLowerCase() : null;
      const killedName = typeof (res?.name ?? normalizedName) === "string" ? consent.normalizeAppName(res?.name ?? normalizedName).toLowerCase() : null;
      const matchesRef = (ref) => {
        if (!ref) return false;
        if (killedPid != null) return ref.pid === killedPid;
        if (killedBundle && String(ref.bundle_id ?? "").trim().toLowerCase() === killedBundle) return true;
        if (killedName && consent.normalizeAppName(ref.name ?? "").toLowerCase() === killedName) return true;
        return false;
      };
      const matchesInput = matchesRef(state.inputApp);
      const matchesContainer = Boolean(state.container && (killedPid != null ? state.container.pid === killedPid : matchesInput));
      if (matchesInput || matchesContainer) {
        await withSignal(null, () => detachContainer()).catch(() => {});
        if (matchesInput) {
          state.inputApp = null;
          state.foregroundInput = false;
          state.heldDrag = null;
        }
      }
      return res;
    },
    ...browserMethods(browser),
    releaseInput: async () => {
      state.heldDrag = null;
      stopPreviewLoop();
    },
  };
  for (const [name, fn] of Object.entries(api)) {
    if (typeof fn !== "function") continue;
    api[name] = async (...callArgs) => {
      const { pacing, cleanArgs } = pacingFromArgs(callArgs[0]);
      const nextArgs = pacing || cleanArgs !== callArgs[0] ? [cleanArgs, ...callArgs.slice(1)] : callArgs;
      const runCall = async () => {
        if (callChanges.getStore()) return fn(...nextArgs);
        const changes = [];
        const result = await callChanges.run(changes, () => fn(...nextArgs));
        if (changes.length && result && typeof result === "object" && !Array.isArray(result) && !("window_changes" in result)) {
          result.window_changes = mergeWindowChanges(changes);
          if (result.menu_holds_key_focus && result.window_changes.key_focus_kept && result.window_changes.key_focus_released) result.menu_holds_key_focus = false;
        }
        return result;
      };
      return pacing ? withStepPacing(pacing, runCall) : runCall();
    };
  }
  return api;
}

export default { create };

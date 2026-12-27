// Test-only backend, injected via CODEWHALE_CU_TEST_BACKEND (see
// src/transport.mjs). Records every call as JSONL in FAKE_BACKEND_CALLS and
// answers with canned raster/element data. resolve_element and screenshot
// overrides (and observations) read their replies from the JSON file at
// FAKE_BACKEND_CONTROL, falling back to element 0's cached geometry.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

// Smallest valid 1x1 PNG.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const ELEMENTS = [
  { index: 0, path: [0], windowIndex: 0, role: "AXWindow", label: "Main", position: { x: 0, y: 0 }, size: { w: 400, h: 300 } },
  { index: 1, path: [0, 1], windowIndex: 0, role: "AXButton", label: "OK", position: { x: 10, y: 20 }, size: { w: 60, h: 30 } },
  { index: 2, path: [], windowIndex: -1, role: "AXMenuBar", actions: [] },
  { index: 3, path: [0], windowIndex: -1, role: "AXMenuBarItem", label: "File", actions: ["AXPress"] },
  { index: 4, path: [0, 0], windowIndex: -1, role: "AXMenu", actions: [] },
  { index: 5, path: [0, 0, 0], windowIndex: -1, role: "AXMenuItem", label: "Save", actions: ["AXPress"] },
  { index: 6, path: [0], windowIndex: -2, role: "AXMenu", actions: [] },
  { index: 7, path: [0, 0], windowIndex: -2, role: "AXMenuItem", label: "Choose", actions: ["AXPress"] },
  { index: 8, path: [0, 2], windowIndex: 0, role: "AXTextField", value: "Fixture text", focused: true, enabled: true, actions: ["AXConfirm"], position: { x: 10, y: 60 }, size: { w: 150, h: 25 } },
  // Suites that need more controls append them (FAKE_BACKEND_EXTRA_ELEMENTS,
  // a JSON array) so the shared indices above never shift.
  ...JSON.parse(process.env.FAKE_BACKEND_EXTRA_ELEMENTS || "[]"),
];

let rasterRoot;
function tmpPng(prefix) {
  if (!rasterRoot) {
    rasterRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-fake-backend-"));
    process.once("exit", () => fs.rmSync(rasterRoot, { recursive: true, force: true }));
  }
  const dir = fs.mkdtempSync(path.join(rasterRoot, prefix));
  const file = path.join(dir, `${crypto.randomBytes(3).toString("hex")}.png`);
  fs.writeFileSync(file, PNG_1X1);
  return file;
}

export function create() {
  const callsFile = process.env.FAKE_BACKEND_CALLS;
  const controlFile = process.env.FAKE_BACKEND_CONTROL;
  const stateFile = process.env.FAKE_BACKEND_STATE;
  const liveState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
  const record = (method, args) => {
    try { fs.appendFileSync(callsFile, JSON.stringify({ method, args }) + "\n"); } catch {}
  };
  // One backend instance owns this binding; serve-mode tests read it back to
  // prove state survives between requests on the same agent process.
  let boundApp = null;
  let observationNumber = 0;
  let observationControl;

  return {
    platform: process.env.FAKE_BACKEND_PLATFORM || "fake",
    async open_application(args = {}) {
      record("open_application", args);
      const failure = liveState().open_error;
      if (failure) throw Object.assign(new Error(failure.message ?? "launch failed"), { code: failure.code ?? "launch_failed" });
      boundApp = { name: args.name ?? "FakeApp", pid: args.pid ?? 4242, bundle_id: args.bundle_id ?? "com.fake.app" };
      let ctrl = null;
      try { ctrl = JSON.parse(fs.readFileSync(controlFile, "utf8")); } catch {}
      if (ctrl?.open_without_resolved) return { launched: true, name: args.name ?? args.bundle_id ?? boundApp.name };
      return { launched: true, activate: !!args.activate, resolved: boundApp, keyboard_delivery: args.activate ? "foreground-guarded" : "process", input_scope: args.activate ? "shared-desktop" : "application", shared_pointer: !!args.activate };
    },
    async list_apps() {
      record("list_apps", {});
      const listed = liveState().apps;
      if (Array.isArray(listed)) return { apps: listed };
      return { apps: [{ name: boundApp?.name ?? "FakeApp", pid: boundApp?.pid ?? 4242, bundle_id: "com.fake.app", frontmost: true }] };
    },
    async list_windows(args = {}) {
      record("list_windows", args);
      const listed = liveState().windows;
      if (Array.isArray(listed)) return { windows: listed };
      return { windows: [{ index: 0, title: "Main Window" }, { index: 1, title: "Settings" }] };
    },
    async left_mouse_down(args = {}) { record("left_mouse_down", args); return { action_sent: true, at: { x: args.target?.x, y: args.target?.y } }; },
    async left_mouse_up(args = {}) { record("left_mouse_up", args); return { action_sent: true }; },
    async screenshot(args = {}) {
      const { region } = args;
      record("screenshot", args);
      const file = tmpPng("cu-fake-shot-");
      // Control override: a capture with different (or no) geometry for the
      // raster-binding tests. No keys here means the canned geometry below.
      let ctrl = null;
      try { ctrl = JSON.parse(fs.readFileSync(controlFile, "utf8")); } catch {}
      if (ctrl?.screenshot) return { file, ...ctrl.screenshot };
      return region
        ? { file, points: { x: region[0], y: region[1], w: region[2], h: region[3] }, pixels: { w: region[2] * 2, h: region[3] * 2 }, scale: 2 }
        : { file, points: { x: 0, y: 0, w: 800, h: 600 }, pixels: { w: 1600, h: 1200 }, scale: 2 };
    },
    async zoom(args = {}) {
      const { region } = args;
      record("zoom", args);
      return { file: tmpPng("cu-fake-zoom-"), region };
    },
    async get_app_state({ app_ref, detail, include_ocr, timeout_ms, root_path, root_window_runtime_id } = {}) {
      record("get_app_state", { app_ref, detail, include_ocr, timeout_ms, root_path, root_window_runtime_id });
      let control;
      try { control = JSON.parse(fs.readFileSync(controlFile, "utf8")); } catch {}
      const signature = JSON.stringify(control);
      if (signature !== observationControl) { observationNumber = 0; observationControl = signature; }
      if (control?.observation || control?.observations) {
        const observation = control.observation ?? control.observations[Math.min(observationNumber++, control.observations.length - 1)];
        if (observation.error) throw Object.assign(new Error(observation.error.message), { code: observation.error.code });
        return { found: true, name: app_ref?.name ?? "FakeApp", ...observation };
      }
      observationNumber = 0;
      return { found: true, name: app_ref?.name ?? "FakeApp", elements: ELEMENTS, ...(include_ocr ? { ocr: {
        status: app_ref?.name === "OCR unavailable" ? "unavailable" : "ok",
        raster: { file: "/fixture/ocr.png", points: { x: 100, y: 50, w: 200, h: 100 }, pixels: { w: 400, h: 200 }, scale: 2 },
        blocks: app_ref?.name === "OCR unavailable" ? [] : [{ text: "Raster text", confidence: 0.9, bounds: { x: 60, y: 20, w: 40, h: 40 }, target: { type: "coordinate", x: 80, y: 40 } }],
      } } : {}) };
    },
    async resolve_element(args) {
      record("resolve_element", args);
      let ctrl = null;
      try { ctrl = JSON.parse(fs.readFileSync(controlFile, "utf8")); } catch {}
      if (ctrl) return ctrl;
      const el = ELEMENTS[1];
      return { found: true, element: { role: el.role, label: el.label, position: el.position, size: el.size }, reason: null };
    },
    async left_click_drag(args) { record("left_click_drag", args); return { action_sent: true }; },
    async left_click({ target } = {}) { record("left_click", { target }); return { action_sent: true, at: { x: target?.x, y: target?.y } }; },
    async double_click({ target } = {}) { record("double_click", { target }); return { action_sent: true, at: { x: target?.x, y: target?.y } }; },
    async mouse_move({ target } = {}) { record("mouse_move", { target }); return { action_sent: true, at: { x: target?.x, y: target?.y } }; },
    async perform_action(args) { record("perform_action", args); return { action_sent: true, strategy: "a11y" }; },
    async select_text(args) { record("select_text", args); return { action_sent: true, strategy: "a11y" }; },
    async set_value(args) { record("set_value", args); return { action_sent: true, strategy: "a11y", verified: true, after: args.value }; },
    async type(args) { record("type", args); return { action_sent: true, text: args.text, verified: true, bound_app: boundApp?.name ?? null, ...liveState().type_result }; },
    async key(args) { record("key", args); return { action_sent: true, key: args.text ?? "return", ...liveState().key_result }; },
    async focus(args) { record("focus", args); return { action_sent: true, focused: true, strategy: "a11y" }; },
    async get_value(args) { record("get_value", args); return { value: "Fixture text", strategy: "a11y" }; },
    async invoke_menu(args) { record("invoke_menu", args); return { action_sent: true, strategy: "a11y" }; },
    // Who would receive input: FAKE_BACKEND_OWNER is the owning app as JSON, or
    // "null" for the desktop, or "unknown" when the owner cannot be read. The
    // server must consult this before any input.
    async input_owner({ kind, point } = {}) {
      record("input_owner", { kind, point });
      const live = liveState().owner;
      const raw = live === undefined ? process.env.FAKE_BACKEND_OWNER : typeof live === "string" ? live : JSON.stringify(live);
      if (raw === "unknown") throw Object.assign(new Error("no managed application window has keyboard focus"), { code: "input_owner_unknown" });
      return raw && raw !== "null" ? JSON.parse(raw) : null;
    },
    // The control holding keyboard focus: the control file's "focused" entry, else none.
    async focused_control() {
      record("focused_control", {});
      if (liveState().focus_unsupported) throw Object.assign(new Error("focused_control is not supported on this platform"), { code: "unsupported_on_platform" });
      try { return JSON.parse(fs.readFileSync(controlFile, "utf8")).focused ?? null; } catch { return null; }
    },
    async scroll(args) { record("scroll", args); return { action_sent: true }; },
    async app_script(args) { record("app_script", args); return { result: "fake", language: args.language ?? "applescript" }; },
  };
}

export default { create };

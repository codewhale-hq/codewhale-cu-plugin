import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  readSettings,
  writeSettings,
  effectiveDemoMode,
  effectiveUnbranded,
  effectiveAgentCursor,
  effectiveContainerMode,
} from "../src/settings.mjs";
import { appRequest, appSessionRequest, hello } from "../src/app-socket.mjs";
import { createBridgeServer } from "../src/bridge-server.mjs";
import { createNativePrompt } from "../src/native-prompt.mjs";
import { create as createDarwin } from "../src/backends/darwin.mjs";
import { matchesRenderer, clearCdpPool } from "../src/backends/darwin-chromium.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("settings.mjs normalizes demoMode and couples unbranded, agentCursor, and containerMode", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-settings-"));
  const keys = [
    "CODEWHALE_CU_STATE_DIR",
    "CODEWHALE_CU_DEMO_MODE",
    "CODEWHALE_CU_UNBRANDED",
    "CODEWHALE_CU_AGENT_CURSOR",
    "CODEWHALE_CU_CONTAINER",
  ];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(DEFAULT_SETTINGS.demoMode, false);
  assert.deepEqual(readSettings({ fresh: true }), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ demoMode: "yes" }), DEFAULT_SETTINGS);
  assert.equal(effectiveDemoMode(), false);
  assert.equal(effectiveUnbranded(), false);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "window");

  const enabled = writeSettings({ demoMode: true });
  assert.equal(enabled.demoMode, true);
  assert.equal(effectiveDemoMode(), true);
  assert.equal(effectiveUnbranded(), true);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "off");

  writeSettings({ agentCursor: false, demoMode: true });
  assert.equal(effectiveAgentCursor(), true);

  process.env.CODEWHALE_CU_UNBRANDED = "0";
  process.env.CODEWHALE_CU_AGENT_CURSOR = "0";
  process.env.CODEWHALE_CU_CONTAINER = "window";
  assert.equal(effectiveUnbranded(), false);
  assert.equal(effectiveAgentCursor(), false);
  assert.equal(effectiveContainerMode(), "window");

  delete process.env.CODEWHALE_CU_UNBRANDED;
  delete process.env.CODEWHALE_CU_AGENT_CURSOR;
  delete process.env.CODEWHALE_CU_CONTAINER;
  writeSettings({ agentCursor: true, demoMode: true });
  process.env.CODEWHALE_CU_DEMO_MODE = "0";
  assert.equal(effectiveDemoMode(), false);
  assert.equal(effectiveUnbranded(), false);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "window");

  writeSettings({ demoMode: false });
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  assert.equal(effectiveDemoMode(), true);
  assert.equal(effectiveUnbranded(), true);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "off");
});

test("daemon FD3, hello, bridge-server, and native-prompt propagate demoMode", { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-daemon-"));
  const sock = process.platform === "win32"
    ? `\\\\.\\pipe\\cu-demo-${process.pid}-${path.basename(dir)}`
    : path.join(dir, "app.sock");
  const keys = ["CODEWHALE_CU_APP_SOCKET", "CODEWHALE_CU_STATE_DIR", "CODEWHALE_CU_DEMO_MODE", "CODEWHALE_CU_UNBRANDED"];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  process.env.CODEWHALE_CU_STATE_DIR = dir;

  const mockBackend = path.join(dir, "mock-backend.mjs");
  fs.writeFileSync(mockBackend, `export function create() {
  return {
    platform: process.platform,
    async liveFrame() { return { ok: true, data_url: null, target: null, mode: "foreground" }; },
    async releaseInput() {},
    async closeSession() {},
  };
}
`);

  const daemon = spawn(process.execPath, [path.join(ROOT, "app", "daemon.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_APP_SOCKET: sock,
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_TEST_BACKEND: mockBackend,
      CODEWHALE_CU_CONTROL_FD: "3",
    },
    stdio: ["ignore", "ignore", "pipe", "overlapped"],
  });
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  let cbuf = "";
  let seq = 0;
  const pending = new Map();
  daemon.stdio[3].setEncoding("utf8");
  daemon.stdio[3].on("data", (chunk) => {
    cbuf += chunk;
    let idx;
    while ((idx = cbuf.indexOf("\n")) >= 0) {
      const line = cbuf.slice(0, idx);
      cbuf = cbuf.slice(idx + 1);
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch {}
    }
  });
  const sendCtrl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`FD3 timeout: ${payload.command}`)); }, 5_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdio[3].write(JSON.stringify({ id, ...payload }) + "\n");
  });

  t.after(async () => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([exited, delay(3_000)]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await Promise.all([
    sendCtrl({ command: "host_trust_state", hosts: [] }),
    sendCtrl({ command: "capabilities", consent: 1, hostTrust: 0 }),
  ]);
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, "app-run.json")); i += 1) await delay(25);

  const on = await sendCtrl({ command: "set_settings", settings: { demoMode: true } });
  assert.equal(on.demoMode, true);
  assert.equal(on.unbranded, true);
  assert.equal(on.settings.demoMode, true);
  assert.equal(on.settings.unbranded, true);
  const info = await hello({ includeGrants: false });
  assert.equal(info.demoMode, true);
  assert.equal(info.unbranded, true);

  const sess = await appRequest({ tool: "open_session", sessionId: "s-demo-frame" }, { keepOpen: true, timeoutMs: 5_000 });
  t.after(() => sess.socket.destroy());
  const lf = await appRequest({ tool: "ui_live_frame", sessionId: "s-demo-frame", leaseToken: sess.reply.leaseToken });
  assert.equal(lf.ok, true);
  assert.equal(lf.demo_mode, true);
  assert.equal(lf.unbranded, true);

  let dialogTitle = null;
  const prompt = createNativePrompt({
    platform: "darwin",
    enabled: true,
    fs,
    dir,
    pid: process.pid,
    execFile(_cmd, argv, _opts, cb) {
      dialogTitle = argv[argv.length - 4];
      cb(null, "Allow\n");
      return { pid: 99999 };
    },
  });
  await prompt.ask({ tool: "consent_allow", args: { scope: "foreground" }, computer: "local" });
  prompt.release();
  assert.equal(dialogTitle, "Computer Use");
});

test("bridge-server exposes demoMode in status, hello, and ui_live_frame", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-bridge-"));
  const sock = process.platform === "win32"
    ? `\\\\.\\pipe\\cu-demo-bridge-${process.pid}-${path.basename(dir)}`
    : path.join(dir, "bridge.sock");
  const keys = ["CODEWHALE_CU_APP_SOCKET", "CODEWHALE_CU_STATE_DIR", "CODEWHALE_CU_TEST_BACKEND", "CODEWHALE_CU_BRIDGE_TOKEN", "CODEWHALE_CU_DEMO_MODE", "CODEWHALE_CU_UNBRANDED"];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_TEST_BACKEND = path.join(__dirname, "fixtures", "session-backend.mjs");
  process.env.CU_SESSION_CALLS = path.join(dir, "calls.jsonl");

  const bridge = createBridgeServer({ socketPath: sock });
  t.after(async () => {
    await bridge.stop();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete process.env.CU_SESSION_CALLS;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await bridge.start();
  const updated = bridge.setSettings({ demoMode: true });
  assert.equal(updated.demoMode, true);
  assert.equal(updated.unbranded, true);
  const h = await hello();
  assert.equal(h.demoMode, true);
  assert.equal(h.unbranded, true);

  const lf = await appSessionRequest({ tool: "ui_live_frame", sessionId: "s-bridge-demo" });
  assert.equal(lf.ok, true);
  assert.equal(lf.demo_mode, true);
  assert.equal(lf.unbranded, true);
});

test("darwin backend keeps Demo Mode in background with a second neutral cursor, humanized background typing/scroll, and Strict-mode isolation", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-darwin-"));
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(fakeHelper, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const keys = [
    "CODEWHALE_CU_STATE_DIR",
    "CODEWHALE_CU_DEMO_MODE",
    "CODEWHALE_CU_AGENT_CURSOR",
    "CODEWHALE_CU_REDUCE_MOTION",
    "CODEWHALE_CU_HELPER_BIN",
    "CODEWHALE_CU_AGENT",
    "CODEWHALE_CU_APPROVAL",
    "CODEWHALE_CU_DEMO_CLEAN_STAGE",
  ];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  process.env.CODEWHALE_CU_REDUCE_MOTION = "0";
  process.env.CODEWHALE_CU_HELPER_BIN = fakeHelper;
  process.env.CODEWHALE_CU_AGENT = "off";
  process.env.CODEWHALE_CU_APPROVAL = "standard";
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const calls = [];
  let fieldValue = "old text";
  let selectionReceipt = null;
  let refusedTool = null;
  let failTypeMode = null;
  let refuseWheel = false;
  let outsideWindow = false;
  const fakeExec = {
    async run(cmd, argv) {
      if (cmd !== fakeHelper) return { code: 0, stdout: "", stderr: "" };
      const req = JSON.parse(argv[0]);
      calls.push(req);
      const { tool, args } = req;
      if (tool === refusedTool) return { code: 1, stdout: "", stderr: tool === "set_value" ? "selection_not_verified: range changed" : "text_focus_unconfirmed: focus changed" };
      if (tool === "input_capabilities") {
        return { code: 0, stdout: JSON.stringify({ pid_input: 1, agent_cursor: 1, input_lease: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, window_record: 1, hid_pointer: 1, input_owner: 1, window_text_input: 1, container: 1 }), stderr: "" };
      }
      if (tool === "app_info") {
        return { code: 0, stdout: JSON.stringify({ found: true, name: "Notes", pid: 4242, bundle_id: "com.apple.Notes", frontmost: Boolean(args.activate), hidden_apps: args.demo_clean_stage ? 3 : 0 }), stderr: "" };
      }
      if (tool === "resolve_element") {
        return { code: 0, stdout: JSON.stringify({ found: true, element: { role: "AXTextField", label: "Title", position: { x: 200, y: 150 }, size: { w: 200, h: 30 } } }), stderr: "" };
      }
      if (tool === "bg_pointer" && outsideWindow) return { code: 1, stdout: "", stderr: "the element is outside the visible part of its window; no input was sent. Scroll it into view and observe again." };
      if (tool === "bg_pointer" && refuseWheel) return { code: 1, stdout: "", stderr: "pointer_reading_toolkit: this toolkit follows the hardware cursor. No input was sent" };
      if (tool === "bg_pointer") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed", demo_mode: Boolean(args.demo_mode), pointer_moved: false, window: { id: 77 } }), stderr: "" };
      }
      if (tool === "hit_test") {
        return { code: 0, stdout: JSON.stringify({ action_sent: false, reason: "not_found" }), stderr: "" };
      }
      if (tool === "click_element") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y", pointer_moved: false }), stderr: "" };
      }
      if (tool === "focus_element") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y", focused: true }), stderr: "" };
      }
      if (tool === "scroll_element") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y", pointer_moved: false }), stderr: "" };
      }
      if (tool === "bg_key") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed", keyboard_delivery: "process" }), stderr: "" };
      }
      if (tool === "get_value") {
        return { code: 0, stdout: JSON.stringify({ ok: true, value: fieldValue, role: "AXTextField" }), stderr: "" };
      }
      if (tool === "select_text") {
        return { code: 0, stdout: JSON.stringify(selectionReceipt ?? { action_sent: true, strategy: "a11y", verified: true, text_range: args.text_range }), stderr: "" };
      }
      if (tool === "type") {
        if (failTypeMode === "pre_send_bg_unavailable") {
          return { code: 1, stdout: "", stderr: "window-routed background keys are unavailable; no input was sent" };
        }
        if (failTypeMode === "mid_stream_timeout") {
          return { code: 1, stdout: "", stderr: "", timedOut: true, spawned: true };
        }
        fieldValue = args.text;
        return { code: 0, stdout: JSON.stringify({ action_sent: true, chars: args.text.length, strategy: "unicode-events", keyboard_delivery: args.foreground_input ? "foreground-guarded" : "window-routed", demo_mode: Boolean(args.demo_mode), verified: true }), stderr: "" };
      }
      if (tool === "set_value") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y", verified: true, after: args.value }), stderr: "" };
      }
      if (tool === "perform_action") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y" }), stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ action_sent: true }), stderr: "" };
    },
    async runOk() { return { code: 0, stdout: "", stderr: "" }; },
    async runInputLease(_cmd, argv) {
      const req = JSON.parse(argv[0]);
      calls.push({ lease: true, ...req });
      return { receipt: { action_sent: true }, async release() {} };
    },
  };

  const darwin = createDarwin({ exec: fakeExec });
  const opened = await darwin.open_application({ name: "Notes" });
  assert.equal(opened.activate, false);
  assert.equal(opened.demo_mode, true);
  assert.equal(opened.shared_pointer, false);
  assert.equal(opened.pointer_route, "pid-routed");
  assert.equal(opened.hidden_apps, undefined);
  const openInfoCall = calls.find((c) => c.tool === "app_info");
  assert.equal(openInfoCall.args.activate, false);
  assert.equal(openInfoCall.args.demo_clean_stage, undefined);

  const elTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 1], role: "AXButton", label: "New Note", position: { x: 100, y: 80 }, size: { w: 40, h: 20 } };
  const clicked = await darwin.left_click({ target: elTarget });
  assert.equal(clicked.demo_mode, true);
  assert.equal(clicked.strategy, "a11y");
  assert.equal(clicked.pointer_moved, false);
  const elPressCall = calls.filter((c) => c.tool === "perform_action").at(-1);
  assert.equal(elPressCall.args.agent_pointer.x, 120);
  assert.equal(elPressCall.args.agent_pointer.y, 90);
  assert.equal(elPressCall.args.agent_pointer.demo_mode, true);
  assert.ok(Number.isFinite(elPressCall.args.agent_pointer.from_x) && Number.isFinite(elPressCall.args.agent_pointer.from_y), "first Demo Mode action synthesizes smooth entry from_x/from_y");
  assert.ok(Math.hypot(elPressCall.args.agent_pointer.x - elPressCall.args.agent_pointer.from_x, elPressCall.args.agent_pointer.y - elPressCall.args.agent_pointer.from_y) >= 40);
  assert.ok(elPressCall.args.agent_pointer.glide_ms >= 150 && elPressCall.args.agent_pointer.glide_ms <= 460);
  assert.equal(calls.some((c) => c.tool === "hid_pointer"), false);

  const coordClick = await darwin.left_click({ target: { type: "coordinate", x: 520, y: 310 } });
  assert.equal(coordClick.demo_mode, true);
  assert.equal(coordClick.pointer_moved, false);
  const hitClick = calls.filter((c) => c.tool === "hit_test").at(-1);
  assert.equal(hitClick.args.agent_pointer.x, 520);
  assert.equal(hitClick.args.agent_pointer.y, 310);
  assert.equal(hitClick.args.agent_pointer.demo_mode, true);
  assert.ok(hitClick.args.agent_pointer.glide_ms >= 150 && hitClick.args.agent_pointer.glide_ms <= 460);
  const bgClick = calls.filter((c) => c.tool === "bg_pointer").at(-1);
  assert.equal(bgClick.args.demo_mode, true);
  assert.equal(bgClick.args.agent_pointer.x, 520);
  assert.equal(bgClick.args.agent_pointer.y, 310);
  assert.equal(bgClick.args.agent_pointer.demo_mode, true);
  assert.equal(bgClick.args.agent_pointer.glide_ms, 0);

  const directBgClick = await darwin.left_click({ target: { type: "coordinate", x: 640, y: 220 }, strategy: "event" });
  assert.equal(directBgClick.demo_mode, true);
  assert.equal(directBgClick.pointer_moved, false);
  const directBgCall = calls.filter((c) => c.tool === "bg_pointer").at(-1);
  assert.equal(directBgCall.args.agent_pointer.demo_mode, true);
  assert.ok(directBgCall.args.agent_pointer.glide_ms >= 150 && directBgCall.args.agent_pointer.glide_ms <= 460);

  const scrolled = await darwin.scroll({ target: { x: 300, y: 300 }, direction: "down", amount: 4 });
  assert.equal(scrolled.demo_mode, true);
  assert.equal(scrolled.pointer_moved, false);
  const bgScroll = calls.filter((c) => c.tool === "bg_pointer").at(-1);
  assert.equal(bgScroll.args.demo_mode, true);
  assert.equal(bgScroll.args.steps.length, 4);
  assert.equal(bgScroll.args.agent_pointer.demo_mode, true);

  refuseWheel = true;
  const beforeRefusal = calls.length;
  await darwin.scroll({ target: { x: 300, y: 300 }, direction: "down", amount: 1 }).catch(() => {});
  refuseWheel = false;
  const afterRefusal = calls.slice(beforeRefusal).map((c) => c.tool);
  assert.ok(afterRefusal.indexOf("hit_test") > afterRefusal.indexOf("bg_pointer"), `a refused wheel still tries the scroll bar: ${afterRefusal}`);

  outsideWindow = true;
  const beforeOutside = calls.length;
  await darwin.scroll({ target: { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0], role: "AXScrollArea", x: 300, y: 3000 }, direction: "down", amount: 1 });
  outsideWindow = false;
  assert.equal(calls.slice(beforeOutside).at(-1).tool, "scroll_element");

  const typed = await darwin.type({ text: "Hello demo" });
  assert.equal(typed.demo_mode, true);
  assert.equal(typed.keyboard_delivery, "window-routed");
  const typeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(typeCall.args.delivery, "events");
  assert.equal(typeCall.args.foreground_input, false);
  assert.equal(typeCall.args.demo_mode, true);

  fieldValue = "existing";
  const textTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 2], role: "AXTextField", label: "Title" };
  const replaced = await darwin.set_value({ target: textTarget, value: "Fresh title" });
  assert.equal(replaced.demo_mode, true);
  assert.equal(replaced.pointer_moved, false);
  assert.equal(replaced.strategy, "window-routed");
  assert.equal(replaced.verified, true);
  assert.equal(replaced.after, "Fresh title");
  const fieldClick = calls.filter((c) => c.tool === "click_element").at(-1);
  assert.equal(fieldClick.args.agent_pointer.x, 300);
  assert.equal(fieldClick.args.agent_pointer.y, 165);
  assert.equal(fieldClick.args.agent_pointer.demo_mode, true);
  const typedBefore = calls.filter((c) => c.tool === "type").length;
  const direct = await darwin.set_value({ target: textTarget, value: "Direct title", direct: true });
  assert.equal(direct.strategy, "a11y");
  assert.equal(direct.verified, true);
  assert.equal(calls.at(-1).tool, "set_value");
  assert.equal(calls.filter((c) => c.tool === "type").length, typedBefore);
  assert.ok(calls.some((c) => c.tool === "select_text"));
  const replaceTypeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(replaceTypeCall.args.text, "Fresh title");
  assert.equal(replaceTypeCall.args.foreground_input, false);
  assert.equal(replaceTypeCall.args.demo_mode, true);

  for (selectionReceipt of [{ action_sent: true }, { action_sent: true, verified: true, text_range: [1, 3] }, { action_sent: true, verified: false }]) {
    await assert.rejects(darwin.select_text({ target: textTarget, text_range: [0, 3] }), { code: "selection_not_verified", inputMayHaveBeenSent: true });
  }
  const start = calls.length;
  await assert.rejects(darwin.set_value({ target: textTarget, value: "No unconfirmed edit" }), { code: "selection_not_verified", inputMayHaveBeenSent: true });
  assert.equal(calls.slice(start).filter((c) => c.tool === "select_text").length, 1);
  assert.ok(!calls.slice(start).some((c) => ["bg_key", "key_event", "type", "set_value"].includes(c.tool)));
  selectionReceipt = null;

  for (fieldValue of [null, undefined, 123]) {
    const mark = calls.length;
    await assert.rejects(darwin.set_value({ target: textTarget, value: "Unclear prior value" }), { code: "text_value_unavailable", inputMayHaveBeenSent: true });
    assert.ok(!calls.slice(mark).some((c) => ["select_text", "bg_key", "key_event", "type", "set_value"].includes(c.tool)));
  }
  fieldValue = "previous text";
  for (refusedTool of ["get_value", "select_text"]) {
    const mark = calls.length;
    await assert.rejects(darwin.set_value({ target: textTarget, value: "No fallback" }), { code: "text_focus_unconfirmed", inputMayHaveBeenSent: true });
    assert.ok(!calls.slice(mark).some((c) => ["bg_key", "key_event", "type", "set_value"].includes(c.tool)));
  }
  refusedTool = "set_value";
  await assert.rejects(darwin.set_value({ target: textTarget, value: "No replacement", direct: true }), { code: "selection_not_verified", inputMayHaveBeenSent: true });
  refusedTool = null;
  const setValCountBefore = calls.filter((c) => c.tool === "set_value").length;
  failTypeMode = "pre_send_bg_unavailable";
  await assert.rejects(darwin.set_value({ target: textTarget, value: "No fallback" }), { code: "bg_dispatch_unavailable", inputMayHaveBeenSent: true });
  assert.equal(calls.filter((c) => c.tool === "set_value").length, setValCountBefore);
  failTypeMode = "mid_stream_timeout";
  await assert.rejects(() => darwin.set_value({ target: textTarget, value: "No replay" }), /input may already have been sent/);
  assert.equal(calls.filter((c) => c.tool === "set_value").length, setValCountBefore);
  failTypeMode = null;

  const sliderTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 3], role: "AXSlider", label: "Volume" };
  const sliderRes = await darwin.set_value({ target: sliderTarget, value: 50 });
  assert.equal(sliderRes.strategy, "a11y");
  assert.equal(sliderRes.demo_mode, true);

  const focused = await darwin.focus({ target: elTarget });
  assert.equal(focused.demo_mode, true);
  const focusCall = calls.filter((c) => c.tool === "focus_element").at(-1);
  assert.equal(focusCall.args.agent_pointer.x, 120);
  assert.equal(focusCall.args.agent_pointer.y, 90);
  assert.equal(focusCall.args.agent_pointer.demo_mode, true);

  const keyRes = await darwin.key({ text: "Return" });
  assert.equal(keyRes.demo_mode, true);
  assert.equal(keyRes.keyboard_delivery, "process");
  assert.ok(calls.some((c) => c.tool === "bg_key" && c.args.foreground_input === false));
  assert.equal(calls.some((c) => c.tool === "hid_pointer"), false);

  const foreignScrollTarget = { type: "element", app_ref: { pid: 9999 }, windowIndex: 0, path: [0, 1], role: "AXScrollArea", position: { x: 200, y: 200 }, size: { w: 100, h: 100 } };
  await assert.rejects(() => darwin.scroll({ target: foreignScrollTarget, direction: "down", amount: 2 }), /does not belong to the bound application/);

  process.env.CODEWHALE_CU_DEMO_CLEAN_STAGE = "1";
  const staged = await darwin.open_application({ name: "Notes", activate: true });
  assert.equal(staged.activate, true);
  assert.equal(staged.hidden_apps, 3);
  delete process.env.CODEWHALE_CU_DEMO_CLEAN_STAGE;

  process.env.CODEWHALE_CU_APPROVAL = "strict";
  const strictOpened = await darwin.open_application({ name: "Notes" });
  assert.equal(strictOpened.activate, false);
  assert.equal(strictOpened.demo_mode, true);
  await darwin.type({ text: "bg strict" });
  const strictTypeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(strictTypeCall.args.foreground_input, false);
  assert.equal(strictTypeCall.args.demo_mode, undefined);
  const strictScrollTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 4], role: "AXScrollArea", position: { x: 200, y: 200 }, size: { w: 100, h: 100 } };
  await darwin.scroll({ target: strictScrollTarget, direction: "down", amount: 2 });
  const strictScrollCall = calls.filter((c) => c.tool === "scroll_element").at(-1);
  assert.equal(strictScrollCall.args.agent_pointer.demo_mode, true);
});

test("macOS native Demo Mode planners (Bezier glide, trackpad scroll, typing cadence, screen-recorder allowlist) and UI contracts", { skip: process.platform !== "darwin", timeout: 60_000 }, (t) => {
  const controlPanel = fs.readFileSync(path.join(ROOT, "app", "macos", "control-panel.h"), "utf8");
  const launcher = fs.readFileSync(path.join(ROOT, "app", "macos", "launcher.c"), "utf8");
  const winLauncher = fs.readFileSync(path.join(ROOT, "app", "windows", "launcher.cs"), "utf8");

  assert.match(controlPanel, /cuInitialDemoModeSetting/);
  assert.match(controlPanel, /cuStateDemoMode/);
  assert.match(controlPanel, /Demo mode \(neutral 2nd cursor, human typing & clean screen\)/);
  assert.match(controlPanel, /sessionCount==0 \|\| self\.demoModeEnabled/);
  assert.match(controlPanel, /self\.agentCursorEnabled=agentCursor \|\| demoMode;/);
  assert.match(controlPanel, /\[self sendSettingPatch:@\{@"demoMode":@\(!cur\)\}\]/);
  assert.match(controlPanel, /onDemoModeChange/);
  assert.match(launcher, /\[NSCursor arrowCursor\]/);
  assert.match(launcher, /NSWindowSharingReadOnly/);
  assert.match(launcher, /startCursorGlideTo:/);
  assert.match(launcher, /tickCursorGlide:/);
  assert.match(launcher, /self\.cursorView\.demoMode/);
  assert.match(launcher, /\(!demoMode && cuNumberBool\(data\[@"covered"\]\)\)\?0\.35:1\.0/);
  assert.match(launcher, /alphaU=\(self\.cursorGlideStartAlpha<0\.05\)/);
  assert.match(winLauncher, /Demo mode \(neutral 2nd cursor, human typing & clean screen\)/);
  assert.match(winLauncher, /SetCaptureExclusion/);
  assert.match(winLauncher, /state\.DemoMode/);

  const axSrc = fs.readFileSync(path.join(ROOT, "src", "backends", "darwin-accessibility.m"), "utf8");
  const recSrc = fs.readFileSync(path.join(ROOT, "src", "backends", "darwin-recording.h"), "utf8");
  assert.match(axSrc, /BOOL isFront = cuFrontmostIsPid\(a\.processIdentifier\);/);
  assert.match(axSrc, /if\(!inContainer && !demoMode\)/);
  assert.match(axSrc, /cuEmitAgentPointer\(args, nil, args\)/);
  assert.match(axSrc, /context\[@"web_chain"\]=chain/);
  assert.match(axSrc, /element_stale: element moved since observation/);
  assert.match(recSrc, /initWithDisplay:display includingApplications:keepApps exceptingWindows:exceptWins/);
  assert.match(recSrc, /AVVideoColorPrimaries_ITU_R_709_2/);
  assert.match(recSrc, /CGDisplayModeGetPixelWidth/);
  assert.match(recSrc, /\\"unobstructed\\":%s/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-native-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "ax-demo-test");
  const compile = spawnSync("clang", [
    "-fobjc-arc", "-DCU_TEST", "-Os",
    "-framework", "Cocoa", "-framework", "ApplicationServices",
    "-framework", "ImageIO", "-framework", "ScreenCaptureKit",
    "-framework", "AVFoundation", "-framework", "CoreMedia", "-framework", "Vision",
    path.join(ROOT, "src", "backends", "darwin-accessibility.m"),
    "-o", bin,
  ], { encoding: "utf8" });
  assert.equal(compile.status, 0, compile.stderr);

  const ask = (args) => {
    const r = spawnSync(bin, [JSON.stringify({ tool: "inspect_demo_plan", args })], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  const move = ask({ kind: "move", from: { x: 100, y: 100 }, to: { x: 700, y: 420 }, dragged: false, seed: 42 });
  assert.ok(move.points.length >= 15 && move.points.length <= 72, `unexpected frame count: ${move.points.length}`);
  const last = move.points.at(-1);
  assert.equal(last.x, 700);
  assert.equal(last.y, 420);
  const totalMs = move.points.reduce((s, p) => s + p.wait_ms, 0);
  assert.ok(totalMs >= 100 && totalMs <= 650, `unexpected move duration ${totalMs}ms`);
  const maxPerp = Math.max(...move.points.map((p) => {
    const dx = 600, dy = 320;
    return Math.abs(dy * (p.x - 100) - dx * (p.y - 100)) / Math.hypot(dx, dy);
  }));
  assert.ok(maxPerp >= 2.0 && maxPerp <= 50.0, `expected natural arc, got ${maxPerp}px`);

  const tinyMove = ask({ kind: "move", from: { x: 200, y: 200 }, to: { x: 200.5, y: 200.5 }, seed: 42 });
  assert.equal(tinyMove.points.length, 1);

  const scroll = ask({ kind: "scroll", dx: 0, dy: -240, seed: 99 });
  assert.ok(scroll.frames.length >= 10);
  assert.equal(scroll.frames.reduce((s, f) => s + f.dx, 0), 0);
  assert.equal(scroll.frames.reduce((s, f) => s + f.dy, 0), -240);
  assert.ok(Math.abs(scroll.frames[0].dy) >= Math.abs(scroll.frames.at(-1).dy), "expected ease-out momentum decay");

  const typed = ask({ kind: "type", text: "Hello, world!\nNext line.", seed: 7 });
  assert.equal(typed.timings.length, "Hello, world!\nNext line.".length);
  const commaPause = typed.timings[5].pause_ms;
  const nlPause = typed.timings[13].pause_ms;
  const plainPause = typed.timings[1].pause_ms;
  assert.ok(commaPause > plainPause, `comma (${commaPause}) should pause longer than plain char (${plainPause})`);
  assert.ok(nlPause > commaPause, `newline (${nlPause}) should pause longer than comma (${commaPause})`);

  const longTyped = ask({ kind: "type", text: "a".repeat(450), seed: 11 });
  const earlyAvg = longTyped.timings.slice(10, 40).reduce((s, x) => s + x.pause_ms, 0) / 30;
  const lateAvg = longTyped.timings.slice(410, 440).reduce((s, x) => s + x.pause_ms, 0) / 30;
  assert.ok(lateAvg < earlyAvg * 0.6, `expected long-text speed-up: early=${earlyAvg}, late=${lateAvg}`);

  for (const [bundle_id, name, expected] of [
    ["com.apple.QuickTimePlayerX", "QuickTime Player", true],
    ["com.obsproject.obs-studio", "OBS Studio", true],
    ["com.timpler.screenstudio", "Screen Studio", true],
    ["pl.maketheweb.cleanshotx", "CleanShot X", true],
    ["com.loom.desktop", "Loom", true],
    ["com.apple.screencaptureui", "Screenshot", true],
    ["net.codewhale.computer-use", "Codewhale Computer Use", true],
    ["com.apple.Safari", "Safari", false],
    ["com.tinyspeck.slackmacgap", "Slack", false],
    ["com.apple.Terminal", "Terminal", false],
  ]) {
    assert.equal(ask({ kind: "keep_visible", bundle_id, name }).keep, expected, `keep_visible mismatch for ${bundle_id}`);
  }
});

test("matchesRenderer supports embedded Electron webview side panels while keeping strict identity and geometry guards", () => {
  const ctx = {
    window: { id: 10, x: 200, y: 100, w: 1000, h: 1000 },
    web: { x: 648, y: 180, w: 552, h: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract" },
  };
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "webview"), true);
  assert.equal(matchesRenderer(ctx, { x: 200, y: 100, w: 1000, h: 1000, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "webview"), true);
  assert.equal(matchesRenderer(ctx, { x: 648, y: 180, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "page"), true);
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Other Page", url: "http://127.0.0.1:4173/contract", hidden: false }, "webview"), false);
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/other", hidden: false }, "webview"), false);
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: true }, "webview"), false);
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 552, h: 854, iw: 900, ih: 300, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "webview"), false);
  assert.equal(matchesRenderer(ctx, { x: NaN, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "webview"), false);
  assert.equal(matchesRenderer(ctx, { x: 0, y: 0, w: 0, h: 0, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "page"), false);
  assert.equal(matchesRenderer(ctx, { x: 648, y: 180, w: 276, h: 427, iw: 276, ih: 427, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }, "page"), false);
  const topCtx = {
    window: { id: 11, x: 100, y: 50, w: 1200, h: 800 },
    web: { x: 100, y: 120, w: 1200, h: 730, title: "App", url: "https://example.com" },
  };
  assert.equal(matchesRenderer(topCtx, { x: 100, y: 50, w: 1200, h: 800, iw: 1200, ih: 730, title: "App", url: "https://example.com/", hidden: false }, "page"), true);
});

test("Demo Mode synchronizes second neutral cursor with Chromium/Electron webview hover and click CDP events and falls back cleanly without debug port", async (t) => {
  const http = await import("node:http");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-cdp-"));
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(fakeHelper, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const keys = ["CODEWHALE_CU_STATE_DIR", "CODEWHALE_CU_DEMO_MODE", "CODEWHALE_CU_REDUCE_MOTION", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_AGENT_CURSOR", "CODEWHALE_CU_AGENT"];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  const savedWs = globalThis.WebSocket;
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  process.env.CODEWHALE_CU_REDUCE_MOTION = "0";
  process.env.CODEWHALE_CU_HELPER_BIN = fakeHelper;
  process.env.CODEWHALE_CU_APPROVAL = "standard";

  const mouseEvents = [];
  let serverPort = 0;
  let debugPortEnabled = true;
  const server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { type: "page", id: "shell", title: "OpenClaw", url: "app://openclaw", webSocketDebuggerUrl: `ws://127.0.0.1:${serverPort}/devtools/page/shell` },
        { type: "webview", id: "wv1", title: "Contract Review", url: "http://127.0.0.1:4173/contract", webSocketDebuggerUrl: `ws://127.0.0.1:${serverPort}/devtools/page/wv1` },
      ]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverPort = server.address().port;

  const eventLog = [];
  globalThis.WebSocket = class MockCdpWs {
    constructor(href) {
      this.href = href;
      this.listeners = {};
      queueMicrotask(() => this.emit("open", {}));
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    emit(type, ev) { for (const fn of this.listeners[type] ?? []) fn(ev); }
    close() { queueMicrotask(() => this.emit("close", {})); }
    send(raw) {
      const msg = JSON.parse(raw);
      const isWebview = this.href.endsWith("/wv1");
      let result = {};
      if (msg.method === "Page.getFrameTree") result = { frameTree: { frame: { id: isWebview ? "F_WV" : "F_SHELL", loaderId: "L1" } } };
      else if (msg.method === "Page.createIsolatedWorld") result = { executionContextId: isWebview ? 2 : 1 };
      else if (msg.method === "Runtime.evaluate") {
        const val = isWebview
          ? { x: 0, y: 0, w: 552, h: 854, iw: 552, ih: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract", hidden: false }
          : { x: 200, y: 100, w: 1000, h: 1000, iw: 1000, ih: 1000, title: "OpenClaw", url: "app://openclaw", hidden: false };
        result = { result: { value: JSON.stringify(val) } };
      } else if (msg.method === "Input.dispatchMouseEvent") {
        mouseEvents.push({ at: Date.now(), ...msg.params });
        eventLog.push(`cdp:${msg.params.type}:${Math.round(msg.params.x)},${Math.round(msg.params.y)}`);
      }
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({ id: msg.id, result }) }));
    }
  };

  t.after(async () => {
    clearCdpPool();
    fakeLink.alive = false;
    globalThis.WebSocket = savedWs;
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const cursorCalls = [];
  const axCalls = [];
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    container: false,
    close() {},
    async request(method) {
      if (method === "hello") return { ok: true, agent: 1 };
      if (method === "arm" || method === "intent") return { ok: true, action: 1 };
      if (method === "settle") return { ok: true };
      return { ok: true };
    },
  };
  const webCtx = {
    chromium: true,
    pid: 7777,
    window: { id: 99, x: 200, y: 100, w: 1000, h: 1000 },
    web: { x: 648, y: 180, w: 552, h: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract" },
  };
  const fakeExec = {
    startAgent: () => fakeLink,
    async run(cmd, argv) {
      if (cmd === "/bin/ps") {
        return { code: 0, stdout: debugPortEnabled ? `/Applications/OpenClaw.app/Contents/MacOS/OpenClaw --remote-debugging-port=${serverPort}\n` : `/Applications/OpenClaw.app/Contents/MacOS/OpenClaw\n`, stderr: "" };
      }
      if (cmd === "/usr/sbin/lsof") {
        return { code: 0, stdout: debugPortEnabled ? `p7777\nn127.0.0.1:${serverPort}\n` : "", stderr: "" };
      }
      if (cmd !== fakeHelper) return { code: 0, stdout: "", stderr: "" };
      const req = JSON.parse(argv[0]);
      const { tool, args } = req;
      if (tool === "input_capabilities") {
        return { code: 0, stdout: JSON.stringify({ agent: 1, pid_input: 1, agent_cursor: 1, input_lease: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, window_record: 1, pointer_context: 1, pointer_owner_validation: 1, container: 1 }), stderr: "" };
      }
      if (tool === "app_info") {
        return { code: 0, stdout: JSON.stringify({ found: true, name: "OpenClaw", pid: 7777, bundle_id: "ai.openclaw.app", frontmost: false }), stderr: "" };
      }
      if (tool === "pointer_context") {
        return { code: 0, stdout: JSON.stringify(webCtx), stderr: "" };
      }
      if (tool === "agent_cursor") {
        cursorCalls.push(args);
        eventLog.push(`cursor:${Math.round(args.x)},${Math.round(args.y)}`);
        return { code: 0, stdout: JSON.stringify({ shown: true, glide_ms: args.glide_ms ?? 0 }), stderr: "" };
      }
      if (tool === "perform_action") {
        axCalls.push(args);
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y" }), stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ action_sent: true }), stderr: "" };
    },
    async runInputLease() {
      return {
        receipt: webCtx,
        async send() { return { validated: true }; },
        async release() {},
      };
    },
  };

  const darwin = createDarwin({ exec: fakeExec });
  await darwin.open_application({ name: "OpenClaw" });

  const hover = await darwin.mouse_move({ target: { x: 848, y: 380 } });
  assert.equal(hover.strategy, "chromium-cdp");
  assert.equal(hover.demo_mode, true);
  assert.equal(hover.pointer_moved, false);
  assert.equal(cursorCalls.length, 1);
  assert.equal(cursorCalls[0].demo_mode, true);
  assert.ok(Number.isFinite(cursorCalls[0].from_x) && Number.isFinite(cursorCalls[0].from_y));
  assert.deepEqual(eventLog.slice(0, 2), ["cursor:848,380", "cdp:mouseMoved:200,200"]);

  mouseEvents.length = 0;
  const el = { type: "element", app_ref: { pid: 7777 }, windowIndex: 0, path: [0, 1], role: "AXButton", label: "Accept change", position: { x: 878, y: 400 }, size: { w: 40, h: 40 } };
  const cdpClick = await darwin.left_click({ target: el });
  assert.equal(cdpClick.strategy, "chromium-cdp");
  assert.equal(cdpClick.demo_mode, true);
  assert.equal(cdpClick.pointer_moved, false);
  assert.equal(cursorCalls.length, 2);
  assert.deepEqual(mouseEvents.map((e) => e.type), ["mouseMoved", "mousePressed", "mouseReleased"]);
  assert.equal(mouseEvents[1].x, 250);
  assert.equal(mouseEvents[1].y, 240);
  assert.ok(mouseEvents[2].at - mouseEvents[1].at >= 45, "Demo Mode CDP click should dwell visibly before mouseReleased");

  debugPortEnabled = false;
  clearCdpPool();
  const axFallback = await darwin.left_click({ target: el });
  assert.equal(axFallback.strategy, "a11y");
  assert.equal(axFallback.demo_mode, true);
  assert.equal(axCalls.length, 1);

  debugPortEnabled = true;
  webCtx.web = { x: 700, y: 220, w: 300, h: 200, title: "Inner Iframe", url: "https://embed.example/frame" };
  webCtx.web_chain = [
    webCtx.web,
    { x: 648, y: 180, w: 552, h: 854, title: "Contract Review", url: "http://127.0.0.1:4173/contract" },
  ];
  mouseEvents.length = 0;
  const iframeHover = await darwin.mouse_move({ target: { x: 848, y: 380 } });
  assert.equal(iframeHover.strategy, "chromium-cdp");
  assert.equal(mouseEvents[0].x, 200);
  assert.equal(mouseEvents[0].y, 200);

  fakeLink.alive = false;
  process.env.CODEWHALE_CU_AGENT = "off";
  const directAxClick = await darwin.left_click({ target: el });
  assert.equal(directAxClick.strategy, "a11y");
  assert.equal(axCalls.length, 2);
});

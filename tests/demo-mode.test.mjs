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
  assert.equal(effectiveAgentCursor(), false);
  assert.equal(effectiveContainerMode(), "off");

  process.env.CODEWHALE_CU_UNBRANDED = "0";
  process.env.CODEWHALE_CU_AGENT_CURSOR = "1";
  process.env.CODEWHALE_CU_CONTAINER = "window";
  assert.equal(effectiveUnbranded(), false);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "window");

  delete process.env.CODEWHALE_CU_UNBRANDED;
  delete process.env.CODEWHALE_CU_AGENT_CURSOR;
  delete process.env.CODEWHALE_CU_CONTAINER;
  process.env.CODEWHALE_CU_DEMO_MODE = "0";
  assert.equal(effectiveDemoMode(), false);
  assert.equal(effectiveUnbranded(), false);
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveContainerMode(), "window");

  writeSettings({ demoMode: false });
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  assert.equal(effectiveDemoMode(), true);
  assert.equal(effectiveUnbranded(), true);
  assert.equal(effectiveAgentCursor(), false);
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

test("darwin backend routes Demo Mode actions through humanized foreground HID and preserves explicit activate:false", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-demo-darwin-"));
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(fakeHelper, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const keys = [
    "CODEWHALE_CU_STATE_DIR",
    "CODEWHALE_CU_DEMO_MODE",
    "CODEWHALE_CU_HELPER_BIN",
    "CODEWHALE_CU_AGENT",
    "CODEWHALE_CU_APPROVAL",
    "CODEWHALE_CU_DEMO_CLEAN_STAGE",
  ];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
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
  const fakeExec = {
    async run(cmd, argv) {
      if (cmd !== fakeHelper) return { code: 0, stdout: "", stderr: "" };
      const req = JSON.parse(argv[0]);
      calls.push(req);
      const { tool, args } = req;
      if (tool === "input_capabilities") {
        return { code: 0, stdout: JSON.stringify({ pid_input: 1, agent_cursor: 1, input_lease: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, window_record: 1, hid_pointer: 1, input_owner: 1, window_text_input: 1, container: 1 }), stderr: "" };
      }
      if (tool === "app_info") {
        return { code: 0, stdout: JSON.stringify({ found: true, name: "Notes", pid: 4242, bundle_id: "com.apple.Notes", frontmost: Boolean(args.activate), hidden_apps: args.demo_clean_stage ? 3 : 0 }), stderr: "" };
      }
      if (tool === "resolve_element") {
        return { code: 0, stdout: JSON.stringify({ found: true, element: { role: "AXTextField", label: "Title", position: { x: 200, y: 150 }, size: { w: 200, h: 30 } } }), stderr: "" };
      }
      if (tool === "hid_pointer") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: args.demo_mode ? "hid-demo" : "hid-fallback", demo_mode: Boolean(args.demo_mode), pointer_moved: true }), stderr: "" };
      }
      if (tool === "get_value") {
        return { code: 0, stdout: JSON.stringify({ ok: true, value: fieldValue, role: "AXTextField" }), stderr: "" };
      }
      if (tool === "select_text") {
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "a11y" }), stderr: "" };
      }
      if (tool === "type") {
        fieldValue = args.text;
        return { code: 0, stdout: JSON.stringify({ action_sent: true, chars: args.text.length, strategy: "unicode-events", keyboard_delivery: "foreground-guarded", demo_mode: Boolean(args.demo_mode), verified: true }), stderr: "" };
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
  assert.equal(opened.activate, true);
  assert.equal(opened.demo_mode, true);
  assert.equal(opened.pointer_route, "hid-demo");
  assert.equal(opened.hidden_apps, 3);
  const openInfoCall = calls.find((c) => c.tool === "app_info");
  assert.equal(openInfoCall.args.activate, true);
  assert.equal(openInfoCall.args.demo_clean_stage, true);
  assert.equal(openInfoCall.args.agent_pointer, undefined);

  const elTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 1], role: "AXButton", label: "New Note", position: { x: 100, y: 80 }, size: { w: 40, h: 20 } };
  const clicked = await darwin.left_click({ target: elTarget });
  assert.equal(clicked.demo_mode, true);
  assert.equal(clicked.pointer_moved, true);
  assert.deepEqual(clicked.at, { x: 120, y: 90 });
  const hidClick = calls.filter((c) => c.tool === "hid_pointer").at(-1);
  assert.equal(hidClick.args.demo_mode, true);
  assert.equal(hidClick.args.agent_pointer, undefined);

  const scrolled = await darwin.scroll({ target: { x: 300, y: 300 }, direction: "down", amount: 4 });
  assert.equal(scrolled.demo_mode, true);
  const hidScroll = calls.filter((c) => c.tool === "hid_pointer").at(-1);
  assert.equal(hidScroll.args.demo_mode, true);
  assert.equal(hidScroll.args.steps.length, 4);

  const typed = await darwin.type({ text: "Hello demo" });
  assert.equal(typed.demo_mode, true);
  const typeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(typeCall.args.delivery, "events");
  assert.equal(typeCall.args.foreground_input, true);
  assert.equal(typeCall.args.demo_mode, true);

  fieldValue = "existing";
  const textTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 2], role: "AXTextField", label: "Title" };
  const replaced = await darwin.set_value({ target: textTarget, value: "Fresh title" });
  assert.equal(replaced.demo_mode, true);
  assert.equal(replaced.verified, true);
  assert.equal(replaced.after, "Fresh title");
  assert.ok(calls.some((c) => c.tool === "select_text"));
  const replaceTypeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(replaceTypeCall.args.text, "Fresh title");
  assert.equal(replaceTypeCall.args.demo_mode, true);

  const sliderTarget = { type: "element", app_ref: { pid: 4242 }, windowIndex: 0, path: [0, 3], role: "AXSlider", label: "Volume" };
  const sliderRes = await darwin.set_value({ target: sliderTarget, value: 50 });
  assert.equal(sliderRes.strategy, "a11y");

  const keyRes = await darwin.key({ text: "Return" });
  assert.equal(keyRes.demo_mode, true);
  assert.ok(calls.some((c) => c.lease && c.tool === "key_event" && c.args.foreground_input === true));

  const foreignScrollTarget = { type: "element", app_ref: { pid: 9999 }, windowIndex: 0, path: [0, 1], role: "AXScrollArea", position: { x: 200, y: 200 }, size: { w: 100, h: 100 } };
  await assert.rejects(() => darwin.scroll({ target: foreignScrollTarget, direction: "down", amount: 2 }), /does not belong to the bound application/);

  const bgOpened = await darwin.open_application({ name: "Notes", activate: false });
  assert.equal(bgOpened.activate, false);
  assert.equal(bgOpened.demo_mode, undefined);
  const bgClick = await darwin.left_click({ target: elTarget });
  assert.equal(bgClick.strategy, "a11y");
  assert.equal(bgClick.pointer_moved, false);

  process.env.CODEWHALE_CU_APPROVAL = "strict";
  const strictOpened = await darwin.open_application({ name: "Notes" });
  assert.equal(strictOpened.activate, false);
  assert.equal(strictOpened.demo_mode, undefined);
  await darwin.type({ text: "bg strict" });
  const strictTypeCall = calls.filter((c) => c.tool === "type").at(-1);
  assert.equal(strictTypeCall.args.foreground_input, false);
  assert.equal(strictTypeCall.args.demo_mode, undefined);
});

test("macOS native Demo Mode planners (Bezier glide, trackpad scroll, typing cadence, screen-recorder allowlist) and UI contracts", { skip: process.platform !== "darwin", timeout: 60_000 }, (t) => {
  const controlPanel = fs.readFileSync(path.join(ROOT, "app", "macos", "control-panel.h"), "utf8");
  const launcher = fs.readFileSync(path.join(ROOT, "app", "macos", "launcher.c"), "utf8");
  const winLauncher = fs.readFileSync(path.join(ROOT, "app", "windows", "launcher.cs"), "utf8");

  assert.match(controlPanel, /cuInitialDemoModeSetting/);
  assert.match(controlPanel, /cuStateDemoMode/);
  assert.match(controlPanel, /Demo mode \(human cursor, typing & clean screen\)/);
  assert.match(controlPanel, /sessionCount==0 \|\| self\.demoModeEnabled/);
  assert.match(controlPanel, /\[self sendSettingPatch:@\{@"demoMode":@\(!cur\)\}\]/);
  assert.match(controlPanel, /onDemoModeChange/);
  assert.match(launcher, /self\.controls\.demoModeEnabled/);
  assert.match(winLauncher, /Demo mode \(human cursor, typing & clean screen\)/);
  assert.match(winLauncher, /state\.DemoMode/);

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

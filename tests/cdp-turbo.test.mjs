import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {
  withStepPacing,
  currentStepPacing,
  pacingFromArgs,
  resolveReportMs,
  resolveGlideCapMs,
  shouldPaceDemo,
  noteRecordingActive,
  isRecordingActive,
  clearActiveRecordings,
} from "../src/step-pacing.mjs";
import { chromiumPointer, chromiumInsertText, clearCdpPool } from "../src/backends/darwin-chromium.mjs";
import { create as createDarwin } from "../src/backends/darwin.mjs";
import { handle, closeSession } from "../src/app-handler.mjs";

test("StepPacing controls report_ms, glide cap, recording-aware Demo Mode, and arg stripping", async (t) => {
  const prevAlways = process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE;
  delete process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE;
  clearActiveRecordings();
  t.after(() => {
    clearActiveRecordings();
    if (prevAlways === undefined) delete process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE;
    else process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE = prevAlways;
  });

  assert.deepEqual(currentStepPacing(), { batched: false, postActionWait: "default" });
  assert.equal(resolveReportMs(400), 400);
  assert.equal(resolveGlideCapMs(320), 320);
  assert.equal(shouldPaceDemo(), true);

  withStepPacing({ batched: true }, () => {
    assert.equal(resolveReportMs(400), 0);
    assert.equal(resolveGlideCapMs(320), 90);
    assert.equal(shouldPaceDemo(), false);
    noteRecordingActive("rec-test-1", true);
    assert.equal(isRecordingActive(), true);
    assert.equal(resolveReportMs(400), 0);
    assert.equal(resolveGlideCapMs(320), 320);
    assert.equal(shouldPaceDemo(), true);
    noteRecordingActive("rec-test-1", false);
    assert.equal(isRecordingActive(), false);
    assert.equal(resolveGlideCapMs(320), 90);
    assert.equal(shouldPaceDemo(), false);
    process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE = "1";
    assert.equal(shouldPaceDemo(), true);
    assert.equal(resolveGlideCapMs(320), 320);
    delete process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE;
  });

  withStepPacing({ postActionWait: "none" }, () => {
    assert.equal(resolveReportMs(400), 0);
    assert.equal(resolveGlideCapMs(320), 320);
    assert.equal(shouldPaceDemo(), true);
  });

  const stripped = pacingFromArgs({ target: { x: 1, y: 2 }, _step_pacing: "batched", post_action_wait: "none" });
  assert.deepEqual(stripped.pacing, { batched: true, postActionWait: "none" });
  assert.deepEqual(stripped.cleanArgs, { target: { x: 1, y: 2 } });

  const untouched = pacingFromArgs({ target: { x: 1, y: 2 } });
  assert.equal(untouched.pacing, null);
  assert.deepEqual(untouched.cleanArgs, { target: { x: 1, y: 2 } });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-pacing-handler-"));
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const fakeMod = path.join(dir, "pacing-backend.mjs");
  const stepPacingUrl = new URL("../src/step-pacing.mjs", import.meta.url).href;
  fs.writeFileSync(fakeMod, `
import { currentStepPacing } from ${JSON.stringify(stepPacingUrl)};
export function create() {
  return {
    left_click: async (args) => ({
      ok: true,
      action_sent: true,
      received_keys: Object.keys(args).sort(),
      pacing: currentStepPacing(),
    }),
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = fakeMod;
  t.after(async () => {
    await closeSession("pacing-sess").catch(() => {});
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND;
    else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const rep = await handle({
    tool: "left_click",
    sessionId: "pacing-sess",
    args: { target: { type: "coordinate", x: 10, y: 20 }, _step_pacing: "batched", post_action_wait: "none" },
  });
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.data.received_keys, ["target"]);
  assert.deepEqual(rep.data.pacing, { batched: true, postActionWait: "none" });
});

test("CdpTargetPool caches endpoints per pid, reuses WS/isolatedWorld, validates once per gesture, recovers on navigation/close, and supports chromiumInsertText", async (t) => {
  const savedWs = globalThis.WebSocket;
  let serverPort = 0;
  let listCalls = 0;
  let listFailOnce = false;
  let targetMissOnce = false;

  const server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      listCalls += 1;
      if (listFailOnce) {
        listFailOnce = false;
        res.writeHead(503);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      if (targetMissOnce) {
        targetMissOnce = false;
        res.end(JSON.stringify([]));
        return;
      }
      res.end(JSON.stringify([
        { type: "page", id: "p1", title: "Demo App", url: "http://127.0.0.1:3000/app", webSocketDebuggerUrl: `ws://127.0.0.1:${serverPort}/devtools/page/p1` },
      ]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverPort = server.address().port;

  let wsOpens = 0;
  let worldCreates = 0;
  let evalCalls = 0;
  const openSockets = [];
  const dispatchedInputs = [];

  globalThis.WebSocket = class MockCdpSocket {
    constructor(href) {
      this.href = href;
      this.listeners = {};
      wsOpens += 1;
      openSockets.push(this);
      queueMicrotask(() => this.emit("open", {}));
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    emit(type, ev) { for (const fn of this.listeners[type] ?? []) fn(ev); }
    close() { queueMicrotask(() => this.emit("close", {})); }
    pushEvent(method, params = {}) {
      this.emit("message", { data: JSON.stringify({ method, params }) });
    }
    send(raw) {
      const msg = JSON.parse(raw);
      let result = {};
      if (msg.method === "Page.getFrameTree") {
        result = { frameTree: { frame: { id: "F1", loaderId: "L1" } } };
      } else if (msg.method === "Page.createIsolatedWorld") {
        worldCreates += 1;
        result = { executionContextId: worldCreates };
      } else if (msg.method === "Runtime.evaluate") {
        evalCalls += 1;
        result = {
          result: {
            value: JSON.stringify({
              x: 100, y: 100, w: 900, h: 700, iw: 900, ih: 700,
              title: "Demo App", url: "http://127.0.0.1:3000/app", hidden: false,
            }),
          },
        };
      } else if (msg.method === "Input.dispatchMouseEvent" || msg.method === "Input.insertText" || msg.method === "Input.dispatchKeyEvent") {
        dispatchedInputs.push({ method: msg.method, params: msg.params });
      }
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({ id: msg.id, result }) }));
    }
  };

  t.after(async () => {
    clearCdpPool();
    globalThis.WebSocket = savedWs;
    await new Promise((resolve) => server.close(resolve));
  });

  let psCount = 0;
  let lsofCount = 0;
  const makeRun = () => async (cmd) => {
    if (cmd === "/bin/ps") {
      psCount += 1;
      return { code: 0, stdout: `/Applications/Demo.app/Contents/MacOS/Demo --remote-debugging-port=${serverPort}\n`, stderr: "" };
    }
    if (cmd === "/usr/sbin/lsof") {
      lsofCount += 1;
      return { code: 0, stdout: `p8888\nn127.0.0.1:${serverPort}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  const runA = makeRun();
  const context = {
    chromium: true,
    pid: 8888,
    window: { id: 42, x: 100, y: 100, w: 900, h: 700 },
    web: { x: 100, y: 100, w: 900, h: 700, title: "Demo App", url: "http://127.0.0.1:3000/app" },
  };
  let validateCount = 0;
  const validate = async () => { validateCount += 1; };

  const clickSteps = (x, y) => [
    { type: 5, x, y, button: 0 },
    { type: 1, x, y, button: 0, clicks: 1 },
    { type: 2, x, y, button: 0, clicks: 1 },
  ];

  for (let i = 0; i < 3; i += 1) {
    const r = await chromiumPointer(context, clickSteps(300 + i * 20, 250), { run: runA, validate });
    assert.equal(r.action_sent, true);
  }
  assert.equal(psCount, 1, "endpoint cache should avoid repeat /bin/ps spawns");
  assert.equal(lsofCount, 1, "endpoint cache should avoid repeat /usr/sbin/lsof spawns");
  assert.equal(wsOpens, 1, "WS channel should be reused across clicks");
  assert.equal(worldCreates, 1, "isolatedWorld should be reused across clicks");
  assert.equal(evalCalls, 3, "Runtime.evaluate should run once per gesture, not per substep");
  assert.equal(validateCount, 3, "validate() should run once per gesture, not per substep");

  openSockets[0].pushEvent("Page.frameNavigated", { frame: { id: "F1" } });
  await new Promise((r) => setTimeout(r, 10));
  const afterNav = await chromiumPointer(context, clickSteps(320, 260), { run: runA, validate });
  assert.equal(afterNav.action_sent, true);
  assert.equal(worldCreates, 2, "frameNavigated should invalidate isolated world and recreate it cleanly on the pooled socket");
  assert.equal(wsOpens, 1, "frameNavigated keeps the healthy socket open");

  openSockets[openSockets.length - 1].emit("close", {});
  await new Promise((r) => setTimeout(r, 10));
  const afterClose = await chromiumPointer(context, clickSteps(330, 270), { run: runA, validate });
  assert.equal(afterClose.action_sent, true);
  assert.equal(wsOpens, 2, "socket close should evict and reconnect cleanly");

  listFailOnce = true;
  const afterFetchFail = await chromiumPointer(context, clickSteps(340, 280), { run: runA, validate });
  assert.equal(afterFetchFail.action_sent, true);
  assert.equal(psCount, 2, "fetch failure should invalidate endpoint cache and rediscover once");

  targetMissOnce = true;
  const afterTargetMiss = await chromiumPointer(context, clickSteps(350, 290), { run: runA, validate });
  assert.equal(afterTargetMiss.action_sent, true);
  assert.equal(psCount, 3, "target miss should invalidate endpoint cache and retry fresh once");

  dispatchedInputs.length = 0;
  const fastType = await chromiumInsertText(context, "hello turbo", { run: runA, paced: false });
  assert.equal(fastType.action_sent, true);
  assert.equal(fastType.strategy, "chromium-cdp");
  assert.equal(fastType.paced, false);
  assert.deepEqual(dispatchedInputs, [{ method: "Input.insertText", params: { text: "hello turbo" } }]);

  dispatchedInputs.length = 0;
  const pacedType = await chromiumInsertText(context, "hi\n", { run: runA, paced: true });
  assert.equal(pacedType.action_sent, true);
  assert.equal(pacedType.strategy, "chromium-cdp");
  assert.equal(pacedType.paced, true);
  assert.equal(dispatchedInputs.filter((d) => d.method === "Input.dispatchKeyEvent" && (d.params.type === "keyDown" || d.params.type === "rawKeyDown")).length, 3);
  assert.equal(dispatchedInputs.some((d) => d.params.key === "Enter"), true);

  const runB = makeRun();
  const isolated = await chromiumPointer(context, clickSteps(360, 300), { run: runB, validate });
  assert.equal(isolated.action_sent, true);
  assert.equal(psCount, 4, "distinct run functions must not leak pooled endpoints");
});

test("darwin nativeRpc skips duplicate pointer_context and bg_pointer spawn, and paces Demo Mode only when recording", async (t) => {
  const savedWs = globalThis.WebSocket;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-darwin-turbo-"));
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(
    fakeHelper,
    `#!${process.execPath}\nconst fs = require("node:fs");\nconst req = JSON.parse(process.argv[2] || "{}");\nif (req.tool === "record") {\n  fs.writeFileSync(req.args.file, Buffer.from("fake-mov"));\n  process.stdout.write(JSON.stringify({ ready: true }) + "\\n");\n  const done = () => process.exit(0);\n  process.on("SIGTERM", done);\n  process.on("SIGINT", done);\n  process.stdin.resume();\n  process.stdin.on("end", done);\n} else {\n  process.stdout.write("{}\\n");\n}\n`,
    { mode: 0o755 },
  );
  const keys = [
    "CODEWHALE_CU_STATE_DIR",
    "CODEWHALE_CU_RECORDINGS_DIR",
    "CODEWHALE_CU_DEMO_MODE",
    "CODEWHALE_CU_AGENT_CURSOR",
    "CODEWHALE_CU_REDUCE_MOTION",
    "CODEWHALE_CU_HELPER_BIN",
    "CODEWHALE_CU_APPROVAL",
    "CODEWHALE_CU_DEMO_ALWAYS_PACE",
  ];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = dir;
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  process.env.CODEWHALE_CU_REDUCE_MOTION = "0";
  process.env.CODEWHALE_CU_HELPER_BIN = fakeHelper;
  process.env.CODEWHALE_CU_APPROVAL = "standard";

  let serverPort = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([
        { type: "page", id: "shell", title: "DemoShell", url: "http://127.0.0.1:4173/app", webSocketDebuggerUrl: `ws://127.0.0.1:${serverPort}/devtools/page/shell` },
      ]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverPort = server.address().port;

  globalThis.WebSocket = class MockSocket {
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
      let result = {};
      if (msg.method === "Page.getFrameTree") result = { frameTree: { frame: { id: "F1", loaderId: "L1" } } };
      else if (msg.method === "Page.createIsolatedWorld") result = { executionContextId: 1 };
      else if (msg.method === "Runtime.evaluate") {
        result = { result: { value: JSON.stringify({ x: 200, y: 100, w: 1000, h: 800, iw: 1000, ih: 800, title: "DemoShell", url: "http://127.0.0.1:4173/app", hidden: false }) } };
      }
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({ id: msg.id, result }) }));
    }
  };

  let pointerCtxCalls = 0;
  let leaseSpawns = 0;
  const settleReportMs = [];
  const glideValues = [];

  const capsData = {
    input_lease: 1,
    background_focus_guard: 1,
    agent_cursor: 1,
    recording_cursor_capture: 1,
    record_owner_pipe: 1,
    pointer_context: 1,
    window_record: 1,
  };

  const fakeLink = {
    alive: true,
    nativeRpc: true,
    container: false,
    close() { this.alive = false; },
    async request(method, payload) {
      if (method === "hello") return { ok: true, agent: 1, native_rpc: 1 };
      if (method === "arm" || method === "intent") return { ok: true, action: "act-1" };
      if (method === "settle") {
        settleReportMs.push(payload?.report_ms);
        return { ok: true, deferred: payload?.report_ms === 0, new_windows: [], earlier_new_windows: [] };
      }
      if (method === "execute") {
        const tool = payload?.tool;
        const reqArgs = payload?.args ?? {};
        if (tool === "input_capabilities") return { ok: true, data: capsData };
        if (tool === "app_info") {
          return { ok: true, data: { found: true, pid: 9999, name: "DemoShell", bundle_id: "com.demo.shell", windows: [{ id: 77, cg_window_id: 77, capturable: true }] } };
        }
        if (tool === "window_info") {
          return { ok: true, data: { found: true, pid: 9999, window_id: 77, cg_window_id: 77, points: { x: 200, y: 100, w: 1000, h: 800 } } };
        }
        if (tool === "pointer_context") {
          pointerCtxCalls += 1;
          return {
            ok: true,
            data: {
              chromium: true,
              pid: 9999,
              window: { id: 77, x: 200, y: 100, w: 1000, h: 800 },
              web: { x: 200, y: 100, w: 1000, h: 800, title: "DemoShell", url: "http://127.0.0.1:4173/app" },
            },
          };
        }
        if (tool === "agent_cursor") {
          if (reqArgs.glide_ms != null) glideValues.push(reqArgs.glide_ms);
          return { ok: true, data: { ok: true } };
        }
        if (tool === "displays" || tool === "list_displays") {
          return { ok: true, data: [{ index: 1, id: 1, points: { x: 0, y: 0, w: 1440, h: 900 }, scale: 2, main: true }] };
        }
        return { ok: true, data: { ok: true, action_sent: true } };
      }
      return { ok: true };
    },
  };

  const fakeExec = {
    startAgent: () => fakeLink,
    async run(cmd, argv) {
      if (cmd === "/bin/ps") return { code: 0, stdout: `/Applications/DemoShell.app/Contents/MacOS/DemoShell --remote-debugging-port=${serverPort}\n`, stderr: "" };
      if (cmd === "/usr/sbin/lsof") return { code: 0, stdout: `p9999\nn127.0.0.1:${serverPort}\n`, stderr: "" };
      if (cmd === fakeHelper) {
        const req = JSON.parse(argv[0]);
        if (req.tool === "input_capabilities") return { code: 0, stdout: JSON.stringify(capsData), stderr: "" };
        if (req.tool === "app_info") return { code: 0, stdout: JSON.stringify({ found: true, pid: 9999, name: "DemoShell", bundle_id: "com.demo.shell", windows: [{ id: 77, cg_window_id: 77, capturable: true }] }), stderr: "" };
        if (req.tool === "window_info") return { code: 0, stdout: JSON.stringify({ found: true, pid: 9999, window_id: 77, cg_window_id: 77, points: { x: 200, y: 100, w: 1000, h: 800 } }), stderr: "" };
        if (req.tool === "displays" || req.tool === "list_displays") return { code: 0, stdout: JSON.stringify([{ index: 1, id: 1, points: { x: 0, y: 0, w: 1440, h: 900 }, scale: 2, main: true }]), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    },
    async runInputLease() {
      leaseSpawns += 1;
      throw new Error("should not spawn nativeLease when nativeRpc is active");
    },
  };

  const backend = createDarwin({ exec: fakeExec });
  t.after(async () => {
    await backend.closeSession?.().catch(() => {});
    clearCdpPool();
    clearActiveRecordings();
    globalThis.WebSocket = savedWs;
    await new Promise((resolve) => server.close(resolve));
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await backend.open_application({ name: "DemoShell" });
  pointerCtxCalls = 0;
  settleReportMs.length = 0;
  glideValues.length = 0;

  const r1 = await backend.left_click({ target: { type: "coordinate", x: 500, y: 400 }, _step_pacing: "batched" });
  assert.equal(r1.action_sent, true);
  assert.equal(pointerCtxCalls, 1, "pointer_context must only be fetched once per click");
  assert.equal(leaseSpawns, 0, "nativeRpc must not spawn bg_pointer lease");
  assert.equal(settleReportMs.at(-1), 0, "batched click must settle with report_ms: 0");
  assert.ok(glideValues.length > 0 && Math.max(...glideValues) <= 90, `batched non-recording glide should be capped <= 90ms, got ${JSON.stringify(glideValues)}`);

  let started = null;
  if (process.platform !== "win32") {
    started = await backend.recordingStart({ fps: 30 });
    assert.ok(started.id);
    assert.equal(isRecordingActive(), true);
  } else {
    noteRecordingActive("win-sim", true);
  }

  glideValues.length = 0;
  const r2 = await backend.left_click({ target: { type: "coordinate", x: 950, y: 650 }, _step_pacing: "batched" });
  assert.equal(r2.action_sent, true);
  assert.ok(glideValues.some((g) => g > 90), `active recording should keep full Demo Mode glide > 90ms, got ${JSON.stringify(glideValues)}`);

  if (started) {
    const stopped = await backend.recordingStop({ id: started.id });
    assert.ok(stopped.file);
    assert.equal(isRecordingActive(), false);
  } else {
    noteRecordingActive("win-sim", false);
  }

  glideValues.length = 0;
  const r3 = await backend.left_click({ target: { type: "coordinate", x: 250, y: 150 }, _step_pacing: "batched" });
  assert.equal(r3.action_sent, true);
  assert.ok(glideValues.length > 0 && Math.max(...glideValues) <= 90, `post-recording batched glide should return to <= 90ms, got ${JSON.stringify(glideValues)}`);
});

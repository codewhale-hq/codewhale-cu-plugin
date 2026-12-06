import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";
import { TOOLS } from "../src/tools.mjs";
import { replaceMacBundle } from "../app/install-macos.mjs";
import { APP_VERSION, appRequest, appSessionRequest, getLocalSessionEpoch, onAppSessionReconnect } from "../src/app-socket.mjs";
import { createBridgeServer } from "../src/bridge-server.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-hardening-"));
const prevStateDir = process.env.CODEWHALE_CU_STATE_DIR;
process.env.CODEWHALE_CU_STATE_DIR = tmpRoot;
after(() => {
  if (prevStateDir === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
  else process.env.CODEWHALE_CU_STATE_DIR = prevStateDir;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const { create: createDarwin, nativeErrorCode } = await import("../src/backends/darwin.mjs");
const consent = await import("../src/consent.mjs");
const { handle: handleApp, controlStatus, unparkSession, liveFrameSession, closeSession } = await import("../src/app-handler.mjs");

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function endpoint(name) {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\cu-v0171-${process.pid}-${name}-${Date.now()}`
    : path.join(tmpRoot, `${name}-${Date.now()}.sock`);
}

function saveEnv(t, keys) {
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

test("never-takeover canForegroundFallback, HID virtual-bounds guard, and foreground yield_gap_ms default", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_ALLOW_TAKEOVER", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_YIELD_GAP_MS", "CODEWHALE_CU_CONTAINER"]);
  const fakeBin = path.join(tmpRoot, "fake-bin-takeover");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  delete process.env.CODEWHALE_CU_YIELD_GAP_MS;
  delete process.env.CODEWHALE_CU_CONTAINER;

  const sid = `takeover-${Date.now()}`;
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd) => {
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1 };
      if (cmd === "container_park") {
        return {
          ok: true,
          parked: true,
          mode: "virtual",
          window_id: 7101,
          virtual_display_id: 7,
          virtual_bounds: { x: 2560, y: 1440, w: 1440, h: 900 },
        };
      }
      if (cmd === "container_unpark") return { ok: true, restored: [{ window_id: 7101, pid: 501, restored: true, removed: true, kept: false }], virtual_display_active: false };
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: 7101, pid: 501 };
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => {
    fakeLink.alive = false;
    consent.withSession(sid, () => consent.dropSession("local"));
  });

  const seen = [];
  let failBg = true;
  const backend = createDarwin({
    exec: {
      startAgent: () => fakeLink,
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1, input_lease: 1 }), stderr: "" };
        }
        if (req.tool === "app_info") {
          return { code: 0, stdout: JSON.stringify({ found: true, name: "ElectronApp", pid: 501, bundle_id: "com.test.electron", frontmost: req.args.activate === true }), stderr: "" };
        }
        if ((req.tool === "hit_test" || req.tool === "bg_pointer") && failBg) {
          return { code: 1, stdout: "", stderr: "chromium_pointer_unavailable: no debug port" };
        }
        if (req.tool === "bg_key" && failBg) {
          return { code: 1, stdout: "", stderr: "key_window_unconfirmed: not key" };
        }
        if (req.tool === "hid_pointer") {
          return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "hid-fallback" }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed" }), stderr: "" };
      },
      runInputLease: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        return { receipt: { action_sent: true }, release: async () => {} };
      },
    },
  });

  await consent.withSession(sid, async () => {
    await backend.open_application({ name: "ElectronApp", activate: false });

    consent.recordForeground("local", "allow", { remember: false });
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 2600, y: 1500 } }), (e) => e.code === "chromium_pointer_unavailable");
    await assert.rejects(() => backend.key({ text: "cmd+s" }), (e) => e.code === "key_window_unconfirmed");
    assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

    process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1";
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 2600, y: 1500 } }), (e) => e.code === "chromium_pointer_unavailable");
    assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

    await backend.unparkContainer();
    const fallbackClick = await backend.left_click({ target: { type: "coordinate", x: 100, y: 100 } });
    assert.equal(fallbackClick.strategy, "hid-fallback");
    const hidReq = seen.findLast((r) => r.tool === "hid_pointer");
    assert.equal(hidReq.args.yield_gap_ms, 450);

    delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
    await backend.open_application({ name: "ElectronApp", activate: true });
    const fgClick = await backend.left_click({ target: { type: "coordinate", x: 120, y: 120 } });
    assert.equal(fgClick.strategy, "hid-fallback");
    assert.equal(seen.findLast((r) => r.tool === "hid_pointer").args.yield_gap_ms, 450);

    failBg = false;
    await backend.open_application({ name: "ElectronApp", activate: false });
    await backend.type({ text: "bg" });
    assert.equal(seen.findLast((r) => r.tool === "type").args.yield_gap_ms, 0);
  });
});

test("preferred_window_id, window_index, openApplication reuse/switch/activate/retry, and element bound fallback", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_CONTAINER", "CODEWHALE_CU_RECORDINGS_DIR"]);
  const fakeBin = path.join(tmpRoot, "fake-bin-multiwin");
  const shotSrc = path.join(tmpRoot, "one.png");
  fs.writeFileSync(fakeBin, "");
  fs.writeFileSync(shotSrc, PNG_1X1);
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = path.join(tmpRoot, "rec-multi");
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_CONTAINER;

  const agentReqs = [];
  let parkAttemptsFor502 = 0;
  let linkGen = 0;
  let currentLink = null;
  function makeLink() {
    linkGen += 1;
    const myGen = linkGen;
    const link = {
      alive: true,
      nativeRpc: false,
      request: async (cmd, payload) => {
        agentReqs.push({ gen: myGen, cmd, payload });
        if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1, stream_frame: 1 };
        if (cmd === "container_park") {
          if (payload.pid === 502 && parkAttemptsFor502++ === 0) {
            return { ok: true, parked: false, window_id: 0, reason: "no_window" };
          }
          const wid = payload.pid === 501 ? 13881 : 13992;
          return {
            ok: true,
            parked: true,
            mode: "virtual",
            window_id: wid,
            virtual_display_id: 9,
            virtual_bounds: { x: 2560, y: 1440, w: 1440, h: 900 },
          };
        }
        if (cmd === "container_unpark") {
          return { ok: true, restored: [{ window_id: payload.window_id || 13881, pid: payload.pid, restored: false, removed: true, kept: false }], virtual_display_active: true };
        }
        if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
        if (cmd === "capture") {
          fs.writeFileSync(payload.file, PNG_1X1);
          return { ok: true, route: "sck" };
        }
        if (cmd === "stream_frame") {
          return { ok: true, data: PNG_1X1.toString("base64"), mime: "image/png", pixels: { w: 1, h: 1 }, window_id: payload.window_id, parked: true, virtual_display_id: 9, streaming: true };
        }
        return { ok: true };
      },
      close: () => { link.alive = false; },
    };
    currentLink = link;
    return link;
  }
  t.after(() => { if (currentLink) currentLink.alive = false; });

  const nativeCalls = [];
  const backend = createDarwin({
    exec: {
      startAgent: () => makeLink(),
      run: async (cmd, argv) => {
        if (cmd === "screencapture") {
          fs.copyFileSync(shotSrc, argv.at(-1));
          return { code: 0, stdout: "", stderr: "" };
        }
        const req = JSON.parse(argv[0]);
        nativeCalls.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, window_ocr: 1, record_owner_pipe: 1 }), stderr: "" };
        }
        if (req.tool === "displays") {
          return { code: 0, stdout: JSON.stringify([{ index: 1, id: 1, scale: 1, points: { x: 0, y: 0, w: 1440, h: 900 } }]), stderr: "" };
        }
        if (req.tool === "app_info") {
          const ref = req.args.app_ref ?? {};
          if (ref.pid === 502 || ref.name === "AppB") {
            return { code: 0, stdout: JSON.stringify({ found: true, name: "AppB", pid: 502, bundle_id: "com.test.b", frontmost: req.args.activate === true }), stderr: "" };
          }
          return { code: 0, stdout: JSON.stringify({ found: true, name: "AppA", pid: 501, bundle_id: "com.test.a", frontmost: req.args.activate === true }), stderr: "" };
        }
        if (req.tool === "window_info") {
          return { code: 0, stdout: JSON.stringify({ window_id: 13881, window_index: 1, pid: 501, name: "AppA", points: { x: 2600, y: 1500, w: 800, h: 600 } }), stderr: "" };
        }
        if (req.tool === "get_app_state") {
          return { code: 0, stdout: JSON.stringify({ found: true, pid: 501, name: "AppA", bundle_id: "com.test.a", elements: [] }), stderr: "" };
        }
        if (req.tool === "recognize_text") {
          return { code: 0, stdout: JSON.stringify({ status: "ok", pixels: { w: 1, h: 1 }, blocks: [] }), stderr: "" };
        }
        if (req.tool === "set_window_frame") {
          return { code: 0, stdout: JSON.stringify({ verified: true, after: req.args.frame }), stderr: "" };
        }
        if (req.tool === "kill_app") {
          return { code: 0, stdout: JSON.stringify({ killed: req.args.name !== "UnsavedApp", pid: 501, name: req.args.name || "AppA" }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ found: true, action_sent: true, value: "ok", element: { role: "AXTextField", label: "x" } }), stderr: "" };
      },
    },
  });

  await assert.rejects(() => backend.focus({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" } }), /bound application/);
  await assert.rejects(() => backend.get_value({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" } }), /bound application/);
  await assert.rejects(() => backend.select_text({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" }, text_range: [0, 1] }), /bound application/);
  await assert.rejects(() => backend.perform_action({ target: { type: "element", windowIndex: 0, path: [0], role: "AXButton" }, action: "AXPress" }), /bound application/);
  await assert.rejects(() => backend.screenshot({ window_id: 0 }), (err) => err.code === "bad_args");
  await assert.rejects(() => backend.screenshot({ window_id: 0, display: 1 }), (err) => err.code === "bad_args");

  await backend.focus({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField", app_ref: { pid: 502 } } });
  assert.equal(nativeCalls.findLast((c) => c.tool === "focus_element").args.target.app_ref?.pid, 502);
  await backend.select_text({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField", app_ref: { pid: 502 } }, text_range: [0, 1] });
  assert.equal(nativeCalls.findLast((c) => c.tool === "select_text").args.target.app_ref?.pid, 502);
  await backend.perform_action({ target: { type: "element", windowIndex: 0, path: [0], role: "AXButton", app_ref: { pid: 502 } }, action: "AXPress" });
  assert.equal(nativeCalls.findLast((c) => c.tool === "perform_action").args.target.app_ref?.pid, 502);

  const firstOpen = await backend.open_application({ name: "AppA", activate: false });
  assert.equal(firstOpen.container?.window_id, 13881);

  agentReqs.length = 0;
  const rebindSame = await backend.open_application({ name: "AppA", activate: false });
  assert.equal(rebindSame.container?.window_id, 13881);
  assert.equal(agentReqs.some((r) => r.cmd === "container_unpark"), false);
  assert.equal(agentReqs.find((r) => r.cmd === "container_park")?.payload?.window_id, 13881);

  const shot = await backend.screenshot({});
  assert.equal(shot.window_index, 1);
  assert.equal(nativeCalls.findLast((c) => c.tool === "window_info").args.preferred_window_id, 13881);

  await backend.get_app_state({ include_ocr: true });
  assert.equal(nativeCalls.findLast((c) => c.tool === "window_info").args.preferred_window_id, 13881);

  const siblingMove = await backend.set_window_frame({ window_id: 2, frame: { x: 100, y: 100, w: 800, h: 600 } });
  assert.equal(siblingMove.parked_clamped, undefined);
  assert.deepEqual(nativeCalls.findLast((c) => c.tool === "set_window_frame").args.frame, { x: 100, y: 100, w: 800, h: 600 });

  const clamped = await backend.set_window_frame({ window_id: 13881, frame: { x: 100, y: 100, w: 800, h: 600 } });
  assert.equal(clamped.parked_clamped, true);
  const frameSent = nativeCalls.findLast((c) => c.tool === "set_window_frame").args.frame;
  assert.ok(frameSent.x >= 2560 && frameSent.x + frameSent.w <= 2560 + 1440);
  assert.ok(frameSent.y >= 1440 && frameSent.y + frameSent.h <= 1440 + 900);

  await backend.resolve_element({ windowIndex: 0, path: [0] });
  assert.equal(nativeCalls.findLast((c) => c.tool === "resolve_element").args.app_ref?.pid, 501);
  await backend.focus({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" } });
  assert.equal(nativeCalls.findLast((c) => c.tool === "focus_element").args.target.app_ref?.pid, 501);
  await backend.get_value({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" } });
  assert.equal(nativeCalls.findLast((c) => c.tool === "get_value").args.target.app_ref?.pid, 501);
  await backend.select_text({ target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField" }, text_range: [0, 1] });
  assert.equal(nativeCalls.findLast((c) => c.tool === "select_text").args.target.app_ref?.pid, 501);
  await backend.perform_action({ target: { type: "element", windowIndex: 0, path: [0], role: "AXButton" }, action: "AXPress" });
  assert.equal(nativeCalls.findLast((c) => c.tool === "perform_action").args.target.app_ref?.pid, 501);

  const unparkRemoved = await backend.unparkContainer();
  assert.equal(unparkRemoved.stillParked, false);
  assert.equal(unparkRemoved.unparked, true);

  await backend.open_application({ name: "AppA", activate: false });
  agentReqs.length = 0;
  const switched = await backend.open_application({ name: "AppB", activate: false });
  assert.equal(switched.container?.window_id, 13992);
  assert.equal(parkAttemptsFor502, 2);
  assert.ok(agentReqs.some((r) => r.cmd === "container_unpark" && r.payload.pid === 501 && r.payload.keep_display === true));

  agentReqs.length = 0;
  await backend.open_application({ name: "AppB", activate: true });
  assert.ok(agentReqs.some((r) => r.cmd === "container_unpark" && r.payload.pid === 502));

  await backend.open_application({ name: "AppA", activate: false });
  currentLink.alive = false;
  const statusAfterAgentRestart = await backend.containerStatus();
  assert.equal(statusAfterAgentRestart.virtual_display_active, false);

  await backend.open_application({ name: "AppA", activate: false });
  const unsaved = await backend.kill_app({ name: "UnsavedApp" });
  assert.equal(unsaved.killed, false);
  const frameStillBound = await backend.liveFrame();
  assert.equal(frameStillBound.target?.pid, 501);

  await backend.kill_app({ pid: 501 });
  const sessionsAfterKill = await backend.list_sessions();
  assert.equal(sessionsAfterKill.sessions[0].target, null);
});

test("liveFrame propagates screen_locked/screen_recording_missing and reports target_exited when bound PID dies", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_CONTAINER"]);
  const fakeBin = path.join(tmpRoot, "fake-bin-liveframe");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_CONTAINER;

  assert.equal(nativeErrorCode("screen_recording_missing: Screen Recording permission is missing"), "screen_recording_missing");

  let streamReply = { ok: false, error: "screen_locked" };
  let pidAlive = true;
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd) => {
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1, stream_frame: 1 };
      if (cmd === "container_park") return { ok: true, parked: true, mode: "virtual", window_id: 7301, virtual_display_id: 8 };
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: 7301, pid: 601 };
      if (cmd === "stream_frame") return streamReply;
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => { fakeLink.alive = false; });

  const backend = createDarwin({
    exec: {
      startAgent: () => fakeLink,
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        if (req.tool === "app_info") {
          if (!pidAlive) return { code: 1, stdout: "", stderr: "application not found" };
          return { code: 0, stdout: JSON.stringify({ found: true, name: "LiveApp", pid: 601, bundle_id: "com.test.live", frontmost: false }), stderr: "" };
        }
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    },
  });

  await backend.open_application({ name: "LiveApp", activate: false });
  await assert.rejects(() => backend.liveFrame(), (e) => e.code === "screen_locked");

  streamReply = { ok: false, error: "screen_recording_missing: grant Screen Recording" };
  await assert.rejects(() => backend.liveFrame(), (e) => e.code === "screen_recording_missing");

  streamReply = { ok: false, error: "frame_unavailable" };
  pidAlive = false;
  const exited = await backend.liveFrame();
  assert.equal(exited.ok, true);
  assert.equal(exited.target_exited, true);
  assert.equal(exited.target, null);
  assert.equal(exited.data_url, null);
  assert.equal((await backend.list_sessions()).sessions[0].target, null);
});

test("daemon stop_session sharing_stopped, resume recovery, ui_live_frame exemption, FD3 trust gate, and clean SIGTERM shutdown", { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "daemon-"));
  const sock = process.platform === "win32" ? endpoint("daemon-fd3") : path.join(dir, "app.sock");
  const log = path.join(dir, "calls.jsonl");
  const env = {
    ...process.env,
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_APP_SOCKET: sock,
    CODEWHALE_CU_APP_WARM: "off",
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests/fixtures/session-backend.mjs"),
    CU_SESSION_CALLS: log,
    CODEWHALE_CU_CONTROL_FD: "3",
  };
  const daemon = spawn(process.execPath, [path.join(ROOT, "app/daemon.mjs")], { env, stdio: ["ignore", "ignore", "pipe", "overlapped"] });
  let stderr = "";
  daemon.stderr.on("data", (d) => { stderr += d; });
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  const prevSock = process.env.CODEWHALE_CU_APP_SOCKET;
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  const openSockets = [];
  t.after(async () => {
    if (prevSock === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSock;
    for (const s of openSockets) s.destroy();
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([exited, delay(3_000)]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let fdBuf = "";
  const pendingCtrl = new Map();
  let seq = 0;
  daemon.stdio[3].setEncoding("utf8");
  daemon.stdio[3].on("data", (chunk) => {
    fdBuf += chunk;
    let nl;
    while ((nl = fdBuf.indexOf("\n")) >= 0) {
      const line = fdBuf.slice(0, nl);
      fdBuf = fdBuf.slice(nl + 1);
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && pendingCtrl.has(msg.id)) {
          pendingCtrl.get(msg.id)(msg);
          pendingCtrl.delete(msg.id);
        }
      } catch {}
    }
  });
  const sendCtrl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pendingCtrl.delete(id); reject(new Error(`FD3 timeout: ${payload.command}`)); }, 5_000);
    pendingCtrl.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdio[3].write(JSON.stringify({ id, ...payload }) + "\n");
  });

  await Promise.all([
    sendCtrl({ command: "host_trust_state", hosts: [] }),
    sendCtrl({ command: "capabilities", consent: 1, hostTrust: 1 }),
  ]);

  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, "app-run.json")); i += 1) await delay(25);
  assert.ok(fs.existsSync(path.join(dir, "app-run.json")), `daemon did not listen: ${stderr}`);

  const opened = await appRequest({ tool: "open_session", sessionId: "s-share" }, { keepOpen: true, timeoutMs: 5_000 });
  openSockets.push(opened.socket);
  assert.equal(opened.reply.ok, true);
  assert.equal(opened.reply.hostTrustProtocol, 1);
  const token = opened.reply.leaseToken;

  await sendCtrl({ command: "stop_session", sessionId: "s-share", reason: "user_stopped_sharing" });
  const afterShareStop = await appRequest({ tool: "type", args: { text: "x" }, sessionId: "s-share", leaseToken: token });
  assert.equal(afterShareStop.ok, false);
  assert.equal(afterShareStop.error.code, "sharing_stopped");

  const liveAfterShareStop = await appRequest({ tool: "ui_live_frame", sessionId: "s-share", leaseToken: token });
  assert.equal(liveAfterShareStop.ok, true);
  assert.equal(liveAfterShareStop.stopped, true);
  assert.equal(liveAfterShareStop.error_code, "sharing_stopped");

  await sendCtrl({ command: "stop" });
  const liveAfterGlobalStop = await appRequest({ tool: "ui_live_frame", sessionId: "s-share", leaseToken: token });
  assert.equal(liveAfterGlobalStop.ok, true);
  assert.equal(liveAfterGlobalStop.stopped, true);

  await sendCtrl({ command: "resume" });
  const afterResume = await appRequest({ tool: "get_app_state", args: { app_ref: { name: "Recovered" } }, sessionId: "s-share", leaseToken: token });
  assert.equal(afterResume.ok, true);

  daemon.kill("SIGTERM");
  await Promise.race([exited, delay(4_000)]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "control.json"), "utf8")).mode, "ready");
});

test("app-socket reconnects on session_owner_required, increments localSessionEpoch, and enforces safeAfterRestart", async (t) => {
  const sock = endpoint("stale-lease");
  const prevSock = process.env.CODEWHALE_CU_APP_SOCKET;
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  let openCount = 0;
  let forceOwnerRequiredOnce = true;
  const activeTokens = new Set();
  const receivedTools = [];
  const conns = new Set();
  const server = net.createServer((conn) => {
    conns.add(conn);
    conn.once("close", () => conns.delete(conn));
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (req.tool === "open_session") {
          openCount += 1;
          const leaseToken = `tok-${openCount}`;
          activeTokens.add(leaseToken);
          conn.write(JSON.stringify({ ok: true, leaseToken }) + "\n");
        } else if (forceOwnerRequiredOnce) {
          forceOwnerRequiredOnce = false;
          conn.write(JSON.stringify({ ok: false, error: { code: "session_owner_required", message: "stale" } }) + "\n");
        } else if (!activeTokens.has(req.leaseToken)) {
          const reply = JSON.stringify({ ok: false, error: { code: "session_owner_required", message: "unknown" } }) + "\n";
          if (req.tool === "kill_app") setTimeout(() => { if (!conn.destroyed) conn.write(reply); }, 60);
          else conn.write(reply);
        } else {
          receivedTools.push(req.tool);
          conn.write(JSON.stringify({ ok: true, data: { tool: req.tool } }) + "\n");
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(sock, resolve));
  const reconnects = [];
  const off = onAppSessionReconnect((evt) => reconnects.push(evt));
  t.after(async () => {
    off();
    if (prevSock === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSock;
    for (const c of conns) c.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
    if (process.platform !== "win32") try { fs.unlinkSync(sock); } catch {}
  });

  const sid = `reconnect-${Date.now()}`;
  const epoch0 = getLocalSessionEpoch();
  const rep = await appSessionRequest({ tool: "probe", sessionId: sid }, { safeAfterRestart: new Set(["probe"]) });
  assert.equal(rep.ok, true);
  assert.equal(openCount, 2);
  assert.equal(getLocalSessionEpoch(), epoch0 + 1);
  assert.equal(reconnects.some((r) => r.sessionId === sid), true);

  forceOwnerRequiredOnce = true;
  await assert.rejects(
    () => appSessionRequest({ tool: "type", args: { text: "nope" }, sessionId: sid }, { safeAfterRestart: new Set(["probe"]) }),
    (err) => err.code === "remote_session_restarted",
  );
  assert.equal(receivedTools.includes("type"), false);

  activeTokens.clear();
  const concurrentProbe = appSessionRequest({ tool: "ui_live_frame", sessionId: sid }, { safeAfterRestart: new Set(["probe", "ui_live_frame"]) });
  const concurrentMutation = appSessionRequest({ tool: "kill_app", args: { pid: 99 }, sessionId: sid }, { safeAfterRestart: new Set(["probe", "ui_live_frame"]) });
  const probeOutcome = await concurrentProbe;
  assert.equal(probeOutcome.ok, true);
  await assert.rejects(() => concurrentMutation, (err) => err.code === "remote_session_restarted");
  assert.equal(receivedTools.includes("kill_app"), false);
});

test("app-handler preserves parked target in controlStatus, syncs unpark/kill_app across sessions, enforces appWriters, and isolates reaping errors", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_TEST_BACKEND", "CODEWHALE_CU_APPROVAL"]);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "handler-sync-"));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  return {
    platform: "darwin",
    async open_application(args) {
      return {
        launched: false,
        activate: args.activate === true,
        isolated_desktop: !args.activate,
        container: args.activate ? null : { mode: "virtual", window_id: 8100, parked: true, virtual_display_id: 5 },
        resolved: { name: args.name || "Notes", pid: 4100, bundle_id: "com.apple.Notes", frontmost: args.activate === true },
      };
    },
    async get_app_state(args) {
      if (args?.app_ref?.name === "Other") return { found: true, name: "Other", pid: 4200, bundle_id: "com.test.other", elements: [] };
      return { found: true, name: "Notes", pid: 4100, bundle_id: "com.apple.Notes", elements: [] };
    },
    async type() { return { action_sent: true }; },
    async set_window_frame() { return { verified: true }; },
    async kill_app(args) { return { killed: true, pid: args.pid ?? 4100, name: args.name ?? "Notes" }; },
    async unparkContainer() { return { unparked: true, restored: [{ window_id: 8100, pid: 4100, restored: true, removed: true, kept: false }] }; },
    async liveFrame() { return { ok: true, data_url: null, target: null, target_exited: true }; },
    async closeSession() {},
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = customBackend;
  delete process.env.CODEWHALE_CU_APPROVAL;
  const s1 = `sync-a-${Date.now()}`;
  const s2 = `sync-b-${Date.now()}`;
  t.after(async () => {
    await closeSession(s1).catch(() => {});
    await closeSession(s2).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await handleApp({ tool: "open_application", args: { name: "Notes", activate: false } }, { computerId: "local", sessionId: s1 });
  await handleApp({ tool: "open_application", args: { name: "Notes", activate: false } }, { computerId: "local", sessionId: s2 });

  await handleApp({ tool: "get_app_state", args: { app_ref: { name: "Other" } } }, { computerId: "local", sessionId: s1 });
  const stAfterOther = controlStatus().sessions.find((s) => s.sessionId === s1);
  assert.equal(stAfterOther?.target?.name, "Notes");
  assert.equal(stAfterOther?.target?.parked, true);

  await handleApp({ tool: "type", args: { text: "claim writer" } }, { computerId: "local", sessionId: s1 });
  const conflictKill = await handleApp({ tool: "kill_app", args: { pid: 4100 } }, { computerId: "local", sessionId: s2 });
  assert.equal(conflictKill.error?.code, "input_busy");
  const conflictFrame = await handleApp({ tool: "set_window_frame", args: { window_id: 0, frame: { x: 1, y: 1, w: 100, h: 100 } } }, { computerId: "local", sessionId: s2 });
  assert.equal(conflictFrame.error?.code, "input_busy");
  const conflictActivate = await handleApp({ tool: "open_application", args: { name: "Notes", activate: true } }, { computerId: "local", sessionId: s2 });
  assert.equal(conflictActivate.error?.code, "input_busy");

  await unparkSession(s1);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === s1)?.target?.parked, false);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === s2)?.target?.parked, false);

  let stateChanges = 0;
  const exited = await liveFrameSession(s2, { onStateChange: () => { stateChanges += 1; } });
  assert.equal(exited.target_exited, true);
  assert.equal(exited.target, null);
  assert.ok(stateChanges >= 1);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === s2), undefined);

  await handleApp({ tool: "kill_app", args: { pid: 4100 } }, { computerId: "local", sessionId: s1 });
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === s1), undefined);
});

test("bridge-server stopSession emits sharing_stopped and resume recovers stopped leases", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APP_SOCKET", "CODEWHALE_CU_TEST_BACKEND", "CODEWHALE_CU_STATE_DIR"]);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "bridge-share-"));
  const sock = endpoint("bridge-share");
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  process.env.CODEWHALE_CU_TEST_BACKEND = path.join(ROOT, "tests/fixtures/session-backend.mjs");
  process.env.CU_SESSION_CALLS = path.join(dir, "calls.jsonl");
  const bridge = createBridgeServer({ socketPath: sock });
  t.after(async () => {
    await bridge.stop();
    delete process.env.CU_SESSION_CALLS;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await bridge.start();
  const sid = `bridge-${Date.now()}`;
  const first = await appSessionRequest({ tool: "get_app_state", sessionId: sid, args: { app_ref: { name: "App" } } });
  assert.equal(first.ok, true);

  await bridge.stopSession(sid, "user_stopped_sharing");
  const refused = await appSessionRequest({ tool: "type", sessionId: sid, args: { text: "blocked" } });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, "sharing_stopped");

  const frame = await appSessionRequest({ tool: "ui_live_frame", sessionId: sid });
  assert.equal(frame.ok, true);
  assert.equal(frame.stopped, true);
  assert.equal(frame.error_code, "sharing_stopped");

  await bridge.resume();
  const recovered = await appSessionRequest({ tool: "get_app_state", sessionId: sid, args: { app_ref: { name: "Recovered" } } });
  assert.equal(recovered.ok, true);
});

test("MCP server screenshot window_id schema/validation, ui_control stop preserves read-only tools, container state, and APP_VERSION injection", async (t) => {
  const shotTool = TOOLS.find((x) => x.name === "screenshot");
  assert.equal(shotTool.inputSchema.properties.window_id.type, "integer");
  assert.equal(shotTool.inputSchema.properties.window_id.minimum, 0);
  assert.equal(shotTool.inputSchema.properties.app_ref.additionalProperties, false);

  const dir = fs.mkdtempSync(path.join(tmpRoot, "mcp-v0171-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "rec-v0171-"));
  const customBackend = path.join(dir, "backend.mjs");
  const shotFile = path.join(recDir, "shot.png");
  fs.writeFileSync(shotFile, PNG_1X1);
  fs.writeFileSync(customBackend, `
import fs from "node:fs";
let failOpen = false;
export function create() {
  return {
    platform: "darwin",
    async probe() { return { platform: "darwin", capabilities: { screenshot: true } }; },
    async list_apps() { return { apps: [{ name: "Notes", pid: 700, bundle_id: "com.apple.Notes" }] }; },
    async open_application(args) {
      if (args.name === "FailApp") throw new Error("application not found");
      return {
        launched: false,
        activate: false,
        isolated_desktop: true,
        container: { mode: "virtual", window_id: 999, parked: true, streaming: true, virtual_display_id: 4 },
        resolved: { name: args.name || "Notes", pid: 700, bundle_id: "com.apple.Notes", frontmost: false },
      };
    },
    async screenshot(args) {
      return {
        file: ${JSON.stringify(shotFile)},
        path: ${JSON.stringify(shotFile)},
        bytes: ${PNG_1X1.length},
        points: { x: 0, y: 0, w: 100, h: 100 },
        pixels: { w: 1, h: 1 },
        scale: 1,
        ...(args.app_ref ? { app_ref: args.app_ref, observed_window: { id: 12, pid: args.app_ref.pid ?? 888 } } : {}),
      };
    },
    async kill_app(args) { return { killed: args.name !== "UnsavedNotes", pid: args.pid ?? 700, name: args.name ?? "Notes" }; },
    async unparkContainer() { return { unparked: true, restored: [] }; },
    async releaseInput() {},
    async closeSession() { globalThis.__closedSessions = (globalThis.__closedSessions ?? 0) + 1; },
  };
}
`);
  const server = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_TEST_BACKEND: customBackend,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  server.stdin.write(hostKeysLine());
  t.after(() => {
    server.kill("SIGTERM");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  });
  const pending = new Map();
  let nextId = 1;
  let buf = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, 15_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });

  await rpc("initialize", { protocolVersion: "2025-06-18" });

  const vp = await rpc("resources/read", { uri: "ui://codewhale-cu/viewport.html" });
  const html = vp.result.contents[0].text;
  assert.equal(html.includes("__CODEWHALE_CU_VERSION__"), false);
  assert.ok(html.includes(`version: "${APP_VERSION}"`));

  const badWid = await rpc("tools/call", { name: "screenshot", arguments: { window_id: -1 } });
  assert.equal(badWid.result.isError, true);
  assert.equal(JSON.parse(badWid.result.content[0].text).error.code, "bad_args");

  const widWithDisplay = await rpc("tools/call", { name: "screenshot", arguments: { window_id: 0, display: 1 } });
  assert.equal(widWithDisplay.result.isError, true);
  assert.equal(JSON.parse(widWithDisplay.result.content[0].text).error.code, "bad_args");

  const opened = await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  assert.equal(opened.result.structuredContent?.parked, true);

  const shotSame = await rpc("tools/call", { name: "screenshot", arguments: {} });
  assert.equal(shotSame.result.structuredContent?.parked, true);
  assert.equal(shotSame.result.structuredContent?.streaming, true);

  const shotOther = await rpc("tools/call", { name: "screenshot", arguments: { app_ref: { name: "Safari" } } });
  assert.equal(shotOther.result.structuredContent?.target?.name, "Safari");
  assert.equal(shotOther.result.structuredContent?.parked, false);

  const failedOpen = await rpc("tools/call", { name: "open_application", arguments: { name: "FailApp" } });
  assert.equal(failedOpen.result.isError, true);
  const frameAfterFail = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameAfterFail.result.structuredContent?.target, null);

  await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  const unsavedKill = await rpc("tools/call", { name: "kill_app", arguments: { name: "UnsavedNotes", pid: 700 } });
  assert.equal(JSON.parse(unsavedKill.result.content[0].text).killed, false);
  const frameAfterUnsaved = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameAfterUnsaved.result.structuredContent?.target?.name, "Notes");

  await rpc("tools/call", { name: "kill_app", arguments: { pid: 700 } });
  const frameAfterKill = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameAfterKill.result.structuredContent?.target, null);

  const stopped = await rpc("tools/call", { name: "ui_control", arguments: { action: "stop" } });
  assert.equal(stopped.result.structuredContent?.stopped, true);
  const probeAfterStop = await rpc("tools/call", { name: "request_access", arguments: {} });
  assert.equal(probeAfterStop.result.isError, undefined);
  assert.equal(JSON.parse(probeAfterStop.result.content[0].text).ok, true);
  const blockedAction = await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  assert.equal(blockedAction.result.isError, true);
  assert.equal(JSON.parse(blockedAction.result.content[0].text).error.code, "control_stopped");
});

test("viewport.html state machine handles Antigravity layout, serverTools, stopped recovery, unpark not_granted, target_exited, ripple, teardown, and a11y", async () => {
  const html = fs.readFileSync(path.join(ROOT, "src/ui/viewport.html"), "utf8").replace(/__CODEWHALE_CU_VERSION__/g, APP_VERSION);
  assert.match(html, /id="emptyState"[^>]*role="status"[^>]*aria-live="polite"/);
  assert.match(html, /id="statusLine"[^>]*role="status"[^>]*aria-live="polite"/);
  const scriptStart = html.indexOf("<script>");
  const scriptEnd = html.lastIndexOf("</script>");
  assert.ok(scriptStart !== -1 && scriptEnd > scriptStart);
  const scriptSource = html.slice(scriptStart + "<script>".length, scriptEnd);

  function bootHarness({ hostCapabilities = { serverTools: true }, hostContext = { displayMode: "inline" } } = {}) {
    function makeEl(id) {
      const attrs = new Map();
      const listeners = new Map();
      const classes = new Set();
      const styleMap = new Map();
      return {
        id,
        hidden: false,
        disabled: false,
        textContent: "",
        alt: "",
        src: "",
        naturalWidth: 800,
        naturalHeight: 600,
        offsetWidth: 10,
        classList: {
          add: (...xs) => xs.forEach((x) => classes.add(x)),
          remove: (...xs) => xs.forEach((x) => classes.delete(x)),
          contains: (x) => classes.has(x),
        },
        style: {
          setProperty: (k, v) => styleMap.set(k, v),
          removeProperty: (k) => styleMap.delete(k),
          getPropertyValue: (k) => styleMap.get(k) ?? "",
          left: "",
          top: "",
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(fn);
        },
        dispatch: (ev, payload = {}) => {
          for (const fn of listeners.get(ev) ?? []) fn(payload);
        },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
      };
    }

    const els = Object.fromEntries([
      "shell", "title", "modeBadge", "computerBadge", "returnBtn", "liveBtn",
      "refreshBtn", "stopBtn", "stage", "frameImg", "cursor", "emptyState",
      "emptyTitle", "emptySub", "statusLine", "dimLine",
    ].map((id) => [id, makeEl(id)]));
    const docEl = makeEl("html");
    const bodyEl = makeEl("body");
    bodyEl.setAttribute("data-mode", "inline");
    bodyEl.setAttribute("data-fill", "false");

    const posted = [];
    const winListeners = new Map();
    let roDisconnected = false;
    const parent = { postMessage: (msg) => posted.push(msg) };
    const win = {
      parent,
      addEventListener: (ev, fn) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(fn);
      },
    };
    const doc = {
      hidden: false,
      documentElement: docEl,
      body: bodyEl,
      getElementById: (id) => els[id],
      addEventListener: () => {},
    };
    const timers = new Set();
    const sandbox = {
      window: win,
      document: doc,
      setTimeout: (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, Math.min(ms, 50)); timers.add(t); return t; },
      clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
      ResizeObserver: class {
        observe() {}
        disconnect() { roDisconnected = true; }
      },
      Math, Number, String, Boolean, Array, Object, Set, Map, Promise, Error, JSON, RegExp,
    };
    vm.runInNewContext(scriptSource, sandbox);
    const sendFromParent = (data) => {
      for (const fn of winListeners.get("message") ?? []) fn({ source: parent, data });
    };
    const initReq = posted.find((m) => m.method === "ui/initialize");
    assert.ok(initReq);
    assert.equal(initReq.params.appInfo.version, APP_VERSION);
    sendFromParent({ jsonrpc: "2.0", id: initReq.id, result: { hostCapabilities, hostContext } });
    return {
      els, docEl, bodyEl, posted, sendFromParent,
      isRoDisconnected: () => roDisconnected,
      clearAllTimers: () => { for (const t of timers) clearTimeout(t); timers.clear(); },
    };
  }

  const noTools = bootHarness({ hostCapabilities: {}, hostContext: { displayMode: "inline" } });
  await delay(60);
  assert.equal(noTools.posted.some((m) => m.method === "tools/call"), false);
  assert.equal(noTools.bodyEl.getAttribute("data-fill"), "true");
  noTools.clearAllTimers();

  const h = bootHarness({ hostCapabilities: { serverTools: true }, hostContext: { displayMode: "inline", containerDimensions: { maxHeight: 360 } } });
  await delay(10);
  assert.equal(h.bodyEl.getAttribute("data-fill"), "false");
  assert.equal(h.docEl.style.getPropertyValue("--stage-max-h"), "280px");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "inline", containerDimensions: {} } });
  assert.equal(h.bodyEl.getAttribute("data-fill"), "true");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { bundle_id: "com.apple.Notes", activate: true, computer: "local" } } });
  assert.equal(h.els.title.textContent, "com.apple.Notes");
  assert.equal(h.els.statusLine.textContent, "Activating com.apple.Notes…");

  h.sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        target: { name: "Notes", pid: 1 },
        parked: true,
        data_url: `data:image/png;base64,${PNG_1X1.toString("base64")}`,
        pointer: { nx: 0.5, ny: 0.5, click: true },
      },
    },
  });
  assert.equal(h.els.frameImg.alt, "Live view of Notes");
  assert.equal(h.els.cursor.classList.contains("click"), true);
  h.els.cursor.classList.remove("click");
  h.els.frameImg.dispatch("load");
  assert.equal(h.els.cursor.classList.contains("click"), false);

  h.els.returnBtn.dispatch("click");
  const unparkCall = h.posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_control");
  assert.ok(unparkCall);
  h.sendFromParent({
    jsonrpc: "2.0",
    id: unparkCall.id,
    result: { isError: true, content: [{ type: "text", text: JSON.stringify({ ok: false, error: { code: "not_granted", message: "unpark not granted" } }) }] },
  });
  await delay(20);
  assert.match(h.els.statusLine.textContent, /unpark not granted/);
  assert.equal(h.els.returnBtn.disabled, false);

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, target_exited: true, target: null } } });
  assert.equal(h.els.modeBadge.textContent, "Exited");
  assert.equal(h.els.emptyTitle.textContent, "Target app exited");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, stopped: true } } });
  assert.equal(h.els.liveBtn.textContent, "Paused feed");
  assert.equal(h.els.liveBtn.getAttribute("aria-pressed"), "false");

  const callsBeforeRefresh = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  h.els.refreshBtn.dispatch("click");
  const probeReq = h.posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame");
  assert.ok(h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length > callsBeforeRefresh);
  h.sendFromParent({ jsonrpc: "2.0", id: probeReq.id, result: { structuredContent: { ok: true, target: { name: "Notes", pid: 2 } } } });
  await delay(10);
  assert.equal(h.els.shell.getAttribute("data-state"), "active");
  assert.equal(h.els.liveBtn.textContent, "Live");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, stopped: true } } });
  assert.equal(h.els.liveBtn.textContent, "Paused feed");
  const callsBeforeResumeAction = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { name: "Safari" } } });
  assert.equal(h.els.liveBtn.textContent, "Live");
  assert.equal(h.els.liveBtn.getAttribute("aria-pressed"), "true");
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, target: { name: "Safari", pid: 3 }, parked: true } } });
  await delay(260);
  const callsAfterResumeAction = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  assert.ok(callsAfterResumeAction > callsBeforeResumeAction, "viewport resumes polling ui_live_frame after stop -> tool-input -> open_application");

  h.els.liveBtn.dispatch("click");
  assert.equal(h.els.liveBtn.textContent, "Paused feed");
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, stopped: true } } });
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { name: "Notes" } } });
  assert.equal(h.els.liveBtn.textContent, "Paused feed");

  h.sendFromParent({ jsonrpc: "2.0", id: 999, method: "ui/resource-teardown", params: {} });
  assert.equal(h.isRoDisconnected(), true);
  assert.ok(h.posted.some((m) => m.id === 999 && m.result));
  h.clearAllTimers();
});

test("replaceMacBundle rejects a dangling symlink destination cleanly", (t) => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "dangling-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "src.app");
  fs.mkdirSync(path.join(src, "Contents", "Resources", "plugin", "app"), { recursive: true });
  fs.writeFileSync(path.join(src, "Contents", "Resources", "plugin", "app", "daemon.mjs"), "");
  const dest = path.join(dir, "Codewhale Computer Use.app");
  try {
    fs.symlinkSync(path.join(dir, "does-not-exist.app"), dest);
  } catch (err) {
    if (process.platform === "win32" && err.code === "EPERM") {
      t.skip("symlink creation requires elevated privilege on Windows");
      return;
    }
    throw err;
  }
  assert.throws(() => replaceMacBundle(src, dest, { verify: () => {} }), /must not be a symlink/);
});

test("cold preview connects to live daemon and daemon restart clears stale MCP boundApps/lastRasters", async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "mcp-cold-reconnect-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "rec-cold-reconnect-"));
  const sock = process.platform === "win32" ? endpoint("mcp-cold") : path.join(dir, "app.sock");
  const shotFile = path.join(recDir, "shot.png");
  fs.writeFileSync(shotFile, PNG_1X1);

  let daemonGen = 1;
  let sessionGen = 0;
  let stopWorkSeen = false;
  let activeTokens = new Set();
  const conns = new Set();
  let liveFrameCount = 0;
  const serverSock = net.createServer((conn) => {
    conns.add(conn);
    conn.once("close", () => conns.delete(conn));
    let buf = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const req = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (req.tool === "hello") {
          conn.write(JSON.stringify({ ok: true, app: { id: "net.codewhale.computer-use", name: "Codewhale Computer Use", version: APP_VERSION, sessionProtocol: 2, backgroundProtocol: 1, controlProtocol: 2, consentProtocol: 0, hostTrustProtocol: 0, pid: process.pid, platform: process.platform, socket: sock } }) + "\n");
        } else if (req.tool === "open_session") {
          const leaseToken = `tok-${daemonGen}-${Math.random().toString(16).slice(2)}`;
          activeTokens.add(leaseToken);
          conn.write(JSON.stringify({ ok: true, leaseToken }) + "\n");
        } else if (!activeTokens.has(req.leaseToken)) {
          conn.write(JSON.stringify({ ok: false, error: { code: "session_owner_required", message: "stale lease" } }) + "\n");
        } else if (req.tool === "ui_live_frame") {
          liveFrameCount += 1;
          const hasLive = daemonGen === 1 && sessionGen === 0;
          conn.write(JSON.stringify({ ok: true, session_gen: sessionGen, data_url: hasLive ? `data:image/png;base64,${PNG_1X1.toString("base64")}` : null, target: hasLive ? { name: "ColdApp", pid: 99 } : null, parked: hasLive, source: "stream" }) + "\n");
        } else if (req.tool === "open_application") {
          conn.write(JSON.stringify({ ok: true, platform: process.platform, tool: "open_application", data: { launched: false, activate: false, resolved: { name: "ColdApp", pid: 99, bundle_id: "com.test.cold", frontmost: false }, container: { mode: "virtual", window_id: 77, parked: true, streaming: true } } }) + "\n");
        } else if (req.tool === "screenshot") {
          conn.write(JSON.stringify({ ok: true, platform: process.platform, tool: "screenshot", data: { file: shotFile, path: shotFile, bytes: PNG_1X1.length, points: { x: 0, y: 0, w: 100, h: 100 }, pixels: { w: 1, h: 1 }, scale: 1 } }) + "\n");
        } else if (req.tool === "close_session" || req.tool === "release_session_input") {
          if (req.tool === "release_session_input" && req.stop_work === true) stopWorkSeen = true;
          conn.write(JSON.stringify({ ok: true, closed: req.tool === "close_session", inputReleased: true }) + "\n");
        } else {
          conn.write(JSON.stringify({ ok: true, platform: process.platform, tool: req.tool, data: { ok: true } }) + "\n");
        }
      }
    });
  });
  await new Promise((resolve) => serverSock.listen(sock, resolve));

  const mcp = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_APP_SOCKET: sock,
      CODEWHALE_CU_APP_WARM: "off",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcp.stdin.write(hostKeysLine());
  t.after(async () => {
    mcp.kill("SIGTERM");
    for (const c of conns) c.destroy();
    await new Promise((resolve) => serverSock.close(() => resolve()));
    if (process.platform !== "win32") try { fs.unlinkSync(sock); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  });

  const pending = new Map();
  let nextId = 1;
  let buf = "";
  mcp.stdout.setEncoding("utf8");
  mcp.stdout.on("data", (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout ${method}`)); }, 15_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });

  await rpc("initialize", { protocolVersion: "2025-06-18" });

  const coldPreview = await rpc("tools/call", { name: "preview", arguments: {} });
  assert.equal(coldPreview.result.structuredContent?.viewport, true);
  const coldFrame = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(liveFrameCount, 1);
  assert.equal(coldFrame.result.structuredContent?.target?.name, "ColdApp");
  assert.equal(coldFrame.result.structuredContent?.source, "stream");

  await rpc("tools/call", { name: "open_application", arguments: { name: "ColdApp" } });
  await rpc("tools/call", { name: "screenshot", arguments: {} });

  daemonGen = 2;
  activeTokens = new Set();
  for (const c of conns) c.destroy();
  await delay(30);

  const afterRestartFrame = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(afterRestartFrame.result.structuredContent?.target, null);
  assert.equal(afterRestartFrame.result.structuredContent?.data_url, null);

  const blockedAfterRestart = await rpc("tools/call", { name: "type", arguments: { text: "stale" } });
  assert.equal(blockedAfterRestart.result.isError, true);
  assert.equal(JSON.parse(blockedAfterRestart.result.content[0].text).error.code, "computer_observation_required");

  const rebindAfterRestart = await rpc("tools/call", { name: "open_application", arguments: { name: "ColdApp" } });
  assert.equal(rebindAfterRestart.result.isError, undefined);
  assert.equal(JSON.parse(rebindAfterRestart.result.content[0].text).ok, true);

  await rpc("tools/call", { name: "screenshot", arguments: {} });
  sessionGen = 2;
  const afterResumeReset = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(afterResumeReset.result.structuredContent?.target, null);
  assert.equal(afterResumeReset.result.structuredContent?.data_url, null);

  await rpc("tools/call", { name: "ui_control", arguments: { action: "stop" } });
  assert.equal(stopWorkSeen, true);
});

test("recordingStart defaults app_ref to bound app with preferred_window_id and releaseInput stops previewLoop", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_CONTAINER", "CODEWHALE_CU_RECORDINGS_DIR", "CODEWHALE_CU_PREVIEW_REFRESH_MS"]);
  const fakeBin = path.join(tmpRoot, "fake-bin-rec-default");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = path.join(tmpRoot, "rec-default");
  process.env.CODEWHALE_CU_PREVIEW_REFRESH_MS = "50";
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_CONTAINER;

  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd, payload) => {
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1 };
      if (cmd === "container_park") return { ok: true, parked: true, mode: "virtual", window_id: 14555, virtual_display_id: 9 };
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: 14555, pid: 777 };
      if (cmd === "capture") {
        fs.writeFileSync(payload.file, PNG_1X1);
        return { ok: true, route: "sck" };
      }
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => { fakeLink.alive = false; });

  const winInfoCalls = [];
  const backend = createDarwin({
    exec: {
      startAgent: () => fakeLink,
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        if (req.tool === "app_info") return { code: 0, stdout: JSON.stringify({ found: true, name: "RecApp", pid: 777, bundle_id: "com.test.rec", frontmost: false }), stderr: "" };
        if (req.tool === "displays") return { code: 0, stdout: JSON.stringify([{ index: 1, id: 1, scale: 1, points: { x: 0, y: 0, w: 1440, h: 900 } }]), stderr: "" };
        if (req.tool === "window_info") {
          winInfoCalls.push(req.args);
          return { code: 0, stdout: JSON.stringify({ window_id: 14555, window_index: 1, pid: 777, name: "RecApp", points: { x: 10, y: 10, w: 400, h: 300 } }), stderr: "" };
        }
        if (req.tool === "input_capabilities") return { code: 0, stdout: JSON.stringify({ record_owner_pipe: 0 }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ok: true, x: 0, y: 0 }), stderr: "" };
      },
    },
  });

  await backend.open_application({ name: "RecApp", activate: false });
  await assert.rejects(() => backend.recordingStart({}), /update Computer Use before recording/);
  assert.equal(winInfoCalls.at(-1)?.app_ref?.pid, 777);
  assert.equal(winInfoCalls.at(-1)?.preferred_window_id, 14555);

  await backend.preview({ enabled: true });
  assert.equal(winInfoCalls.at(-1)?.preferred_window_id, 14555);
  await backend.releaseInput();
  const countAfterRelease = winInfoCalls.length;
  await delay(180);
  assert.equal(winInfoCalls.length, countAfterRelease);
  await backend.closeSession();
});


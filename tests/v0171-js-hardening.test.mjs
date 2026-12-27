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
import { APP_VERSION, appRequest, appSessionRequest, ensureApp, getLocalSessionEpoch, hello, onAppSessionReconnect } from "../src/app-socket.mjs";
import { createBridgeServer } from "../src/bridge-server.mjs";
import { DEFAULT_SETTINGS, readSettings, writeSettings, normalizeSettings, effectiveContainerMode, effectiveAgentCursor, effectiveReduceMotion } from "../src/settings.mjs";
import { approvalMode, setApprovalMode } from "../src/approval-mode.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-h-"));
const prevStateDir = process.env.CODEWHALE_CU_STATE_DIR;
process.env.CODEWHALE_CU_STATE_DIR = tmpRoot;
after(() => {
  if (prevStateDir === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
  else process.env.CODEWHALE_CU_STATE_DIR = prevStateDir;
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

const { create: createDarwin, nativeErrorCode } = await import("../src/backends/darwin.mjs");
const consent = await import("../src/consent.mjs");
const { handle: handleApp, controlStatus, unparkSession, focusSession, parkSession, liveFrameSession, closeSession } = await import("../src/app-handler.mjs");

const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let endpointSeq = 0;
function endpoint(name) {
  endpointSeq += 1;
  return process.platform === "win32"
    ? `\\\\.\\pipe\\cu-v0171-${process.pid}-${name}-${endpointSeq}`
    : path.join(tmpRoot, `${name}-${endpointSeq}.sock`);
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
  process.env.CODEWHALE_CU_CONTAINER = "virtual";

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
  process.env.CODEWHALE_CU_CONTAINER = "virtual";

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
        if (req.tool === "select_text") {
          return { code: 0, stdout: JSON.stringify({ action_sent: true, verified: true, text_range: req.args.text_range }), stderr: "" };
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
  assert.equal(nativeCalls.findLast((c) => c.tool === "select_text").args.input_app_ref?.pid, 502);
  assert.equal(agentReqs.findLast((r) => r.cmd === "arm")?.payload?.target_pid, 502);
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
  const callCount = nativeCalls.length;
  const guardCount = agentReqs.length;
  await assert.rejects(() => backend.select_text({
    target: { type: "element", windowIndex: 0, path: [0], role: "AXTextField", app_ref: { pid: 502 } }, text_range: [0, 1],
  }), /bound application/);
  assert.equal(nativeCalls.length, callCount);
  assert.equal(agentReqs.length, guardCount);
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
  process.env.CODEWHALE_CU_CONTAINER = "virtual";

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
  const dir = fs.mkdtempSync(path.join(tmpRoot, "d-"));
  const sock = endpoint("d-fd3");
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
      "shell", "title", "modeBadge", "computerBadge", "returnBtn", "reconnectBtn",
      "stopBtn", "stage", "frameImg", "cursor", "emptyState",
      "emptyTitle", "emptySub", "statusLine",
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
  assert.equal(h.els.title.textContent, "Codewhale is using com.apple.Notes");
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
  assert.equal(h.els.shell.getAttribute("data-state"), "stopped");
  assert.equal(h.els.reconnectBtn.hidden, false);

  const callsBeforeReconnect = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  h.els.reconnectBtn.dispatch("click");
  const probeReq = h.posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame");
  assert.ok(h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length > callsBeforeReconnect);
  h.sendFromParent({ jsonrpc: "2.0", id: probeReq.id, result: { structuredContent: { ok: true, target: { name: "Notes", pid: 2 } } } });
  await delay(10);
  assert.equal(h.els.shell.getAttribute("data-state"), "active");
  assert.equal(h.els.reconnectBtn.hidden, true);
  await delay(60);
  const fillSwitchPoll = h.posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame");
  assert.ok(fillSwitchPoll);
  h.sendFromParent({ jsonrpc: "2.0", id: fillSwitchPoll.id, result: { structuredContent: { ok: true, target: { name: "Calculator", pid: 7 } } } });
  await delay(10);
  assert.equal(h.els.shell.getAttribute("data-state"), "active", "aux_pane fill view must not pin as a retiring card after Reconnect");
  assert.equal(h.els.title.textContent, "Codewhale is using Calculator");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, stopped: true } } });
  assert.equal(h.els.reconnectBtn.hidden, false);
  h.els.reconnectBtn.dispatch("click");
  const pausedProbe = h.posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame");
  h.sendFromParent({ jsonrpc: "2.0", id: pausedProbe.id, result: { structuredContent: { ok: true, paused: true, session_paused: true, target: { name: "Calculator", pid: 7 } } } });
  await delay(10);
  assert.equal(h.els.shell.getAttribute("data-state"), "paused");
  assert.equal(h.els.stopBtn.disabled, false, "recovering from stopped into paused must re-enable Stop");
  assert.equal(h.els.reconnectBtn.hidden, true, "recovering from stopped into paused must clear stopped state");

  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, stopped: true } } });
  assert.equal(h.els.reconnectBtn.hidden, false);
  const callsBeforeResumeAction = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { name: "Safari" } } });
  assert.equal(h.els.reconnectBtn.hidden, true);
  h.sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: { structuredContent: { ok: true, target: { name: "Safari", pid: 3 }, parked: true } } });
  await delay(260);
  const callsAfterResumeAction = h.posted.filter((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame").length;
  assert.ok(callsAfterResumeAction > callsBeforeResumeAction, "viewport resumes polling ui_live_frame after stop -> tool-input -> open_application");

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
  const dir = fs.mkdtempSync(path.join(tmpRoot, "cr-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "rcr-"));
  const sock = endpoint("cold");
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
  process.env.CODEWHALE_CU_CONTAINER = "virtual";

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


test("daemon skips readMacGrants on hello(includeGrants:false), caches full grants for 15s, keeps 1.5s TTL when partial, and deduplicates FD3 status pushes", { timeout: 25_000 }, async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APP_SOCKET"]);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "dg1-"));
  const sock = endpoint("dg1");
  const hitsLog = path.join(dir, "grants-hits.log");
  const modeFile = path.join(dir, "grants-mode.json");
  fs.writeFileSync(modeFile, JSON.stringify({ trusted: true, screen_recording: true }));

  const fakeBundle = path.join(dir, "Codewhale Computer Use.app");
  const fakeMacOs = path.join(fakeBundle, "Contents", "MacOS");
  fs.mkdirSync(fakeMacOs, { recursive: true });
  const fakeHelper = path.join(fakeMacOs, "accessibility");
  if (process.platform !== "win32") {
    fs.writeFileSync(fakeHelper, `#!/bin/sh
echo hit >> ${JSON.stringify(hitsLog)}
cat ${JSON.stringify(modeFile)}
`, { mode: 0o755 });
  }

  const env = {
    ...process.env,
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_APP_SOCKET: sock,
    CODEWHALE_CU_APP_WARM: "off",
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests/fixtures/session-backend.mjs"),
    CU_SESSION_CALLS: path.join(dir, "calls.jsonl"),
    CODEWHALE_CU_CONTROL_FD: "3",
    ...(process.platform === "darwin" ? { CODEWHALE_CU_APP_BUNDLE: fakeBundle } : {}),
  };
  const daemon = spawn(process.execPath, [path.join(ROOT, "app/daemon.mjs")], { env, stdio: ["ignore", "ignore", "pipe", "overlapped"] });
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  const openSockets = [];
  t.after(async () => {
    for (const s of openSockets) s.destroy();
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([exited, delay(3_000)]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let fdBuf = "";
  const pendingCtrl = new Map();
  const unsolicitedPushes = [];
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
        } else if (msg.id == null) {
          unsolicitedPushes.push(msg);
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
  assert.ok(fs.existsSync(path.join(dir, "app-run.json")));

  const hitCount = () => fs.existsSync(hitsLog) ? fs.readFileSync(hitsLog, "utf8").trim().split("\n").filter(Boolean).length : 0;

  const hNoGrants = await hello({ timeoutMs: 3_000, includeGrants: false });
  assert.ok(hNoGrants);
  assert.equal(hNoGrants.grants, undefined);
  const ensured = await ensureApp({ timeoutMs: 3_000 });
  assert.ok(ensured);
  if (process.platform === "darwin") {
    assert.equal(hitCount(), 0, "hello(includeGrants:false) and ensureApp() must never spawn the grants helper");

    const h1 = await hello({ timeoutMs: 3_000 });
    assert.deepEqual(h1?.grants, { accessibility: true, screen_recording: true });
    assert.equal(hitCount(), 1);

    await delay(1_700);
    const h2 = await hello({ timeoutMs: 3_000 });
    assert.deepEqual(h2?.grants, { accessibility: true, screen_recording: true });
    assert.equal(hitCount(), 1, "both grants true must stay cached for 15s without respawning");
  }

  const pushesBefore = unsolicitedPushes.length;
  const s1 = await sendCtrl({ command: "status" });
  const s2 = await sendCtrl({ command: "status" });
  assert.equal(s1.mode, "ready");
  assert.equal(s2.mode, "ready");
  const opened = await appRequest({ tool: "open_session", sessionId: "s-dedup" }, { keepOpen: true, timeoutMs: 5_000 });
  openSockets.push(opened.socket);
  await sendCtrl({ command: "unpark_session", sessionId: "s-dedup" });
  await sendCtrl({ command: "unpark_session", sessionId: "s-dedup" });
  assert.equal(unsolicitedPushes.length, pushesBefore, "identical notifyControlState status pushes must be deduplicated");

  if (process.platform === "darwin") {
    const dir2 = fs.mkdtempSync(path.join(tmpRoot, "dg2-"));
    const sock2 = endpoint("dg2");
    const hits2 = path.join(dir2, "hits.log");
    const bundle2 = path.join(dir2, "Codewhale Computer Use.app");
    fs.mkdirSync(path.join(bundle2, "Contents", "MacOS"), { recursive: true });
    const helper2 = path.join(bundle2, "Contents", "MacOS", "accessibility");
    fs.writeFileSync(helper2, `#!/bin/sh
echo hit >> ${JSON.stringify(hits2)}
echo '{"trusted":true,"screen_recording":false}'
`, { mode: 0o755 });
    const d2 = spawn(process.execPath, [path.join(ROOT, "app/daemon.mjs")], {
      env: {
        ...process.env,
        CODEWHALE_CU_STATE_DIR: dir2,
        CODEWHALE_CU_APP_SOCKET: sock2,
        CODEWHALE_CU_APP_WARM: "off",
        CODEWHALE_CU_APP_BUNDLE: bundle2,
        CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests/fixtures/session-backend.mjs"),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const ex2 = new Promise((resolve) => d2.once("exit", resolve));
    t.after(async () => {
      if (d2.exitCode === null && d2.signalCode === null) d2.kill("SIGTERM");
      await Promise.race([ex2, delay(3_000)]);
      fs.rmSync(dir2, { recursive: true, force: true });
    });
    process.env.CODEWHALE_CU_APP_SOCKET = sock2;
    for (let i = 0; i < 200 && !fs.existsSync(path.join(dir2, "app-run.json")); i += 1) await delay(25);
    const p1 = await hello({ timeoutMs: 3_000 });
    assert.deepEqual(p1?.grants, { accessibility: true, screen_recording: false });
    const c1 = fs.readFileSync(hits2, "utf8").trim().split("\n").filter(Boolean).length;
    assert.equal(c1, 1);
    await delay(1_650);
    const p2 = await hello({ timeoutMs: 3_000 });
    assert.deepEqual(p2?.grants, { accessibility: true, screen_recording: false });
    const c2 = fs.readFileSync(hits2, "utf8").trim().split("\n").filter(Boolean).length;
    assert.equal(c2, 2, "partial grants must keep 1.5s TTL so freshly granted TCC updates promptly");
  }
});

test("zero-bandwidth if_none_match/unchanged, cached appExec, and darwin capture/cursor perf optimizations", async (t) => {
  saveEnv(t, ["CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_HELPER_BIN", "CODEWHALE_CU_CONTAINER", "CODEWHALE_CU_RECORDINGS_DIR", "CODEWHALE_CU_PREVIEW_REFRESH_MS"]);
  const fakeBin = path.join(tmpRoot, "fake-bin-perf");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = path.join(tmpRoot, "rec-perf");
  process.env.CODEWHALE_CU_CONTAINER = "virtual";
  delete process.env.CODEWHALE_CU_APPROVAL;

  const agentReqs = [];
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd, payload) => {
      agentReqs.push({ cmd, payload });
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1, stream_frame: 1 };
      if (cmd === "container_park") {
        return { ok: true, parked: true, mode: "virtual", window_id: 9501, virtual_display_id: 6, virtual_bounds: { x: 2560, y: 1440, w: 1440, h: 900 } };
      }
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
      if (cmd === "capture") {
        const hdr = Buffer.from(PNG_1X1);
        hdr.writeUInt32BE(1200, 16);
        hdr.writeUInt32BE(900, 20);
        fs.writeFileSync(payload.file, hdr);
        return { ok: true, route: "sck", pixels: { w: 640, h: 480 } };
      }
      if (cmd === "stream_frame") {
        if (payload.if_none_match === "fh-abc") {
          return { ok: true, unchanged: true, frame_hash: "fh-abc", window_id: 9501, frame: { x: 2600, y: 1500, w: 800, h: 600 }, parked: true, virtual_display_id: 6, streaming: true, source: "stream" };
        }
        return { ok: true, data: PNG_1X1.toString("base64"), mime: "image/jpeg", frame_hash: "fh-abc", pixels: { w: 640, h: 480 }, window_id: 9501, frame: { x: 2600, y: 1500, w: 800, h: 600 }, parked: true, virtual_display_id: 6, streaming: true, source: "stream" };
      }
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => { fakeLink.alive = false; });

  const runLog = [];
  const backend = createDarwin({
    exec: {
      startAgent: () => fakeLink,
      run: async (cmd, argv) => {
        if (cmd === "/usr/bin/sips" || cmd === "sips") {
          runLog.push({ cmd, argv });
          return { code: 0, stdout: "", stderr: "" };
        }
        const req = JSON.parse(argv[0]);
        runLog.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ agent_cursor: 1, container: 1, window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1 }), stderr: "" };
        }
        if (req.tool === "app_info") {
          return { code: 0, stdout: JSON.stringify({ found: true, name: "PerfApp", pid: 707, bundle_id: "com.test.perf", frontmost: false }), stderr: "" };
        }
        if (req.tool === "window_info") {
          return { code: 0, stdout: JSON.stringify({ window_id: 9501, window_index: 0, pid: 707, name: "PerfApp", points: { x: 2600, y: 1500, w: 800, h: 600 } }), stderr: "" };
        }
        if (req.tool === "hit_test") return { code: 0, stdout: JSON.stringify({ found: false }), stderr: "" };
        if (req.tool === "displays") return { code: 0, stdout: JSON.stringify([{ index: 1, id: 1, scale: 1, points: { x: 0, y: 0, w: 1440, h: 900 } }]), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed", x: 0, y: 0 }), stderr: "" };
      },
    },
  });

  await backend.open_application({ name: "PerfApp", activate: false });

  await backend.double_click({ target: { type: "coordinate", x: 2700, y: 1600 } });
  const dblPtr = runLog.findLast((r) => r.tool === "bg_pointer")?.args?.agent_pointer;
  assert.equal(dblPtr?.glide_ms, 0, "parked window skips 180ms hardware glide");
  assert.equal(dblPtr?.kind, "double_click");
  assert.equal(dblPtr?.clicks, 2);

  await backend.left_click_drag({ from_target: { type: "coordinate", x: 2650, y: 1550 }, to: { type: "coordinate", x: 2800, y: 1700 } });
  const dragPtr = runLog.findLast((r) => r.tool === "bg_pointer")?.args?.agent_pointer;
  assert.equal(dragPtr?.glide_ms, 0);
  assert.equal(dragPtr?.kind, "drag");
  assert.equal(dragPtr?.from_x, 2650);
  assert.equal(dragPtr?.from_y, 1550);

  await backend.scroll({ target: { type: "coordinate", x: 2720, y: 1620 }, direction: "down", amount: 3 });
  const scrollPtr = runLog.findLast((r) => r.tool === "bg_pointer")?.args?.agent_pointer;
  assert.equal(scrollPtr?.kind, "scroll");
  assert.equal(scrollPtr?.scroll_dy, -3);

  const appInfoBefore = runLog.filter((r) => r.tool === "app_info").length;
  const f1 = await backend.liveFrame({ max_dimension: 800 });
  assert.equal(f1.frame_hash, "fh-abc");
  assert.ok(f1.data_url?.startsWith("data:image/jpeg;base64,"));
  assert.equal(f1.pointer?.kind, "scroll");
  assert.equal(f1.pointer?.scroll_dir, "down");

  const f2 = await backend.liveFrame({ max_dimension: 800, if_none_match: "fh-abc" });
  assert.equal(f2.unchanged, true);
  assert.equal(f2.frame_hash, "fh-abc");
  assert.equal(f2.data_url, null);
  assert.equal(runLog.filter((r) => r.tool === "app_info").length, appInfoBefore, "unchanged liveFrame must not invoke checkTargetAlive/app_info");

  const displaysBefore = runLog.filter((r) => r.tool === "displays").length;
  const sipsBefore = runLog.filter((r) => r.cmd === "/usr/bin/sips" || r.cmd === "sips").length;
  const shot = await backend.screenshot({ max_dimension: 800 });
  assert.equal(shot.pixels?.w, 1200);
  assert.equal(agentReqs.findLast((r) => r.cmd === "capture")?.payload?.max_dimension, 800);
  assert.equal(runLog.filter((r) => r.tool === "displays").length, displaysBefore, "window screenshot with points skips redundant displayInfo()");
  assert.equal(runLog.filter((r) => r.cmd === "/usr/bin/sips" || r.cmd === "sips").length, sipsBefore, "screenshot skips sips when capture pixels already fit max_dimension");

  await backend.preview({ enabled: true });
  assert.equal(agentReqs.findLast((r) => r.cmd === "capture")?.payload?.max_dimension, 1120);
  await backend.closeSession();

  const dir = fs.mkdtempSync(path.join(tmpRoot, "et-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "ret-"));
  const sock = endpoint("etags");
  const shotFile = path.join(recDir, "shot.png");
  fs.writeFileSync(shotFile, PNG_1X1);

  let helloCalls = 0;
  const liveReqs = [];
  const conns = new Set();
  const mockDaemon = net.createServer((conn) => {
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
          helloCalls += 1;
          conn.write(JSON.stringify({ ok: true, app: { id: "net.codewhale.computer-use", name: "Codewhale Computer Use", version: APP_VERSION, sessionProtocol: 2, backgroundProtocol: 1, controlProtocol: 2, consentProtocol: 0, hostTrustProtocol: 0, pid: process.pid, platform: process.platform, socket: sock } }) + "\n");
        } else if (req.tool === "open_session") {
          conn.write(JSON.stringify({ ok: true, leaseToken: "tok-etag" }) + "\n");
        } else if (req.tool === "screenshot") {
          conn.write(JSON.stringify({ ok: true, platform: process.platform, tool: "screenshot", data: { file: shotFile, path: shotFile, bytes: PNG_1X1.length, points: { x: 0, y: 0, w: 100, h: 100 }, pixels: { w: 1, h: 1 }, scale: 1 } }) + "\n");
        } else if (req.tool === "ui_live_frame") {
          liveReqs.push(req);
          if (req.if_none_match === "stream-v1") {
            conn.write(JSON.stringify({ ok: true, unchanged: true, frame_hash: "stream-v1", target: { name: "Notes", pid: 42 }, source: "stream" }) + "\n");
          } else {
            conn.write(JSON.stringify({ ok: true, data_url: `data:image/png;base64,${PNG_1X1.toString("base64")}`, frame_hash: "stream-v1", target: { name: "Notes", pid: 42 }, source: "stream" }) + "\n");
          }
        } else {
          conn.write(JSON.stringify({ ok: true, platform: process.platform, tool: req.tool, data: { ok: true } }) + "\n");
        }
      }
    });
  });
  await new Promise((resolve) => mockDaemon.listen(sock, resolve));

  const mcp = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: { ...process.env, CODEWHALE_CU_STATE_DIR: dir, CODEWHALE_CU_RECORDINGS_DIR: recDir, CODEWHALE_CU_APP_SOCKET: sock, CODEWHALE_CU_APP_WARM: "off" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcp.stdin.write(hostKeysLine());
  t.after(async () => {
    mcp.kill("SIGTERM");
    for (const c of conns) c.destroy();
    await new Promise((resolve) => mockDaemon.close(() => resolve()));
    if (process.platform !== "win32") try { fs.unlinkSync(sock); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  });

  const pending = new Map();
  let nextId = 1;
  let mbuf = "";
  mcp.stdout.setEncoding("utf8");
  mcp.stdout.on("data", (c) => {
    mbuf += c;
    let i;
    while ((i = mbuf.indexOf("\n")) !== -1) {
      const line = mbuf.slice(0, i).trim();
      mbuf = mbuf.slice(i + 1);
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
  await rpc("tools/call", { name: "screenshot", arguments: {} });
  const lf1 = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(lf1.result.structuredContent?.frame_hash, "stream-v1");
  const hellosAfterFirstPoll = helloCalls;

  const lf2 = await rpc("tools/call", { name: "ui_live_frame", arguments: { if_none_match: "stream-v1" } });
  const lf3 = await rpc("tools/call", { name: "ui_live_frame", arguments: { if_none_match: "stream-v1" } });
  assert.equal(lf2.result.structuredContent?.unchanged, true);
  assert.equal(lf2.result.structuredContent?.data_url, null, "unchanged stream frame must skip last-raster fallback");
  assert.equal(lf2.result.structuredContent?.frame_hash, "stream-v1");
  assert.equal(lf3.result.structuredContent?.unchanged, true);
  assert.equal(helloCalls, hellosAfterFirstPoll, "cached binding.appExec skips hello round-trips on consecutive polls");

  const dirDirect = fs.mkdtempSync(path.join(tmpRoot, "mcp-raster-etag-"));
  const recDirect = fs.mkdtempSync(path.join(tmpRoot, "rec-raster-etag-"));
  const mcpDirect = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_STATE_DIR: dirDirect,
      CODEWHALE_CU_RECORDINGS_DIR: recDirect,
      CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests/fixtures/fake-backend.mjs"),
      FAKE_BACKEND_CALLS: path.join(dirDirect, "calls.jsonl"),
      FAKE_BACKEND_CONTROL: path.join(dirDirect, "control.json"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcpDirect.stdin.write(hostKeysLine());
  t.after(() => {
    mcpDirect.kill("SIGTERM");
    fs.rmSync(dirDirect, { recursive: true, force: true });
    fs.rmSync(recDirect, { recursive: true, force: true });
  });
  const dPending = new Map();
  let dId = 1;
  let dbuf = "";
  mcpDirect.stdout.setEncoding("utf8");
  mcpDirect.stdout.on("data", (c) => {
    dbuf += c;
    let i;
    while ((i = dbuf.indexOf("\n")) !== -1) {
      const line = dbuf.slice(0, i).trim();
      dbuf = dbuf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && dPending.has(msg.id)) { dPending.get(msg.id)(msg); dPending.delete(msg.id); }
    }
  });
  const drpc = (method, params) => new Promise((resolve, reject) => {
    const id = dId++;
    const timer = setTimeout(() => { dPending.delete(id); reject(new Error(`timeout ${method}`)); }, 15_000);
    dPending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    mcpDirect.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });
  await drpc("initialize", { protocolVersion: "2025-06-18" });
  await drpc("tools/call", { name: "screenshot", arguments: {} });
  const r1 = await drpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(r1.result.structuredContent?.source, "last-raster");
  assert.match(r1.result.structuredContent?.frame_hash ?? "", /^r-/);
  assert.ok(r1.result.structuredContent?.data_url?.startsWith("data:image/"));
  const r2 = await drpc("tools/call", { name: "ui_live_frame", arguments: { if_none_match: r1.result.structuredContent.frame_hash } });
  assert.equal(r2.result.structuredContent?.unchanged, true);
  assert.equal(r2.result.structuredContent?.frame_hash, r1.result.structuredContent.frame_hash);
  assert.equal(r2.result.structuredContent?.data_url, null);
  assert.equal(r2.result.structuredContent?.source, "last-raster");
});

test("app-handler focus/park sync and daemon FD3 Pause/Stop cannot be bypassed by MCP ui_control resume", { timeout: 25_000 }, async (t) => {
  saveEnv(t, ["CODEWHALE_CU_TEST_BACKEND", "CODEWHALE_CU_APPROVAL", "CODEWHALE_CU_APP_SOCKET"]);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "focus-park-sec-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "rec-focus-park-"));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  let parked = true;
  return {
    platform: "darwin",
    async probe() { return { platform: "darwin", capabilities: { screenshot: true } }; },
    async list_apps() { return { apps: [{ name: "Notes", pid: 4110, bundle_id: "com.apple.Notes" }] }; },
    async get_app_state() { return { found: true, pid: 4110, name: "Notes", bundle_id: "com.apple.Notes", elements: [{ index: 0, path: [0], windowIndex: 0, role: "AXButton", label: "OK", position: { x: 1, y: 1 }, size: { w: 20, h: 20 } }] }; },
    async open_application(args) {
      parked = args?.name !== "WindowModeApp";
      return {
        launched: false,
        activate: false,
        isolated_desktop: parked,
        container: parked
          ? { mode: "virtual", window_id: 8200, parked: true, virtual_display_id: 7 }
          : { mode: "window", window_id: 8201, parked: false, virtual_display_id: 0 },
        resolved: { name: args?.name || "Notes", pid: 4110, bundle_id: "com.apple.Notes", frontmost: false },
      };
    },
    async type() { return { action_sent: true }; },
    async input_owner() { return { pid: 4110, name: "Notes", bundle_id: "com.apple.Notes" }; },
    async focusBoundApp() {
      parked = false;
      return { focused: true, unparked: true, stillParked: false, parked: false, restored: [{ window_id: 8200, pid: 4110, restored: true }], target: { name: "Notes", pid: 4110 } };
    },
    async parkContainer() {
      if (parked === false) {
        return { parked: false, backgrounded: true, mode: "window", returned_focus: true, restored_app: { pid: 999, name: "Codewhale" }, window_id: 8201, virtual_display_id: 0 };
      }
      parked = true;
      return { parked: true, mode: "virtual", container: { mode: "virtual", window_id: 8200, parked: true, virtual_display_id: 7 }, virtual_display_id: 7, window_id: 8200 };
    },
    async unparkContainer() { parked = false; return { unparked: true, stillParked: false, restored: [] }; },
    async liveFrame() { return { ok: true, data_url: null, target: { name: "Notes", pid: 4110 }, parked, source: "stream" }; },
    async releaseInput() {},
    async closeSession() {},
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = customBackend;
  delete process.env.CODEWHALE_CU_APPROVAL;
  const sa = `fp-a-${Date.now()}`;
  const sb = `fp-b-${Date.now()}`;
  t.after(async () => {
    await closeSession(sa).catch(() => {});
    await closeSession(sb).catch(() => {});
  });

  await handleApp({ tool: "open_application", args: { name: "Notes", activate: false } }, { computerId: "local", sessionId: sa });
  await handleApp({ tool: "open_application", args: { name: "Notes", activate: false } }, { computerId: "local", sessionId: sb });
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === sa)?.target?.parked, true);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === sb)?.target?.parked, true);

  const focused = await focusSession(sa);
  assert.equal(focused.focused, true);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === sa)?.target?.parked, false);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === sb)?.target?.parked, false);

  const parkedBg = await parkSession(sa);
  assert.equal(parkedBg.backgrounded, true);
  assert.equal(parkedBg.returned_focus, true);
  assert.equal(controlStatus().sessions.find((s) => s.sessionId === sa)?.mode, "background");

  const sock = endpoint("fp-sec");
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  const daemon = spawn(process.execPath, [path.join(ROOT, "app/daemon.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_APP_SOCKET: sock,
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_TEST_BACKEND: customBackend,
      CU_SELECTOR_PLATFORM: "darwin",
      CODEWHALE_CU_CONTROL_FD: "3",
    },
    stdio: ["ignore", "ignore", "pipe", "overlapped"],
  });
  const daemonExited = new Promise((resolve) => daemon.once("exit", resolve));
  const openSockets = [];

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
        if (msg.id != null && pendingCtrl.has(msg.id)) { pendingCtrl.get(msg.id)(msg); pendingCtrl.delete(msg.id); }
      } catch {}
    }
  });
  const sendCtrl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pendingCtrl.delete(id); reject(new Error(`FD3 timeout: ${payload.command}`)); }, 5_000);
    pendingCtrl.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdio[3].write(JSON.stringify({ id, ...payload }) + "\n");
  });

  const mcp = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: { ...process.env, CODEWHALE_CU_STATE_DIR: dir, CODEWHALE_CU_RECORDINGS_DIR: recDir, CODEWHALE_CU_APP_SOCKET: sock, CODEWHALE_CU_APP_WARM: "off" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcp.stdin.write(hostKeysLine());

  t.after(async () => {
    mcp.kill("SIGTERM");
    for (const s of openSockets) s.destroy();
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([daemonExited, delay(3_000)]);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  });

  await Promise.all([
    sendCtrl({ command: "host_trust_state", hosts: [] }),
    sendCtrl({ command: "capabilities", consent: 1, hostTrust: 0 }),
  ]);
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, "app-run.json")); i += 1) await delay(25);
  assert.ok(fs.existsSync(path.join(dir, "app-run.json")));

  const restricted = await appRequest({ tool: "open_session", sessionId: "s-ro", grant: ["screenshot"] }, { keepOpen: true, timeoutMs: 5_000 });
  openSockets.push(restricted.socket);
  const roFocus = await appRequest({ tool: "focus_container", sessionId: "s-ro", leaseToken: restricted.reply.leaseToken });
  assert.equal(roFocus.ok, false);
  assert.equal(roFocus.error?.code, "not_granted");
  const roPark = await appRequest({ tool: "park_container", sessionId: "s-ro", leaseToken: restricted.reply.leaseToken });
  assert.equal(roPark.ok, false);
  assert.equal(roPark.error?.code, "not_granted");

  const pending = new Map();
  let nextId = 1;
  let mbuf = "";
  mcp.stdout.setEncoding("utf8");
  mcp.stdout.on("data", (c) => {
    mbuf += c;
    let i;
    while ((i = mbuf.indexOf("\n")) !== -1) {
      const line = mbuf.slice(0, i).trim();
      mbuf = mbuf.slice(i + 1);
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
  const openRes = await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  assert.equal(openRes.result.isError, undefined);

  const stBefore = await sendCtrl({ command: "status" });
  const liveSid = stBefore.sessions?.[0]?.sessionId;
  assert.ok(liveSid);
  const afterFd3Focus = await sendCtrl({ command: "focus_session", sessionId: liveSid });
  assert.equal(afterFd3Focus.sessions.find((s) => s.sessionId === liveSid)?.target?.parked, false);
  const afterFd3Park = await sendCtrl({ command: "park_session", sessionId: liveSid });
  assert.equal(afterFd3Park.sessions.find((s) => s.sessionId === liveSid)?.mode, "background");

  const seen = JSON.parse((await rpc("tools/call", { name: "get_app_state", arguments: { app_ref: { name: "Notes" } } })).result.content[0].text);
  assert.equal(seen.ok, true, JSON.stringify(seen));
  await sendCtrl({ command: "pause" });
  const elementWhilePaused = JSON.parse((await rpc("tools/call", { name: "left_click", arguments: { target: { type: "element", index: 0, state_id: seen.state_id } } })).result.content[0].text);
  assert.equal(elementWhilePaused.error.code, "control_paused", JSON.stringify(elementWhilePaused));
  const blockedFocusWhilePaused = await rpc("tools/call", { name: "ui_control", arguments: { action: "focus" } });
  assert.equal(blockedFocusWhilePaused.result.isError, true);
  assert.equal(blockedFocusWhilePaused.result.structuredContent?.error?.code, "control_paused");

  await rpc("tools/call", { name: "ui_control", arguments: { action: "resume" } });
  const typeWhileDaemonPaused = await rpc("tools/call", { name: "type", arguments: { text: "must-stay-blocked" } });
  assert.equal(typeWhileDaemonPaused.result.isError, true);
  assert.equal(JSON.parse(typeWhileDaemonPaused.result.content[0].text).error.code, "control_paused", "ui_control resume must NEVER bypass FD3 daemon pause");
  const frameWhileDaemonPaused = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameWhileDaemonPaused.result.structuredContent?.paused, true);
  assert.equal(frameWhileDaemonPaused.result.structuredContent?.daemon_paused, true);

  await sendCtrl({ command: "stop" });
  await rpc("tools/call", { name: "ui_control", arguments: { action: "resume" } });
  const typeWhileDaemonStopped = await rpc("tools/call", { name: "type", arguments: { text: "must-stay-stopped" } });
  assert.equal(typeWhileDaemonStopped.result.isError, true);
  assert.equal(JSON.parse(typeWhileDaemonStopped.result.content[0].text).error.code, "control_stopped", "ui_control resume must NEVER bypass FD3 daemon stop");
  const frameWhileDaemonStopped = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameWhileDaemonStopped.result.structuredContent?.stopped, true);

  await sendCtrl({ command: "resume" });
  const openAfterResume = await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  assert.equal(openAfterResume.result.isError, undefined, JSON.stringify(openAfterResume.result));
  const stateAfterResume = await rpc("tools/call", { name: "get_app_state", arguments: {} });
  assert.equal(stateAfterResume.result.isError, undefined, JSON.stringify(stateAfterResume.result));
  const sessPause = await rpc("tools/call", { name: "ui_control", arguments: { action: "pause" } });
  assert.equal(sessPause.result.structuredContent?.session_paused, true);
  const blockedBySessPause = await rpc("tools/call", { name: "type", arguments: { text: "blocked-local" } });
  assert.equal(JSON.parse(blockedBySessPause.result.content[0].text).error.code, "session_paused");
  const roWhileSessPaused = await rpc("tools/call", { name: "request_access", arguments: {} });
  assert.equal(roWhileSessPaused.result.isError, undefined, "read-only tools stay allowed during session pause");
  await rpc("tools/call", { name: "ui_control", arguments: { action: "resume" } });
  const okAfterSessResume = await rpc("tools/call", { name: "type", arguments: { text: "works-again" } });
  assert.equal(okAfterSessResume.result.isError, undefined, JSON.stringify(okAfterSessResume.result));

  await rpc("tools/call", { name: "stop_computer_control", arguments: {} });
  const focusAfterKill = await rpc("tools/call", { name: "ui_control", arguments: { action: "focus" } });
  assert.equal(focusAfterKill.result.isError, true);
  assert.equal(focusAfterKill.result.structuredContent?.error?.code, "control_stopped");
  const parkAfterKill = await rpc("tools/call", { name: "ui_control", arguments: { action: "park" } });
  assert.equal(parkAfterKill.result.isError, true);
  assert.equal(parkAfterKill.result.structuredContent?.error?.code, "control_stopped");
});

test("privacy-safe viewport telemetry strips typed secrets, bare keys, clipboard/script text, and normalizes rich pointer events", async (t) => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "mcp-telemetry-"));
  const recDir = fs.mkdtempSync(path.join(tmpRoot, "rec-telemetry-"));
  const shotFile = path.join(recDir, "shot.png");
  fs.writeFileSync(shotFile, PNG_1X1);
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
const ELS = [
  { index: 0, role: "AXSecureTextField", label: "Password", windowIndex: 0, path: [0], position: { x: 10, y: 10 }, size: { w: 120, h: 24 } },
  { index: 1, role: "AXTextField", label: "Search", windowIndex: 0, path: [1], position: { x: 10, y: 40 }, size: { w: 120, h: 24 } },
  { index: 2, role: "AXTextField", label: "API Token", windowIndex: 0, path: [2], position: { x: 10, y: 70 }, size: { w: 120, h: 24 } },
];
export function create() {
  return {
    platform: "darwin",
    async open_application(args) {
      return { launched: false, activate: false, resolved: { name: args.name || "Notes", pid: 500, bundle_id: "com.apple.Notes", frontmost: false }, container: { mode: "window", window_id: 50, parked: false, streaming: true } };
    },
    async screenshot() {
      return { file: ${JSON.stringify(shotFile)}, path: ${JSON.stringify(shotFile)}, bytes: ${PNG_1X1.length}, points: { x: 100, y: 200, w: 1000, h: 500 }, pixels: { w: 1000, h: 500 }, scale: 1 };
    },
    async get_app_state() {
      return { found: true, pid: 500, name: "Notes", bundle_id: "com.apple.Notes", elements: ELS };
    },
    async resolve_element(req) {
      const el = ELS[req?.path?.[0] ?? 0] ?? ELS[0];
      return { found: true, element: { role: el.role, label: el.label, position: el.position, size: el.size }, reason: null };
    },
    async focus() { return { action_sent: true, focused: true }; },
    async type(args) { return { action_sent: true, verified: true, element: args.target }; },
    async set_value(args) { return { action_sent: true, verified: true, element: args.target }; },
    async key() { return { action_sent: true }; },
    async hold_key() { return { action_sent: true }; },
    async write_clipboard() { return { written: 20 }; },
    async read_clipboard() { return { text: "ClipboardSecretValue", encoding: "utf8" }; },
    async app_script() { return { stdout: "SecretOutput" }; },
    async left_click() { return { action_sent: true }; },
    async double_click() { return { action_sent: true }; },
    async right_click() { return { action_sent: true }; },
    async left_click_drag() { return { action_sent: true }; },
    async scroll() { return { action_sent: true }; },
    async releaseInput() {},
    async closeSession() {},
  };
}
`);
  const mcp = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: { ...process.env, CODEWHALE_CU_APP: "off", CODEWHALE_CU_APP_WARM: "off", CODEWHALE_CU_STATE_DIR: dir, CODEWHALE_CU_RECORDINGS_DIR: recDir, CODEWHALE_CU_TEST_BACKEND: customBackend },
    stdio: ["pipe", "pipe", "pipe"],
  });
  mcp.stdin.write(hostKeysLine());
  t.after(() => {
    mcp.kill("SIGTERM");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(recDir, { recursive: true, force: true });
  });

  const pending = new Map();
  let nextId = 1;
  let mbuf = "";
  mcp.stdout.setEncoding("utf8");
  mcp.stdout.on("data", (c) => {
    mbuf += c;
    let i;
    while ((i = mbuf.indexOf("\n")) !== -1) {
      const line = mbuf.slice(0, i).trim();
      mbuf = mbuf.slice(i + 1);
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
  await rpc("tools/call", { name: "open_application", arguments: { name: "Notes" } });
  const stateRes = await rpc("tools/call", { name: "get_app_state", arguments: {} });
  const stateBody = JSON.parse(stateRes.result.content[0].text);
  const pwRef = stateBody.elements[0].ref;
  const searchRef = stateBody.elements[1].ref;
  const tokRef = stateBody.elements[2].ref;

  await rpc("tools/call", { name: "type", arguments: { target: pwRef, text: "SuperSecretPassword!99" } });
  const fPw = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.equal(JSON.stringify(fPw).includes("SuperSecretPassword!99"), false);
  assert.equal(fPw.recent_actions.at(-2)?.label, "Focused protected field");
  assert.equal(fPw.recent_actions.at(-1)?.label, "Typed in protected field");

  await rpc("tools/call", { name: "type", arguments: { target: searchRef, text: "PrivateQuery99" } });
  await rpc("tools/call", { name: "set_value", arguments: { target: tokRef, value: "SecretApiToken42" } });
  await rpc("tools/call", { name: "write_clipboard", arguments: { text: "TopSecretClipboard99" } });
  await rpc("tools/call", { name: "app_script", arguments: { script: 'return "SecretScript77"' } });

  const fSec = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  const dumpedSec = JSON.stringify(fSec);
  for (const secret of ["SuperSecretPassword!99", "PrivateQuery99", "SecretApiToken42", "TopSecretClipboard99", "SecretScript77", "ClipboardSecretValue"]) {
    assert.equal(dumpedSec.includes(secret), false, `secret leaked in telemetry: ${secret}`);
  }
  assert.equal(fSec.recent_actions.length, 5);
  assert.deepEqual(
    fSec.recent_actions.map((a) => a.label),
    ["Focused 'Search'", "Typed in 'Search'", "Typed in protected field", "Updated clipboard", "Ran script"],
  );

  await rpc("tools/call", { name: "key", arguments: { text: "a" } });
  await rpc("tools/call", { name: "key", arguments: { text: "5" } });
  await rpc("tools/call", { name: "key", arguments: { text: "cmd+k" } });
  await rpc("tools/call", { name: "key", arguments: { text: "return" } });
  await rpc("tools/call", { name: "hold_key", arguments: { text: "x", duration: 0.05 } });

  const fKeys = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.deepEqual(
    fKeys.recent_actions.map((a) => ({ label: a.label, keycap: a.keycap ?? null })),
    [
      { label: "Key press", keycap: null },
      { label: "Key press", keycap: null },
      { label: "Pressed ⌘K", keycap: "⌘K" },
      { label: "Pressed ↩", keycap: "↩" },
      { label: "Key press", keycap: null },
    ],
  );
  assert.equal(fKeys.pointer?.keycap, "↩");

  await rpc("tools/call", { name: "key", arguments: { text: "shift+p" } });
  await rpc("tools/call", { name: "key", arguments: { text: "shift+1" } });
  await rpc("tools/call", { name: "key", arguments: { text: "shift+/" } });
  await rpc("tools/call", { name: "key", arguments: { text: "shift+tab" } });
  await rpc("tools/call", { name: "key", arguments: { text: "cmd+shift+p" } });
  const fShift = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.deepEqual(
    fShift.recent_actions.map((a) => ({ label: a.label, keycap: a.keycap ?? null })),
    [
      { label: "Key press", keycap: null },
      { label: "Key press", keycap: null },
      { label: "Key press", keycap: null },
      { label: "Pressed ⇧⇥", keycap: "⇧⇥" },
      { label: "Pressed ⌘⇧P", keycap: "⌘⇧P" },
    ],
  );

  await rpc("tools/call", { name: "screenshot", arguments: {} });
  await rpc("tools/call", { name: "double_click", arguments: { target: { type: "coordinate", space: "screen", x: 600, y: 450 } } });
  const fDbl = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.equal(fDbl.pointer?.kind, "double_click");
  assert.equal(fDbl.pointer?.clicks, 2);
  assert.ok(Math.abs(fDbl.pointer.nx - 0.5) < 0.01 && Math.abs(fDbl.pointer.ny - 0.5) < 0.01);

  await rpc("tools/call", { name: "drag", arguments: { from_target: { type: "coordinate", space: "screen", x: 300, y: 300 }, to: { type: "coordinate", space: "screen", x: 800, y: 500 } } });
  const fDrag = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.equal(fDrag.pointer?.kind, "drag");
  assert.ok(Math.abs(fDrag.pointer.from_nx - 0.2) < 0.01 && Math.abs(fDrag.pointer.nx - 0.7) < 0.01);

  await rpc("tools/call", { name: "scroll", arguments: { target: { type: "coordinate", space: "screen", x: 500, y: 400 }, direction: "up", amount: 2 } });
  const fScroll = (await rpc("tools/call", { name: "ui_live_frame", arguments: {} })).result.structuredContent;
  assert.equal(fScroll.pointer?.kind, "scroll");
  assert.equal(fScroll.pointer?.scroll_dir, "up");
});

test("viewport.html v5.6.1 cockpit supports compact/expanded/hide views, window+virtual focus/park, GPU cursor/drag/scroll/keycap, unchanged ETag, and Steps list", async () => {
  const html = fs.readFileSync(path.join(ROOT, "src/ui/viewport.html"), "utf8").replace(/__CODEWHALE_CU_VERSION__/g, APP_VERSION);
  assert.equal(/https?:\/\//i.test(html), false);
  assert.equal(/\.innerHTML\b/i.test(html), false);
  assert.equal(/backdrop-filter/i.test(html), false);
  assert.ok(html.includes("M215.77 40.96C208.55 41.41"), "embeds exact Codewhale C-curl whale mark");
  assert.ok(html.includes("M0 0 L90 68 L48 74 L29 112 Z"), "embeds exact Codewhale pointer arrow");

  const scriptStart = html.indexOf("<script>");
  const scriptEnd = html.lastIndexOf("</script>");
  const scriptSource = html.slice(scriptStart + "<script>".length, scriptEnd);

  function makeEl(id, tag = "div") {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const styleMap = new Map();
    const children = [];
    const el = {
      id,
      tagName: tag.toUpperCase(),
      className: "",
      hidden: false,
      disabled: false,
      textContent: "",
      alt: "",
      naturalWidth: 800,
      naturalHeight: 600,
      offsetWidth: 10,
      children,
      _src: "",
      _srcSets: 0,
      get src() { return el._src; },
      set src(v) { el._src = v; el._srcSets += 1; },
      get firstChild() { return children[0] ?? null; },
      appendChild: (c) => { children.push(c); return c; },
      removeChild: (c) => { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); return c; },
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      style: {
        setProperty: (k, v) => styleMap.set(k, v),
        removeProperty: (k) => styleMap.delete(k),
        getPropertyValue: (k) => styleMap.get(k) ?? "",
        transform: "",
        left: "",
        top: "",
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      dispatch: (ev, payload = {}) => {
        for (const fn of listeners.get(ev) ?? []) fn(payload);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 220 }),
    };
    return el;
  }

  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(html, /body\[data-fill="true"\]\s+\.shell\s+\.stage[\s\S]*max-height:\s*none;/);
  assert.equal(html.includes('id="liveBtn"'), false, "redundant Live button removed");
  assert.equal(html.includes('id="refreshBtn"'), false, "redundant Refresh button removed");
  assert.equal(html.includes('id="dimLine"'), false, "raw pixel/source debug footer removed");
  const ids = [
    "shell", "title", "titlePrefix", "titleApp", "modeBadge", "computerBadge", "hideBtn", "bodyWrap",
    "returnBtn", "returnIconUp", "returnIconDown", "returnLabel",
    "pauseBtn", "reconnectBtn", "sizeBtn", "expandIcon", "collapseIcon", "sizeLabel", "stopBtn",
    "stage", "frameImg", "cursor", "wakeTrail", "dragSvg", "dragLine",
    "dragStart", "dragHead", "scrollPulse", "actionPill", "actionPillText",
    "keycapBadge", "zoomPill", "emptyState", "emptyTitle", "emptySub",
    "statusLine", "stepsBtn", "stepsBtnWide", "stepsPanel", "stepsList",
  ];
  const els = Object.fromEntries(ids.map((id) => [id, makeEl(id)]));
  els.stepsPanel.hidden = true;
  const docEl = makeEl("html");
  const bodyEl = makeEl("body");
  bodyEl.setAttribute("data-mode", "inline");
  bodyEl.setAttribute("data-fill", "false");

  const posted = [];
  const winListeners = new Map();
  const parent = { postMessage: (msg) => posted.push(msg) };
  const win = {
    parent,
    matchMedia: () => ({ matches: false }),
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
  };
  const doc = {
    hidden: false,
    documentElement: docEl,
    body: bodyEl,
    getElementById: (id) => els[id] ?? null,
    createElement: (tag) => makeEl("", tag),
    addEventListener: () => {},
  };
  const timers = new Set();
  vm.runInNewContext(scriptSource, {
    window: win,
    document: doc,
    setTimeout: (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, Math.min(ms, 40)); timers.add(t); return t; },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    ResizeObserver: class { observe() {} disconnect() {} },
    Date, Math, Number, String, Boolean, Array, Object, Set, Map, Promise, Error, JSON, RegExp,
  });
  const sendFromParent = (data) => {
    for (const fn of winListeners.get("message") ?? []) fn({ source: parent, data });
  };
  const nextPoll = async (previous) => {
    const latest = () => posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_live_frame");
    for (let i = 0; i < 200 && (!latest() || latest() === previous); i += 1) await delay(10);
    assert.ok(latest() && latest() !== previous, "the page asked for another frame");
    return latest();
  };
  const initReq = posted.find((m) => m.method === "ui/initialize");
  sendFromParent({ jsonrpc: "2.0", id: initReq.id, result: { hostCapabilities: { serverTools: true }, hostContext: { displayMode: "inline", containerDimensions: { maxHeight: 420 } } } });
  await delay(10);

  const imgUrl = `data:image/png;base64,${PNG_1X1.toString("base64")}`;
  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        target: { name: "Notes", pid: 42 },
        parked: false,
        streaming: true,
        container_capable: true,
        container_mode: "window",
        frame_hash: "h-win-1",
        data_url: imgUrl,
        pointer: { nx: 0.5, ny: 0.5, kind: "double_click", click: true, clicks: 2, seq: 1 },
        active_action: { seq: 1, tool: "double_click", label: "Double-clicking 'Note'" },
        recent_actions: [{ seq: 1, tool: "double_click", label: "Double-clicked 'Note'", ok: true, at: Date.now() }],
        action_seq: 1,
      },
    },
  });

  assert.equal(els.titlePrefix.textContent + els.titleApp.textContent, "Codewhale is using Notes");
  assert.equal(els.modeBadge.textContent, "Background");
  assert.equal(els.returnBtn.getAttribute("aria-label"), "Bring to front");
  assert.equal(els.returnLabel.textContent, "Focus");
  assert.equal(els.returnIconUp.hidden, false);
  assert.equal(els.returnIconDown.hidden, true);
  assert.equal(els.frameImg._srcSets, 1);
  assert.match(els.cursor.style.transform, /^translate3d\(/);
  assert.equal(els.cursor.style.left, "", "cursor must use GPU transform, never style.left");
  assert.equal(els.cursor.classList.contains("double-click"), true);
  assert.equal(els.actionPill.classList.contains("visible"), true);
  assert.equal(els.actionPillText.textContent, "Double-clicking 'Note'");
  assert.equal(els.stepsBtn.textContent, "1 step");
  assert.equal(els.stepsBtnWide.textContent, "1 step");
  assert.equal(els.stepsList.children.length, 1);

  els.stepsBtn.dispatch("click");
  assert.equal(els.stepsPanel.hidden, false);
  els.sizeBtn.dispatch("click");
  assert.equal(els.shell.getAttribute("data-view"), "expanded");
  assert.equal(els.returnLabel.textContent, "Bring to front");
  els.sizeBtn.dispatch("click");
  assert.equal(els.shell.getAttribute("data-view"), "compact");

  els.hideBtn.dispatch("click");
  assert.equal(els.bodyWrap.hidden, true);
  assert.equal(els.hideBtn.textContent, "Show");
  assert.ok(posted.some((m) => m.method === "ui/notifications/size-changed" && m.params?.height === 42));
  sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "inline", containerDimensions: {} } });
  assert.equal(els.bodyWrap.hidden, false, "entering fill layout restores collapsed body so preview is never trapped hidden");
  assert.equal(els.hideBtn.hidden, true);
  sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "inline", containerDimensions: { maxHeight: 420 } } });
  assert.equal(els.hideBtn.hidden, false);
  assert.equal(els.hideBtn.textContent, "Hide");

  els.stage.dispatch("click");
  const focusCall = posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_control");
  assert.equal(focusCall.params.arguments.action, "focus");
  sendFromParent({ jsonrpc: "2.0", id: focusCall.id, result: { structuredContent: { ok: true, focused: true, parked: false } } });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "On screen");
  assert.equal(els.returnBtn.getAttribute("aria-label"), "Send to background");

  els.returnBtn.dispatch("click");
  const parkBgCall = posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_control");
  assert.equal(parkBgCall.params.arguments.action, "park");
  sendFromParent({ jsonrpc: "2.0", id: parkBgCall.id, result: { structuredContent: { ok: true, parked: false, backgrounded: true, returned_focus: true } } });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "Background");
  assert.equal(els.returnBtn.getAttribute("aria-label"), "Bring to front");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        unchanged: true,
        frame_hash: "h-win-1",
        target: { name: "Notes", pid: 42 },
        parked: false,
        container_capable: true,
        container_mode: "window",
        pointer: { nx: 0.75, ny: 0.75, from_nx: 0.25, from_ny: 0.25, kind: "drag", click: true, seq: 2, keycap: "⌘K" },
        action_seq: 2,
      },
    },
  });
  assert.equal(els.frameImg._srcSets, 1, "unchanged:true must preserve existing frameImg.src without rewriting");
  assert.equal(els.dragSvg.classList.contains("visible"), true);
  assert.equal(els.keycapBadge.textContent, "⌘K");
  assert.equal(els.keycapBadge.classList.contains("visible"), true);

  const etagPoll = await nextPoll();
  assert.equal(etagPoll?.params?.arguments?.if_none_match, "h-win-1");

  els.pauseBtn.dispatch("click");
  const pauseCall = posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_control");
  assert.equal(pauseCall.params.arguments.action, "pause");
  sendFromParent({ jsonrpc: "2.0", id: pauseCall.id, result: { structuredContent: { ok: true, session_paused: true, paused: true } } });
  await delay(10);
  assert.equal(els.pauseBtn.textContent, "Resume");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { ok: true, paused: true, daemon_paused: true, session_paused: false, target: { name: "Notes", pid: 42 } } },
  });
  assert.equal(els.pauseBtn.disabled, true, "daemon pause disables viewport Resume button");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { ok: true, target: { name: "Notes", pid: 42 }, parked: true, container_capable: true, container_mode: "virtual", reduce_motion: true, data_url: imgUrl } },
  });
  assert.equal(els.shell.getAttribute("data-reduced-motion"), "true");
  assert.equal(els.modeBadge.textContent, "Isolated");
  assert.equal(els.returnBtn.getAttribute("aria-label"), "Open on screen");
  els.returnBtn.dispatch("click");
  const vFocus = posted.findLast((m) => m.method === "tools/call" && m.params?.name === "ui_control");
  assert.equal(vFocus.params.arguments.action, "focus");
  sendFromParent({ jsonrpc: "2.0", id: vFocus.id, result: { structuredContent: { ok: true, focused: true, parked: false } } });
  await delay(10);
  assert.equal(els.returnBtn.getAttribute("aria-label"), "Return to container");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { ok: true, target: { name: "Notes", pid: 42 }, parked: false, container_capable: false, container_mode: "off", active_action: null, data_url: imgUrl } },
  });
  assert.equal(els.modeBadge.textContent, "Direct");
  assert.equal(els.statusLine.textContent, "Direct mode");

  const pollBeforeSwitch = await nextPoll(etagPoll);
  assert.ok(pollBeforeSwitch);
  sendFromParent({
    jsonrpc: "2.0",
    id: pollBeforeSwitch.id,
    result: { structuredContent: { ok: true, target: { name: "Safari", pid: 99 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "Switched", "inline card retires itself cleanly when session switches to another app");
  assert.equal(els.reconnectBtn.hidden, false);
  assert.equal(els.cursor.classList.contains("visible"), false, "retiring inline card clears stale cursor overlay");
  assert.equal(els.actionPill.classList.contains("visible"), false, "retiring inline card clears stale action pill");

  sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: { name: "Finder" } } });
  const afterToolInputPoll = await nextPoll(pollBeforeSwitch);
  sendFromParent({
    jsonrpc: "2.0",
    id: afterToolInputPoll.id,
    result: { structuredContent: { ok: true, target: { name: "Finder", pid: 300 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "Background", "tool-input clears stale pinned target so fast poll for new app is not marked Switched");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { ok: true, viewport: true, tool: "preview", target: { name: "Safari", pid: 99 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  const previewPoll = await nextPoll(afterToolInputPoll);
  assert.ok(previewPoll);
  sendFromParent({
    jsonrpc: "2.0",
    id: previewPoll.id,
    result: { structuredContent: { ok: true, target: { name: "Mail", pid: 120 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  await delay(10);
  assert.equal(els.titleApp.textContent, "Mail", "preview viewport follows app switches even in inline maxHeight hosts");
  assert.equal(els.modeBadge.textContent, "Background");

  sendFromParent({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { displayMode: "inline", containerDimensions: {} } });
  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { structuredContent: { ok: true, tool: "open_application", target: { name: "Mail.app" }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  const fixedHeightPoll1 = await nextPoll(previewPoll);
  sendFromParent({
    jsonrpc: "2.0",
    id: fixedHeightPoll1.id,
    result: { structuredContent: { ok: true, target: { name: "Mail", pid: 120 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "Background", "late PID resolution and .app suffix normalization for the same app must not falsely retire the card");
  const fixedHeightPoll2 = await nextPoll(fixedHeightPoll1);
  sendFromParent({
    jsonrpc: "2.0",
    id: fixedHeightPoll2.id,
    result: { structuredContent: { ok: true, target: { name: "Terminal", pid: 222 }, parked: false, container_mode: "window", data_url: imgUrl } },
  });
  await delay(10);
  assert.equal(els.modeBadge.textContent, "Switched", "fixed-height inline open_application card still retires on app switch");

  for (const t of timers) clearTimeout(t);
  timers.clear();
});

test("settings store normalizes values, honors env overrides, and enforces FD3-only mutations on daemon", { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-settings-"));
  const sock = endpoint("settings");
  const savedEnv = {
    CODEWHALE_CU_STATE_DIR: process.env.CODEWHALE_CU_STATE_DIR,
    CODEWHALE_CU_APP_SOCKET: process.env.CODEWHALE_CU_APP_SOCKET,
    CODEWHALE_CU_CONTAINER: process.env.CODEWHALE_CU_CONTAINER,
    CODEWHALE_CU_AGENT_CURSOR: process.env.CODEWHALE_CU_AGENT_CURSOR,
    CODEWHALE_CU_REDUCE_MOTION: process.env.CODEWHALE_CU_REDUCE_MOTION,
    CODEWHALE_CU_APPROVAL: process.env.CODEWHALE_CU_APPROVAL,
  };
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  delete process.env.CODEWHALE_CU_CONTAINER;
  delete process.env.CODEWHALE_CU_AGENT_CURSOR;
  delete process.env.CODEWHALE_CU_REDUCE_MOTION;
  delete process.env.CODEWHALE_CU_APPROVAL;

  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.deepEqual(readSettings({ fresh: true }), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ containerMode: "bogus", agentCursor: "nope", reduceMotion: true }), {
    ...DEFAULT_SETTINGS,
    reduceMotion: true,
  });

  const saved = writeSettings({ containerMode: "virtual", agentCursor: false, reduceMotion: true, showMenuBarLabel: false, autoShowPreview: true });
  assert.deepEqual(saved, {
    containerMode: "virtual",
    showMenuBarLabel: false,
    agentCursor: false,
    reduceMotion: true,
    autoShowPreview: true,
    unbranded: false,
    demoMode: false,
  });
  assert.equal(effectiveContainerMode(), "virtual");
  assert.equal(effectiveAgentCursor(), false);
  assert.equal(effectiveReduceMotion(), true);

  process.env.CODEWHALE_CU_CONTAINER = "off";
  process.env.CODEWHALE_CU_AGENT_CURSOR = "1";
  process.env.CODEWHALE_CU_REDUCE_MOTION = "0";
  assert.equal(effectiveContainerMode(), "off");
  assert.equal(effectiveAgentCursor(), true);
  assert.equal(effectiveReduceMotion(), false);
  delete process.env.CODEWHALE_CU_CONTAINER;
  delete process.env.CODEWHALE_CU_AGENT_CURSOR;
  delete process.env.CODEWHALE_CU_REDUCE_MOTION;

  assert.equal(setApprovalMode("strict"), "strict");
  assert.equal(approvalMode(), "strict");
  assert.equal(setApprovalMode("standard"), "standard");
  assert.equal(approvalMode(), "standard");
  assert.throws(() => setApprovalMode("invalid"), /standard or strict/);

  const mockBackend = path.join(dir, "mock-backend.mjs");
  fs.writeFileSync(mockBackend, `export function create() {
  return {
    platform: "darwin",
    async open_application(args) {
      return { launched: false, activate: false, resolved: { name: args?.name || "Notes", pid: 4410, bundle_id: "com.apple.Notes", frontmost: false } };
    },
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
      CU_SELECTOR_PLATFORM: "darwin",
      CODEWHALE_CU_CONTROL_FD: "3",
    },
    stdio: ["ignore", "ignore", "pipe", "overlapped"],
  });
  const daemonExited = new Promise((resolve) => daemon.once("exit", resolve));
  const openSockets = [];
  let cbuf = "";
  let seq = 0;
  const pendingCtrl = new Map();
  daemon.stdio[3].setEncoding("utf8");
  daemon.stdio[3].on("data", (chunk) => {
    cbuf += chunk;
    let i;
    while ((i = cbuf.indexOf("\n")) >= 0) {
      const line = cbuf.slice(0, i);
      cbuf = cbuf.slice(i + 1);
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && pendingCtrl.has(msg.id)) { pendingCtrl.get(msg.id)(msg); pendingCtrl.delete(msg.id); }
      } catch {}
    }
  });
  const sendCtrl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pendingCtrl.delete(id); reject(new Error(`FD3 timeout: ${payload.command}`)); }, 5_000);
    pendingCtrl.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdio[3].write(JSON.stringify({ id, ...payload }) + "\n");
  });

  t.after(async () => {
    for (const s of openSockets) s.destroy();
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([daemonExited, delay(3_000)]);
  });

  await Promise.all([
    sendCtrl({ command: "host_trust_state", hosts: [] }),
    sendCtrl({ command: "capabilities", consent: 1, hostTrust: 0 }),
  ]);
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, "app-run.json")); i += 1) await delay(25);
  assert.ok(fs.existsSync(path.join(dir, "app-run.json")));

  const st1 = await sendCtrl({ command: "set_settings", settings: { containerMode: "window", showMenuBarLabel: true, agentCursor: true, reduceMotion: false, autoShowPreview: false } });
  assert.deepEqual(st1.settings, DEFAULT_SETTINGS);

  const st2 = await sendCtrl({ command: "set_approval_mode", mode: "strict" });
  assert.equal(st2.approval, "strict");
  const st3 = await sendCtrl({ command: "set_approval_mode", mode: "standard" });
  assert.equal(st3.approval, "standard");

  const sess = await appRequest({ tool: "open_session", sessionId: "s-settings-guard" }, { keepOpen: true, timeoutMs: 5_000 });
  openSockets.push(sess.socket);
  for (const forbidden of ["set_settings", "set_approval_mode"]) {
    const res = await appRequest({ tool: forbidden, sessionId: "s-settings-guard", leaseToken: sess.reply.leaseToken, settings: { agentCursor: false }, mode: "standard" });
    assert.equal(res.ok, false);
    assert.equal(res.error?.code, "tool_not_allowed");
  }

  const stOff = await sendCtrl({ command: "set_settings", settings: { containerMode: "off" } });
  assert.equal(stOff.settings.containerMode, "off");
  const openOff = await appRequest({ tool: "open_application", args: { name: "Notes", activate: false }, sessionId: "s-settings-guard", leaseToken: sess.reply.leaseToken });
  assert.equal(openOff.ok, true);
  const stAfterOffOpen = await sendCtrl({ command: "status" });
  const offSession = stAfterOffOpen.sessions.find((s) => s.sessionId === "s-settings-guard");
  assert.equal(offSession?.target?.containerEnabled, false, "containerMode=off in settings.json must set containerEnabled=false");

  const panelSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "control-panel.h"), "utf8");
  assert.ok(panelSrc.includes("NSVariableStatusItemLength"));
  assert.ok(panelSrc.includes("updateStatusBarWithMode:"));
  assert.ok(panelSrc.includes("set_settings"));
  assert.ok(panelSrc.includes("set_approval_mode"));
  assert.equal(panelSrc.includes("CODEWHALE_CU_APPROVAL"), false, "control-panel UI copy must not expose raw env var names");
  const previewSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "container-preview.h"), "utf8");
  assert.ok(previewSrc.includes("containerModeOff"));
});

import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { createBridgeServer } from "../src/bridge-server.mjs";
import { appRequest, appSessionRequest, hello } from "../src/app-socket.mjs";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-bridge-"));
const backendFixture = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "fixtures", "session-backend.mjs");
after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function testEndpoint(name) {
  return process.platform === "win32"
    ? `\\\\.\\pipe\\cu-bridge-${process.pid}-${name}`
    : path.join(tmpRoot, `${name}.sock`);
}

test("bridge-server serves hello, verifies bridgeToken, and enforces pause/resume/revoke", async (t) => {
  const prevSocket = process.env.CODEWHALE_CU_APP_SOCKET;
  const prevToken = process.env.CODEWHALE_CU_BRIDGE_TOKEN;
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const stateDir = fs.mkdtempSync(path.join(tmpRoot, "state-"));
  const socketPath = testEndpoint("auth");
  const token = "secret-bridge-token-123";
  const states = [];
  process.env.CODEWHALE_CU_STATE_DIR = stateDir;
  process.env.CODEWHALE_CU_TEST_BACKEND = backendFixture;
  process.env.CODEWHALE_CU_APP_SOCKET = socketPath;
  process.env.CU_SESSION_CALLS = path.join(stateDir, "calls.jsonl");
  delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;

  const bridge = createBridgeServer({
    socketPath,
    bridgeToken: token,
    readPermissions: async () => ({ accessibility: true, screen_recording: false }),
    onStateChange: (s) => states.push(s),
  });
  t.after(async () => {
    await bridge.stop();
    if (prevSocket === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSocket;
    if (prevToken === undefined) delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;
    else process.env.CODEWHALE_CU_BRIDGE_TOKEN = prevToken;
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND;
    else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
    else process.env.CODEWHALE_CU_STATE_DIR = prevState;
    delete process.env.CU_SESSION_CALLS;
  });

  await bridge.start();
  const info = await hello();
  assert.equal(info.embedded, true);
  assert.equal(info.sessionProtocol, 2);
  assert.equal(info.consentProtocol, 1);
  assert.deepEqual(info.grants, { accessibility: true, screen_recording: false });

  await assert.rejects(
    appSessionRequest({ tool: "list_apps", sessionId: "s-bad-token", args: {} }),
    (err) => err.code === "bridge_auth_failed",
  );

  process.env.CODEWHALE_CU_BRIDGE_TOKEN = token;
  const opened = await appSessionRequest({ tool: "get_app_state", sessionId: "s-good", args: { app_ref: { name: "Practice" } } });
  assert.equal(opened.ok, true);

  await bridge.pause();
  assert.equal(bridge.status().mode, "paused");
  const pausedReply = await appSessionRequest({ tool: "screenshot", sessionId: "s-good", args: {} });
  assert.equal(pausedReply.ok, false);
  assert.equal(pausedReply.error.code, "control_paused");

  await bridge.resume();
  assert.equal(bridge.status().mode, "ready");
  const resumedReply = await appSessionRequest({ tool: "list_apps", sessionId: "s-good", args: {} });
  assert.equal(resumedReply.ok, true);

  await bridge.stopControl();
  assert.equal(bridge.status().mode, "stopped");
  const stoppedReply = await appSessionRequest({ tool: "list_apps", sessionId: "s-good", args: {} });
  assert.equal(stoppedReply.ok, false);
  assert.equal(stoppedReply.error.code, "control_stopped");

  await bridge.revokeAll();
  assert.equal(bridge.status().mode, "ready");
  assert.ok(states.length >= 3);
  await bridge.stop();
  assert.equal(bridge.status().running, false);
  if (process.platform !== "win32") assert.equal(fs.existsSync(socketPath), false);
});

test("bridge-server surfaces consent requests and resolves allow/deny", async (t) => {
  const prevSocket = process.env.CODEWHALE_CU_APP_SOCKET;
  const prevToken = process.env.CODEWHALE_CU_BRIDGE_TOKEN;
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const stateDir = fs.mkdtempSync(path.join(tmpRoot, "consent-state-"));
  const socketPath = testEndpoint("consent");
  process.env.CODEWHALE_CU_STATE_DIR = stateDir;
  process.env.CODEWHALE_CU_TEST_BACKEND = backendFixture;
  process.env.CODEWHALE_CU_APP_SOCKET = socketPath;
  process.env.CU_SESSION_CALLS = path.join(stateDir, "calls.jsonl");
  delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;

  const bridge = createBridgeServer({ socketPath });
  t.after(async () => {
    await bridge.stop();
    if (prevSocket === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSocket;
    if (prevToken === undefined) delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;
    else process.env.CODEWHALE_CU_BRIDGE_TOKEN = prevToken;
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND;
    else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
    else process.env.CODEWHALE_CU_STATE_DIR = prevState;
    delete process.env.CU_SESSION_CALLS;
  });

  await bridge.start();
  const pendingAllow = appSessionRequest({
    tool: "consent_request",
    kind: "allow_app",
    app: { name: "Practice" },
    sessionId: "s-consent",
  });

  for (let i = 0; i < 100 && !bridge.status().pendingConsent; i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const prompt = bridge.status().pendingConsent;
  assert.ok(prompt);
  assert.match(prompt.headline, /Practice/);

  const responded = bridge.respondConsent(prompt.id, true);
  assert.equal(responded.handled, true);
  const reply = await pendingAllow;
  assert.equal(reply.ok, true);
  assert.equal(reply.decision, "allow");

  const statusReply = await appRequest({ tool: "hello" });
  assert.equal(statusReply.ok, true);
});

test("bridge-server supports focus_container, park_container, ui_live_frame if_none_match, and stop_work resetGen", async (t) => {
  const prevSocket = process.env.CODEWHALE_CU_APP_SOCKET;
  const prevToken = process.env.CODEWHALE_CU_BRIDGE_TOKEN;
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const stateDir = fs.mkdtempSync(path.join(tmpRoot, "container-state-"));
  const containerFixture = path.join(stateDir, "container-backend.mjs");
  fs.writeFileSync(containerFixture, `export function create() {
  let parked = false;
  let bound = null;
  return {
    async probe() { return { ready: true, capabilities: { background_capture: true, live_frame: true, container: true } }; },
    async list_apps() { return bound ? [{ name: bound.name, pid: bound.pid, frontmost: !parked }] : []; },
    async open_application({ name }) {
      bound = { name, pid: 4242, title: name };
      parked = false;
      return { launched: true, name, resolved: bound, container: { mode: "window", pid: 4242, window_id: 9001, parked: false, streaming: true } };
    },
    async focusBoundApp() {
      parked = false;
      return { focused: true, frontmost: true, window_id: 9001, pid: 4242, name: bound?.name ?? "Practice" };
    },
    async parkContainer() {
      parked = true;
      return { parked: false, backgrounded: true, returned_focus: true, window_id: 9001 };
    },
    async liveFrame({ if_none_match } = {}) {
      if (if_none_match === "etag-1") {
        return { ok: true, unchanged: true, frame_hash: "etag-1", data_url: null, streaming: true, source: "print_window", target: bound };
      }
      return { ok: true, frame_hash: "etag-1", data_url: "data:image/jpeg;base64,AA==", streaming: true, source: "print_window", target: bound };
    },
    async releaseInput() {},
    async closeSession() { bound = null; },
  };
}
`);
  const socketPath = testEndpoint("container");
  process.env.CODEWHALE_CU_STATE_DIR = stateDir;
  process.env.CODEWHALE_CU_TEST_BACKEND = containerFixture;
  process.env.CODEWHALE_CU_APP_SOCKET = socketPath;
  delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;

  const bridge = createBridgeServer({ socketPath });
  t.after(async () => {
    await bridge.stop();
    if (prevSocket === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSocket;
    if (prevToken === undefined) delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;
    else process.env.CODEWHALE_CU_BRIDGE_TOKEN = prevToken;
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND;
    else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
    else process.env.CODEWHALE_CU_STATE_DIR = prevState;
  });

  await bridge.start();
  const sid = "s-container";
  const openRes = await appSessionRequest({ tool: "open_application", sessionId: sid, args: { name: "Practice", activate: false } });
  assert.equal(openRes.ok, true);

  const focusRes = await appSessionRequest({ tool: "focus_container", sessionId: sid });
  assert.equal(focusRes.ok, true);
  assert.equal(focusRes.focused, true);
  const parkRes = await appSessionRequest({ tool: "park_container", sessionId: sid });
  assert.equal(parkRes.ok, true);
  assert.equal(parkRes.backgrounded, true);

  const lf0 = await appSessionRequest({ tool: "ui_live_frame", sessionId: sid, max_dimension: 960 });
  assert.equal(lf0.ok, true);
  assert.equal(lf0.frame_hash, "etag-1");
  assert.equal(lf0.session_gen, 0);

  const lfUnchanged = await appSessionRequest({ tool: "ui_live_frame", sessionId: sid, max_dimension: 960, if_none_match: "etag-1" });
  assert.equal(lfUnchanged.ok, true);
  assert.equal(lfUnchanged.unchanged, true);
  assert.equal(lfUnchanged.session_gen, 0);

  const stopWork = await appSessionRequest({ tool: "release_session_input", sessionId: sid, stop_work: true });
  assert.equal(stopWork.ok, true);
  const lf1 = await appSessionRequest({ tool: "ui_live_frame", sessionId: sid, max_dimension: 960 });
  assert.equal(lf1.ok, true);
  assert.equal(lf1.session_gen, 1);

  await bridge.pause();
  const pausedFocus = await appSessionRequest({ tool: "focus_container", sessionId: sid });
  assert.equal(pausedFocus.ok, false);
  assert.equal(pausedFocus.error.code, "control_paused");
  await bridge.resume();
});

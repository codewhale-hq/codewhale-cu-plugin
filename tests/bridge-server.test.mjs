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

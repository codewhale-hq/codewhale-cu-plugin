import test from "node:test";
import assert from "node:assert/strict";
import { create } from "../src/backends/darwin.mjs";

test.beforeEach(t => {
  const saved = process.env.CODEWHALE_CU_HELPER_BIN;
  process.env.CODEWHALE_CU_HELPER_BIN = process.execPath;
  t.after(() => {
    if (saved === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN;
    else process.env.CODEWHALE_CU_HELPER_BIN = saved;
  });
});

function fixture(reply) {
  const calls = [];
  const backend = create({ exec: {
    async run(cmd, args, opts) {
      calls.push({ cmd, args, opts });
      return { code: 0, stdout: "", stderr: "", ...reply };
    },
    startAgent() { calls.push("startAgent"); },
  } });
  return { backend, calls };
}

test("Mac permission preflight uses a single bounded helper query without starting a capture", async () => {
  const { backend, calls } = fixture({ stdout: '{"trusted":true,"screen_recording":true}' });
  const result = await backend.probe();
  assert.deepEqual(result.permissions, { accessibility: "granted", screen_capture: "ok" });
  assert.equal(result.capabilities.screenshot, true);
  assert.equal(result.capabilities.recording, true);
  assert.equal(result.capabilities.raw_input, true);
  assert.equal(result.capabilities.accessibility_tree, true);
  assert.equal(result.setup_hint, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, process.execPath);
  assert.equal(JSON.parse(calls[0].args[0]).tool, "permissions");
  assert.ok(calls[0].opts.timeoutMs > 0 && calls[0].opts.timeoutMs <= 1000);
});

test("Mac preflight names only grants the helper reports as missing", async () => {
  const { backend } = fixture({ stdout: '{"trusted":true,"screen_recording":false}' });
  const result = await backend.probe();
  assert.deepEqual(result.permissions, { accessibility: "granted", screen_capture: "denied" });
  assert.equal(result.capabilities.raw_input, true);
  assert.equal(result.capabilities.screenshot, false);
  assert.equal(result.capabilities.recording, false);
  assert.match(result.note, /Screen & System Audio Recording/);
  assert.doesNotMatch(result.note, /Accessibility/);
});

test("Mac preflight preserves known grants and treats missing or malformed fields as unknown", async () => {
  const reply = {};
  const { backend } = fixture(reply);
  for (const stdout of ['{"trusted":true}', '{"trusted":true,"screen_recording":"false"}']) {
    reply.stdout = stdout;
    const result = await backend.probe();
    assert.deepEqual(result.permissions, { accessibility: "granted", screen_capture: "unknown" });
    assert.equal(result.capabilities.raw_input, true);
    assert.equal(result.capabilities.screenshot, false);
    assert.equal(result.setup_hint, undefined);
    assert.doesNotMatch(result.note, /System Settings/);
  }
});

test("A timed out Mac preflight neither grants access nor misreports denial", async () => {
  const { backend } = fixture({ timedOut: true, stdout: '{"trusted":true,"screen_recording":true}' });
  const result = await backend.probe();
  assert.deepEqual(result.permissions, { accessibility: "unknown", screen_capture: "unknown" });
  assert.equal(result.capabilities.raw_input, false);
  assert.equal(result.capabilities.screenshot, false);
  assert.equal(result.capabilities.recording, false);
  assert.equal(result.setup_hint, undefined);
  assert.match(result.note, /Retry request_access/);
  assert.doesNotMatch(result.note, /System Settings/);
});

test("Cancelling a Mac preflight propagates cancellation", async () => {
  const { backend } = fixture({ aborted: true });
  await assert.rejects(backend.probe(), { code: "cancelled" });
});

test("A running Mac agent reports fresh permission changes using bounded preflights", async t => {
  const saved = process.env.CODEWHALE_CU_AGENT;
  delete process.env.CODEWHALE_CU_AGENT;
  const calls = [];
  const agent = {
    alive: true,
    async request(cmd, payload, timeoutMs) {
      if (cmd === "hello") return { agent: 1, native_rpc: 1 };
      if (payload.tool === "cursor_position") return { ok: true, data: { x: 0, y: 0 } };
      calls.push({ tool: payload.tool, timeoutMs });
      return { ok: true, data: { trusted: false, screen_recording: calls.length === 1 } };
    },
  };
  t.after(() => {
    agent.alive = false;
    if (saved !== undefined) process.env.CODEWHALE_CU_AGENT = saved;
  });
  const backend = create({ exec: { startAgent: () => agent } });
  await backend.cursor_position();
  const first = await backend.probe();
  assert.deepEqual(first.permissions, { accessibility: "denied", screen_capture: "ok" });
  assert.doesNotMatch(first.note, /Screen & System Audio Recording/);
  assert.equal(first.capabilities.screenshot, true);
  assert.equal(first.capabilities.raw_input, false);
  const second = await backend.probe();
  assert.deepEqual(second.permissions, { accessibility: "denied", screen_capture: "denied" });
  assert.equal(second.capabilities.screenshot, false);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.tool === "permissions" && c.timeoutMs > 0 && c.timeoutMs <= 1000));
});

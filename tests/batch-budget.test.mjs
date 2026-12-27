import assert from "node:assert/strict";
import { test } from "node:test";
import { executeBatch } from "../src/batch-engine.mjs";
import { currentSignal, wait } from "../src/exec.mjs";
import { TOOLS, TOOL_NAMES, REQUIRED_ARGS, resolveTool } from "../src/tools.mjs";

const key = { key: { text: "Right" } };
const response = body => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
async function run(args, call) {
  const ctx = {
    TOOLS, TOOL_NAMES, REQUIRED_ARGS, resolveTool, appStates: new Map(),
    ServerError: class extends Error { constructor(code, message) { super(message); this.code = code; } },
    validateToolArgs() {}, prepareArgs() {}, parseObserveOption: () => ({}),
    isConsentDecision: () => false, isStrict: () => false, cancelledCode: () => "cancelled",
    childSignal() {
      const c = new AbortController();
      return { signal: c.signal, abort: () => c.abort(), release() {} };
    },
    fail: (_, code, message, extra) => ({ ok: false, error: { code, message }, ...extra }),
    receipt: (_, body) => body,
    callTool: async req => response(await call(req)),
  };
  return JSON.parse((await executeBatch({ id: "local" }, args, false, ctx)).content[0].text);
}

test("opening an app never inherits the previous document's window ID", async () => {
  for (const window_id of [0, 17]) {
    const seen = [];
    const out = await run({ window_id, steps: [
      { tool: "open_application", arguments: { name: "Editor" } },
      { tool: "open_application", arguments: { name: "Editor", window_id: 42, activate: true } },
    ] }, req => {
      seen.push(req.arguments.window_id);
      return { ok: true };
    });
    assert.equal(out.ok, true);
    assert.deepEqual(seen, [undefined, 42]);
  }
});

test("deadline never dispatches the next key or observation and retains confirmed steps", async t => {
  let clock = 0;
  t.mock.method(Date, "now", () => clock);
  for (const args of [{ steps: [key, key, key] }, { steps: [key, key], observe: true }, { steps: [key, key] }]) {
    const calls = [];
    clock = 0;
    const out = await run(args, ({ name }) => {
      calls.push(name);
      clock += 30_000;
      return { ok: true, action_sent: true };
    });
    assert.deepEqual(calls, ["key", "key"]);
    assert.equal(out.error.code, "batch_timeout");
    assert.equal(out.completed_steps, 2);
    assert.equal(out.attempted_steps, 2);
    assert.equal(out.action_sent, true);
  }
});

test("pacing cannot spend the remaining budget and send another key", async () => {
  let sent = 0;
  const out = await run({ steps: [key, key], delay_ms: 150, timeout_ms: 50 }, () => {
    sent++;
    return { ok: true, action_sent: true };
  });
  assert.equal(out.error.code, "batch_timeout");
  assert.equal(out.completed_steps, 1);
  assert.equal(out.attempted_steps, 1);
  assert.equal(sent, 1);
});

test("cancellation in flight preserves unknown outcome, and short batches complete", async () => {
  const interrupted = await run({ steps: [key], timeout_ms: 40 }, async () => {
    assert.ok(currentSignal());
    await wait(500);
    return { ok: true, action_sent: true };
  });
  assert.equal(interrupted.error.code, "batch_timeout");
  assert.equal(interrupted.action_sent, null);
  assert.equal(interrupted.outcome_unknown, true);
  assert.equal((await run({ steps: [key] }, () => ({ ok: true }))).ok, true);
});

test("a visible cell label cannot satisfy a focused address check", async () => {
  for (const [active_cell, selection_range, allowed] of [["F3", null, true], ["K3", null, false], [null, "F3:G4", false]]) {
    const sent = [];
    const out = await run({ steps: [key, { expect: { active_cell: "F3", timeout_ms: 0 } }, key] }, ({ name }) => {
      sent.push(name);
      return name === "get_app_state" ? { ok: true, active_cell, selection_range, elements: [{ label: "F3" }] } : { ok: true, action_sent: true };
    });
    assert.equal(out.ok, allowed);
    assert.equal(sent.length, allowed ? 3 : 2);
    if (!allowed) {
      assert.equal(out.completed_steps, 1);
      assert.equal(out.candidates[0].active_cell, active_cell);
    }
  }
});

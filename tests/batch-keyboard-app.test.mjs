import { test } from "node:test";
import assert from "node:assert/strict";
import { executeBatch } from "../src/batch-engine.mjs";
import { resolveTool, TOOLS } from "../src/tools.mjs";

class ServerError extends Error { constructor(code, message) { super(message); this.code = code; } }

function run(args, { bound = null, running = [] } = {}) {
  const sent = [];
  const ctx = {
    TOOLS, TOOL_NAMES: new Set(TOOLS.map((tool) => tool.name)), REQUIRED_ARGS: new Map(), GRANT: null, ServerError, resolveTool,
    validateToolArgs() {}, isConsentDecision: () => false, needsUserDecision: () => false, isStrict: () => false,
    appStates: new Map(), filterElements: () => ({ elements: [] }), prepareArgs: async () => ({}), parseObserveOption: () => ({}),
    cancelledCode: () => "cancelled",
    fail: (_computer, code, message, extra = {}) => ({ ok: false, error: { code, message }, ...extra }),
    receipt: (_computer, body) => body,
    boundApp: () => bound,
    resolveAppIdentity: async (_computer, ref) => running.find((app) => app.name === ref.name) ?? null,
    callTool: async ({ name, arguments: input }) => {
      sent.push(name);
      if (name === "open_application") bound = { pid: 7, name: input.name };
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, action_sent: true }) }] };
    },
  };
  return executeBatch({ id: "local" }, args, false, ctx).then((result) => ({ sent, body: JSON.parse(result.content[0].text) }));
}

const named = { app_ref: { name: "Notes" } };

for (const [tool, input] of [["type", { text: "hello" }], ["key", { text: "return" }], ["hold_key", { text: "a", duration: 0.1 }]]) {
  test(`${tool} in a batch that names an app is refused when that app is not the one receiving keys`, async () => {
    for (const bound of [null, { pid: 1, name: "Chat" }]) {
      const { sent, body } = await run({ ...named, steps: [{ tool, args: input }] }, { bound });
      assert.deepEqual(sent, []);
      assert.equal(body.error.code, "app_not_bound", JSON.stringify(body));
      assert.equal(body.action_sent, false);
    }
  });
}

test("keys are sent when the named app is open, under any of its names, or is opened by the batch", async () => {
  const steps = [{ tool: "type", args: { text: "hello" } }];
  assert.deepEqual((await run({ ...named, steps }, { bound: { pid: 7, name: "notes" } })).sent, ["type"]);
  assert.deepEqual((await run({ ...named, steps }, { bound: { pid: 7, name: "notes.exe" }, running: [{ pid: 7, name: "Notes" }] })).sent, ["type"]);
  assert.deepEqual((await run({ ...named, steps: [{ tool: "open_application", args: { name: "Notes" } }, ...steps] })).sent, ["open_application", "type"]);
});

test("an unconfirmed identity or a matching name on another process cannot direct keys", async () => {
  const running = [{ pid: 7, name: "Notes", bundle_id: "example.notes" }];
  for (const [app_ref, bound] of [
    [{ name: "Chat" }, { pid: 7 }],
    [{ pid: 8, name: "Notes" }, running[0]],
    [{ bundle_id: "other.notes", name: "Notes" }, running[0]],
  ]) {
    const { sent, body } = await run({ app_ref, steps: [{ key: { text: "return" } }] }, { bound, running });
    assert.deepEqual(sent, []);
    assert.equal(body.error.code, "app_not_bound");
    assert.equal(body.action_sent, false);
  }
  const ok = await run({ ...named, steps: [{ key: { text: "tab" } }] }, { bound: { pid: 7 }, running });
  assert.deepEqual(ok.sent, ["key"]);
});

test("a bound Mac app accepts its .app names without discovery, respecting stronger identities", async () => {
  const bound = { name: "Notes", pid: 7, bundle_id: "example.notes" };
  const steps = [{ key: { text: "return" } }];
  for (const name of ["Notes.app", " /Applications/NOTES.app/ "]) {
    assert.deepEqual((await run({ app_ref: { name }, steps }, { bound })).sent, ["key"]);
    for (const conflict of [{ pid: 8 }, { bundle_id: "another.app" }]) {
      const result = await run({ app_ref: { name, ...conflict }, steps }, { bound });
      assert.equal(result.body.error.code, "app_not_bound");
      assert.deepEqual(result.sent, []);
    }
  }
});

test("a batch that names no app, and a step with its own target, are unchanged", async () => {
  assert.deepEqual((await run({ steps: [{ tool: "type", args: { text: "hello" } }] })).sent, ["type"]);
  assert.deepEqual((await run({ ...named, steps: [{ tool: "type", args: { text: "hello", target: { type: "element", state_id: "s", index: 1 } } }] })).sent, ["type"]);
});

test("a batch that names only a window needs an open application", async () => {
  const batch = { window_id: 12, steps: [{ tool: "key", args: { text: "tab" } }] };
  assert.equal((await run(batch)).body.error.code, "app_not_bound");
  assert.deepEqual((await run(batch, { bound: { pid: 7, name: "Notes" } })).sent, ["key"]);
});

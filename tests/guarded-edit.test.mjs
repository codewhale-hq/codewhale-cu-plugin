import assert from "node:assert/strict";
import { test } from "node:test";
import { executeBatch } from "../src/batch-engine.mjs";
import { TOOLS, TOOL_NAMES, REQUIRED_ARGS, resolveTool, batchDescription } from "../src/tools.mjs";
import { recoveryHint } from "../src/recovery-hints.mjs";

// A small independent grid. Navigation honors spans and hidden rows, while
// typing writes to the actual cursor regardless of what the batch requested.
async function edit({ start, span = 1, hidden = [], destination, selection }) {
  const cols = "ABCDEFG";
  const original = Object.fromEntries([...cols].flatMap(col =>
    Array.from({ length: 7 }, (_, i) => [col + (i + 1), "old"])));
  const saved = { ...original };
  const writes = [];
  let col = cols.indexOf(start[0]), row = Number(start[1]);
  const cell = () => cols[col] + row;
  const ctx = {
    TOOLS, TOOL_NAMES, REQUIRED_ARGS, resolveTool, appStates: new Map(),
    ServerError: class extends Error {},
    validateToolArgs() {}, isConsentDecision: () => false, isStrict: () => false,
    fail: (_, code, message, extra) => ({ ok: false, error: { code, message }, ...extra }),
    receipt: (_, data) => data,
    callTool({ name, arguments: args }) {
      if (name === "key" && args.text === "right") col += span;
      if (name === "key" && args.text === "down") do { row++; } while (hidden.includes(row));
      if (name === "type") {
        writes.push(cell());
        saved[cell()] = args.text;
      }
      const data = name === "get_app_state"
        ? { active_cell: cell(), ...selection, elements: [{ role: "table cell", label: destination }] }
        : { action_sent: true };
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, ...data }) }] };
    },
  };
  const steps = [{ key: { text: "right" } }, { key: { text: "down" } },
    { wait_for: { active_cell: destination, timeout_ms: 0 }, type: { text: "changed" } }];
  const reply = await executeBatch({ id: "local" }, { steps }, false, ctx);
  return { result: JSON.parse(reply.content[0].text), original, saved, writes };
}

test("only a fresh single selection at the intended address permits the edit", async () => {
  for (const trial of [
    { start: "A1", destination: "B2", changed: "B2" },
    { start: "C3", span: 2, hidden: [4, 5], destination: "E6", changed: "E6" },
    { start: "B1", span: 3, destination: "C2", observed: "E2" },
    { start: "B3", hidden: [4], destination: "C4", observed: "C5" },
    { start: "A5", destination: "B6", selection: { active_cell: null }, observed: null },
    { start: "A1", destination: "B2", selection: { selection_range: "B2:C3" }, observed: "B2" },
  ]) {
    const { result, original, saved, writes } = await edit(trial);
    assert.equal(result.ok, !!trial.changed, JSON.stringify(result));
    assert.deepEqual(writes, trial.changed ? [trial.changed] : []);
    assert.deepEqual(saved, trial.changed ? { ...original, [trial.changed]: "changed" } : original);
    assert.equal(result.completed_steps, trial.changed ? 3 : 2);
    if (!trial.changed) {
      assert.equal(result.phase, "wait_for");
      assert.equal(result.candidates[0].active_cell, trial.observed);
      assert.equal(result.steps[2].receipt.action_sent, false);
      assert.equal(result.action_sent, true, "the navigation keys were delivered");
    }
  }
});

test("destination examples and geometry recovery stay within the grant", () => {
  assert.match(batchDescription(new Set(["get_app_state", "type"])), /"active_cell".*"type"/);
  for (const grant of [["get_app_state"], ["type"]]) {
    assert.doesNotMatch(batchDescription(new Set(grant)), /active_cell/);
  }
  const recovery = recoveryHint("element_no_geometry", { canScroll: false });
  assert.equal(recovery.next_call.tool, "get_app_state");
  assert.doesNotMatch(JSON.stringify(recovery), /scroll|screenshot|perform_action/i);
});

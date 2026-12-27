// Target-pipeline tests: real MCP server over stdio with an injected fake
// backend (CODEWHALE_CU_TEST_BACKEND) so raster math and element
// revalidation can be asserted against the exact args the backend receives.
import { hostKeysLine, attest, attestParams } from "./fixtures/host-decision.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-tgt-state-"));
const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-tgt-rec-"));
const callsFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cu-tgt-")), "calls.jsonl");
const controlFile = callsFile + ".control.json";
const stateFile = callsFile + ".state.json";

let server;
let buf = "";
const pending = new Map();
let nextId = 1;

function rpc(method, params, timeoutMs = 30_000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, timeoutMs);
    pending.set(id, (msg) => { clearTimeout(t); resolve(msg); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });
}

function rpcId(method, params) {
  const id = nextId++;
  const p = new Promise((resolve) => pending.set(id, resolve));
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  return { id, p };
}

function notify(method, params) {
  server.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

async function tool(name, args = {}) {
  const res = await rpc("tools/call", { name, arguments: args });
  assert.ok(res.result, `${name}: protocol error ${JSON.stringify(res.error ?? {})}`);
  return JSON.parse(res.result.content[0].text);
}

function calls(method) {
  if (!fs.existsSync(callsFile)) return [];
  return fs.readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.method === method);
}

function setControl(obj) {
  if (obj == null) fs.rmSync(controlFile, { force: true });
  else fs.writeFileSync(controlFile, JSON.stringify(obj));
}

function setBackendState(obj) {
  if (obj == null) fs.rmSync(stateFile, { force: true });
  else fs.writeFileSync(stateFile, JSON.stringify(obj));
}

before(async () => {
  server = spawn("node", [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_STATE_DIR: stateDir,
      CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_TEST_BACKEND: path.join(__dirname, "fixtures", "fake-backend.mjs"),
      FAKE_BACKEND_CALLS: callsFile,
      FAKE_BACKEND_CONTROL: controlFile,
      FAKE_BACKEND_STATE: stateFile,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  server.stdin.write(hostKeysLine());
  server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      } catch {}
    }
  });
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.serverInfo.name, "codewhale-cu");
  // The local consent ledger gates every app-targeted call; record the user's
  // decisions for the fixture apps up front, as a real session would.
  for (const app of ["FakeApp", "OCR unavailable", "OtherApp"]) {
    const c = await tool("consent", { action: "allow", app });
    assert.equal(c.ok, true, JSON.stringify(c));
  }
});

after(() => {
  server?.kill("SIGTERM");
  for (const d of [stateDir, recDir, path.dirname(callsFile)]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});

test("app-state arguments distinguish an omitted reference from an explicit null", async () => {
  await tool("get_app_state", {});
  if (process.platform === "darwin") assert.deepEqual(calls("get_app_state").at(-1).args.app_ref, { pid: 4242, bundle_id: "com.fake.app", name: "FakeApp" });
  else assert.equal(Object.hasOwn(calls("get_app_state").at(-1).args, "app_ref"), false);
  await tool("get_app_state", { app_ref: null });
  assert.equal(calls("get_app_state").at(-1).args.app_ref, null);
});

test("summary preserves readable UI and original target indices while full retains tree structure", async () => {
  for (const detail of [undefined, "summary"]) {
    const state = await tool("get_app_state", { detail });
    assert.equal(state.detail, "summary");
    assert.deepEqual(state.elements.map(e => e.index), [0, 1, 8, 6, 7, 2, 3]);
    assert.ok(state.elements.every(e => !("path" in e) && !("windowIndex" in e)));
    const field = state.elements.find(e => e.index === 8);
    assert.deepEqual(field, { index: 8, ref: `${state.state_id}:8`, role: "AXTextField", value: "Fixture text", focused: true, enabled: true, actions: ["AXConfirm"], position: { x: 10, y: 60 }, size: { w: 150, h: 25 } });
    const action = await tool("perform_action", { target: state.elements.find(e => e.index === 1).ref, action: "AXPress" });
    assert.equal(action.ok, true, JSON.stringify(action));
    assert.deepEqual(calls("perform_action").at(-1).args.target.path, [0, 1]);
    assert.equal(calls("perform_action").at(-1).args.target.windowIndex, 0);
  }
  const full = await tool("get_app_state", { detail: "full" });
  assert.equal(full.elements.length, 9);
  assert.deepEqual(full.elements.find(e => e.label === "Save").path, [0, 0, 0]);
  assert.equal(full.elements.find(e => e.label === "Save").windowIndex, -1);
  const summary = await tool("get_app_state", {});
  setControl({ found: true, element: { role: "AXTextField", position: { x: 10, y: 60 }, size: { w: 150, h: 25 } } });
  try {
    const changed = await tool("set_value", { target: { type: "element", state_id: summary.state_id, index: 8 }, value: "Changed" });
    assert.equal(changed.ok, true, JSON.stringify(changed));
    assert.deepEqual(calls("set_value").at(-1).args.target.path, [0, 2], "sparse public index still addresses the original cached text field");
  } finally { setControl(null); }
  assert.equal((await tool("get_app_state", { detail: "guess" })).error.code, "bad_args");
  assert.equal((await tool("get_app_state", { window_id: -1 })).error.code, "bad_args");
  assert.equal((await tool("get_app_state", { window_id: 0.5 })).error.code, "bad_args");
  assert.equal((await tool("get_app_state", { include_ocr: "yes" })).error.code, "bad_args");
});

test("pages cover every control once, whether or not the first page had a limit", async () => {
  const all = (await tool("get_app_state", {})).elements.map(e => e.index).sort();
  const seen = [];
  for (let offset = 0; offset < all.length; offset += 3) seen.push(...(await tool("get_app_state", { limit: 3, offset })).elements.map(e => e.index));
  assert.deepEqual(seen.sort(), all);
});

test("waits give each observation a bounded share of their own time", async () => {
  await tool("wait_for", { query: "OK", timeout: 0.5 });
  const budget = calls("get_app_state").at(-1).args.timeout_ms;
  assert.ok(budget >= 1500 && budget <= 6000, `budget ${budget}`);
});

test("compact and query return a filterable page instead of the whole tree", async () => {
  const compact = await tool("get_app_state", { detail: "compact" });
  assert.equal(compact.detail, "compact");
  assert.equal(compact.ocr, undefined);
  const field = compact.elements.find(e => e.index === 8);
  assert.equal(field.role, "AXTextField");
  assert.equal(field.value, "Fixture text");
  assert.equal(field.position, undefined);
  const found = await tool("find_elements", { query: "whale", state_id: compact.state_id });
  assert.equal(found.ok, true);
  assert.equal(found.matched, 0);
  const buttons = await tool("find_elements", { role: "AXButton", state_id: compact.state_id });
  assert.equal(buttons.matched, 1);
  assert.equal(buttons.elements[0].label, "OK");
  const paged = await tool("get_app_state", { limit: 2, offset: 0 });
  assert.equal(paged.returned, 2);
  assert.equal(paged.matched, 7);
  assert.equal(paged.truncated, true);
});

test("type treats newlines and press_enter as Return rather than unicode", async () => {
  const typed = await tool("type", { text: "hello\nworld", press_enter: true });
  assert.equal(typed.ok, true, JSON.stringify(typed.error));
  assert.equal(typed.newlines_as_return, true);
  const typeCalls = calls("type");
  const keyCalls = calls("key");
  assert.deepEqual(typeCalls.slice(-2).map(c => c.args.text), ["hello", "world"]);
  assert.ok(keyCalls.filter(c => c.args.text === "return").length >= 2);
});

test("Return is pinned to the verified editor and the internal reference stays private", async (t) => {
  t.after(() => setBackendState(null));
  const editor = { kind: "excel-cell", window: 52, document: 52, origin: [10, 20], native_ref: "value-check" };
  const type_result = { verified: true, editor, verification_scope: "editor-value" };
  const key_result = { verified: true, editor_closed: true, verification_scope: "editor-closed" };
  setBackendState({ type_result, key_result });
  const result = await tool("type", { text: "40", press_enter: true });
  assert.equal(result.ok, true, JSON.stringify(result.error));
  assert.equal(result.text_verified, true);
  assert.equal(result.editor_closed, true);
  assert.deepEqual(calls("key").at(-1).args.expected_editor, editor);
  assert.equal(JSON.stringify(await tool("type", { text: "20" })).includes("value-check"), false);
  setBackendState({ type_result });
  const missing = await tool("type", { text: "45", press_enter: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.text_verified, true);
  assert.equal(missing.action_sent, true);
});

test("an unverified editor stops the batch before any further input", async (t) => {
  t.after(() => setBackendState(null));
  const editor = { kind: "finder-rename", window: 88, document: 30 };
  const type_result = { verified: false, verification_scope: "editor-value" };
  for (const press_enter of [true, false]) {
    setBackendState({ type_result });
    const before = calls("key").length;
    const failed = await tool("run_actions", { steps: [
      { tool: "type", args: { text: "Manifest", press_enter } }, { tool: "key", args: { text: "return" } },
    ] });
    assert.equal(failed.ok, false);
    assert.equal(failed.stopped_at, 0);
    assert.equal(calls("key").length, before);
  }
  for (const scope of ["editor-opened", "editor-closed"]) {
    setBackendState({ type_result: { ...type_result, verified: true, editor }, key_result: { verified: false, verification_scope: scope, editor_closed: false } });
    const before = calls("type").length;
    const open = scope === "editor-opened";
    const failed = await tool("run_actions", { steps: [
      open ? { tool: "key", args: { text: "return" } } : { tool: "type", args: { text: "Manifest", press_enter: true } },
      { tool: "type", args: { text: "next" } },
    ] });
    assert.equal(failed.ok, false);
    assert.equal(failed.stopped_at, 0);
    assert.equal(calls("type").length, before + (open ? 0 : 1));
  }
});

test("a transient editor accepts one entry without leaking a second line or a second Return", async (t) => {
  t.after(() => setBackendState(null));
  for (const kind of ["finder-rename", "excel-cell"]) {
    setBackendState({
      type_result: { verified: true, verification_scope: "editor-value", editor: { kind, window: 88 } },
      key_result: { verified: true, editor_closed: true, verification_scope: "editor-closed" },
    });
    for (const [text, press_enter] of [["one\ntwo", false], ["one\n", true], ["one\n\n", false], ["one\n", false]]) {
      const n = calls("type").length, k = calls("key").length;
      const r = await tool("type", { text, press_enter });
      assert.equal(r.ok, text === "one\n" && !press_enter);
      assert.deepEqual(calls("type").slice(n).map(c => c.args.text), ["one"]);
      assert.deepEqual(calls("key").slice(k).map(c => c.args.text), ["return"]);
    }
  }
});

test("since returns a small diff while preserving fresh targetable full records", async () => {
  const first = await tool("get_app_state", { detail: "compact" });
  const diff = await tool("get_app_state", { detail: "compact", since: first.state_id });
  assert.equal(diff.delta, true, JSON.stringify(diff));
  assert.equal(diff.base_state_id, first.state_id);
  assert.notEqual(diff.state_id, first.state_id);
  assert.equal(diff.returned, 0);
  assert.equal(diff.unchanged, first.returned);
  assert.deepEqual(diff.removed_indices, []);
  assert.ok(JSON.stringify(diff).length < JSON.stringify(first).length);
  assert.equal((await tool("left_click", { target: { type: "element", state_id: diff.state_id, index: 1 } })).ok, true);
  await tool("get_app_state", { detail: "compact", query: "unrelated view" });
  const latest = await tool("get_app_state", { detail: "compact", since: "latest" });
  assert.equal(latest.base_state_id, diff.state_id);
  const batchBase = await tool("get_app_state", { detail: "compact", limit: 20 });
  const batch = await tool("run_actions", { steps: [{ tool: "left_click", args: { target: { type: "element", state_id: batchBase.state_id, index: 1 } } }], observe: true });
  assert.equal(batch.observation.delta, true, JSON.stringify(batch));
  assert.equal(batch.observation.base_state_id, batchBase.state_id);
  assert.equal(batch.observation.returned, 0);
});

test("state diffs report changes/removals and resync on changed scope, expired or incomplete baselines", async () => {
  const field = { index: 0, path: [0], windowIndex: 0, role: "AXTextField", label: "Email", value: "before" };
  try {
    setControl({ observation: { elements: [field, { ...field, index: 1, path: [1], label: "Name" }] } });
    const first = await tool("get_app_state", { detail: "compact" });
    setControl({ observation: { elements: [{ ...field, value: "after" }] } });
    const changed = await tool("get_app_state", { detail: "compact", since: first.state_id });
    assert.equal(changed.delta, true);
    assert.equal(changed.elements[0].value, "after");
    assert.deepEqual(changed.removed_indices, [1]);
    for (const args of [{ since: first.state_id, query: "Email" }, { since: first.state_id, window_id: 1 }, { since: "s-expired" }]) {
      const full = await tool("get_app_state", { detail: "compact", ...args });
      assert.equal(full.delta, false);
      assert.equal(full.resync_required, true);
      assert.equal(full.returned, 1);
    }
    setControl({ observation: { elements: [field], web_content: "unavailable" } });
    for (const format of ["markdown", "json"]) {
      const pageless = await tool("get_app_state", { app_ref: { name: "FakeApp" }, format });
      assert.match(pageless.note, /published no page to accessibility/, format);
    }
    setControl({ observation: { elements: [field], truncated: true } });
    const partial = await tool("get_app_state", { detail: "compact" });
    assert.equal(partial.tree_truncated, true);
    const full = await tool("get_app_state", { detail: "compact", since: partial.state_id });
    assert.equal(full.delta, false, "a partial walk must never imply removals");
    assert.equal((await tool("get_app_state", { since: 3 })).error.code, "bad_args");
  } finally { setControl(null); }
});

test("named batches find fresh elements, preserve semantic revalidation and return a final observation", async () => {
  setControl({ found: true, element: { role: "AXTextField", position: { x: 10, y: 60 }, size: { w: 150, h: 25 } } });
  try {
    const result = await tool("run_actions", { steps: [
      { tool: "set_value", find: { target: { role: "AXTextField", query: "Fixture" } }, args: { value: "updated" } },
      { tool: "get_value", find: { role: "AXTextField" } },
    ], observe: { query: "Fixture", detail: "compact" } });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.completed_steps, 2);
    assert.equal(result.action_sent, true);
    assert.equal(result.observation.returned, 1);
    const setter = calls("set_value").at(-1).args;
    assert.deepEqual(setter.target.path, [0, 2]);
    assert.equal(setter.target.role, "AXTextField");
    assert.ok(calls("resolve_element").length > 0);
    assert.equal(result.steps[1].receipt.value, "Fixture text");
  } finally { setControl(null); }
});

test("a click is refused when the control's current place is unknown, whatever was seen before", async () => {
  const state = await tool("get_app_state", { app_ref: { name: "FakeApp" }, detail: "full" });
  const button = state.elements.find((el) => el.index === 1);
  const before = calls("left_click").length;
  for (const gone of [{ position: null, size: button.size }, { position: button.position, size: null }]) {
    setControl({ found: true, element: { role: button.role, label: button.label, ...gone } });
    try {
      const result = await tool("left_click", { target: { type: "element", index: 1, state_id: state.state_id } });
      assert.equal(result.error?.code, "element_no_geometry", JSON.stringify(result));
    } finally { setControl(null); }
  }
  assert.equal(calls("left_click").length, before);
});

test("invalid live rectangles block every pointer route while semantic controls remain usable", async () => {
  const size = { w: 120, h: 22 }, position = { x: -430, y: 152 };
  const button = { role: "AXButton", label: "OK", index: 0, path: [0] };
  const unavailable = { x: -2147483648, y: -2147483648 };
  const point = { type: "coordinate", x: 20, y: 25, space: "screen" };
  const methods = ["left_click", "left_click_drag", "scroll", "key"];
  const counts = () => methods.map(name => calls(name).length);
  const before = counts();
  try {
    setControl({ observation: { elements: [{ ...button, position, size }] } });
    const target = (await tool("get_app_state")).elements[0].ref;
    for (const geometry of [{ size }, { position }, { position: unavailable, size },
      { position: { ...position, y: unavailable.y }, size }, { position, size: { w: 0, h: 22 } },
      { position, size: { w: 120, h: -1 } }]) {
      setControl({ found: true, element: { ...button, ...geometry } });
      for (const [name, args] of [["click", { target }], ["drag", { from_target: point, to: target }],
        ["drag", { from_target: target, to: point }], ["scroll", { target, direction: "up" }]]) {
        const result = await tool(name, args);
        assert.equal(result.error?.code, "element_no_geometry", JSON.stringify(result));
        assert.equal(result.action_sent, false);
        assert.equal(result.next_call.tool, "get_app_state");
      }
    }
    const hidden = { ...button, position: unavailable, size };
    setControl({ found: true, element: hidden, observation: { elements: [hidden] } });
    const state = await tool("get_app_state", { detail: "full" });
    assert.equal(state.elements[0].position, null);
    assert.doesNotMatch((await tool("get_app_state", { format: "markdown" })).tree_markdown, /-2147483648/);
    const batch = await tool("run_actions", { steps: [{ click: { target } }, { key: { text: "tab" } }] });
    assert.equal(batch.error.code, "element_no_geometry");
    assert.equal(batch.completed_steps, 0);
    assert.equal(batch.attempted_steps, 1);
    assert.equal((await tool("click", { target: { ...point, x: unavailable.x } })).error.code, "bad_target");
    assert.equal((await tool("get_value", { target })).ok, true);
    assert.equal((await tool("perform_action", { target, action: "AXPress" })).ok, true);
    assert.deepEqual(counts(), before);
    setControl({ found: true, element: { ...button, position, size } });
    const click = await tool("click", { target: state.elements[0].ref });
    assert.deepEqual(click.at, { x: -370, y: 163 });
    assert.equal(calls("left_click").length, before[0] + 1);
  } finally { setControl(null); }
});

test("a guarded edit verifies the live field after finding it without moving focus", async () => {
  const title = { index: 0, path: [0], label: "Title", role: "entry", focused: true };
  const other = { ...title, index: 1, path: [1], label: "Author" };
  const wait_for = { focused: true, query: "Title", timeout_ms: 0 };
  const step = { wait_for, find: { query: "Title" }, type: { text: "new title" } };
  const before = calls("type").length;
  const focus = calls("focus").length;
  try {
    for (const elements of [[other], [{ ...title, path: [1] }], [title, other], [title, { ...other, label: "Title" }],
      [{ ...title, enabled: false }], [{ ...title, role: "push button" }], []]) {
      setControl({ found: true, element: title, observations: [{ elements: [title] }, { elements }] });
      const result = await tool("run_actions", { steps: [step] });
      assert.equal(result.error?.code, "condition_not_met", JSON.stringify(result));
      assert.equal(result.phase, "wait_for");
      assert.equal(result.action_sent, false);
      assert.equal(result.candidates.length, elements.length);
    }
    const coordinate = { type: "coordinate", x: 2, y: 8, space: "screen" };
    const invalid = await tool("run_actions", { steps: [{ wait_for, type: { text: "bad", target: coordinate } }] });
    assert.equal(invalid.error.code, "bad_args");
    assert.equal(calls("type").length, before);
    setControl({ found: true, element: title, observation: { elements: [title] } });
    const ok = await tool("run_actions", { steps: [step] });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(calls("type").length, before + 1);
    assert.deepEqual(calls("type").at(-1).args.target.path, title.path);
    assert.equal(calls("focus").length, focus);
  } finally { setControl(null); }
});

test("a guarded edit keeps the observed window pin and refuses a partial focus read", async () => {
  const field = { index: 0, path: [0], label: "Title", role: "entry", focused: true };
  const observe = (x11_window, truncated = false) => setControl({ found: true, element: field,
    observation: { elements: [field], truncated, auto_bound: { name: "FakeApp", pid: 4242, x11_window } } });
  const before = calls("type").length;
  const focus = calls("focus").length;
  try {
    observe("0x00000010");
    const target = (await tool("get_app_state")).elements[0].ref;
    observe("0x00000012");
    await tool("get_app_state");
    const step = { type: { target, text: "new" }, wait_for: { query: "Title", focused: true, timeout_ms: 0 } };
    observe("0x00000010", true);
    assert.equal((await tool("run_actions", { steps: [step] })).error.code, "condition_not_met");
    assert.equal(calls("type").length, before);
    observe("0x00000010");
    assert.equal((await tool("run_actions", { steps: [step] })).ok, true);
    assert.deepEqual(calls("type").at(-1).args.expected, { pid: 4242, x11_window: "0x00000010" });
    assert.equal(calls("focus").length, focus);
  } finally { setControl(null); }
});

test("a guarded multiline edit stops when Return moves to the next cell", async () => {
  const before = calls("type").length;
  try {
    setControl({ observations: [{ active_cell: "B3", elements: [] }, { active_cell: "B4", elements: [] }] });
    const step = { type: { text: "one\ntwo" }, wait_for: { active_cell: "B3", timeout_ms: 0 } };
    const result = await tool("run_actions", { steps: [step] });
    assert.equal(result.error?.code, "condition_not_met", JSON.stringify(result));
    assert.equal(result.candidates[0].active_cell, "B4");
    assert.equal(result.action_sent, true);
    assert.deepEqual(calls("type").slice(before).map(c => c.args.text), ["one"]);
  } finally { setControl(null); }
});

test("a stale edit target must still match the actual focused destination after recovery", async () => {
  const old = { index: 0, path: [0], role: "entry", label: "Subject", focused: true };
  const current = { ...old, path: [1], label: "SUBJECT" };
  const before = calls("type").length;
  try {
    setControl({ observation: { elements: [old] } });
    const target = (await tool("get_app_state")).elements[0].ref;
    // A changed label makes the initial ref stale, but case-insensitive
    // rediscovery succeeds. The focused field then changes before typing.
    const moved = { ...current, path: [2], label: "Recipient" };
    setControl({ found: true, element: current, observations: [{ elements: [current] }, { elements: [moved] }] });
    const step = { type: { target, text: "private" }, wait_for: { query: "Subject", focused: true, timeout_ms: 0 } };
    const result = await tool("run_actions", { steps: [step] });
    assert.equal(result.error?.code, "condition_not_met", JSON.stringify(result));
    assert.equal(result.candidates[0].label, "Recipient");
    assert.equal(calls("type").length, before);
  } finally { setControl(null); }
});

test("invalid click targets anywhere in a batch stop before an earlier key is sent", async () => {
  const before = calls("key").length;
  for (const target of [
    {}, "not a ref", { type: "coordinate" }, { type: "coordinate", x: 1, y: "2" },
    { type: "coordinate", x: 1, y: 2, space: "screen", raster_id: "r" },
    { type: "element" }, { type: "element", index: -1 },
  ]) {
    for (const tail of [{ click: { target } }, { tool: "click", args: { target } }, { tool: "right_click", arguments: { target } }]) {
      const result = await tool("run_actions", { steps: [{ key: { text: "tab" } }, tail] });
      assert.equal(result.error?.code, "bad_args");
      assert.equal(result.action_sent, false);
      assert.equal(result.attempted_steps, 0);
    }
  }
  assert.equal(calls("key").length, before);
  const target = { type: "coordinate", space: "screen", x: -10, y: 4 };
  assert.equal((await tool("run_actions", { steps: [{ click: { target } }] })).ok, true);
});

test("batches prevalidate later steps and refuse ambiguous, missing and stale finds without input", async () => {
  const before = calls("type").length + calls("left_click").length;
  for (const tail of [
    { tool: "not_a_tool" }, { tool: "type", args: [] }, { tool: "type", args: null },
    { tool: "type", arguments: { text: "a" }, args: { text: "b" } },
    { tool: "type", args: { text: "x", computer: "elsewhere" } },
    { tool: "type", args: { text: "x" }, find: { query: " " } },
    { tool: "type", args: { text: "x", target: { type: "element", index: 1 } }, find: { query: "OK" } },
    { tool: "wait_for", args: {} },
    { tool: "get_app_state", args: { detail: "invalid" } },
    { tool: "left_click", find: { query: "OK", window_id: -1 } },
    { tool: "left_click", find: { from_target: { role: "AXButton" } } },
    { tool: "drag", find: { from_target: { role: "AXButton", window_id: 0 }, to: { role: "AXButton", window_id: 1 } } },
  ]) {
    const result = await tool("run_actions", { steps: [{ tool: "type", args: { text: "must not send" } }, tail] });
    assert.equal(result.ok, false, JSON.stringify(tail));
    assert.equal(result.completed_steps, 0);
    assert.equal(result.action_sent, false);
    assert.equal(result.outcome_unknown, false);
  }
  for (const [find, code] of [[{ query: "AX" }, "element_ambiguous"], [{ query: "not-present" }, "element_not_found"]]) {
    const result = await tool("run_actions", { steps: [{ tool: "left_click", find }] });
    assert.equal(result.error.code, code);
    assert.equal(result.completed_steps, 0);
    assert.equal(result.action_sent, false);
  }
  setControl({ found: false, reason: "removed after lookup" });
  try {
    const result = await tool("run_actions", { steps: [{ tool: "left_click", find: { query: "OK", role: "AXButton" } }] });
    assert.equal(result.error.code, "element_stale");
    assert.equal(result.action_sent, false);
  } finally { setControl(null); }
  assert.equal(calls("type").length + calls("left_click").length, before);
});

test("merged computer aliases cannot switch or remove another computer inside a batch", async () => {
  await tool("computer_register", { computer: "batch-pad", transport: "hdc" });
  const before = calls("type").length;
  try {
    for (const action of ["switch", "remove"]) {
      const result = await tool("run_actions", { steps: [
        { tool: "type", args: { text: "must not send" } },
        { tool: "computer", args: { action, id: "batch-pad" } },
      ] });
      assert.equal(result.ok, false, JSON.stringify(result));
      assert.equal(result.error.code, "bad_args");
    }
    assert.equal(calls("type").length, before);
    assert.equal((await tool("computer_switch", { computer: "batch-pad" })).ok, true, "refused remove preserved the computer");
  } finally {
    await tool("computer_switch", { computer: "local" });
    await tool("computer_remove", { computer: "batch-pad" });
  }
});

test("a timed-out batch wait stops later input and retains the already sent step receipt", async () => {
  const before = calls("type").length;
  const result = await tool("run_actions", { steps: [
    { tool: "type", args: { text: "first" } },
    { tool: "wait_for", args: { query: "never-present", timeout: 0.5 } },
    { tool: "type", args: { text: "must not send" } },
  ] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "condition_not_met");
  assert.equal(result.stopped_at, 1);
  assert.equal(result.completed_steps, 1);
  assert.equal(result.attempted_steps, 2);
  assert.equal(result.action_sent, true);
  assert.equal(calls("type").length, before + 1);
});

test("named lookup refuses a single match from a truncated native walk before input", async () => {
  const before = calls("set_value").length;
  setControl({ observation: { truncated: true, elements: [
    { index: 0, path: [0], windowIndex: 0, role: "AXTextField", value: "only visited match" },
  ] } });
  try {
    const result = await tool("run_actions", { steps: [
      { tool: "set_value", find: { role: "AXTextField" }, args: { value: "must not send" } },
    ] });
    assert.equal(result.error?.code, "observation_incomplete", JSON.stringify(result));
    assert.equal(result.action_sent, false);
    assert.equal(calls("set_value").length, before);
  } finally { setControl(null); }
});

test("screen-space coordinates skip raster conversion", async () => {
  await tool("screenshot");
  const r = await tool("left_click", { target: { type: "coordinate", x: 400, y: 300, space: "screen" } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const last = calls("left_click").at(-1);
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 400, y: 300 });
  assert.equal(last.args.target.coordinate_space, "screen");
});

test("run_actions sequences click, type and key then stops on failure", async () => {
  const shot = await tool("screenshot");
  assert.equal(shot.ok, true);
  const batch = await tool("run_actions", { steps: [
    { tool: "type", arguments: { text: "hi" } },
    { tool: "key", arguments: { text: "return" } },
    { tool: "wait", arguments: { seconds: 0 } },
  ] });
  assert.equal(batch.ok, true, JSON.stringify(batch.error));
  assert.equal(batch.steps.length, 3);
  const nested = await tool("run_actions", { steps: [{ tool: "run_actions", arguments: { steps: [] } }] });
  assert.equal(nested.ok, false);
});

test("optional OCR binds its exact raster for coordinate actions while preserving AX state", async () => {
  const state = await tool("get_app_state", { include_ocr: true });
  assert.equal(state.ok, true);
  assert.equal(state.ocr.status, "ok");
  assert.ok(state.elements.some(e => e.index === 8 && e.value === "Fixture text"));
  assert.equal(state.ocr.blocks[0].role, undefined, "recognized text is not a fabricated semantic element");
  const clicked = await tool("left_click", { target: state.ocr.blocks[0].target });
  assert.equal(clicked.ok, true);
  assert.deepEqual(calls("left_click").at(-1).args.target, { type: "coordinate", x: 140, y: 70, strategy: "event", coordinate_space: "raster" });
  assert.equal((await tool("left_click", { target: { type: "coordinate", x: 400, y: 0 } })).error.code, "target_outside_raster");
  const unavailable = await tool("get_app_state", { include_ocr: true, app_ref: { name: "OCR unavailable" } });
  assert.equal(unavailable.ok, true);
  assert.equal(unavailable.ocr.status, "unavailable");
  assert.ok(unavailable.elements.length > 0);
  assert.equal((await tool("get_app_state", {})).ocr, undefined, "normal observations do not request OCR");
});

test("a geometry-less OCR raster keeps the receipt anchored to the previous raster", async () => {
  // darwin can hand get_app_state an OCR capture whose display geometry is
  // unknown (no points, no origin). The observation must survive: its
  // coordinate targets stay pinned to the still-current previous raster
  // instead of dropping the whole receipt or guessing a fresh origin.
  const bound = await tool("screenshot");
  assert.equal(bound.ok, true);
  setControl({ observation: { elements: [], ocr: {
    status: "ok",
    raster: { file: "/fixture/ocr.png", pixels: { w: 400, h: 200 }, scale: 2 },
    blocks: [{ text: "Raster text", confidence: 0.9, bounds: { x: 60, y: 20, w: 40, h: 40 }, target: { type: "coordinate", x: 80, y: 40 } }],
  } } });
  try {
    const state = await tool("get_app_state", { include_ocr: true });
    assert.equal(state.ok, true, JSON.stringify(state.error));
    assert.equal(state.ocr.status, "ok");
    assert.equal(state.ocr.raster.raster_id, bound.raster_id, "the OCR receipt names the raster its coordinates still resolve against");
    assert.equal(state.ocr.blocks[0].target.raster_id, bound.raster_id);
    const clicked = await tool("left_click", { target: state.ocr.blocks[0].target });
    assert.equal(clicked.ok, true, JSON.stringify(clicked.error));
    const last = calls("left_click").at(-1);
    // Resolved through the previous full raster (origin 0, scale 2): pixel
    // (80,40) maps to point (40,20) — not invented (0,0)-origin geometry.
    assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 40, y: 20 });
  } finally { setControl(null); }
});

test("coordinate targets map raster pixels through the bound scale", async () => {
  const shot = await tool("screenshot");
  assert.equal(shot.ok, true);
  assert.deepEqual(shot.pixels, { w: 1600, h: 1200 });
  const r = await tool("left_click", { target: { type: "coordinate", x: 400, y: 300 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const last = calls("left_click").at(-1);
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 200, y: 150 });
});

test("region screenshots bind the region origin for later coordinates", async () => {
  const shot = await tool("screenshot", { region: [50, 40, 400, 200] });
  assert.equal(shot.ok, true);
  const r = await tool("left_click", { target: { type: "coordinate", x: 100, y: 60 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const last = calls("left_click").at(-1);
  // origin (50,40) + pixel (100,60) / scale 2 -> (100, 70)
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 100, y: 70 });
});

test("a screenshot with unknown geometry keeps the previous raster binding", async () => {
  const bound = await tool("screenshot");
  assert.equal(bound.ok, true);
  setControl({ screenshot: { pixels: { w: 100, h: 100 }, scale: 1 } });
  try {
    const unbound = await tool("screenshot");
    assert.equal(unbound.ok, true, JSON.stringify(unbound.error));
    assert.equal(unbound.points, undefined, "the receipt reports no geometry the capture does not know");
    assert.equal(unbound.raster_id, bound.raster_id, "the receipt still names the raster coordinate targets resolve against");
    const r = await tool("left_click", { target: { type: "coordinate", x: 400, y: 300 } });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    const last = calls("left_click").at(-1);
    // Resolved through the previous full raster (origin 0, scale 2), not a
    // geometry-less capture guessed at a fresh (0,0) origin: (400,300) would
    // be outside that capture's 100x100 pixels.
    assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 200, y: 150 });
  } finally { setControl(null); }
});

test("a geometry-less capture on a computer without a raster leaves coordinates refused", async () => {
  const reg = await tool("computer_register", { computer: "geom-pad", transport: "local" });
  assert.equal(reg.ok, true);
  const allowed = await tool("consent", { action: "allow", app: "Fixture", computer: "geom-pad" });
  assert.equal(allowed.ok, true, JSON.stringify(allowed.error));
  setControl({ screenshot: { pixels: { w: 50, h: 50 }, scale: 1 } });
  try {
    const unbound = await tool("screenshot", { computer: "geom-pad" });
    assert.equal(unbound.ok, true, JSON.stringify(unbound.error));
    const r = await tool("left_click", { target: { type: "coordinate", x: 25, y: 25 }, computer: "geom-pad" });
    assert.equal(r.ok, false, JSON.stringify(r));
    assert.equal(r.error.code, "no_raster", "no binding was invented from unknown geometry");
  } finally {
    setControl(null);
    await tool("computer_remove", { computer: "geom-pad" });
  }
});

test("zoom binds a child raster that keeps parent scale and shifted origin", async () => {
  await tool("screenshot"); // rebind the full 1600x1200 @ scale 2 raster
  const z = await tool("zoom", { region: [100, 100, 200, 200] });
  assert.equal(z.ok, true, JSON.stringify(z.error));
  const r = await tool("left_click", { target: { type: "coordinate", x: 10, y: 10 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const last = calls("left_click").at(-1);
  // origin 0 + (100 + 10) / 2 = 55
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 55, y: 55 });
});

test("screenshot and zoom never forward a caller-named source file", async () => {
  const shot = await tool("screenshot", { source: "/etc/hosts" });
  assert.equal(Object.hasOwn(calls("screenshot").at(-1).args, "source"), false);
  const z = await tool("zoom", { region: [0, 0, 10, 10], source: "/etc/hosts" });
  assert.equal(z.ok, true, JSON.stringify(z.error));
  assert.equal(calls("zoom").at(-1).args.source, shot.file, "only the server-bound capture is forwarded");
  assert.notEqual(calls("zoom").at(-1).args.source, "/etc/hosts");
});

test("zoom without a bound raster fails with no_raster", async () => {
  // Fresh computer id has no raster — hdc "pad" registered with no state.
  const reg = await tool("computer_register", { computer: "pad", transport: "hdc" });
  assert.equal(reg.ok, true);
  const z = await tool("zoom", { region: [0, 0, 10, 10], computer: "pad" });
  assert.equal(z.ok, false);
  assert.equal(z.error.code, "no_raster");
  await tool("computer_remove", { computer: "pad" });
});

test("coordinate outside the bound raster fails with target_outside_raster", async () => {
  await tool("screenshot"); // 1600x1200 bound
  const r = await tool("left_click", { target: { type: "coordinate", x: 2000, y: 10 } });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, "target_outside_raster");
  assert.match(r.error.message, /1600x1200/);
  assert.equal(calls("left_click").filter((c) => c.args.target.x === 2000).length, 0, "backend must not be called");
});

async function freshState() {
  const st = await tool("get_app_state", { app_ref: { name: "FakeApp" } });
  assert.equal(st.ok, true, JSON.stringify(st.error));
  assert.ok(st.state_id);
  return st;
}

test("element targets are revalidated; moved geometry re-aims and marks the receipt", async () => {
  const st = await freshState();
  setControl({ found: true, element: { role: "AXButton", label: "OK", position: { x: 100, y: 200 }, size: { w: 60, h: 30 } }, reason: null });
  try {
    const r = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.equal(r.target_reacquired, true);
    const last = calls("left_click").at(-1);
    assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 130, y: 215 }); // fresh center
    assert.deepEqual(last.args.target.path, [0, 1], "pointer dispatch retains the original element path");
    assert.equal(last.args.target.windowIndex, 0);
    assert.equal(last.args.target.label, "OK");
  } finally {
    setControl(null);
  }
});

test("unmoved element geometry does not mark the receipt reacquired", async () => {
  const st = await freshState();
  setControl(null); // fake returns the cached geometry for element 1
  const r = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.notEqual(r.target_reacquired, true);
  const last = calls("left_click").at(-1);
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 40, y: 35 });
});

test("an element target without state_id binds the computer's latest observation", async () => {
  const st = await freshState();
  setControl(null);
  const r = await tool("left_click", { target: { type: "element", index: 1 } });
  assert.equal(r.ok, true, JSON.stringify(r.error));
  const last = calls("left_click").at(-1);
  assert.deepEqual({ x: last.args.target.x, y: last.args.target.y }, { x: 40, y: 35 });
  assert.notEqual(st.state_id, undefined);
});

test("a bare element index follows the newest observation; an explicit state_id pins the older one", async () => {
  const first = await freshState();
  const second = await freshState();
  assert.notEqual(first.state_id, second.state_id);
  setControl(null);
  // index 1 in the fresh state is the same fixture button in both states.
  const latest = await tool("left_click", { target: { type: "element", index: 1 } });
  assert.equal(latest.ok, true, JSON.stringify(latest.error));
  const pinned = await tool("left_click", { target: first.elements.find(element => element.index === 1).ref });
  assert.equal(pinned.ok, true, JSON.stringify(pinned.error));
});

test("stale element fails element_stale without touching the pointer", async () => {
  const st = await freshState();
  setControl({ found: false, element: null, reason: "element_gone" });
  const before = calls("left_click").length;
  try {
    const r = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "element_stale");
    assert.match(r.error.message, /element 1/);
    assert.equal(calls("left_click").length, before, "backend pointer must not be called");
  } finally {
    setControl(null);
  }
});

test("in-place replacement (same geometry, different label) fails element_stale", async () => {
  const st = await freshState();
  setControl({ found: true, element: { role: "AXButton", label: "Confirm", position: { x: 10, y: 20 }, size: { w: 60, h: 30 } }, reason: null });
  const before = calls("left_click").length;
  try {
    const r = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "element_stale");
    assert.match(r.error.message, /changed label \(OK → Confirm\)/);
    assert.equal(calls("left_click").length, before, "backend pointer must not be called");
  } finally {
    setControl(null);
  }
});

test("an element losing its label or role is stale even if the geometry matches", async () => {
  const st = await freshState();
  const before = calls("left_click").length;
  try {
    for (const identity of [{ role: "AXButton", label: "" }, { role: "AXButton" }, { label: "OK" }]) {
      setControl({ found: true, element: { ...identity, position: { x: 10, y: 20 }, size: { w: 60, h: 30 } } });
      const r = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
      assert.equal(r.ok, false);
      assert.equal(r.error.code, "element_stale");
    }
    assert.equal(calls("left_click").length, before);
  } finally { setControl(null); }
});

test("a state_id issued on another computer fails state_wrong_computer", async () => {
  const st = await freshState(); // bound to "local"
  const reg = await tool("computer_register", { computer: "other-pad", transport: "hdc" });
  assert.equal(reg.ok, true);
  try {
    const r = await tool("left_click", { computer: "other-pad", target: st.elements.find(element => element.index === 1).ref });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "state_wrong_computer");
    const diff = await tool("get_app_state", { computer: "other-pad", since: st.state_id });
    assert.equal(diff.error.code, "state_wrong_computer");
  } finally {
    await tool("computer_remove", { computer: "other-pad" });
    await tool("computer_switch", { computer: "local" });
  }
});

test("missing required arguments fail bad_args before any backend call", async () => {
  const counted = ["left_mouse_down", "select_text", "key", "set_value"];
  const before = counted.reduce((n, m) => n + calls(m).length, 0);
  for (const [name, args, field] of [
    ["left_mouse_down", {}, "target"],
    ["left_click", {}, "target"],
    ["select_text", {}, "target"],
    ["key", {}, "text"],
    ["set_value", { value: "x" }, "target"],
    ["hold_key", { text: "a" }, "duration"],
  ]) {
    const r = await tool(name, args);
    assert.equal(r.ok, false, `${name} must refuse missing args`);
    assert.equal(r.error.code, "bad_args", `${name}: ${JSON.stringify(r.error)}`);
    assert.match(r.error.message, new RegExp(field));
  }
  const after = counted.reduce((n, m) => n + calls(m).length, 0);
  assert.equal(after, before, "no request may reach the backend");
});

test("element-only tools refuse coordinate or malformed targets with bad_target", async () => {
  for (const [name, args] of [
    ["set_value", { target: { x: 10, y: 10 }, value: "x" }],
    ["set_value", { target: { type: "coordinate", space: "screen", x: 1, y: 2 }, value: "x" }],
    ["select_text", { target: { type: "coordinate", space: "screen", x: 1, y: 2 }, text_range: [0, 1] }],
    ["perform_action", { target: { type: "coordinate", space: "screen", x: 1, y: 2 }, action: "AXPress" }],
    ["left_click", { target: "5,5" }],
    ["left_click", { target: { type: "nonsense" } }],
    ["left_click", { target: 42 }],
  ]) {
    const r = await tool(name, args);
    assert.equal(r.ok, false, `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.error.code, "bad_target", `${name}: ${JSON.stringify(r.error)}`);
  }
});

test("a stale element error names the resolved state and app, not 'undefined'", async () => {
  const st = await freshState();
  setControl({ found: false, element: null, reason: "window_not_found" });
  try {
    // Bare index binds the latest observation — the message must say which.
    const r = await tool("left_click", { target: { type: "element", index: 1 } });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "element_stale");
    assert.match(r.error.message, new RegExp(`state ${st.state_id}`));
    assert.match(r.error.message, /FakeApp/);
    assert.doesNotMatch(r.error.message, /undefined/);
  } finally {
    setControl(null);
  }
});

test("binding a different app retires bare element indices but keeps pinned states", async () => {
  const st = await freshState();
  const opened = await tool("open_application", { name: "OtherApp" });
  assert.equal(opened.ok, true, JSON.stringify(opened.error));
  assert.match(opened.note ?? "", /different app/);
  const bare = await tool("left_click", { target: { type: "element", index: 1 } });
  assert.equal(bare.ok, false);
  assert.equal(bare.error.code, "unknown_state");
  // An explicit state_id still resolves through its own pinned observation.
  const pinned = await tool("left_click", { target: st.elements.find(element => element.index === 1).ref });
  assert.equal(pinned.ok, true, JSON.stringify(pinned.error));
});

test("notifications/cancelled drops the in-flight response but not the server", async () => {
  const { id, p } = rpcId("tools/call", { name: "wait", arguments: { seconds: 3 } });
  await new Promise((r) => setTimeout(r, 200));
  notify("notifications/cancelled", { requestId: id });
  const winner = await Promise.race([
    p.then((m) => ({ got: true, m })),
    new Promise((r) => setTimeout(() => r({ got: false }), 4_000)),
  ]);
  assert.equal(winner.got, false, "cancelled request must not produce a response");
  const ping = await rpc("ping", {});
  assert.deepEqual(ping.result, {});
});

test("compact omits empty defaults while preserving focused/disabled; interactive and exact filter cleanly", async () => {
  setControl({
    observation: {
      elements: [
        { index: 0, path: [0], windowIndex: 0, role: "AXWindow", label: "Doc", focused: false, enabled: true, actions: [] },
        { index: 1, path: [0, 0], windowIndex: 0, role: "AXStaticText", label: "Heading", value: "", focused: false, enabled: true, actions: [] },
        { index: 2, path: [0, 1], windowIndex: 0, role: "AXButton", label: "Save", enabled: false, actions: ["AXPress"] },
        { index: 3, path: [0, 2], windowIndex: 0, role: "AXButton", label: "Save As...", enabled: true, actions: ["AXPress"] },
        { index: 4, path: [0, 3], windowIndex: 0, role: "AXTextField", value: "hello", focused: true, enabled: true, actions: [] },
      ],
    },
  });
  try {
    const compact = await tool("get_app_state", { detail: "compact" });
    assert.equal(compact.ok, true);
    const win = compact.elements.find((e) => e.index === 0);
    assert.equal("focused" in win, false);
    assert.equal("enabled" in win, false);
    assert.equal("actions" in win, false);
    assert.equal("value" in win, false);
    const save = compact.elements.find((e) => e.index === 2);
    assert.equal(save.enabled, false);
    assert.deepEqual(save.actions, ["AXPress"]);
    const field = compact.elements.find((e) => e.index === 4);
    assert.equal(field.focused, true);
    assert.equal(field.value, "hello");

    const inter = await tool("get_app_state", { detail: "compact", interactive: true });
    assert.deepEqual(inter.elements.map((e) => e.index), [2, 3, 4]);

    const exact = await tool("get_app_state", { detail: "compact", query: "Save", exact: true });
    assert.deepEqual(exact.elements.map((e) => e.index), [2]);

    const waited = await tool("wait_for", { query: "Save", exact: true, timeout: 1 });
    assert.equal(waited.matched, true);
    assert.equal(waited.matched_count, 1);
    assert.equal(waited.elements[0].label, "Save");
  } finally { setControl(null); }
});

test("truncated observations include role_counts and off-page focused_element", async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    index: i, path: [0, i], windowIndex: 0, role: i % 2 === 0 ? "AXStaticText" : "AXButton",
    label: `Item ${i}`, focused: i === 9, enabled: true, actions: i % 2 ? ["AXPress"] : [],
  }));
  setControl({ observation: { elements: many } });
  try {
    const paged = await tool("get_app_state", { detail: "compact", limit: 3 });
    assert.equal(paged.truncated, true);
    assert.deepEqual(paged.role_counts, { AXStaticText: 6, AXButton: 6 });
    assert.deepEqual(paged.focused_element, { ref: `${paged.state_id}:9`, role: "AXButton", label: "Item 9" });
  } finally { setControl(null); }
});

test("list_apps and list_windows support query and limit filtering", async () => {
  setBackendState({
    apps: [
      { name: "Safari", pid: 101, bundle_id: "com.apple.Safari", frontmost: false },
      { name: "Notes", pid: 102, bundle_id: "com.apple.Notes", frontmost: true },
      { name: "TextEdit", pid: 103, bundle_id: "com.apple.TextEdit", frontmost: false },
    ],
    windows: [
      { index: 0, title: "Inbox - Mail" },
      { index: 1, title: "Settings" },
      { index: 2, title: "Draft - Mail" },
    ],
  });
  try {
    const apps = await tool("list_apps", { query: "apple.", limit: 2 });
    assert.equal(apps.ok, true);
    assert.equal(apps.matched, 3);
    assert.equal(apps.returned, 2);
    assert.equal(apps.truncated, true);
    assert.deepEqual(apps.apps.map((a) => a.name), ["Safari", "Notes"]);

    const wins = await tool("list_windows", { query: "mail" });
    assert.equal(wins.ok, true);
    assert.equal(wins.matched, 2);
    assert.deepEqual(wins.windows.map((w) => w.title), ["Inbox - Mail", "Draft - Mail"]);
  } finally { setBackendState(null); }
});

test("open_application observe runs post-bind observation and validates upfront", async () => {
  const beforeOpens = calls("open_application").length;
  const bad = await tool("open_application", { name: "FakeApp", observe: "nope" });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "bad_args");
  assert.equal(calls("open_application").length, beforeOpens, "invalid observe refuses before launching");

  const opened = await tool("open_application", { name: "FakeApp", observe: true });
  assert.equal(opened.ok, true, JSON.stringify(opened.error));
  assert.equal(opened.observation.ok, true);
  assert.equal(opened.observation.detail, "compact");
  assert.ok(opened.observation.state_id);

  const filtered = await tool("open_application", { name: "FakeApp", observe: { interactive: true, limit: 5 } });
  assert.equal(filtered.ok, true);
  assert.ok(filtered.observation.elements.every((e) => e.index !== 0));
});

test("open_application forwards one paired image only when the observation captured it", async () => {
  const open = async (observe) => (await rpc("tools/call", {
    name: "open_application", arguments: { name: "FakeApp", observe },
  })).result.content;
  const before = calls("screenshot").length;
  const paired = await open({ include_screenshot: true, max_dimension: 1024 });
  assert.deepEqual(paired.map((block) => block.type), ["text", "image"]);
  const { observation } = JSON.parse(paired[0].text);
  assert.ok(observation.raster_id);
  assert.equal(observation.screenshot.raster_id, observation.raster_id);
  assert.equal(paired[1].mimeType, "image/png");
  assert.equal(paired[1].data, fs.readFileSync(observation.screenshot.file, "base64"));
  assert.equal(calls("screenshot").at(-1).args.max_dimension, 1024);
  assert.equal((await open(true)).length, 1);
  assert.equal(calls("screenshot").length, before + 1);
  setControl({ screenshot: { file: null } });
  try {
    const missing = await open({ include_screenshot: true });
    assert.equal(missing.length, 1);
    assert.equal(JSON.parse(missing[0].text).observation.screenshot.ok, false);
  } finally { setControl(null); }
});

test("open_application observe refuses not_granted before launching when get_app_state is ungranted", async (t) => {
  const gState = fs.mkdtempSync(path.join(os.tmpdir(), "cu-open-obs-grant-"));
  const gRec = fs.mkdtempSync(path.join(os.tmpdir(), "cu-open-obs-rec-"));
  const gCalls = path.join(gState, "calls.jsonl");
  const child = spawn("node", [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_STATE_DIR: gState,
      CODEWHALE_CU_RECORDINGS_DIR: gRec,
      CODEWHALE_CU_GRANT: "open_application",
      CODEWHALE_CU_TEST_BACKEND: path.join(__dirname, "fixtures", "fake-backend.mjs"),
      FAKE_BACKEND_CALLS: gCalls,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(hostKeysLine());
  t.after(() => { child.kill("SIGTERM"); fs.rmSync(gState, { recursive: true, force: true }); fs.rmSync(gRec, { recursive: true, force: true }); });
  let gBuf = "";
  const gPending = new Map();
  let gId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    gBuf += d;
    let i;
    while ((i = gBuf.indexOf("\n")) !== -1) {
      const line = gBuf.slice(0, i).trim();
      gBuf = gBuf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && gPending.has(msg.id)) { gPending.get(msg.id)(msg); gPending.delete(msg.id); }
    }
  });
  const gCall = (name, args) => new Promise((resolve, reject) => {
    const id = gId++;
    const timer = setTimeout(() => { gPending.delete(id); reject(new Error(`timeout: ${name}`)); }, 15_000);
    gPending.set(id, (msg) => { clearTimeout(timer); resolve(JSON.parse(msg.result.content[0].text)); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: attestParams("tools/call", { name, arguments: args }) }) + "\n");
  });
  const refused = await gCall("open_application", { name: "FakeApp", observe: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, "not_granted");
  assert.equal(fs.existsSync(gCalls), false, "open_application must not run when observe is ungranted");
});

test("run_actions compacts nested step receipts, supports exact find, and surfaces up to 5 ref candidates", async () => {
  const batch = await tool("run_actions", {
    steps: [
      { tool: "type", args: { text: "ok" } },
      { tool: "click", find: { query: "OK", exact: true } },
    ],
  });
  assert.equal(batch.ok, true, JSON.stringify(batch.error));
  for (const s of batch.steps) {
    assert.equal("computer" in s.receipt, false);
    assert.equal("ts" in s.receipt, false);
    assert.equal("switched" in s.receipt, false);
  }

  setControl({
    observation: {
      elements: [
        { index: 0, path: [0, 0], windowIndex: 0, role: "AXButton", label: "Item 1" },
        { index: 1, path: [0, 1], windowIndex: 0, role: "AXButton", label: "Item 2" },
        { index: 2, path: [0, 2], windowIndex: 0, role: "AXButton", label: "Item 3" },
        { index: 3, path: [0, 3], windowIndex: 0, role: "AXButton", label: "Item 4" },
        { index: 4, path: [0, 4], windowIndex: 0, role: "AXButton", label: "Item 5" },
        { index: 5, path: [0, 5], windowIndex: 0, role: "AXButton", label: "Item 6" },
      ],
    },
  });
  try {
    const amb = await tool("run_actions", { steps: [{ tool: "click", find: { query: "Item" } }] });
    assert.equal(amb.ok, false);
    assert.equal(amb.error.code, "element_ambiguous");
    const stepReceipt = amb.steps[0].receipt;
    assert.equal(stepReceipt.matched, 6);
    assert.equal(stepReceipt.candidates.length, 5);
    assert.ok(stepReceipt.candidates.every((c) => typeof c.ref === "string" && c.ref.startsWith("s-")));

    const dragAmb = await tool("run_actions", {
      steps: [{ tool: "drag", find: { from_target: { query: "Item" }, to: { query: "Item 6", exact: true } } }],
    });
    assert.equal(dragAmb.ok, false);
    assert.equal(dragAmb.error.code, "element_ambiguous");
    assert.equal(dragAmb.steps[0].receipt.candidates.length, 5);
    assert.ok(dragAmb.steps[0].receipt.candidates.every((c) => typeof c.ref === "string" && c.ref.startsWith("s-")));
  } finally { setControl(null); }
});

test("list_apps and list_windows query match Windows title and Linux wm_class/process", async () => {
  setBackendState({
    apps: [
      { name: "notepad", pid: 201, title: "release-notes.txt - Notepad" },
      { name: "code", wm_class: "code.Code", pid: 202, process: "electron", windows: 1 },
    ],
    windows: [
      { id: "0x1", title: "Scratchpad", wm_class: "mousepad.Mousepad", process: "mousepad" },
      { id: "0x2", title: "Terminal", wm_class: "xterm.XTerm", process: "xterm" },
    ],
  });
  try {
    const byWinTitle = await tool("list_apps", { query: "release-notes" });
    assert.deepEqual(byWinTitle.apps.map((a) => a.name), ["notepad"]);

    const byLinuxClass = await tool("list_apps", { query: "electron" });
    assert.deepEqual(byLinuxClass.apps.map((a) => a.name), ["code"]);

    const winByClass = await tool("list_windows", { query: "mousepad" });
    assert.deepEqual(winByClass.windows.map((w) => w.title), ["Scratchpad"]);
  } finally { setBackendState(null); }
});

function spawnPlatformServer(t, platform, lineInput = false) {
  const pState = fs.mkdtempSync(path.join(os.tmpdir(), `cu-plat-${platform}-state-`));
  const pRec = fs.mkdtempSync(path.join(os.tmpdir(), `cu-plat-${platform}-rec-`));
  const pCalls = path.join(pState, "calls.jsonl");
  const pControl = pCalls + ".control.json";
  const pBackendState = pCalls + ".state.json";
  let backend = path.join(__dirname, "fixtures", "fake-backend.mjs");
  if (lineInput) {
    const fixture = url.pathToFileURL(backend).href;
    backend = path.join(pState, "native-lines.mjs");
    fs.writeFileSync(backend, `import { create as fake } from ${JSON.stringify(fixture)};
      export const create = options => ({ ...fake(options), lineInput: true });`);
  }
  const child = spawn("node", [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_STATE_DIR: pState,
      CODEWHALE_CU_RECORDINGS_DIR: pRec,
      CODEWHALE_CU_TEST_BACKEND: backend,
      FAKE_BACKEND_PLATFORM: platform,
      FAKE_BACKEND_CALLS: pCalls,
      FAKE_BACKEND_CONTROL: pControl,
      FAKE_BACKEND_STATE: pBackendState,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(hostKeysLine());
  t.after(() => { child.kill("SIGTERM"); fs.rmSync(pState, { recursive: true, force: true }); fs.rmSync(pRec, { recursive: true, force: true }); });
  let pBuf = "";
  const pPending = new Map();
  let pId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    pBuf += d;
    let i;
    while ((i = pBuf.indexOf("\n")) !== -1) {
      const line = pBuf.slice(0, i).trim();
      pBuf = pBuf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pPending.has(msg.id)) { pPending.get(msg.id)(msg); pPending.delete(msg.id); }
    }
  });
  const call = (name, args) => new Promise((resolve, reject) => {
    const id = pId++;
    const timer = setTimeout(() => { pPending.delete(id); reject(new Error(`timeout: ${name}`)); }, 15_000);
    pPending.set(id, (msg) => { clearTimeout(timer); resolve(JSON.parse(msg.result.content[0].text)); });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: attestParams("tools/call", { name, arguments: args }) }) + "\n");
  });
  const recorded = () => fs.existsSync(pCalls)
    ? fs.readFileSync(pCalls, "utf8").split("\n").filter(Boolean).map(JSON.parse)
    : [];
  return { call, recorded, pControl, pBackendState };
}

test("Windows native line input rechecks guarded fields after Return and keeps unguarded text whole", async t => {
  const win = spawnPlatformServer(t, "win32", true);
  await win.call("consent", { action: "allow", name: "FakeApp" });
  const field = label => ({ elements: [{ role: "Edit", label, focused: true, path: [0] }] });
  const text = "first\r\nsecond";
  const step = { type: { text }, wait_for: { focused: true, query: "Subject", timeout_ms: 0 } };
  const sent = () => win.recorded().filter(c => c.method === "type" || c.method === "key");

  fs.writeFileSync(win.pControl, JSON.stringify({ observations: [field("Subject"), field("Recipient")] }));
  const stopped = await win.call("run_actions", { steps: [step] });
  assert.equal(stopped.error?.code, "condition_not_met", JSON.stringify(stopped));
  assert.equal(stopped.candidates[0].label, "Recipient");
  assert.equal(stopped.action_sent, true);
  assert.equal(stopped.steps[0].receipt.typed_parts, 2);
  assert.deepEqual(sent().map(c => [c.method, c.args.text]), [["type", "first"], ["key", "return"]]);

  fs.writeFileSync(win.pControl, JSON.stringify({ observation: field("Subject") }));
  assert.equal((await win.call("run_actions", { steps: [step] })).ok, true);
  assert.deepEqual(sent().slice(2).map(c => c.args.text), ["first", "return", "second"]);
  assert.equal((await win.call("type", { text, press_enter: true })).ok, true);
  assert.deepEqual(sent().slice(5), [{ method: "type", args: { text, press_enter: true } }]);
});

test("open_application observe resolves Linux by name only and Windows safely via list_apps", async (t) => {
  const lin = spawnPlatformServer(t, "linux");
  await lin.call("initialize", { protocolVersion: "2025-06-18" });
  assert.equal((await lin.call("consent", { action: "allow", bundle_id: "mousepad" })).ok, true);
  assert.equal((await lin.call("consent", { action: "allow", name: "mousepad" })).ok, true);
  fs.writeFileSync(lin.pControl, JSON.stringify({ open_without_resolved: true }));
  const linOpen = await lin.call("open_application", { bundle_id: "mousepad", observe: true });
  assert.equal(linOpen.ok, true);
  assert.equal(linOpen.observation.ok, true);
  const linObsCall = lin.recorded().filter((c) => c.method === "get_app_state").at(-1);
  assert.deepEqual(linObsCall.args.app_ref, { name: "mousepad" });

  const win = spawnPlatformServer(t, "win32");
  await win.call("initialize", { protocolVersion: "2025-06-18" });
  for (const name of ["notepad.exe", "notepad", "Untitled - Notepad"]) {
    assert.equal((await win.call("consent", { action: "allow", name })).ok, true);
  }
  fs.writeFileSync(win.pControl, JSON.stringify({ open_without_resolved: true }));
  fs.writeFileSync(win.pBackendState, JSON.stringify({ apps: [{ name: "notepad", pid: 400, title: "Untitled - Notepad" }] }));
  const winOpen = await win.call("open_application", { name: "notepad.exe", observe: true });
  assert.equal(winOpen.ok, true);
  assert.equal(winOpen.observation.ok, true);
  const winObsCall = win.recorded().filter((c) => c.method === "get_app_state").at(-1);
  assert.deepEqual(winObsCall.args.app_ref, { name: "Untitled - Notepad" });

  fs.writeFileSync(win.pBackendState, JSON.stringify({
    apps: [
      { name: "notepad", pid: 400, title: "A - Notepad" },
      { name: "notepad", pid: 401, title: "B - Notepad" },
    ],
  }));
  const winAmbiguous = await win.call("open_application", { name: "notepad", observe: true });
  assert.equal(winAmbiguous.ok, true);
  assert.equal(winAmbiguous.observation, undefined);
  assert.equal(winAmbiguous.observation_error.code, "observe_failed");
  assert.match(winAmbiguous.observation_error.message, /Multiple windows matched/);
});

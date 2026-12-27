// Capability grants: CODEWHALE_CU_GRANT narrows the advertised and callable
// surface for the whole server process, fixed at launch; the daemon enforces
// the same set independently (covered in session-lifecycle.test.mjs).
import { hostKeysLine, attest, attestParams } from "./fixtures/host-decision.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn } from "node:child_process";
import { recoveryHint } from "../src/recovery-hints.mjs";
import { listedTools, parseGrant, TOOLS } from "../src/tools.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

async function boot(t, grant, { fake = false, disableScript = false } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-grant-"));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-grant-rec-"));
  const child = spawn("node", [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env, CODEWHALE_CU_STATE_DIR: stateDir, CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_APP: "off", CODEWHALE_CU_GRANT: grant,
      ...(fake ? {
        CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "fake-backend.mjs"),
        CODEWHALE_CU_DISABLE_RUN_SCRIPT: disableScript ? "1" : "0",
        FAKE_BACKEND_CALLS: path.join(stateDir, "calls.jsonl"),
        FAKE_BACKEND_STATE: path.join(stateDir, "state.json"),
      } : {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(hostKeysLine());
  t.after(() => { try { child.stdin.end(); } catch {} child.kill("SIGTERM"); fs.rmSync(stateDir, { recursive: true, force: true }); fs.rmSync(recDir, { recursive: true, force: true }); });
  let buf = "";
  const pending = new Map();
  let nextId = 1;
  child.stdout.on("data", (c) => {
    buf += c.toString();
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const rpc = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 20_000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
    });
  };
  const tool = async (name, args = {}) => JSON.parse((await rpc("tools/call", { name, arguments: args })).result.content[0].text);
  return { rpc, tool };
}

test("text-only discovery restricts inline observations and explicit state steps", async (t) => {
  const server = await boot(t, "get_app_state,run_actions,open_application,key", { fake: true });
  const list = (await server.rpc("tools/list", {})).result.tools;
  const props = name => list.find(tool => tool.name === name).inputSchema.properties;
  const state = props("get_app_state");
  assert.equal(state.include_screenshot, undefined);
  assert.equal(state.max_dimension, undefined);
  for (const name of ["run_actions", "open_application"]) {
    assert.deepEqual(props(name).observe.oneOf[1].propertyNames.enum, Object.keys(state));
  }
  const item = props("run_actions").steps.items;
  const rule = item.allOf.find(rule => rule.if?.properties.tool.const === "get_app_state");
  const [[fields, spec]] = Object.entries(rule.then.patternProperties);
  for (const field of ["args", "arguments"]) assert.match(field, new RegExp(fields));
  assert.deepEqual(spec.propertyNames.enum, Object.keys(state));
  const denied = await server.tool("run_actions", {
    steps: [{ key: { text: "tab" } }], observe: { include_screenshot: true },
  });
  assert.equal(denied.error.code, "not_granted");
  assert.equal(denied.attempted_steps, 0);
});

test("Linux-only discovery scopes observations by name and keeps real window controls", () => {
  const grant = parseGrant("get_app_state,run_actions,click,key,screenshot,wait_for,set_window_frame,list_windows,open_application");
  const tools = listedTools({ grant, platform: "linux", hasRemotes: false });
  const props = name => tools.find(tool => tool.name === name).inputSchema.properties;
  const batch = props("run_actions");
  const state = props("get_app_state");
  const find = batch.steps.items.properties.find.oneOf[0].properties;
  for (const scope of [state, batch, find, props("screenshot"), props("wait_for")]) {
    if (scope === props("screenshot")) assert.equal(scope.window_id, undefined);
    else assert.equal(scope.window_id.minimum, 2);
    assert.deepEqual(Object.keys(scope.app_ref.properties), ["name"]);
    assert.deepEqual(scope.app_ref.required, ["name"]);
    assert.equal(scope.app_ref.additionalProperties, false);
    const name = scope.app_ref.properties.name;
    assert.doesNotMatch(" ", new RegExp(name.pattern));
    // Clients that use a full-string match must still be able to send complete names.
    const fullMatch = new RegExp(`^(?:${name.pattern})$`);
    for (const app of ["soffice", "LibreOffice Writer", "文書"]) assert.match(app, fullMatch);
  }
  assert.deepEqual(batch.observe.oneOf[1].properties.app_ref, state.app_ref);
  assert.deepEqual(props("open_application").observe.oneOf[1].properties.app_ref, state.app_ref);
  assert.deepEqual(props("click").strategy.enum, ["auto", "event"]);
  assert.equal(props("set_window_frame").window_id.type, "integer");
  assert.equal(state.include_screenshot.type, "boolean");
  assert.equal(state.include_ocr, undefined);
  assert.equal(props("open_application").pid, undefined);
});

test("text-only state uses literal query, accepts the old name and explains screen-space drag", async (t) => {
  const server = await boot(t, "get_app_state,list_apps,wait_for,drag,run_actions,key", { fake: true });
  const { tools } = (await server.rpc("tools/list", {})).result;
  const props = name => tools.find(tool => tool.name === name).inputSchema.properties;
  for (const tool of ["get_app_state", "wait_for"]) {
    assert.equal(props(tool).name, undefined);
    assert.match(props(tool).query.description, /app_ref.name/);
    const conflict = await server.rpc("tools/call", { name: tool, arguments: { app_ref: { name: "Fake" }, name: "editor", query: "item" } });
    const error = conflict.error ?? JSON.parse(conflict.result.content[0].text).error;
    assert.match(error.message, /app_ref/);
  }
  assert.equal((await server.tool("get_app_state", { app_ref: { name: "Fake" }, name: "Item" })).ok, true);
  const p = props("run_actions").steps.items.properties;
  assert.equal(p.key.properties.repeat.maximum, 100);
  assert.ok(p.drag.properties.from_target && p.drag.properties.to);
  const point = { type: "coordinate", x: 2, y: 4 };
  const drag = { from_target: point, to: { ...point, y: 10 } };
  const b = await server.tool("run_actions", { steps: [{ drag }, { key: { text: "return" } }] });
  assert.equal(b.error.code, "no_raster");
  assert.match(b.hint, /space:"screen"/);
  assert.equal(b.next_call.tool, "get_app_state");
  assert.equal(b.attempted_steps, 1);
  assert.equal(b.action_sent, false);
  const valid = await server.tool("run_actions", { steps: [{ drag: {
    from_target: { ...point, space: "screen" }, to: { ...drag.to, space: "screen" },
  } }], observe: { app_ref: { name: "Fake" }, name: "Item" } });
  assert.equal(valid.ok, true, JSON.stringify(valid));
  for (const cell_range of ["XFE1", "A0", "B2:A4", "A1:A1025", "B1048577", " A1 ", 4]) {
    assert.equal((await server.tool("get_app_state", { app_ref: { name: "Fake" }, cell_range })).error.code, "bad_args");
  }
  assert.equal((await server.tool("get_app_state", { app_ref: { name: "Fake" }, cell_range: "B1:E30" })).ok, true);
});

test("discovery preserves remote selectors and never mutates the wire catalog", () => {
  const original = JSON.stringify(TOOLS);
  const names = "get_app_state,click,run_actions";
  listedTools({ grant: parseGrant(names), platform: "linux", hasRemotes: false });
  for (const [platform, hasRemotes, grant] of [
    ["linux", true, names], ["linux", false, names + ",computer_register"],
    ["darwin", false, names], ["win32", false, names], ["linux", false, null],
  ]) {
    const tools = listedTools({ grant: parseGrant(grant), platform, hasRemotes });
    const props = name => tools.find(tool => tool.name === name).inputSchema.properties;
    assert.equal(props("get_app_state").app_ref.properties.pid.type, "integer");
    assert.equal(props("get_app_state").window_id.type, "integer");
    assert.ok(props("click").strategy.enum.includes("a11y"));
    assert.equal(!!props("get_app_state").include_screenshot, !grant);
  }
  assert.equal(JSON.stringify(TOOLS), original);
});

test("open_application refuses a paired image outside the screenshot grant", async (t) => {
  const server = await boot(t, "open_application,get_app_state", { fake: true });
  const { result } = await server.rpc("tools/call", {
    name: "open_application", arguments: { name: "FakeApp", observe: { include_screenshot: true } },
  });
  assert.deepEqual(result.content.map((block) => block.type), ["text"]);
  assert.equal(JSON.parse(result.content[0].text).error.code, "not_granted");
});

test("read-only grant: advertised and callable surface is the read-only set (plus parents with a read-only action)", async (t) => {
  const s = await boot(t, "read-only");
  const names = (await s.rpc("tools/list", {})).result.tools.map((x) => x.name);
  for (const kept of ["wait", "list_apps", "get_app_state", "request_access", "stop_computer_control", "computer", "browser", "trajectory"]) {
    assert.ok(names.includes(kept), `${kept} must stay advertised under read-only`);
  }
  for (const gone of ["click", "pointer", "type", "key", "set_value", "kill_app", "set_window_frame", "open_application", "run_actions", "invoke_menu"]) {
    assert.ok(!names.includes(gone), `${gone} must not be advertised under read-only`);
  }
  assert.equal((await s.tool("wait", { seconds: 0.01 })).ok, true);
  assert.equal((await s.tool("computer", { action: "list" })).ok, true);
  assert.equal((await s.tool("trajectory", { action: "status" })).ok, true);
  assert.equal((await s.tool("browser", { action: "status" })).running, false);
  assert.equal((await s.tool("click", { target: { type: "coordinate", x: 5, y: 5 } })).error?.code, "not_granted");
  assert.equal((await s.tool("left_click", { target: { type: "coordinate", x: 5, y: 5 } })).error?.code, "not_granted", "the alias takes the same gate");
  assert.equal((await s.tool("browser", { action: "start" })).error?.code, "not_granted", "an ungranted action on a granted parent is refused");
  const probe = await s.tool("request_access", {});
  assert.equal(probe.grant?.mode, "narrowed");
  assert.ok(probe.grant.tools.includes("wait"));
});

test("named grant admits exactly the named wires and their parents", async (t) => {
  const s = await boot(t, "wait,computer_list");
  const names = (await s.rpc("tools/list", {})).result.tools.map((x) => x.name);
  assert.ok(names.includes("wait") && names.includes("computer") && names.includes("stop_computer_control"));
  assert.ok(!names.includes("list_apps") && !names.includes("click") && !names.includes("kill_app") && !names.includes("trajectory") && !names.includes("browser") && !names.includes("request_access"));
  assert.equal((await s.tool("computer", { action: "list" })).ok, true);
  assert.equal((await s.tool("computer_list", {})).ok, true, "the wire name is callable directly");
  assert.equal((await s.tool("list_apps", {})).error?.code, "not_granted");
  assert.equal((await s.tool("computer", { action: "switch", id: "local" })).error?.code, "not_granted", "computer_switch is not granted");
  assert.equal((await s.tool("stop_computer_control", {})).ok, true, "the safety valve always works");
});

test("named batch lookup cannot widen a launch-time observation grant", async (t) => {
  const s = await boot(t, "run_actions,type");
  const result = await s.tool("run_actions", { steps: [{ tool: "type", find: { role: "AXTextField" }, args: { text: "must not send" } }] });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "not_granted");
  assert.equal(result.completed_steps, 0);
  assert.equal(result.action_sent, false);
});

test("batch discovery narrows the shorthand choices, examples and explicit tool enum together", async (t) => {
  const server = await boot(t, "run_actions,type,click,get_app_state");
  const list = (await server.rpc("tools/list", {})).result.tools;
  const batch = list.find((tool) => tool.name === "run_actions");
  const item = batch.inputSchema.properties.steps.items;
  const actions = item.oneOf.flatMap((choice) => choice.required ?? []);
  assert.deepEqual(actions.sort(), ["click", "tool", "type"]);
  assert.deepEqual(item.properties.type.required, ["text"]);
  assert.equal(item.properties.key, undefined);
  assert.equal(item.properties.pointer, undefined);
  assert.ok(!item.properties.tool.enum.includes("key"));
  assert.doesNotMatch(batch.description, /"key"/);
  assert.deepEqual(item.not.required, ["args", "arguments"]);
  assert.ok(item.allOf.some((rule) => rule.anyOf?.some((choice) => choice.required?.includes("find"))));
  const clicks = item.allOf.find((rule) => rule.if?.properties.tool.const === "click");
  const [[fields, constraint]] = Object.entries(clicks.then.patternProperties);
  for (const field of ["click", "args", "arguments"]) assert.match(field, new RegExp(fields));
  const [ref, coordinate, legacy] = constraint.properties.target.oneOf;
  assert.match("s-0011223344556677-1:0", new RegExp(ref.pattern));
  assert.doesNotMatch("invalid", new RegExp(ref.pattern));
  assert.deepEqual(coordinate.required, ["type", "x", "y"]);
  assert.deepEqual(legacy.required, ["type", "index"]);
});

test("a final observation outside the grant is refused before the first key", async (t) => {
  const server = await boot(t, "open_application,key,run_actions", { fake: true });
  const list = (await server.rpc("tools/list", {})).result.tools;
  const batch = list.find((tool) => tool.name === "run_actions");
  assert.doesNotMatch(batch.description, /find|wait_for|expect|observe/);
  assert.deepEqual(batch.inputSchema.properties.observe, { const: false });
  const open = list.find((tool) => tool.name === "open_application");
  assert.deepEqual(open.inputSchema.properties.observe, { const: false });
  assert.doesNotMatch(open.description, /observe/);
  assert.equal(batch.inputSchema.properties.steps.items.properties.find, undefined);
  assert.equal((await server.tool("open_application", { name: "FakeApp" })).ok, true);
  const steps = [{ key: { text: "tab" } }];
  for (const observe of [true, { limit: 4 }]) {
    const result = await server.tool("run_actions", { steps, observe });
    assert.equal(result.error.code, "not_granted");
    assert.equal(result.attempted_steps, 0);
    assert.equal(result.action_sent, false);
    assert.equal(result.hint, undefined);
  }
  assert.equal((await server.tool("run_actions", { steps, observe: false })).action_sent, true);
});

test("explicit and shorthand selectors emit equivalent input, with one preflight before any action", async t => {
  const server = await boot(t, "run_actions,get_app_state,click,wait,focus,open_application", { fake: true });
  const batch = (await server.rpc("tools/list", {})).result.tools.find(tool => tool.name === "run_actions");
  const fields = batch.inputSchema.properties.steps.items.properties;
  assert.ok(fields.focus && fields.wait);
  assert.equal(fields.set_value, undefined);
  assert.ok((await server.tool("open_application", { name: "FakeApp" })).ok);
  const find = { query: "OK", role: "AXButton", exact: true };
  const wait = { wait: { seconds: .01 } };
  for (const step of [{ click: { find } }, { tool: "click", args: { find } }, { tool: "click", arguments: {}, find }]) {
    const body = await server.tool("run_actions", { steps: [wait, step] });
    assert.ok(body.ok, JSON.stringify(body));
    assert.deepEqual(body.steps.map(step => step.tool), ["wait", "click"]);
    assert.equal(body.action_sent, true);
  }
  const first = { click: { find } };
  for (const invalid of [
    { tool: "click", find, arguments: { find } }, { click: { find }, focus: { find } },
    { tool: "click", args: { find, target: { type: "coordinate", x: 2, y: 3 } } },
    { focus: { find, computer: "other" } }, { wait: {}, args: {} },
    { tool: "wait", args: null }, { set_value: { find, value: "draft" } },
  ]) {
    const result = await server.tool("run_actions", { steps: [first, invalid] });
    assert.equal(result.attempted_steps, 0, JSON.stringify(result));
    assert.equal(result.action_sent, false);
    assert.equal(result.error.code, invalid.set_value ? "not_granted" : "bad_args");
  }
});

test("bad batch advice is limited to rejected plans with no attempted input", async (t) => {
  const server = await boot(t, "run_actions,key,type,click,get_app_state", { fake: true });
  for (const step of [{ tool: "key", type: {} }, { click: {} }, { key: {} }, { type: {} },
    { tool: "key", args: {}, arguments: {} }, { tool: "click", arguments: {} }]) {
    const result = await server.tool("run_actions", { steps: [{ key: { text: "tab" } }, step] });
    assert.equal(result.error.code, "bad_args");
    assert.equal(result.attempted_steps, 0);
    assert.equal(result.action_sent, false);
    assert.match(result.hint, /No step ran/);
    assert.equal(result.next_call, undefined);
    for (const change of [{ tool: "key" }, { plan_valid: true }, { attempted_steps: 1 }, { action_sent: true },
      { action_sent: null }, { request_dispatched: true }, { outcome_unknown: true }]) {
      assert.equal(recoveryHint("bad_args", { ...result, ...change }), null);
    }
  }
});

for (const [grant, disableScript, suggestions] of [
  ["", false, ["run_actions", "run_script", "observe"]],
  ["run_actions,get_app_state", false, ["run_actions", "observe"]],
  ["run_actions,run_script", true, ["run_actions"]],
  ["run_script", false, ["run_script"]],
  ["key", false, []],
]) {
  test(`advice after single actions follows the grant (${grant || "full"}, scripts disabled=${disableScript})`, async (t) => {
    const server = await boot(t, grant ? "open_application,key," + grant : "", { fake: true, disableScript });
    assert.equal((await server.tool("open_application", { name: "FakeApp" })).ok, true);
    const first = await server.tool("key", { text: "tab" });
    const second = await server.tool("key", { text: "tab" });
    assert.equal(first.action_sent, true);
    assert.equal(second.action_sent, true);
    assert.doesNotMatch(first.hint ?? "", /run_actions|run_script/);
    assert.match(second.hint, /Stop when the goal is verified/);
    for (const tool of ["run_actions", "run_script", "observe"]) {
      assert.equal(second.hint.includes(tool), suggestions.includes(tool), second.hint);
    }
  });
}

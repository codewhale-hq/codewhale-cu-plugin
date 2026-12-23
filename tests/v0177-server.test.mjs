import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const INPUT = new Set(["left_click", "double_click", "type", "key", "perform_action", "set_value", "scroll", "focus"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function start(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0177-"));
  const files = { calls: path.join(dir, "calls.jsonl"), control: path.join(dir, "control.json") };
  const childEnv = {
    ...process.env,
    CODEWHALE_CU_STATE_DIR: path.join(dir, "state"),
    CODEWHALE_CU_RECORDINGS_DIR: path.join(dir, "recordings"),
    CODEWHALE_CU_APP: "off",
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "slow-backend.mjs"),
    FAKE_BACKEND_CALLS: files.calls,
    FAKE_BACKEND_CONTROL: files.control,
    FAKE_BACKEND_STATE: path.join(dir, "backend-state.json"),
    ...env,
  };
  delete childEnv.CODEWHALE_CU_APPROVAL;
  delete childEnv.CODEWHALE_CU_APP_SCRIPT;
  const child = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], { env: childEnv, stdio: ["pipe", "pipe", "ignore"] });
  t.after(async () => {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end();
    child.kill("SIGTERM");
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const pending = new Map();
  let buffer = "", nextId = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\n")) !== -1;) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    }
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "v0177", version: "0" } });
  const calls = () => (fs.existsSync(files.calls) ? fs.readFileSync(files.calls, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  return {
    raw: async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result,
    tool: async (name, args = {}) => JSON.parse((await rpc("tools/call", { name, arguments: args })).result.content[0].text),
    show: (elements) => fs.writeFileSync(files.control, JSON.stringify({ observation: { elements } })),
    calls, control: files.control, state: childEnv.CODEWHALE_CU_STATE_DIR,
    sent: () => calls().filter((call) => INPUT.has(call.method)),
  };
}

const WINDOW = { index: 0, path: [0], windowIndex: 0, role: "AXWindow", label: "Main", position: { x: 0, y: 0 }, size: { w: 400, h: 300 } };
const BUY = { index: 1, path: [0, 3], windowIndex: 0, role: "AXButton", label: "Buy now", position: { x: 100, y: 100 }, size: { w: 80, h: 30 } };
const row = (index, at, name) => [
  { index, path: [0, at], windowIndex: 0, role: "AXStaticText", value: name, position: { x: 0, y: 50 * at }, size: { w: 80, h: 20 } },
  { index: index + 1, path: [0, at + 1], windowIndex: 0, role: "AXButton", label: "Delete", actions: ["AXPress"], position: { x: 100, y: 50 * at }, size: { w: 60, h: 20 } },
];

test("a pinned older screenshot still asks before a purchase", async (t) => {
  const s = await start(t, { FAKE_BACKEND_EXTRA_ELEMENTS: JSON.stringify([{ ...BUY, index: 9 }]) });
  await s.tool("open_application", { name: "FakeApp" });
  await s.tool("get_app_state");
  const shot = await s.tool("screenshot");
  await s.tool("zoom", { region: [800, 600, 200, 200], raster_id: shot.raster_id });
  const clicked = await s.tool("click", { target: { type: "coordinate", x: 240, y: 220, raster_id: shot.raster_id } });
  assert.equal(clicked.error?.code, "confirmation_required", JSON.stringify(clicked));
  assert.equal(s.sent().length, 0);
});

for (const repeat of ["click", "run_actions", "run_script"]) {
  test(`a purchase asked for by name runs once with the approved reference: ${repeat}`, async (t) => {
    const s = await start(t, { LIVE_RESOLVE: "1" });
    s.show([WINDOW, BUY]);
    await s.tool("open_application", { name: "FakeApp" });
    const { confirm } = (await s.tool("run_actions", { steps: [{ click: { name: "Buy now" } }] })).steps[0].receipt;
    assert.equal(s.sent().length, 0);
    assert.equal((await s.tool("consent", { action: "allow", confirm: confirm.token })).ok, true);
    const press = () => (repeat === "click" ? s.tool("click", { target: confirm.ref })
      : repeat === "run_actions" ? s.tool("run_actions", { steps: [{ click: { target: confirm.ref } }] })
        : s.tool("run_script", { code: `return await cu.click(${JSON.stringify(confirm.ref)})` }));
    const bought = await press();
    assert.equal(bought.ok, true, JSON.stringify(bought));
    assert.equal(s.sent().length, 1);
    assert.match(JSON.stringify(await press()), /confirmation_required/, "one approval admits one purchase");
    assert.equal(s.sent().length, 1);
  });
}

for (const mode of ["reference", "index", "run_actions"]) {
  test(`an approval for one order is not used for another: ${mode}`, async (t) => {
    const s = await start(t, { LIVE_RESOLVE: "1" });
    const plan = (yearly) => [WINDOW,
      { index: 1, path: [0, 1], windowIndex: 0, role: "RadioButton", label: "Monthly $9", selected: !yearly, position: { x: 0, y: 0 }, size: { w: 90, h: 20 } },
      { index: 2, path: [0, 2], windowIndex: 0, role: "RadioButton", label: "Yearly $99", selected: yearly, position: { x: 0, y: 30 }, size: { w: 90, h: 20 } },
      { ...BUY, index: 3 }];
    const buy = async () => {
      if (mode === "run_actions") return (await s.tool("run_actions", { steps: [{ click: { name: "Buy now" } }] })).steps[0].receipt;
      const { ref } = (await s.tool("get_app_state")).elements.find((e) => e.label === "Buy now");
      return s.tool("click", { target: mode === "index" ? { type: "element", index: 3 } : ref });
    };
    s.show(plan(false));
    await s.tool("open_application", { name: "FakeApp" });
    await s.tool("consent", { action: "allow", confirm: (await buy()).confirm.token });
    s.show(plan(true));
    const changed = await buy();
    assert.equal(changed.error?.code, "confirmation_required", JSON.stringify(changed));
    assert.equal(s.sent().length, 0);
  });
}

test("an approval for Return in one app is not used in another", async (t) => {
  const s = await start(t);
  const focus = (pid, name) => fs.writeFileSync(s.control, JSON.stringify({ focused: { role: "AXButton", label: "Buy now", app: { pid, name } } }));
  await s.tool("open_application", { name: "FakeApp" });
  focus(1, "Shop");
  const press = () => s.tool("key", { text: "return" });
  await s.tool("consent", { action: "allow", confirm: (await press()).confirm.token });
  focus(2, "Other");
  assert.equal((await press()).error?.code, "confirmation_required");
  assert.equal(s.sent().length, 0);
  focus(1, "Shop");
  assert.equal((await press()).ok, true);
  assert.equal(s.sent().length, 1);
});

test("a script handle keeps to its app when the backend does not report what it opened", async (t) => {
  const s = await start(t);
  fs.writeFileSync(s.control, JSON.stringify({ open_without_resolved: true }));
  const result = await s.tool("run_script", { code: `const a = await cu.app("Notes"); await a.type("one"); const b = await cu.app("Mail"); await b.type("two"); await a.type("three");` });
  assert.equal(result.error?.code, "handle_not_bound", JSON.stringify(result));
  assert.equal(s.sent().filter((c) => c.method === "type").length, 2);
});

for (const [name, language, script] of [
  ["an id without a space", "applescript", 'tell application id"com.example.blocked" to activate'],
  ["a process without a space", "applescript", 'tell application "System Events" to tell process"Blocked" to click button 1 of window 1'],
  ["an apostrophe", "javascript", `Application("Bob's App").activate()`],
]) {
  test(`a script cannot reach a blocked app through ${name}`, async (t) => {
    const s = await start(t);
    for (const app of [{ bundle_id: "com.example.blocked" }, { app: "Blocked" }, { app: "Bob's App" }]) assert.equal((await s.tool("consent", { action: "deny", ...app })).ok, true);
    const result = await s.tool("app_script", { script, language });
    assert.equal(result.error?.code, "app_denied", JSON.stringify(result));
    assert.equal(s.calls().filter((c) => c.method === "app_script").length, 0);
  });
}

test("a damaged block list is reported by the live view and consent status", async (t) => {
  const s = await start(t, { LIVE_FRAME: "1" });
  await s.tool("open_application", { name: "FakeApp" });
  await s.tool("consent", { action: "deny", app: "Other", remember: true });
  fs.writeFileSync(path.join(s.state, "consent.json"), "{");
  assert.equal((await s.raw("ui_live_frame")).structuredContent.error_code, "consent_unreadable");
  assert.equal((await s.tool("consent", { action: "status" })).error.code, "consent_unreadable");
});

for (const mode of ["click", "run_actions", "run_script"]) {
  test(`${mode} never moves a stale reference onto another control with the same name`, async (t) => {
    const s = await start(t, { LIVE_RESOLVE: "1" });
    s.show([WINDOW, ...row(1, 1, "budget.xls"), ...row(3, 3, "draft.txt")]);
    await s.tool("open_application", { name: "FakeApp" });
    const state = await s.tool("get_app_state");
    const { ref } = state.elements.filter((e) => e.label === "Delete")[1];
    s.show([WINDOW, ...row(1, 1, "budget.xls")]);
    const result = mode === "click" ? await s.tool("click", { target: ref })
      : mode === "run_actions" ? await s.tool("run_actions", { steps: [{ click: { target: ref } }] })
        : await s.tool("run_script", { code: `return await cu.click(${JSON.stringify(ref)})` });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.deepEqual(s.sent(), []);
  });
}

test("a script that times out with a click under way reports it", async (t) => {
  const s = await start(t, { SLOW_MS: "700" });
  await s.tool("open_application", { name: "FakeApp" });
  const { ref } = (await s.tool("get_app_state")).elements.find((e) => e.label === "OK");
  const result = await s.tool("run_script", { code: `await cu.click(${JSON.stringify(ref)})`, timeout_ms: 300 });
  const delivered = s.sent().length;
  assert.equal(result.ok, false);
  assert.ok(result.action_sent === true || result.outcome_unknown === true, JSON.stringify(result));
  await sleep(900);
  assert.equal(s.sent().length, delivered, "nothing is delivered after the script returned");
});

test("a script waits for a click it did not await", async (t) => {
  const s = await start(t, { SLOW_MS: "300" });
  await s.tool("open_application", { name: "FakeApp" });
  const { ref } = (await s.tool("get_app_state")).elements.find((e) => e.label === "OK");
  await s.tool("run_script", { code: `cu.click(${JSON.stringify(ref)}); return 1` });
  assert.equal(s.sent().length, 1);
});

test("typing that stops after the first line reports what was sent", async (t) => {
  const s = await start(t, { FAIL_TYPE_AT: "2" });
  await s.tool("open_application", { name: "FakeApp" });
  const typed = await s.tool("type", { text: "first line\nsecond line" });
  assert.equal(typed.ok, false);
  assert.equal(typed.action_sent, true, JSON.stringify(typed));
});

test("a click that landed before typing failed is reported", async (t) => {
  const s = await start(t, { FAIL_TYPE_AT: "1" });
  await s.tool("open_application", { name: "FakeApp" });
  const shot = await s.tool("screenshot");
  const typed = await s.tool("type", { text: "x", target: { type: "coordinate", x: 20, y: 20, raster_id: shot.raster_id } });
  assert.equal(typed.ok, false);
  assert.equal(s.sent().filter((c) => c.method === "left_click").length, 1);
  assert.equal(typed.action_sent, true, JSON.stringify(typed));
});

for (const [when, args] of [
  ["an expectation", { steps: [{ click: { name: "OK" }, expect: { query: "Never", timeout_ms: 5000 } }] }],
  ["a delay", { delay_ms: 2000, steps: [{ click: { name: "OK" } }, { click: { name: "OK" } }] }],
]) {
  test(`pausing during ${when} keeps the click in the batch receipt`, async (t) => {
    const s = await start(t);
    await s.tool("open_application", { name: "FakeApp" });
    const running = s.tool("run_actions", args);
    while (!s.sent().length) await sleep(10);
    await sleep(80);
    await s.tool("ui_control", { action: "pause" });
    const result = await running;
    assert.equal(result.ok, false);
    assert.equal(result.action_sent, true, JSON.stringify(result));
    assert.equal(s.sent().length, 1);
  });
}

test("an app handle refuses to type into another app", async (t) => {
  const s = await start(t);
  const result = await s.tool("run_script", { code: `const a = await cu.app({ name: "Notes", pid: 11 }); await cu.app({ name: "Mail", pid: 22 }); return await a.type("secret note")` });
  assert.equal(result.error?.code ?? result.result?.error?.code, "handle_not_bound", JSON.stringify(result));
  assert.deepEqual(s.sent(), []);
});

test("asking for OCR with a screenshot leaves the screenshot's coordinates in place", async (t) => {
  const s = await start(t);
  await s.tool("open_application", { name: "FakeApp" });
  const seen = await s.tool("get_app_state", { include_screenshot: true, include_ocr: true });
  const pinned = await s.tool("click", { target: { type: "coordinate", x: 20, y: 40, raster_id: seen.raster_id } });
  assert.equal(pinned.ok, true, JSON.stringify(pinned));
  const unpinned = await s.tool("click", { target: { type: "coordinate", x: 20, y: 40 } });
  assert.deepEqual(unpinned.at, { x: 10, y: 20 });
});

test("batch checks see descriptions and controls past the first page", async (t) => {
  const spinner = { index: 9, path: [0, 3], windowIndex: 0, role: "AXButton", description: "Loading spinner", position: { x: 300, y: 100 }, size: { w: 20, h: 20 } };
  const fields = Array.from({ length: 150 }, (_, i) => ({
    index: 10 + i, path: [0, 4 + i], windowIndex: 0, role: "AXTextField", label: `Field number ${i} of the long form`, value: i === 149 ? "target" : `v${i}`,
    enabled: true, actions: ["AXConfirm", "AXShowMenu"], position: { x: 10, y: 100 + i * 20 }, size: { w: 100, h: 18 },
  }));
  const s = await start(t, { FAKE_BACKEND_EXTRA_ELEMENTS: JSON.stringify([spinner, ...fields]) });
  await s.tool("open_application", { name: "FakeApp" });
  const gone = await s.tool("run_actions", { steps: [{ wait_for: { query: "Loading spinner", gone: true, timeout_ms: 300 } }] });
  assert.equal(gone.ok, false, "a visible spinner is not gone");
  const present = await s.tool("run_actions", { steps: [{ wait_for: { query: "Loading spinner", timeout_ms: 500 } }] });
  assert.equal(present.ok, true, JSON.stringify(present));
  const far = await s.tool("run_actions", { steps: [{ wait_for: { role: "textfield", value: "target", timeout_ms: 1500 } }] });
  assert.equal(far.ok, true, JSON.stringify(far));
});

test("a change list is never built between a subtree and the whole window", async (t) => {
  const s = await start(t, { SCOPE_ROOT: "1" });
  await s.tool("open_application", { name: "FakeApp" });
  const full = await s.tool("get_app_state", { format: "json" });
  const { ref } = full.elements.find((e) => e.label === "OK");
  const narrowed = await s.tool("get_app_state", { format: "markdown", root_ref: ref, since: "latest" });
  assert.notEqual(narrowed.delta, true, JSON.stringify(narrowed));
  assert.ok(!(narrowed.removed > 0));
});

test("the live view of a blocked app is refused without the helper app", async (t) => {
  const s = await start(t, { LIVE_FRAME: "1" });
  await s.tool("open_application", { name: "FakeApp" });
  assert.match(JSON.stringify(await s.raw("ui_live_frame")), /AA==/);
  assert.equal((await s.tool("consent", { action: "deny", app: "FakeApp" })).ok, true);
  const refused = await s.raw("ui_live_frame");
  assert.equal(refused.structuredContent.error_code, "app_denied", JSON.stringify(refused));
  assert.doesNotMatch(JSON.stringify(refused), /AA==/);
});

const SHOP = { names: ["→", "Place your order"], url: "https://shop.example/pay", document: "D1", tab: "T1" };
const PRESSES = {
  click: { action: "click", selector: "#buy" },
  point: { action: "click", point: { x: 10, y: 20 } },
  enter: { action: "type", selector: "#card", text: "4", enter: true },
  key: { action: "key", key: "Return" },
  space: { action: "key", key: "space" },
};
for (const [how, args] of Object.entries(PRESSES)) {
  test(`the built-in browser asks before a purchase and admits it once: ${how}`, async (t) => {
    const s = await start(t, { SHOP_PAGE: "1" });
    const page = (change = {}) => fs.writeFileSync(s.control, JSON.stringify({ page: { ...SHOP, ...change } }));
    const sent = () => s.calls().filter((call) => ["browser_click", "browser_type", "browser_key"].includes(call.method)).length;
    const press = () => s.tool("browser", args);
    page();
    const asked = await press();
    assert.equal(asked.error?.code, "confirmation_required", JSON.stringify(asked));
    assert.match(asked.error.message, /Place your order.*shop\.example/);
    assert.equal(sent(), 0);
    await s.tool("consent", { action: "allow", confirm: asked.confirm.token });
    page({ document: "D2" });
    assert.equal((await press()).error?.code, "confirmation_required", "another page asks again");
    page();
    assert.equal((await press()).ok, true);
    assert.equal(sent(), 1);
    assert.equal((await press()).error?.code, "confirmation_required", "one approval admits one purchase");
    assert.equal(sent(), 1);
    page({ names: ["Continue shopping"] });
    assert.equal((await press()).ok, true);
    assert.equal(sent(), 2);
  });
}

test("batches and scripts ask before a purchase in the built-in browser", async (t) => {
  const s = await start(t, { SHOP_PAGE: "1" });
  fs.writeFileSync(s.control, JSON.stringify({ page: SHOP }));
  const batch = await s.tool("run_actions", { steps: [{ tool: "browser", args: PRESSES.click }] });
  assert.match(JSON.stringify(batch), /confirmation_required/);
  const script = await s.tool("run_script", { code: `return await cu.call("browser", ${JSON.stringify(PRESSES.click)})` });
  assert.match(JSON.stringify(script), /confirmation_required/);
  assert.equal(s.calls().filter((call) => call.method === "browser_click").length, 0);
});

test("typing and other keys in the built-in browser are not held up", async (t) => {
  const s = await start(t, { SHOP_PAGE: "1" });
  fs.writeFileSync(s.control, JSON.stringify({ page: SHOP }));
  assert.equal((await s.tool("browser", { action: "type", text: "4242" })).ok, true);
  assert.equal((await s.tool("browser", { action: "key", key: "Tab" })).ok, true);
  assert.equal(s.calls().filter((call) => call.method === "browser_control").length, 0);
});

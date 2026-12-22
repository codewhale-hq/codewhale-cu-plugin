import { hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import win32 from "../src/backends/win32.mjs";
import * as exec from "../src/exec.mjs";
import { formatMarkdownDiff, formatMarkdownTree, innerText } from "../src/observation-format.mjs";
import { recoveryHint } from "../src/recovery-hints.mjs";
import { whileBusy } from "../src/registry.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const box = (x, y, w = 80, h = 30) => ({ position: { x, y }, size: { w, h } });

async function server(t, { backend = "fake-backend.mjs", elements, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win-behavior-"));
  const calls = path.join(dir, "calls.jsonl");
  const control = path.join(dir, "control.json");
  if (elements) fs.writeFileSync(control, JSON.stringify({ observation: { elements } }));
  const child = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    stdio: ["pipe", "pipe", "ignore"],
    env: { ...process.env, CODEWHALE_CU_APP: "off", CODEWHALE_CU_APPROVAL: "standard", CODEWHALE_CU_STATE_DIR: path.join(dir, "state"), CODEWHALE_CU_RECORDINGS_DIR: path.join(dir, "rec"),
      CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", backend), FAKE_BACKEND_CALLS: calls, FAKE_BACKEND_CONTROL: control, FAKE_BACKEND_PLATFORM: "win32", ...env },
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => { child.kill(); await exited; fs.rmSync(dir, { recursive: true, force: true }); });
  child.stdin.write(hostKeysLine());
  const pending = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); pending.get(message.id)?.(message); });
  let next = 0;
  const tool = async (name, args = {}) => {
    const id = ++next;
    const params = { name, arguments: args };
    const reply = await new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: attestParams("tools/call", params) })}\n`);
    });
    return JSON.parse(reply.result.content[0].text);
  };
  const sent = (method) => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []).filter((call) => call.method === method);
  return { tool, sent, dir };
}

test("a blocked app stays blocked under every name it answers to", { timeout: 30_000 }, async (t) => {
  const s = await server(t, { backend: "many-names-backend.mjs" });
  assert.equal((await s.tool("consent", { action: "deny", app: "Windows Calculator" })).ok, true);
  for (const app_ref of [{ name: "Calculator" }, { name: "CalculatorApp" }, { pid: 4242 }]) {
    assert.equal((await s.tool("get_app_state", { app_ref })).error?.code, "app_denied", JSON.stringify(app_ref));
    assert.equal((await s.tool("open_application", app_ref)).error?.code, "app_denied", JSON.stringify(app_ref));
  }
  assert.equal(s.sent("open_application").length, 0);
  assert.equal(s.sent("get_app_state").length, 0);
  const alias = await s.tool("open_application", { name: "calc" });
  assert.equal(alias.error?.code, "app_denied", JSON.stringify(alias));
  assert.match(alias.error.message, /Calculator/);
});

test("purchase controls need a person under their Windows role names, by element and by point", { timeout: 30_000 }, async (t) => {
  const elements = [
    { index: 0, path: [0], windowIndex: 0, role: "Window", label: "Shop", ...box(0, 0, 800, 600) },
    { index: 1, path: [0, 0], windowIndex: 0, role: "ListItem", label: "Buy now", ...box(20, 20) },
    { index: 2, path: [0, 1], windowIndex: 0, role: "Hyperlink", label: "Place order", ...box(20, 80) },
    { index: 3, path: [0, 2], windowIndex: 0, role: "Button", label: "", ...box(20, 140) },
    { index: 4, path: [0, 2, 0], windowIndex: 0, role: "Text", label: "Checkout", ...box(30, 145, 40, 20) },
    { index: 5, path: [0, 3], windowIndex: 0, role: "Button", label: "Next", ...box(20, 200) },
  ];
  const s = await server(t, { elements });
  await s.tool("screenshot", {});
  const state = await s.tool("get_app_state", { app_ref: { name: "Shop" } });
  for (const index of [1, 2, 3, 4]) {
    const refused = await s.tool("left_click", { target: { type: "element", index, state_id: state.state_id } });
    assert.equal(refused.error?.code, "confirmation_required", `${elements[index].role} ${JSON.stringify(refused)}`);
  }
  const point = await s.tool("left_click", { target: { type: "coordinate", x: 80, y: 60 } });
  assert.equal(point.error?.code, "confirmation_required", JSON.stringify(point));
  assert.equal(s.sent("left_click").length, 0);
});

test("Windows rows and icon buttons are listed by the words inside them, with their state", () => {
  const elements = [
    { index: 0, path: [0], windowIndex: 0, role: "Window", label: "Files", ...box(0, 0, 400, 300) },
    { index: 1, path: [0, 0], windowIndex: 0, role: "ListItem", label: "", selected: true, ...box(0, 20) },
    { index: 2, path: [0, 0, 0], windowIndex: 0, role: "Text", label: "Report.txt", ...box(5, 22, 40, 10) },
    { index: 3, path: [0, 1], windowIndex: 0, role: "TreeItem", label: "Pictures", expanded: false, ...box(0, 60) },
    { index: 4, path: [0, 2], windowIndex: 0, role: "ListItem", label: "Last", offscreen: true, ...box(0, 900) },
  ];
  const text = formatMarkdownTree(elements, { stateId: "s1" }).markdown;
  assert.equal(innerText(elements).get(1), "Report.txt");
  assert.match(text, /\[1\] ListItem.*\(selected\)/);
  assert.match(text, /Pictures.*\(collapsed\)/);
  assert.match(text, /Last.*\(out of view\)/);
});

test("the Windows backend says what the agent saw, and keeps unproven input unproven", async () => {
  const requests = [];
  const answers = {
    capabilities: { pid: 9, capabilities: {} },
    scroll: { action_sent: true, moved: false, strategy: "wheel", note: "It is already at the top." },
    type: { action_sent: true, verified: false, verification_required: "observation", foreground_taken: true, foreground_restored: true },
    open_application: { launched: false, resolved: { name: "Calculator", pid: 12 } },
    invoke_menu: { action_sent: true, strategy: "menu", item: "Save As..." },
    identify_app: { found: true, name: "Calculator", pid: 12, aliases: ["CalculatorApp"] },
  };
  const win32Agent = {
    alive: true,
    async request(tool, args) {
      requests.push({ tool, args });
      if (tool === "perform_action") throw Object.assign(new Error("This app is not responding, so nothing was sent to it."), { code: "app_not_responding" });
      return answers[tool] ?? { ok: true };
    },
    async close() {},
  };
  const backend = win32.create({ exec: { ...exec, persistentInputOwner: true, win32Agent } });
  const app_ref = { pid: 12 };
  const scrolled = await backend.scroll({ target: { type: "coordinate", x: 5, y: 6, app_ref }, direction: "up", amount: 2 });
  assert.equal(scrolled.moved, false);
  assert.match(scrolled.note, /top/);
  const typed = await backend.type({ text: "é😀", target: { type: "coordinate", x: 5, y: 6, app_ref } });
  assert.equal(typed.verified, false);
  assert.equal(typed.verification_required, "observation");
  assert.equal(typed.foreground_restored, true);
  await backend.open_application({ name: "calculator" });
  await backend.invoke_menu({ path: ["File", "Save As"] });
  assert.deepEqual(requests.find((r) => r.tool === "invoke_menu").args.path, ["File", "Save As"]);
  assert.deepEqual((await backend.identify_app({ name: "calc" })).aliases, ["CalculatorApp"]);
  await assert.rejects(backend.left_click({ target: { type: "element", path: [0, 1], runtime_id: [1], x: 5, y: 6, app_ref } }), (error) => error.code === "app_not_responding");
  assert.equal(requests.filter((r) => r.tool === "click").length, 0);
});

test("hints never suggest repeating input that may have been sent, or working around an administrator window", () => {
  assert.equal(recoveryHint("elevated_window", {}).next_call, undefined);
  assert.equal(recoveryHint("input_interrupted", {}).next_call, undefined);
  assert.match(recoveryHint("input_interrupted", {}).hint, /do not send it all again/);
  assert.match(recoveryHint("not_a_text_field", {}).hint, /text field/);
});

test("a window with many controls is listed whole, or as many rows as fit, without internal ids", { timeout: 30_000 }, async (t) => {
  const elements = Array.from({ length: 160 }, (_, index) => ({ index, path: index ? [0, index] : [0], windowIndex: 0, role: index ? "Button" : "Window", label: `Key ${index}`,
    runtime_id: [42, 15335652, 4, index], window_runtime_id: [42, 9766242], enabled: true, focused: false, value: "", actions: ["Invoke"], ...box(10, index) }));
  const s = await server(t, { elements: elements.slice(0, 50) });
  const small = await s.tool("get_app_state", { app_ref: { name: "Keys" } });
  assert.equal(small.truncated, false, JSON.stringify(small).slice(0, 300));
  assert.equal(small.elements.length, 50);
  assert.equal(small.elements[5].runtime_id, undefined);
  const big = await (await server(t, { elements })).tool("get_app_state", { app_ref: { name: "Keys" } });
  assert.equal(big.truncated, true);
  assert.ok(big.elements.length > 45, `only ${big.elements.length} rows`);
  assert.equal(big.next_offset, big.elements.length);
});

test("a blocked app is not read or captured through its window, by being in front, or behind another app's name", { timeout: 30_000 }, async (t) => {
  const s = await server(t, { backend: "many-names-backend.mjs" });
  assert.equal((await s.tool("get_app_state", { window_id: 777777 })).ok, true, "nothing is blocked yet");
  const before = s.sent("get_app_state").length;
  assert.equal((await s.tool("consent", { action: "deny", app: "Calculator" })).ok, true);
  for (const [tool, args] of [
    ["get_app_state", {}],
    ["get_app_state", { window_id: 777777 }],
    ["get_app_state", { window_id: 3 }],
    ["get_app_state", { app_ref: { name: "Notes" }, window_id: 777777 }],
    ["screenshot", { window_id: 777777 }],
    ["screenshot", { app_ref: { name: "Notes" }, window_id: 777777 }],
  ]) assert.equal((await s.tool(tool, args)).error?.code, "app_denied", `${tool} ${JSON.stringify(args)}`);
  if (["win32", "darwin"].includes(process.platform)) assert.equal((await s.tool("screenshot", {})).error?.code, "app_denied", "whole screen with the blocked app in front");
  assert.equal(s.sent("get_app_state").length, before);
  assert.equal(s.sent("screenshot").length, 0);
  assert.equal((await s.tool("get_app_state", { app_ref: { name: "Notes" }, window_id: 888888 })).ok, true);
});

async function helper(t, env) {
  const before = process.env.CODEWHALE_CU_STATE_DIR;
  let child;
  let exited;
  let next = 0;
  const replies = new Map();
  const send = (command, extra = {}) => new Promise((resolve) => {
    const id = `t${next += 1}`;
    replies.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ id, command, ...extra })}\n`);
  });
  const start = async () => {
    child = spawn(process.execPath, [path.join(ROOT, "app", "daemon.mjs")], { stdio: ["pipe", "pipe", "ignore"], env: { ...env, CODEWHALE_CU_CONTROL_FD: "stdio" } });
    exited = new Promise((resolve) => child.once("exit", resolve));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      replies.get(message.id)?.(message);
    });
    child.stdin.write(`${JSON.stringify({ id: "capabilities", command: "capabilities", hostTrust: 0 })}\n`);
    process.env.CODEWHALE_CU_STATE_DIR = env.CODEWHALE_CU_STATE_DIR;
    try {
      const { hello } = await import("../src/app-socket.mjs");
      let ready = null;
      for (let i = 0; i < 100 && !ready; i += 1) {
        ready = await hello({ timeoutMs: 200 }).catch(() => null);
        if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.ok(ready, "the helper never started");
    } finally {
      if (before === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = before;
    }
  };
  const stop = async () => { child.kill(); await exited; };
  await start();
  t.after(stop);
  return { send, restart: async () => { await stop(); await start(); } };
}

async function withHelper(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win-helper-"));
  const env = { CODEWHALE_CU_STATE_DIR: path.join(dir, "state"), CODEWHALE_CU_APP: "", CODEWHALE_CU_APP_WARM: "off" };
  const handled = path.join(dir, "helper.jsonl");
  const app = await helper(t, { ...process.env, ...env, CODEWHALE_CU_APPROVAL: "standard", CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "many-names-backend.mjs"), FAKE_BACKEND_PLATFORM: "win32", CU_SELECTOR_PLATFORM: "win32", FAKE_BACKEND_CALLS: handled });
  const s = await server(t, { backend: "many-names-backend.mjs", env });
  return { ...s, app, handled: () => (fs.existsSync(handled) ? fs.readFileSync(handled, "utf8") : "") };
}

const NOTES = [["get_app_state", { window_id: 888888 }], ["screenshot", { window_id: 888888 }], ["get_app_state", { app_ref: { pid: 5151 } }]];

test("a block made while Computer Use is stopped holds after it is resumed", { timeout: 40_000 }, async (t) => {
  const s = await withHelper(t);
  assert.equal((await s.tool("get_app_state", { app_ref: { pid: 4242 } })).ok, true);
  await s.app.send("stop");
  for (const app of ["Notes", "Quarterly plan"]) assert.match((await s.tool("consent", { action: "deny", app })).note, /has not recorded this yet/);
  assert.equal((await s.tool("get_app_state", { window_id: 888888 })).error?.code, "control_stopped");
  assert.equal((await s.tool("list_sessions")).ok, true);
  await s.app.send("resume");
  for (const [tool, args] of NOTES) assert.equal((await s.tool(tool, args)).error?.code, "app_denied", `${tool} ${JSON.stringify(args)}`);
  assert.equal((await s.tool("get_app_state", { app_ref: { pid: 4242 } })).ok, true);
});

test("a block holds after the helper restarts", { timeout: 40_000 }, async (t) => {
  const s = await withHelper(t);
  assert.equal((await s.tool("get_app_state", { app_ref: { pid: 4242 } })).ok, true);
  assert.doesNotMatch((await s.tool("consent", { action: "deny", app: "Notes" })).note, /has not recorded/);
  await s.app.restart();
  await s.tool("list_apps");
  for (const [tool, args] of NOTES) assert.equal((await s.tool(tool, args)).error?.code, "app_denied", `${tool} ${JSON.stringify(args)}`);
  assert.equal((await s.tool("get_app_state", { app_ref: { pid: 4242 } })).ok, true);
  await s.tool("consent", { action: "revoke", app: "Notes" });
  await s.app.restart();
  await s.tool("list_apps");
  assert.equal((await s.tool("get_app_state", { window_id: 888888 })).ok, true, "a lifted block came back");
});

for (const route of ["direct", "helper"]) {
  test(`${route}: a window number that is only a position never moves a window while an app is blocked`, { timeout: 40_000 }, async (t) => {
    const s = route === "helper" ? await withHelper(t) : await server(t, { backend: "many-names-backend.mjs" });
    await s.tool("consent", { action: "deny", app: "Notes" });
    const moved = await s.tool("set_window_frame", { window_id: 3, frame: { x: 1, y: 1, w: 300, h: 300 } });
    assert.equal(moved.error?.code, "window_not_found", JSON.stringify(moved));
    assert.equal(route === "helper" ? /"set_window_frame"/.test(s.handled()) : s.sent("set_window_frame").length > 0, false);
  });
}

for (const route of ["direct", "helper"]) {
  for (const title of ["Quarterly plan", "report.txt"]) {
    test(`${route}: blocking the window title ${title} blocks its program, also after the title changes`, { timeout: 40_000 }, async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win-title-"));
      const titles = path.join(dir, "titles.json");
      fs.writeFileSync(titles, JSON.stringify([title]));
      const env = { FAKE_TITLES: titles, CODEWHALE_CU_STATE_DIR: path.join(dir, "state"), ...(route === "helper" ? { CODEWHALE_CU_APP: "", CODEWHALE_CU_APP_WARM: "off" } : {}) };
      if (route === "helper") {
        await helper(t, { ...process.env, ...env, CODEWHALE_CU_APPROVAL: "standard", CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "many-names-backend.mjs"), FAKE_BACKEND_PLATFORM: "win32", CU_SELECTOR_PLATFORM: "win32", FAKE_BACKEND_CALLS: path.join(dir, "helper.jsonl") });
      }
      const s = await server(t, { backend: "many-names-backend.mjs", env });
      const denied = await s.tool("consent", { action: "deny", app: title });
      assert.ok(denied.keys?.includes("name:notes"), JSON.stringify(denied));
      assert.match(denied.note, /window title of Notes/);
      for (const now of [title, "Something else"]) {
        fs.writeFileSync(titles, JSON.stringify([now]));
        for (const [tool, args] of [["get_app_state", { app_ref: { pid: 5151 } }], ["get_app_state", { app_ref: { name: "Notes" } }], ["get_app_state", { window_id: 888888 }], ["screenshot", { window_id: 888888 }], ["open_application", { pid: 5151 }]]) {
          assert.equal((await s.tool(tool, args)).error?.code, "app_denied", `${now}: ${tool} ${JSON.stringify(args)}`);
        }
      }
      const other = await s.tool("get_app_state", { app_ref: { pid: 4242 } });
      assert.equal(other.ok, true, JSON.stringify(other));
      const handled = fs.existsSync(path.join(dir, "helper.jsonl")) ? fs.readFileSync(path.join(dir, "helper.jsonl"), "utf8") : "";
      assert.equal(/"get_app_state"/.test(handled), route === "helper");
      assert.equal(s.sent("get_app_state").length, route === "helper" ? 0 : 1);
      const guess = await s.tool("get_app_state", { app_ref: { pid: 4242 }, window_id: 3 });
      assert.equal(guess.error?.code, "window_not_found", JSON.stringify(guess));
    });
  }
}

test("a title whose program cannot be checked is still blocked, and says that only the name is", { timeout: 30_000 }, async (t) => {
  const s = await server(t, { backend: "many-names-backend.mjs", env: { FAKE_TITLE_UNREADABLE: "1" } });
  const denied = await s.tool("consent", { action: "deny", app: "Quarterly plan" });
  assert.deepEqual(denied.keys, ["name:quarterly plan"]);
  assert.match(denied.note, /could not be checked/);
  assert.equal((await s.tool("get_app_state", { app_ref: { pid: 5151 } })).error?.code, "app_denied");
});

test("a control in an app that cannot answer says why, instead of that the control is out of date", { timeout: 30_000 }, async (t) => {
  const elements = [
    { index: 0, path: [0], windowIndex: 0, role: "Window", label: "Plain", ...box(0, 0, 800, 600) },
    { index: 1, path: [0, 0], windowIndex: 0, role: "Button", label: "Next", ...box(20, 20) },
  ];
  for (const reason of ["app_not_responding", "elevated_window"]) {
    const s = await server(t, { backend: "refusing-backend.mjs", elements, env: { FAKE_RESOLVE_REASON: reason } });
    const seen = await s.tool("get_app_state", { app_ref: { name: "Plain" } });
    const refused = await s.tool("left_click", { target: { type: "element", index: 1, state_id: seen.state_id } });
    assert.equal(refused.error?.code, reason, JSON.stringify(refused));
    assert.equal(s.sent("left_click").length, 0);
  }
});

test("looking into one part of an app names the window that holds it", { timeout: 30_000 }, async (t) => {
  const elements = [
    { index: 0, path: [0], windowIndex: 0, role: "Window", label: "Plain", window_runtime_id: [42, 100], ...box(0, 0, 800, 600) },
    { index: 1, path: [0, 0], windowIndex: 0, role: "Menu", label: "Popup", window_runtime_id: [42, 200], ...box(20, 20) },
  ];
  const s = await server(t, { elements });
  const seen = await s.tool("get_app_state", { app_ref: { name: "Plain" } });
  const part = await s.tool("get_app_state", { root_ref: seen.elements.find((e) => e.label === "Popup")?.ref ?? `${seen.state_id}:1` });
  assert.equal(part.ok, true, JSON.stringify(part));
  assert.deepEqual(s.sent("get_app_state").at(-1).args.root_window_runtime_id, [42, 200], JSON.stringify(s.sent("get_app_state").at(-1)));
});

test("a control that only moved out of view counts as changed", () => {
  const row = { index: 0, path: [0], windowIndex: 0, role: "Button", label: "Next", actions: ["Invoke"], ...box(20, 20) };
  assert.match(JSON.stringify(formatMarkdownDiff([row], [{ ...row, offscreen: true }], { stateId: "s-2" })), /out of view/);
  assert.doesNotMatch(JSON.stringify(formatMarkdownDiff([row], [row], { stateId: "s-2" })), /Next/);
});

test("with an app blocked, a window whose owner cannot be told is refused, not read", { timeout: 30_000, skip: process.platform === "darwin" }, async (t) => {
  for (const [options, code] of [
    [{ backend: "many-names-backend.mjs", env: { FAKE_NOTHING_IN_FRONT: "1" } }, "app_not_identified"],
    [{}, "consent_identity_ambiguous"],
  ]) {
    const s = await server(t, options);
    assert.equal((await s.tool("consent", { action: "deny", app: "Calculator" })).ok, true);
    for (const args of [{}, { window_id: 3 }]) assert.equal((await s.tool("get_app_state", args)).error?.code, code, JSON.stringify(args));
    assert.equal(s.sent("get_app_state").length, 0);
  }
});

test("with window capture off, the whole screen is not captured while a blocked app is in front", { timeout: 30_000 }, async (t) => {
  const s = await server(t, { backend: "many-names-backend.mjs", env: { CODEWHALE_CU_CONTAINER: "off" } });
  assert.equal((await s.tool("open_application", { name: "Notes", pid: 5151 })).ok, true);
  assert.equal((await s.tool("consent", { action: "deny", app: "Calculator" })).ok, true);
  assert.equal((await s.tool("screenshot", {})).error?.code, "app_denied");
  assert.equal((await s.tool("get_app_state", { include_screenshot: true })).error?.code, "app_denied");
  assert.equal(s.sent("screenshot").length, 0);
});

test("a file another program is using is tried again on Windows, for a limited time, and other errors are not", () => {
  const failing = (code, times) => { let calls = 0; return { calls: () => calls, work: () => { calls += 1; if (calls <= times) throw Object.assign(new Error(code), { code }); return "done"; } }; };
  const busy = failing("EPERM", 3);
  assert.equal(whileBusy(busy.work, { platform: "win32", pauseMs: 1 }), "done");
  assert.equal(busy.calls(), 4);
  const stuck = failing("EBUSY", 100);
  assert.throws(() => whileBusy(stuck.work, { platform: "win32", tries: 5, pauseMs: 1 }), { code: "EBUSY" });
  assert.equal(stuck.calls(), 5);
  for (const [code, platform] of [["ENOENT", "win32"], ["EPERM", "linux"], ["EPERM", "darwin"]]) {
    const once = failing(code, 1);
    assert.throws(() => whileBusy(once.work, { platform }), { code });
    assert.equal(once.calls(), 1);
  }
});

test("a list of blocked apps that cannot be opened refuses instead of counting as empty", { timeout: 60_000, skip: process.platform !== "win32" }, async (t) => {
  const s = await server(t, { backend: "many-names-backend.mjs" });
  assert.equal((await s.tool("consent", { action: "deny", app: "Calculator", remember: true })).ok, true);
  const file = path.join(s.dir, "state", "consent.json");
  assert.ok(fs.existsSync(file));
  const lock = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$f=[IO.File]::Open($env:CU_LOCK,'Open','Read','None'); [Console]::Out.WriteLine('locked'); Start-Sleep 60"], { stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, CU_LOCK: file } });
  const unlocked = new Promise((resolve) => lock.once("exit", resolve));
  t.after(() => lock.kill());
  await new Promise((resolve) => lock.stdout.once("data", resolve));
  const refused = await s.tool("get_app_state", { app_ref: { name: "Notes" } });
  assert.equal(refused.ok, false, JSON.stringify(refused));
  assert.equal(s.sent("get_app_state").length, 0);
  assert.equal((await s.tool("consent", { action: "deny", app: "Paint", remember: true })).error?.code, "consent_unreadable");
  lock.kill();
  await unlocked;
  assert.equal((await s.tool("open_application", { name: "Paint" })).error?.code, "app_denied", "a block that could not be saved still holds for this session");
  assert.equal((await s.tool("get_app_state", { app_ref: { name: "Notes" } })).ok, true);
  assert.equal((await s.tool("get_app_state", { app_ref: { name: "Calculator" } })).error?.code, "app_denied");
});

test("a purchase control is not pressed as a menu's first level or by typing a space at it", { timeout: 30_000, skip: process.platform !== "win32" }, async (t) => {
  const elements = [
    { index: 0, path: [0], windowIndex: 0, role: "Window", label: "Shop", ...box(0, 0, 800, 600) },
    { index: 1, path: [0, 0], windowIndex: 0, role: "Button", label: "Buy now", ...box(20, 20) },
  ];
  const s = await server(t, { elements });
  await s.tool("open_application", { name: "Shop" });
  const seen = await s.tool("get_app_state", { app_ref: { name: "Shop" } });
  assert.equal((await s.tool("invoke_menu", { path: ["Buy now", "anything"] })).error?.code, "confirmation_required");
  assert.equal((await s.tool("type", { text: " ", target: { type: "element", index: 1, state_id: seen.state_id } })).error?.code, "confirmation_required");
  assert.equal(s.sent("invoke_menu").length + s.sent("type").length, 0);
});

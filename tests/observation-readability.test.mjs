import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatElementLine, formatMarkdownDiff, formatMarkdownTree, innerText, plainAction, readingOrder } from "../src/observation-format.mjs";

const W = { windowIndex: 0 };
const settings = [
  { index: 0, role: "AXWindow", label: "Settings", path: [], ...W },
  { index: 1, role: "AXOutline", label: "Sidebar", path: [0], ...W },
  { index: 2, role: "AXStaticText", value: "Footer", path: [1], ...W },
  { index: 3, role: "AXRow", path: [0, 0], ...W },
  { index: 4, role: "AXRow", path: [0, 1], ...W },
  { index: 5, role: "AXCell", path: [0, 0, 0], ...W },
  { index: 6, role: "AXCell", path: [0, 1, 0], ...W },
  { index: 7, role: "AXStaticText", value: "Wi-Fi", path: [0, 0, 0, 0], ...W },
  { index: 8, role: "AXStaticText", value: "Bluetooth", path: [0, 1, 0, 0], ...W },
];

test("rows and cells take their name from the text inside them", () => {
  assert.deepEqual([...innerText(settings)], [[3, "Wi-Fi"], [4, "Bluetooth"], [5, "Wi-Fi"], [6, "Bluetooth"]]);
  assert.deepEqual([...innerText([{ index: 0, role: "AXRow", label: "Named", path: [0], ...W }, { index: 1, role: "AXStaticText", value: "Inside", path: [0, 0], ...W }])], []);
});

test("a tree shows a row's text once, and a cell keeps it when its row is not listed", () => {
  const text = innerText(settings);
  const named = settings.map((el, i) => ({ ...el, ...(text.has(i) ? { text: text.get(i) } : {}) }));
  const lines = (list) => formatMarkdownTree(list, { rawElements: settings }).markdown.split("\n").filter((line) => /text="Wi-Fi"/.test(line));
  assert.equal(lines(named).length, 1);
  assert.match(lines(named)[0], /Row/);
  assert.match(lines(named.filter((el) => el.role !== "AXRow"))[0], /Cell/);
});

test("a tree lists children under their parents and the menu bar last", () => {
  const list = [{ index: 9, role: "AXMenuBar", path: [], windowIndex: -1 }, ...settings];
  const order = formatMarkdownTree(list, { rawElements: list }).markdown.split("\n").map((line) => Number(/\[(\d+)\]/.exec(line)[1]));
  assert.deepEqual(order, [0, 1, 3, 5, 7, 4, 6, 8, 2, 9]);
});

test("a sheet and its controls fit on page one without changing refs or crossing windows", () => {
  const list = [
    { index: 0, role: "AXWindow", windowIndex: 1, path: [] },
    { index: 1, role: "AXWindow", path: [], ...W },
    { index: 2, role: "AXButton", label: "Behind", path: [0], ...W },
    { index: 3, role: "AXSheet", path: [9], ...W },
    { index: 4, role: "AXButton", label: "OK", path: [9, 1], ...W },
    { index: 5, role: "AXTextField", focused: true, path: [9, 0], ...W },
    { index: 6, role: "AXMenuBar", windowIndex: -1, path: [] },
  ];
  const sorted = readingOrder(list);
  assert.deepEqual(sorted.map(el => el.index), [0, 1, 3, 5, 4, 2, 6]);
  assert.equal(sorted[4], list[4]);
  const compact = [2, 4, 5].map(index => ({ index }));
  assert.deepEqual(readingOrder(compact, list).map(el => el.index), [5, 4, 2]);
  const md = formatMarkdownTree(sorted.slice(0, 5), { rawElements: list, presorted: true }).markdown;
  assert.match(md, /\[4\] Button "OK"/);
  assert.doesNotMatch(md, /Behind/);
});

test("positional lookups and offscreen sheets keep the native order", () => {
  const list = [
    { index: 0, role: "AXButton", label: "First", path: [0], ...W },
    { index: 1, role: "AXSheet", path: [1], ...W },
    { index: 2, role: "AXButton", label: "Second", path: [1, 0], ...W },
  ];
  const matches = readingOrder([list[2], list[0]], list, { sheetsFirst: false });
  const md = formatMarkdownTree(matches, { rawElements: list, presorted: true }).markdown;
  assert.match(md, /First.*\n.*Second/);
  const hidden = list.map(el => el.role === "AXSheet" ? { ...el, offscreen: true } : el);
  assert.deepEqual(readingOrder(hidden), hidden);
});

test("a row's text leaves out numeric state and protected fields, and an unnamed checkbox takes its label", () => {
  const list = [
    { index: 0, role: "AXRow", path: [0], ...W },
    { index: 1, role: "AXDisclosureTriangle", value: 0, path: [0, 0], ...W },
    { index: 2, role: "AXStaticText", value: "Documents", path: [0, 1], ...W },
    { index: 3, role: "AXSecureTextField", value: "hunter2", path: [0, 2], ...W },
    { index: 4, role: "AXTextField", subrole: "AXSecureTextField", value: "hunter3", path: [0, 3], ...W },
    { index: 5, role: "AXCheckBox", value: 0, path: [1], ...W },
    { index: 6, role: "AXStaticText", value: "Remember me", path: [1, 0], ...W },
  ];
  assert.deepEqual([...innerText(list)], [[0, "Documents"], [5, "Remember me"]]);
});

test("a diff reports a control whose inner text changed", () => {
  const button = (text) => [{ index: 0, role: "AXButton", text, path: [0], ...W }];
  const diff = formatMarkdownDiff(button("3 items"), button("4 items"));
  assert.equal(diff.changed, 1);
  assert.match(diff.diff, /4 items/);
});

test("only a cell's repeated text is hidden, never a button's", () => {
  const list = [
    { index: 0, role: "AXRow", text: "Delete", path: [0], ...W },
    { index: 1, role: "AXCell", text: "Delete", path: [0, 0], ...W },
    { index: 2, role: "AXButton", text: "Delete", path: [0, 0, 0], ...W },
  ];
  assert.match(formatMarkdownTree(list).markdown, /^- \[2\] Button text="Delete"/, "a row that only repeats its button is left out");
  const plain = [...list.slice(0, 2), { index: 2, role: "AXStaticText", value: "Delete", path: [0, 0, 0], ...W }];
  const lines = formatMarkdownTree(plain).markdown.split("\n");
  assert.match(lines[0], /Row text="Delete"/);
  assert.doesNotMatch(lines[1], /text=/);
  assert.equal(lines.length, 2, "text the row already shows is not listed again");
  const more = [{ ...list[0], text: "Delete 3 items" }, ...list.slice(1)];
  assert.match(formatMarkdownTree(more).markdown.split("\n")[0], /Row text="Delete 3 items"/, "a row that says more than its button stays");
});

test("the app's main window stays first even when a larger window has a lower number", () => {
  const list = [
    { index: 0, role: "AXWindow", windowIndex: 1, path: [] },
    { index: 1, role: "AXWindow", windowIndex: 0, path: [] },
    { index: 2, role: "AXMenuBar", windowIndex: -1, path: [] },
    { index: 3, role: "AXButton", windowIndex: 1, path: [0] },
  ];
  assert.deepEqual(readingOrder(list).map((el) => el.index), [0, 3, 1, 2]);
});

test("reading order is left alone when the platform gives no paths", () => {
  const list = [{ index: 1, role: "Button" }, { index: 0, role: "Button" }];
  assert.deepEqual(readingOrder(list, list), list);
});

test("custom action names are shown without their internal fields", () => {
  assert.equal(plainAction("Name:Move previous\nTarget:0x0\nSelector:(null)"), "Move previous");
  assert.equal(plainAction("AXPress"), "AXPress");
});

function fakeLink(onExecute) {
  return {
    alive: true, nativeRpc: true,
    close() { this.alive = false; },
    async request(method, payload) {
      if (method === "hello") return { ok: true, agent: 1, native_rpc: 1 };
      if (method !== "execute") return { ok: true };
      if (payload.tool === "input_capabilities") return { ok: true, data: { pid_input: 1 } };
      return onExecute(this, payload);
    },
  };
}

test("a read is repeated once after the helper stops, and input is never repeated", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-restart-"));
  const helper = path.join(dir, "helper");
  fs.writeFileSync(helper, "", { mode: 0o755 });
  const saved = { ...process.env };
  Object.assign(process.env, { CODEWHALE_CU_STATE_DIR: dir, CODEWHALE_CU_HELPER_BIN: helper, CODEWHALE_CU_APPROVAL: "standard" });
  t.after(() => { process.env = saved; fs.rmSync(dir, { recursive: true, force: true }); });
  const { create } = await import("../src/backends/darwin.mjs");
  const calls = [];
  let started = 0;
  const crash = (link, payload) => { calls.push(payload.tool); link.alive = false; return null; };
  const answer = (link, payload) => { calls.push(payload.tool); return { ok: true, data: payload.tool === "list_apps" ? { apps: [{ name: "Notes", pid: 5, activation_policy: "regular" }] } : { ok: true } }; };
  const links = [fakeLink(crash), fakeLink(answer), fakeLink(crash), fakeLink(crash)];
  const backend = await create({ exec: { startAgent: () => links[started++], run: async () => ({ code: 1, stdout: "", stderr: "unused" }), has: async () => true } });
  const apps = await backend.list_apps();
  assert.match(JSON.stringify(apps), /Notes/);
  assert.deepEqual(calls, ["list_apps", "list_apps"]);
  links[1].alive = false;
  await assert.rejects(backend.list_apps(), (error) => /stopped unexpectedly/.test(error.message) && !/timed out/.test(error.message));
  assert.equal(started, 4);
  links.push(fakeLink(crash), fakeLink(answer));
  calls.length = 0;
  await assert.rejects(backend.perform_action({ target: { type: "element", app_ref: { pid: 5 }, windowIndex: 0, path: [0], role: "AXButton" }, action: "AXPress" }), /input may already have been sent/);
  assert.deepEqual(calls, ["perform_action"]);
});

test("a run of rows with no name takes one line, and short runs and named rows keep theirs", () => {
  const row = (index, extra = {}) => ({ index, role: "AXRow", path: [index], ...W, ...extra });
  const markdown = formatMarkdownTree([row(1), row(2), row(3), row(4, { text: "Sound" }), row(5), row(6)]).markdown.split("\n");
  assert.equal(markdown.length, 4);
  assert.match(markdown[0], /^- \[1\]…\[3\] 3 rows with no name yet; scroll/);
  assert.match(markdown[1], /\[4\] Row text="Sound"/);
  assert.match(markdown[3], /\[6\] Row/);
});

test("a cut-off identifier is left out beside a name, and scrollbar parts are not listed", () => {
  const long = "com.example.settings.a-very-long-identifier-that-is-cut-off";
  const { markdown } = formatMarkdownTree([
    { index: 0, role: "AXButton", label: "About", identifier: long, path: [0], ...W },
    { index: 1, role: "AXButton", identifier: long, path: [1], ...W },
    { index: 2, role: "AXButton", subrole: "AXIncrementPage", path: [2], ...W },
  ]);
  const lines = markdown.split("\n");
  assert.equal(lines.length, 2);
  assert.doesNotMatch(lines[0], / id=/);
  assert.match(lines[1], / id=com\.example/);
});

test("folding keeps anything the other line does not say", () => {
  const tree = (...list) => formatMarkdownTree(list).markdown;
  const row = (extra = {}) => ({ index: 0, role: "AXRow", text: "Good", path: [0], ...W, ...extra });
  const said = (extra) => ({ index: 1, role: "AXStaticText", value: "Good", path: [0, 0], ...W, ...extra });
  assert.equal(tree(row(), said()).split("\n").length, 1);
  assert.match(tree(row(), said({ label: "Battery status" })), /StaticText "Battery status" val="Good"/);
  assert.match(tree(row(), said({ help: "Last checked today" })), /help="Last checked today"/);
  const button = { index: 1, role: "AXButton", label: "Good", path: [0, 0], ...W };
  assert.equal(tree(row(), button).split("\n").length, 1);
  for (const extra of [{ identifier: "row-1" }, { help: "Opens it" }, { enabled: false }]) assert.match(tree(row(extra), button), /\[0\] Row/);
  assert.match(tree(row(), { ...button, role: "AXCheckBox" }), /\[0\] Row/, "a row with a checkbox can still be selected");
});

test("rows whose contents are merely not listed are not called unnamed, and runs stop at each table", () => {
  const row = (index, path) => ({ index, role: "AXRow", path, ...W });
  const rows = [row(1, [0, 0]), row(2, [0, 1]), row(3, [1, 0]), row(4, [1, 1])];
  assert.doesNotMatch(formatMarkdownTree(rows).markdown, /no name yet/);
  const three = [row(1, [0]), row(2, [1]), row(3, [2])];
  const rawElements = [...three, ...three.map((r, i) => ({ index: 10 + i, role: "AXTextField", path: [i, 0], ...W }))];
  assert.doesNotMatch(formatMarkdownTree(three, { rawElements }).markdown, /no name yet/);
  assert.match(formatMarkdownTree(three).markdown, /3 rows with no name yet/);
});

test("rows out of view are listed by name on one line", () => {
  const row = (index, hidden_text) => ({ index, role: "AXRow", path: [index], ...W, ...(hidden_text ? { hidden_text } : {}) });
  assert.equal(formatMarkdownTree([row(1, "Displays"), row(2), row(3, "Sound")]).markdown, "- [1]…[3] 3 rows out of view, find them by name: Displays, Sound");
});

test("hidden row names survive in short runs and diffs, and long lists of them are cut", () => {
  const row = (index, hidden_text) => ({ index, role: "AXRow", path: [index], ...W, hidden_text });
  assert.match(formatMarkdownTree([row(1, "Displays")]).markdown, /Row out of view: "Displays"/);
  assert.match(JSON.stringify(formatMarkdownDiff([row(1, "Displays")], [row(1, "Sound")])), /~[^+]*Sound/);
  const many = formatMarkdownTree(Array.from({ length: 300 }, (_, i) => row(i, `Item ${i}`))).markdown;
  assert.match(many, /Item 39 and 260 more$/);
});

test("a description that adds something is shown, and a repeated one is not", () => {
  const el = { index: 4, role: "AXButton", label: "Send", path: [4], ...W };
  assert.match(formatElementLine({ ...el, description: "Sends to 3 people" }), /"Send" desc="Sends to 3 people"/);
  assert.doesNotMatch(formatElementLine({ ...el, description: "Send" }), /desc=/);
});

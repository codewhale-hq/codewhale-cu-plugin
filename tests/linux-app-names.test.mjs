import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { create } from "../src/backends/linux.mjs";
import { readingOrder } from "../src/observation-format.mjs";
import { inputReceipt } from "../src/exec.mjs";
import * as consent from "../src/consent.mjs";

const BACKENDS = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "src", "backends");
const skip = spawnSync("python3", ["--version"]).status !== 0;

const FIXTURE = `
import json, os
DESKTOP_COORDS = 0
WINDOW_COORDS = 1
STATE_FOCUSED, STATE_ENABLED, STATE_SENSITIVE, STATE_SHOWING, STATE_EDITABLE, STATE_FOCUSABLE = 1, 2, 3, 4, 5, 6
RELATION_LABELLED_BY = 7
STATE_ACTIVE, STATE_MODAL = 8, 9

class Ext:
    def __init__(self, rect):
        self.x, self.y, self.width, self.height = rect

class Node:
    def __init__(self, spec):
        self.spec = spec
        self.description = ""
        self.children = [Node(c) if c else None for c in spec.get("children", [])]
        if "repeat" in spec: self.children *= spec["repeat"]
        self.childCount = len(self.children)
        self.nActions = 1
    @property
    def name(self):
        if self.spec.get("hung"): raise RuntimeError("timeout")
        return self.spec.get("name", "")
    def getRoleName(self): return self.spec.get("role", "panel")
    def getChildAtIndex(self, i): return self.children[i]
    def getState(self): return self
    def contains(self, state):
        if state == STATE_FOCUSED: return self.spec.get("focused", False)
        if state == STATE_SHOWING: return not self.spec.get("hidden", False)
        return state in (STATE_ENABLED, STATE_SENSITIVE)
    def queryComponent(self): return self
    def getLayer(self):
        if self.spec.get("unreadable"): raise RuntimeError("timeout")
        return 5 if self.spec.get("popup") else 3
    def getExtents(self, coords): return Ext(self.spec["window" if coords == WINDOW_COORDS else "screen"])
    def queryAction(self): return self
    def getName(self, i): return "click"
    def doAction(self, i):
        with open(os.environ["CU_FIXTURE_ACTIONS"], "a") as out:
            out.write(self.name + "\\n")
        return True
    def getRelationSet(self): return []
    def get_process_id(self): return self.spec["pid"]
    def get_toolkit_name(self): return self.spec.get("toolkit", ["GTK", "3.24"])[0]
    def get_toolkit_version(self): return self.spec.get("toolkit", ["GTK", "3.24"])[1]

class Registry:
    @staticmethod
    def getDesktop(_):
        return Node({"name": "desktop", "children": json.loads(os.environ["CU_FIXTURE_APPS"])})
`;

function desktop(t, engine, { apps, windows }) {
  const names = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "CODEWHALE_CU_AGENT"];
  const saved = names.map((name) => [name, process.env[name]]);
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.CODEWHALE_CU_AGENT;
  Object.assign(process.env, { DISPLAY: ":99", XDG_SESSION_TYPE: "x11" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-linux-names-"));
  fs.writeFileSync(path.join(dir, "pyatspi.py"), FIXTURE);
  const actions = path.join(dir, "actions");
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [name, value] of saved) value === undefined ? delete process.env[name] : process.env[name] = value;
  });
  const python = (args, input = "") => {
    const res = spawnSync("python3", ["-B", ...args], { input, encoding: "utf8", env: { ...process.env, PYTHONPATH: dir, CU_FIXTURE_APPS: JSON.stringify(apps), CU_FIXTURE_ACTIONS: actions } });
    assert.equal(res.status, 0, res.stderr);
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  };
  const input = [];
  const link = {
    alive: true,
    async request(cmd, body = {}) {
      if (!/^(ping|x11_snapshot|atspi_)/.test(cmd)) input.push(cmd);
      if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: engine === "agent", atspi_ready: engine === "agent" };
      if (cmd === "x11_key") return { ok: true };
      if (cmd === "x11_snapshot") return { ok: true, has_ewmh: true, active: windows.at(-1)?.id ?? null, cursor: { x: 0, y: 0 }, display_size: { w: 1600, h: 1200 }, windows };
      if (engine === "agent" && cmd.startsWith("atspi_")) return JSON.parse(python([path.join(BACKENDS, "linux-agent.py")], JSON.stringify({ id: 1, cmd, ...body }) + "\n").stdout);
      return { ok: false, code: "unexpected" };
    },
    close() {},
  };
  const backend = create({ exec: {
    have: async (tool) => tool === "python3" || tool === "xdotool",
    run: async (cmd, args) => cmd === "python3" && args[0] === "-c" ? python(args) : (input.push(cmd), { code: 1, stdout: "", stderr: "" }),
    startAgent: () => link,
  } });
  return { backend, input, sent: () => fs.existsSync(actions) ? fs.readFileSync(actions, "utf8").trim().split(/\r?\n/) : [] };
}

function win({ id, pid, name, comm = name, title = name, client, shadow = null, viewable = true }) {
  return { id, pid, wm_class: `${name}.${name}`, name, comm, title, viewable, client, extents: { left: 0, right: 0, top: 0, bottom: 0 }, shadow, frame: { ...client }, transient_for: null, is_dialog: false };
}

const gtk4 = (frame, children, extra = {}) => ({ name: "org.example.Calc", pid: 57, toolkit: ["GTK", "4.18.6"], children: [{ role: "frame", name: "Calculator", screen: frame, window: frame, children }], ...extra });
const button = (name, x, y, screen = [0, 0, 40, 20]) => ({ role: "push button", name, screen, window: [x, y, 40, 20] });
const calcWindow = (extra = {}) => win({ id: "0x1", pid: 57, name: "gnome-calculator", title: "Calculator", client: { x: 300, y: 200, w: 360, h: 490 }, ...extra });

const browser = { name: "Chromium", pid: 58, toolkit: ["Chromium", "1.0"], children: [{ role: "frame", name: "Page", screen: [10, 10, 800, 600], window: [0, 0, 800, 600], children: [button("World", 50, 60, [60, 70, 40, 20])] }] };
const browserWindow = (extra = {}) => win({ id: "0x2", pid: 58, name: "chromium-browser (/home/me/profile)", comm: "chrome", client: { x: 10, y: 10, w: 800, h: 600 }, ...extra });

for (const engine of ["agent", "script"]) {
  test(`${engine}: a short read surfaces the same-app dialog, preserving document paths and keyboard pin`, { skip }, async t => {
    const app_ref = { name: "editor" };
    const parent = calcWindow({ id: "0x2a", name: "editor", title: "Notes" });
    const windows = [parent];
    const document = { role: "frame", name: parent.title, children: [button("Text", 0, 0)], repeat: 700 };
    const app = { ...app_ref, pid: parent.pid, children: [document] };
    const { backend, input } = desktop(t, engine, { apps: [app], windows });
    const read = { app_ref, interactive: true, max_elements: 12 };
    const initial = await backend.get_app_state(read);
    assert.equal(initial.window_id, 42);
    const expected = initial.auto_bound;
    for (const [title, action, first] of [["Save a copy", "Keep", false], ["Browse folders", "Choose", true]]) {
      const modal = { name: title, role: first ? "file chooser" : "dialog",
        children: [{ role: "panel", children: [{ ...button(action, 20, 30), focused: true }] }] };
      app.children = first ? [modal, document] : [document, modal];
      windows.push({ ...parent, title, id: "0x2", transient_for: parent.id, is_dialog: true });
      const state = await backend.get_app_state(read);
      assert.deepEqual(state.active_modal, { title, window_id: 2 });
      assert.equal(state.window_id, undefined);
      assert.equal(state.auto_bound, undefined);
      const buttons = readingOrder(state.elements).filter(el => el.role === "push button");
      assert.equal(buttons[0].label, action);
      assert.deepEqual(buttons[0].path, [first ? 0 : 1, 0, 0]);
      assert.equal((await backend.focused_control()).label, action);
      const search = await backend.get_app_state({ ...read, query: "Text" });
      assert.deepEqual(search.active_modal, state.active_modal);
      assert.ok(search.elements.some(el => el.label === "Text"));
      await assert.rejects(backend.key({ text: "x", expected }), { code: "window_not_active", message: /dialog.*get_app_state/ });
      assert.deepEqual(input, []);
      windows.pop();
    }
    app.children = [document];
    windows.push({ ...parent, name: "other", title: "Private", pid: 102, id: "0x8", is_dialog: true });
    const background = await backend.get_app_state(read);
    assert.ok(!JSON.stringify(background).includes("Private"));
    assert.equal(background.active_modal, undefined);
    assert.equal(background.window_id, undefined);
    windows.pop();
    assert.deepEqual((await backend.get_app_state(read)).auto_bound, expected);
  });

  test(`${engine}: only proven inactive documents are skipped and each key checks for newly visible menus`, { skip }, async t => {
    const parent = calcWindow({ name: "editor", title: "Notes" });
    const active = { ...parent, title: "Draft", id: "0x2" };
    const windows = [parent, active];
    const doc = { name: parent.title, role: "frame", repeat: 4100, children: [{ role: "label" }] };
    const menu = { role: "menu item", name: "Delete", hidden: true };
    let branch = menu;
    for (let i = 0; i < 13; i++) branch = { role: "panel", children: [branch] };
    const draft = { name: active.title, role: "frame", children: [branch] };
    const app = { name: "editor", pid: parent.pid, children: [doc, draft] };
    const { backend, input } = desktop(t, engine, { apps: [app], windows });
    const key = (text = "a") => backend.key({ text, expected: { pid: active.pid, x11_window: active.id } });
    await key();
    menu.hidden = false;
    await assert.rejects(key(), { code: "popup_open" });
    await key("Escape");
    menu.hidden = true;
    parent.is_dialog = true;
    await assert.rejects(key(), e => e.code === "popup_unknown" && e.extra.probe_reason === "node_limit" && e.extra.probe_visited === 4096);
    parent.is_dialog = false;
    draft.children = [null];
    for (const probe of [key, () => backend.focused_control()]) {
      await assert.rejects(probe(), e => e.extra.probe_reason === "missing_child" && e.extra.probe_visited === 3 && e.extra.probe_ms >= 0);
    }
    draft.children = [{ name: "Private", role: "menu item", hung: true }];
    await assert.rejects(key(), e => e.extra.probe_reason === "native_error" && !JSON.stringify(e).includes("Private"));
    assert.deepEqual(input, ["x11_key", "x11_key"]);
  });

  test(`${engine}: unavailable geometry is never translated but semantic actions remain available`, { skip }, async t => {
    const app_ref = { name: "org.example.Calc" };
    const child = button("Choose", -2147483648, 30);
    const app = gtk4([0, 0, 350, 480], [child]);
    const { backend, sent } = desktop(t, engine, { apps: [app], windows: [calcWindow()] });
    const target = { app_ref, path: [0, 0] };
    const position = async expected => {
      assert.deepEqual((await backend.get_app_state({ app_ref })).elements.at(-1).position, expected);
      assert.deepEqual((await backend.resolve_element(target)).element.position, expected);
    };
    await position(null);
    child.window = [-735, 30, 40, 20];
    await position({ x: -430, y: 235 });
    child.screen = [0, 30, 60, 20];
    await position(null);
    child.screen = [0, -2147483648, 40, 20];
    await position(null);
    child.screen = [0, 30, 0, 20];
    await position(null);
    await backend.perform_action({ target, action: "click" });
    assert.deepEqual(sent(), ["Choose"]);
  });

  test(`${engine}: every name list_apps shows reaches the app for reads, clicks and actions`, { skip }, async (t) => {
    const { backend, sent } = desktop(t, engine, { apps: [browser], windows: [browserWindow()] });
    const { apps } = await backend.list_apps();
    assert.equal(apps[0].name, "chromium-browser (/home/me/profile)");
    assert.equal(apps[0].accessibility_name, "Chromium");
    for (const name of ["Chromium", "chromium-browser (/home/me/profile)", "chrome"]) {
      const app_ref = { name };
      const state = await backend.get_app_state({ app_ref });
      const world = state.elements.find((el) => el.label === "World");
      assert.deepEqual(world.position, { x: 60, y: 70 }, name);
      assert.deepEqual((await backend.resolve_element({ app_ref, path: [0, 0] })).element.position, { x: 60, y: 70 }, name);
      await backend.perform_action({ target: { app_ref, path: [0, 0] }, action: "click" });
      assert.equal((await backend.list_windows({ app_ref })).windows.length, 1, name);
    }
    assert.deepEqual(sent(), ["World", "World", "World"]);
    await assert.rejects(backend.get_app_state({ app_ref: { name: "chrom" } }), /names that work now: "Chromium"/);
  });

  test(`${engine}: a window name shared by two processes is refused and nothing is sent`, { skip }, async (t) => {
    const { backend, sent } = desktop(t, engine, {
      apps: [browser, { ...browser, name: "Other", pid: 59 }],
      windows: [browserWindow(), browserWindow({ id: "0x3", pid: 59 })],
    });
    const app_ref = { name: "chrome" };
    await assert.rejects(backend.get_app_state({ app_ref }), /application not found or name is ambiguous/);
    assert.equal((await backend.resolve_element({ app_ref, path: [0, 0] })).found, false);
    await assert.rejects(backend.perform_action({ target: { app_ref, path: [0, 0] }, action: "click" }), /app_not_found/);
    assert.deepEqual(sent(), []);
  });

  test(`${engine}: a block on any name of a process covers its other names`, { skip }, async (t) => {
    const { backend } = desktop(t, engine, { apps: [browser], windows: [browserWindow()] });
    const all = ["Chromium", "chromium-browser (/home/me/profile)", "chrome"];
    for (const [i, blocked] of all.entries()) for (const used of all) {
      const computer = `linux-names-${engine}-${i}`;
      consent.record(computer, consent.appKeys({ name: blocked }), "deny");
      assert.ok(await consent.blockedIdentity(computer, { name: used }, backend), `${blocked} blocks ${used}`);
      assert.equal(await consent.blockedIdentity(computer, { name: "mousepad" }, backend), null);
    }
    assert.ok([...(await backend.input_owner({ kind: "pointer", point: { x: 100, y: 100 } })).aliases].includes("Chromium"));
  });

  for (const [version, screen] of [["reports 0,0 for every control", () => [0, 0, 40, 20]], ["reports window positions as screen positions", (x, y) => [x, y, 40, 20]]]) {
    test(`${engine}: GTK 4 that ${version} gets real screen positions`, { skip }, async (t) => {
      const frame = [0, 0, 350, 480];
      const children = [button("7", 16, 288, screen(16, 288)), button("9", 150, 288, screen(150, 288))];
      const { backend } = desktop(t, engine, { apps: [gtk4(frame, children)], windows: [calcWindow()] });
      const app_ref = { name: "gnome-calculator" };
      const { elements } = await backend.get_app_state({ app_ref });
      assert.deepEqual(elements.filter((el) => el.role === "push button").map((el) => el.position), [{ x: 321, y: 493 }, { x: 455, y: 493 }]);
      assert.ok(elements.every((el) => !Object.hasOwn(el, "window_position")));
      assert.deepEqual((await backend.resolve_element({ app_ref, path: [0, 1] })).element, { role: "push button", label: "9", position: { x: 455, y: 493 }, size: { w: 40, h: 20 } });
    });
  }

  test(`${engine}: GTK 4 shadow margins from the window are used when they fit`, { skip }, async (t) => {
    const { backend } = desktop(t, engine, {
      apps: [gtk4([0, 0, 300, 440], [button("7", 16, 288)])],
      windows: [calcWindow({ shadow: { left: 25, right: 35, top: 20, bottom: 30 } })],
    });
    const { elements } = await backend.get_app_state({ app_ref: { name: "gnome-calculator" } });
    assert.deepEqual(elements.at(-1).position, { x: 341, y: 508 });
  });

  test(`${engine}: a GTK 4 control whose place is unknown has no position`, { skip }, async (t) => {
    const app_ref = { name: "org.example.Calc" };
    const seven = [button("7", 16, 288)];
    const frame = [0, 0, 350, 480];
    const popup = { role: "menu", name: "Menu", popup: true, screen: [0, 0, 200, 300], window: [200, 6, 200, 300], children: [button("About", 240, 360)] };
    const scenes = {
      "inside a popup": { apps: [gtk4([0, 0, 350, 480], [popup])], windows: [calcWindow()], path: [0, 0, 0] },
      "window size does not fit": { apps: [gtk4([0, 0, 250, 480], [button("7", 16, 288)])], windows: [calcWindow()], path: [0, 0] },
      "two windows fit": { apps: [gtk4([0, 0, 350, 480], [button("7", 16, 288)])], windows: [calcWindow(), calcWindow({ id: "0x4" })], path: [0, 0] },
      "its window is minimized behind a twin": { apps: [gtk4(frame, seven)], windows: [calcWindow({ viewable: false }), calcWindow({ id: "0x4", title: "Other", client: { x: 900, y: 100, w: 360, h: 490 } })], path: [0, 0] },
      "only another window of the app is open": { apps: [gtk4(frame, seven)], windows: [calcWindow({ title: "Other" })], path: [0, 0] },
      "popup state cannot be read": { apps: [gtk4(frame, [{ ...seven[0], unreadable: true }])], windows: [calcWindow()], path: [0, 0] },
      "no window": { apps: [gtk4([0, 0, 350, 480], [button("7", 16, 288)])], windows: [], path: [0, 0] },
    };
    for (const [label, { path: at, ...scene }] of Object.entries(scenes)) {
      const { backend } = desktop(t, engine, scene);
      const { elements } = await backend.get_app_state({ app_ref });
      assert.equal(elements.at(-1).position, null, label);
      assert.equal((await backend.resolve_element({ app_ref, path: at })).element.position, null, label);
      if (at.length === 3) {
        const sub = await backend.get_app_state({ app_ref, root_path: [0, 0] });
        assert.equal(sub.elements.at(-1).position, null, "inside a popup read on its own");
      }
    }
  });

  test(`${engine}: GTK 4 positions are never taken as reported, also when they are not 0,0`, { skip }, async (t) => {
    const { backend } = desktop(t, engine, { apps: [gtk4([12, 12, 350, 480], [button("7", 16, 288, [28, 300, 40, 20])])], windows: [calcWindow()] });
    assert.deepEqual((await backend.get_app_state({ app_ref: { name: "gnome-calculator" } })).elements.at(-1).position, { x: 321, y: 493 });
  });

  test(`${engine}: two GTK 4 windows of one app each keep their own place`, { skip }, async (t) => {
    const app = gtk4([0, 0, 350, 480], [button("7", 16, 288)]);
    app.children.push({ ...app.children[0], name: "Other" });
    const { backend } = desktop(t, engine, { apps: [app], windows: [calcWindow(), calcWindow({ id: "0x4", title: "Other", client: { x: 900, y: 100, w: 360, h: 490 } })] });
    const { elements } = await backend.get_app_state({ app_ref: { name: "gnome-calculator" } });
    assert.deepEqual(elements.filter((el) => el.label === "7").map((el) => el.position), [{ x: 321, y: 493 }, { x: 921, y: 393 }]);
  });

  test(`${engine}: an app that does not answer with its name is not passed as unblocked`, { skip }, async (t) => {
    const { backend } = desktop(t, engine, { apps: [{ ...browser, hung: true }], windows: [browserWindow()] });
    await assert.rejects(backend.identify_app({ name: "chrome" }), (err) => err.code === "consent_identity_ambiguous");
    await assert.rejects(backend.identify_app({ name: "Chromium" }), (err) => err.code === "consent_identity_ambiguous");
    assert.equal((await backend.input_owner({ kind: "pointer", point: { x: 100, y: 100 } })).aliases_unreadable, "accessibility");
  });

  test(`${engine}: a control covered by another app is never clicked through`, { skip }, async (t) => {
    const cover = (extra = {}) => calcWindow({ id: "0x9", pid: 99, name: "xterm", title: "Shell", client: { x: 250, y: 150, w: 600, h: 600 }, ...extra });
    const target = { x: 341, y: 503, strategy: "a11y-center", app_ref: { name: "gnome-calculator" } };
    const point = { x: 341, y: 503 };
    const click = async (windows, at) => {
      const { backend, input } = desktop(t, engine, { apps: [gtk4([0, 0, 350, 480], [button("7", 16, 288)])], windows });
      const outcomes = [];
      for (const act of [() => backend.left_click({ target: at }), () => backend.double_click({ target: at }), () => backend.right_click({ target: at }), () => backend.mouse_move({ target: at }), () => backend.scroll({ target: at }), () => backend.left_click_drag({ from_target: at, to: at })]) {
        input.length = 0;
        const code = await act().then(() => "ok", (err) => err.code);
        outcomes.push({ covered: code === "point_covered", tried: code === "input_owner_required" || input.some((cmd) => cmd !== "xprop") });
      }
      return outcomes;
    };
    for (const outcome of await click([calcWindow(), cover()], target)) assert.deepEqual(outcome, { covered: true, tried: false });
    for (const [windows, at] of [
      [[cover(), calcWindow()], target],
      [[calcWindow(), cover({ viewable: false })], target],
      [[calcWindow(), cover({ client: { x: 900, y: 900, w: 50, h: 50 } })], target],
      [[calcWindow(), calcWindow({ id: "0x5", title: "Dialog" })], target],
      [[calcWindow(), cover()], point],
    ]) for (const outcome of await click(windows, at)) assert.deepEqual(outcome, { covered: false, tried: true });
  });

  test(`${engine}: a GTK 3 window that really is at 0,0 keeps its reported positions`, { skip }, async (t) => {
    const app = { name: "mousepad", pid: 57, children: [{ role: "frame", name: "Doc", screen: [0, 0, 360, 490], window: [0, 0, 360, 490], children: [button("Save", 30, 40, [30, 40, 40, 20])] }] };
    const { backend } = desktop(t, engine, { apps: [app], windows: [calcWindow({ name: "mousepad", client: { x: 0, y: 0, w: 360, h: 490 } })] });
    const { elements } = await backend.get_app_state({ app_ref: { name: "mousepad" } });
    assert.deepEqual(elements.at(-1).position, { x: 30, y: 40 });
    const tiled = desktop(t, engine, { apps: [app], windows: [calcWindow({ name: "mousepad", client: { x: 2, y: 20, w: 356, h: 468 } })] });
    assert.deepEqual((await tiled.backend.get_app_state({ app_ref: { name: "mousepad" } })).elements.at(-1).position, { x: 30, y: 40 });
  });
}

test("probe receipts only forward bounded diagnostics", () => {
  const receipt = { probe_reason: "deadline", probe_visited: 43, probe_ms: 1211 };
  assert.deepEqual(inputReceipt({ ...receipt, label: "Private" }), receipt);
  assert.deepEqual(inputReceipt({ ...receipt, probe_reason: "Private" }), {});
  assert.deepEqual(inputReceipt({ ...receipt, probe_visited: 4100, probe_ms: -1 }), { probe_reason: "deadline" });
});

test("an app id with dots keeps its whole name when the helper is not running", async (t) => {
  desktop(t, "script", { apps: [], windows: [] });
  process.env.CODEWHALE_CU_AGENT = "off";
  const plain = create({ exec: { have: async () => true, run: async (cmd) => ({ code: 0, stderr: "", stdout: cmd === "wmctrl" ? "0x01  0 57 org.gnome.Nautilus.Org.gnome.Nautilus host Files\n0x02  0 58 mousepad.Mousepad host Doc\n" : "" }) } });
  assert.deepEqual((await plain.list_apps()).apps.map((a) => a.name), ["org.gnome.Nautilus", "mousepad"]);
});

// X11 ownership, keyboard layout and AT-SPI checks with no real display or input.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withSignal, inputReceipt } from "../src/exec.mjs";
import { create } from "../src/backends/linux.mjs";

const backends = fileURLToPath(new URL("../src/backends/", import.meta.url));
const python = process.platform !== "win32" && spawnSync("python3", ["--version"]).status === 0;
function runPython(source) {
  const result = spawnSync("python3", ["-B", "-c", source, backends], {
    env: { ...process.env, DISPLAY: "" }, encoding: "utf8", timeout: 5_000,
  });
  assert.equal(result.status, 0, result.stderr);
}

test("control scans find late matches, ignore virtual tables and fail closed on slow or missing children", { skip: !python }, () => {
  runPython(`
from types import SimpleNamespace as NS
import runpy, sys
clock = 0
class Node:
    def __init__(self, role, children=(), showing=True, focused=False):
        self.role = self.name = role
        self.children = children
        self.childCount = len(children)
        self.showing = showing
        self.focused = focused
    def getState(self): return NS(contains=lambda state: self.showing if state == 1 else self.focused)
    def getRoleName(self): return self.role
    def getChildAtIndex(self, i): return self.children[i]
    def get_process_id(self): return 8
desktop = Node("desktop")
sys.modules["pyatspi"] = NS(STATE_SHOWING=1, STATE_FOCUSED=2, Registry=NS(getDesktop=lambda _: desktop))
agent = runpy.run_path(sys.argv[1] + "/linux-agent.py")
popup, focus = agent["atspi_popup"], agent["atspi_focused"]
popup.__globals__["time"] = NS(monotonic=lambda: clock)
def scan(children, probe=popup):
    desktop.children = [Node("application", children)]
    desktop.childCount = 1
    return probe({"pid": 8})
hidden = Node("menu", [Node("menu item")] * 5000, showing=False)
grid = Node("table")
grid.childCount = 1000000000
prefix = [Node("label")] * 1657 + [hidden, grid]
assert scan(prefix)["popup"] is None
assert scan(prefix + [Node("menu item")])["popup"]["role"] == "menu item"
# A hidden panel may have a showing descendant. Only prune closed menu entries.
closed = Node("menu item", showing=False)
closed.getRoleName = lambda: 1 / 0
bar = Node("menu bar", [Node("menu", [closed] * 535)])
assert scan([bar])["popup"] is None
bar.children[0].children[-1] = Node("menu item")
assert scan([Node("panel", [bar], showing=False)])["popup"]["role"] == "menu item"
assert scan([Node("popup menu")] + prefix)["visited"] == 1
assert scan(prefix + [Node("entry", focused=True)], focus)["control"]["role"] == "entry"
for probe in [popup, focus]:
    assert scan([None], probe)["code"] == "probe_incomplete"
    assert scan([Node("label")] * 4100, probe)["code"] == "probe_incomplete"
    wide = Node("panel")
    wide.childCount = 999
    def slow(i):
        global clock
        clock += .003
        return Node("label")
    wide.getChildAtIndex = slow
    clock = 0
    r = scan([wide], probe)
    assert r["code"] == "probe_incomplete" and r["reason"] == "deadline", r
    assert 400 <= r["visited"] <= 402 and 1.2 <= clock < 1.204, (r, clock)
`);
});

test("a pin requires a visible member of the stack and a matching PID or verified XRes fallback", { skip: !python }, () => {
  runPython(`
import runpy, sys
x = object.__new__(runpy.run_path(sys.argv[1] + "/linux-agent.py")["X11Client"])
x.ready = lambda: True
x.root = 1
pin = {"pid": 5, "x11_window": "0x00000010"}
props = {"_NET_ACTIVE_WINDOW": ([16],32), "_NET_CLIENT_LIST_STACKING": ([16,17],32), "_NET_WM_PID": ([5],32)}
x._get_prop = lambda wid, name, *args: props[name]
x._window_geometry = lambda wid: {"w": 42, "h": 20, "viewable": True}
assert x.check_pin(pin)["ok"]
for prop in props:
    original = props[prop]
    props[prop] = ([17],32)
    assert not x.check_pin(pin)["ok"]
    props[prop] = original
props["_NET_WM_PID"] = (None, 0)
assert x.check_pin(pin)["code"] == "need_xres"
pin["xres_verified"] = True
assert x.check_pin(pin)["ok"]
x._window_geometry = lambda wid: None
assert not x.check_pin(pin)["ok"]
`);
});

test("XTest inserts mixed text and restores the spare key on success, owner loss or disconnect", { skip: !python }, () => {
  runPython(`
from types import SimpleNamespace as NS
import runpy, sys, os
send = runpy.run_path(sys.argv[1] + "/x11-unicode.py")["type_unicode"]
class Sym:
    def __call__(self, name): return 0x100221a if name == b"U221A" else 0
def command(args):
    global failed
    assert args[0] == "xmodmap"
    if args[1] == "-pke":
        if mapping[8] and case == "readback" and not failed:
            failed = True
            raise RuntimeError("x11_input_failed")
        return "keycode 8 = " + mapping[8] + chr(10) + "keycode 9 = Escape"
    mapping[8] = args[2].split("=")[1].strip()
def tap(kc, shift):
    assert not shift
    typed.append(mapping[kc] if kc == 8 else chr(kc))
client = NS(xlib=NS(XStringToKeysym=Sym()), _ensure_keymap=lambda: None,
    ascii_key=lambda ch: (ord(ch),False), tap_character=tap,
    check_pin=lambda pin: {"ok": not (case == "owner" and mapping[8])})
send.__globals__.update(command=command, time=NS(sleep=lambda _:None),
    select=NS(POLLHUP=0, POLLERR=0, poll=lambda: NS(register=lambda *_:None, poll=lambda _:case=="disconnect" and mapping[8])),
    fcntl=NS(flock=lambda *_:None, LOCK_EX=1, LOCK_NB=2),
    os=NS(path=os.path,getuid=lambda:10,O_CREAT=1,O_RDWR=2,O_NOFOLLOW=4,open=lambda *_:7,close=lambda _:None,
        fstat=lambda _: NS(st_uid=10,st_mode=0o100600,st_nlink=1)))
for case in ("ok","owner","disconnect","readback"):
    typed, mapping, failed = [], {8:""}, False
    result = send({"text":"A√B", "expected":{"pid":2,"x11_window":"0x11"}}, client)
    assert result["ok"] == (case == "ok"), result
    assert result["action_sent"] and mapping == {8:""}
    assert typed == (["A", "U221A", "B"] if case == "ok" else ["A"]), typed
`);
});

const expected = { pid: 8, x11_window: "0x00000010" };
function fixture(t, overrides = {}, procFs) {
  const previous = { ...process.env };
  Object.assign(process.env, { DISPLAY: ":test", XDG_SESSION_TYPE: "x11", CODEWHALE_CU_AGENT: "on" });
  delete process.env.WAYLAND_DISPLAY;
  if (procFs) process.env.CODEWHALE_CU_INPUT_EXECUTABLES = "/opt/editor:/opt/viewer";
  const calls = [];
  const win = { id: expected.x11_window, pid: 8, name: "editor", viewable: true, frame: { x: 0, y: 0, w: 20, h: 20 }, transient_for: null };
  const defaults = {
    ping: { x11: true, xtest: true, x11_pin: true, x11_unicode: true, pyatspi: true, atspi_ready: true },
    x11_snapshot: { has_ewmh: true, active: win.id, windows: [win], display_size: { w: 500 } },
    atspi_popup: { found: true, popup: null }, atspi_focused: { found: true, control: null },
    atspi_apps: { apps: [{ name: "editor", pid: 8 }] },
  };
  const backend = create({ exec: {
    procFs,
    have: async cmd => ["python3", "xmodmap"].includes(cmd),
    run: async (cmd, args) => {
      assert.equal(args[1], "import pyatspi", "no one-shot retry");
      return { code: 0, stdout: "" };
    },
    startAgent: () => ({ alive: true, close() {}, request: async (cmd, body) => {
      calls.push({ cmd, body });
      if (Object.hasOwn(overrides, cmd)) return overrides[cmd];
      return { ok: true, ...defaults[cmd] };
    } }),
  } });
  t.after(async () => {
    await backend.closeSession();
    for (const k of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "CODEWHALE_CU_AGENT", "CODEWHALE_CU_INPUT_EXECUTABLES"]) {
      if (previous[k] === undefined) delete process.env[k]; else process.env[k] = previous[k];
    }
  });
  return { backend, calls, count: key => calls.filter(c => c.cmd === key).length };
}

test("opt-in input list checks each live keyboard, pointer and accessibility receiver", async t => {
  let exe = "/opt/editor";
  const { backend, calls } = fixture(t, {}, {
    readlinkSync(path) {
      assert.equal(path, "/proc/8/exe");
      if (!exe) throw new Error("owner gone");
      return exe;
    },
  });
  const actions = [
    () => backend.key({ text: "Return" }),
    () => backend.left_click({ target: { x: 5, y: 7 } }),
    () => backend.set_value({ target: { app_ref: { name: "editor" }, path: [1] }, value: "draft" }),
  ];
  for (const act of actions) assert.equal((await act()).action_sent, true);
  assert.equal(calls.find(c => c.cmd === "atspi_action").body.pid, 8);
  assert.ok(calls.find(c => c.cmd === "x11_key").body.expected);
  calls.length = 0;
  // The window name and the requested actions stay identical.
  for (const [path, code] of [["/other/editor", "input_not_allowed"], [null, "input_owner_unknown"]]) {
    exe = path;
    for (const act of actions) await assert.rejects(act, { code, requestDispatched: false, extra: { action_sent: false } });
  }
  assert.ok(!calls.some(c => ["x11_click", "x11_key", "atspi_action"].includes(c.cmd)));
  exe = "/opt/viewer";
  assert.equal((await actions[0]()).action_sent, true);
});

test("cancelled resident keyboard commands keep their dispatch flag and never fall back", async t => {
  const overrides = {};
  const { backend, count, calls } = fixture(t, overrides);
  for (const [cmd, text] of [["x11_type_ascii", "hi"], ["x11_type_unicode", "√"], ["x11_key", "right"]]) {
    const c = new AbortController();
    Object.defineProperty(overrides, cmd, { get() {
      if (c.signal.aborted) return { ok: true }; // release uses a fresh signal
      c.abort();
      return { ok: false, aborted: true, request_dispatched: true };
    } });
    const action = () => backend[cmd === "x11_key" ? "key" : "type"]({ text, expected });
    await assert.rejects(withSignal(c.signal, action), { code: "cancelled", requestDispatched: true });
    assert.equal(count(cmd), cmd === "x11_key" ? 2 : 1);
    if (cmd === "x11_key") assert.equal(calls.at(-1).body.up_only, true);
  }
  const sent = { action_sent: true, verified: false, completed_repeats: 2 };
  assert.deepEqual(inputReceipt({ ...sent, ok: true, tool: "other" }), sent);
});

test("each of eleven pinned actions uses a narrow final check, retaining owner and dialog snapshots", async t => {
  const { backend, count } = fixture(t);
  for (let i = 0; i < 11; i++) {
    await backend.input_owner({ kind: "keyboard" });
    if (i < 2) await backend.focused_control();
    if (i < 4) await backend.type({ text: "x", expected });
    else await backend.key({ text: "right", expected });
  }
  assert.equal(count("x11_snapshot"), 24);
  assert.equal(count("x11_pin"), 11);
  assert.equal(count("atspi_popup"), 11);
  assert.equal(count("atspi_focused"), 2);
});

test("failed pin and incomplete probes never authorize input or trigger a fresh scan", async t => {
  const replies = { x11_pin: { ok: false, code: "window_not_active" } };
  const { backend, count } = fixture(t, replies);
  await assert.rejects(backend.key({ text: "a", expected }), { code: "window_not_active" });
  replies.atspi_popup = replies.atspi_focused = { ok: false, code: "probe_incomplete" };
  await assert.rejects(backend.key({ text: "a", expected }), { code: "popup_unknown" });
  await assert.rejects(backend.focused_control(), { code: "focused_control_unknown" });
  assert.equal(count("x11_key"), 0);
  assert.equal(count("atspi_popup"), 2);
  replies.atspi_popup = { ok: true }; // no explicit result, absence unverified
  await assert.rejects(backend.key({ text: "a", expected }), e => e.code === "popup_unknown" && e.extra.probe_reason === "no_reply");
  assert.equal(count("x11_key"), 0);
});

test("resident Unicode is available without xdotool and a partial result is never replayed", async t => {
  const replies = {};
  const { backend, count, calls } = fixture(t, replies);
  assert.equal((await backend.probe()).capabilities.unicode_input, true);
  assert.equal((await backend.type({ text: "A√B", expected })).action_sent, true);
  assert.deepEqual(calls.at(-1).body, { text: "A√B", expected });
  replies.x11_type_unicode = { ok: false, error: "input_owner_changed", action_sent: true };
  await assert.rejects(backend.type({ text: "A√B", expected }), { code: "input_owner_changed", requestDispatched: true });
  assert.equal(count("x11_type_unicode"), 2);
  assert.equal(count("x11_type_ascii"), 0);
  replies.x11_type_ascii = null;
  await assert.rejects(backend.type({ text: "A", expected }), { code: "input_outcome_unknown", requestDispatched: true });
  assert.equal(count("x11_type_ascii"), 1);
});

test("a missing native Unicode helper preserves ASCII input and reports the distinction", async t => {
  const { backend, count } = fixture(t, { ping: { ok: true, x11: true, xtest: true, x11_pin: true, pyatspi: true, atspi_ready: true } });
  assert.equal((await backend.probe()).capabilities.unicode_input, false);
  await assert.rejects(backend.type({ text: "A√B", expected }), /xdotool.*Unicode/);
  assert.equal(count("x11_type_ascii"), 0);
  assert.equal((await backend.type({ text: "ABC", expected })).action_sent, true);
});

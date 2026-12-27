// Native-interface doubles exercise the same Python in both launch modes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { create } from "../src/backends/linux.mjs";
import { withSignal } from "../src/exec.mjs";

const script = fileURLToPath(new URL("../src/backends/linux-agent.py", import.meta.url));
const skip = spawnSync("python3", ["--version"]).status !== 0;
const fixture = `
import json, os, sys, runpy
sys.modules["pyatspi"] = sys.modules[__name__]
STATE_EDITABLE, STATE_ENABLED, STATE_FOCUSABLE = range(8, 11)
STATE_CHECKED, STATE_INDETERMINATE, STATE_EXPANDABLE, STATE_EXPANDED = range(4)
STATE_SELECTABLE, STATE_SELECTED, STATE_SHOWING, STATE_FOCUSED = range(4, 8)
mode = os.environ.get("FIXTURE_MODE")
class Node:
    def __init__(self, name, role="frame", children=(), states=()):
        self.name, self.role, self.children, self.states = name, role, children, states
        self.childCount = len(children)
    def getChildAtIndex(self,i): return self.children[i]
    def getRoleName(self): return self.role
    def get_process_id(self): return 57
    def get_toolkit_name(self): return "test"
    def getState(self): return self
    def contains(self, state): return state in self.states

class Field(Node):
    characterCount = 3
    selection = None
    caretOffset = 2
    nActions = 1
    def queryText(self): return self
    def getText(self,a,b): return "H2O"[a:b]
    def queryEditableText(self): return self
    def setTextContents(self,s):
        if mode == "error": raise RuntimeError("lost reply")
        return True
    def queryComponent(self): return self
    def grabFocus(self): raise RuntimeError("lost reply")
    def getAttributeRun(self,i,defaults):
        if mode == "missing": raise NotImplementedError
        return ["style:" + ("italic" if i==1 else "normal"), "size:12"], i, i+1
    def getNSelections(self): return int(self.selection is not None)
    def getSelection(self,i): return self.selection
    def addSelection(self,a,b):
        self.selection = (0,3) if mode=="expand" else (a,b)
        return True
    def setCaretOffset(self,n):
        if mode == "refused": return False
        if mode != "moved": self.caretOffset = n
        return True
    def queryAction(self): return self
    def getName(self,i): return "press"
    def doAction(self,i):
        if mode == "error": raise RuntimeError("no reply")
        if mode == "unconfirmed": return None
        return mode != "refused"

field = Field("Formula", "paragraph", states=[STATE_EDITABLE, STATE_ENABLED, STATE_FOCUSABLE])
frame = Node("First", children=[field, Node("Alpha","check box",states=[STATE_CHECKED]),
    Node("Beta","check box"), Node("Partial","toggle button",states=[STATE_INDETERMINATE]),
    Node("Tree","tree item",states=[STATE_EXPANDABLE,STATE_SELECTABLE,STATE_SELECTED])])
app = Node("Editor", "application", [frame, Node("Second")])
class Registry:
    @staticmethod
    def getDesktop(i): return Node("desktop", children=[app])
`;

function python(args, mode = "") {
  const res = spawnSync("python3", ["-I", "-B", "-c", fixture + args[1], ...args.slice(2)], {
    encoding: "utf8", timeout: 5000, env: { ...process.env, FIXTURE_MODE: mode },
  });
  assert.equal(res.status, 0, res.stderr);
  return { code: 0, stdout: res.stdout, stderr: res.stderr };
}

for (const resident of [false, true]) {
  test(`Linux ${resident ? "resident" : "one-shot"} verifies carets and ranges and never repeats an uncertain action`, { skip }, async t => {
    const keys = ["DISPLAY", "XDG_SESSION_TYPE", "CODEWHALE_CU_AGENT"];
    const initial = keys.map(k => process.env[k]);
    t.after(() => keys.forEach((k, i) => { if (initial[i] === undefined) delete process.env[k]; else process.env[k] = initial[i]; }));
    Object.assign(process.env, { DISPLAY: ":fixture", XDG_SESSION_TYPE: "x11", CODEWHALE_CU_AGENT: "on" });
    let mode = "", actions = 0;
    const abort = new AbortController();
    const link = { alive: true, close() {}, async request(cmd, body) {
      if (cmd === "ping") return { ok: true, pyatspi: resident, atspi_ready: resident };
      assert.equal(cmd, "atspi_action");
      actions++;
      if (mode === "cancel") {
        abort.abort();
        return { ok: false, aborted: true, request_dispatched: false };
      }
      if (mode === "lost") return null;
      const code = 'print(json.dumps(runpy.run_path(sys.argv[1])["atspi_action"](json.loads(sys.argv[2]))))';
      return JSON.parse(python(["-c", code, script, JSON.stringify(body)], mode).stdout);
    } };
    const backend = create({ exec: {
      have: async name => name === "python3", startAgent: () => link,
      run: async (_cmd, args) => {
        if (args[2] !== "atspi_action") return { code: 0, stdout: "", stderr: "" };
        assert.equal(resident, false, "never retry a lost agent action via subprocess");
        actions++;
        if (mode === "cancel") return { code: -1, stdout: "", stderr: "", spawned: false };
        if (mode === "lost") return { code: 1, stdout: "", stderr: "" };
        return python(args, mode);
      },
    } });
    const target = { app_ref: { name: "Editor" }, path: [0, 0] };
    const select = length => backend.select_text({ target, text_range: [1, length] });
    const press = () => backend.perform_action({ target, action: "press" });
    assert.equal((await select(1)).text, "2");
    assert.equal((await select(0)).caret, 1);
    assert.equal((await press()).action_sent, true);
    const value = await backend.get_value({ target, include_formatting: true });
    assert.deepEqual(value.text_runs[1], { start: 1, end: 2, style: "italic", size: "12" });
    await assert.rejects(backend.set_value({ target, value: "abc" }),
      e => e.reason === "value_verification_failed" && e.extra.action_sent && e.extra.verified === false);
    mode = "error";
    await assert.rejects(backend.set_value({ target, value: "abc" }), { requestDispatched: true });
    await assert.rejects(backend.focus({ target }), { requestDispatched: true });
    mode = "missing";
    assert.equal((await backend.get_value({ target, include_formatting: true })).text_runs, null);
    mode = "expand";
    await assert.rejects(select(1), e => e.reason === "selection_verification_failed" && e.extra.action_sent);
    mode = "moved";
    await assert.rejects(select(0), /caret_verification_failed/);
    mode = "refused";
    await assert.rejects(select(0), /caret_rejected/);
    await assert.rejects(press(), e => e.reason === "action_refused" && !e.requestDispatched);
    for (mode of ["error", "unconfirmed", "lost"]) {
      const before = actions;
      await assert.rejects(press(), e => e.code === "input_outcome_unknown" && e.requestDispatched);
      assert.equal(actions, before + 1);
    }
    mode = "cancel";
    await assert.rejects(withSignal(abort.signal, press), {
      code: resident ? "cancelled" : "atspi_unavailable", requestDispatched: false,
    });
  });
}

test("Linux AT-SPI maps control states, text runs and a unique window to stable application paths", { skip }, () => {
  const out = JSON.parse(python(["-c", `
agent = runpy.run_path(sys.argv[1])
walk = agent["atspi_walk"]
req = dict(pid=57, window_title="First", include_formatting=True)
result = walk(req)
frame.children[1].states = []
before = walk({"window_title":"First"})
wrong = agent["atspi_action"](dict(req, path=[1], op="perform_action"))
resolved = agent["atspi_resolve"](dict(req, path=[1]))
app.children[1].name="First"
print(json.dumps([result,before,wrong,resolved,walk(req)]))
`, script]).stdout);
  const [result, after, wrong, stale, duplicate] = out;
  const [frame, paragraph, alpha, beta, partial, tree] = result.elements;
  assert.deepEqual(frame.path, [0]);
  assert.deepEqual(paragraph.path, [0, 0]);
  assert.equal(paragraph.text_runs.length, 3);
  assert.equal(paragraph.text_runs_truncated, false);
  assert.equal(after.elements[1].text_runs, undefined);
  assert.deepEqual([alpha.checked, beta.checked, partial.checked], [true, false, "mixed"]);
  assert.equal(after.elements[2].checked, false);
  assert.deepEqual([tree.selected, tree.expanded, tree.checked], [true, false, undefined]);
  assert.equal(wrong.code, "element_stale");
  assert.equal(stale.element, null);
  assert.equal(duplicate.code, "element_stale");
});

test("a scoped range reads only visible addresses and checks the focused sheet separately", { skip }, () => {
  const result = JSON.parse(python(["-c", `
agent = runpy.run_path(sys.argv[1])
calls = []
class Cell(Field):
    def __init__(self, i):
        row, col = divmod(i, 16384)
        name = chr(65 + col) + str(row + 1)
        super().__init__(name, "table cell", states=[] if name in ("D1","B3") else [STATE_SHOWING])
        self.characterCount = 0 if name == "C2" else 3

class Grid(Node):
    nColumns = 16384
    def queryTable(self): return self
    def getChildAtIndex(self, i):
        calls.append(i)
        return Cell(i)
class Box(Field):
    value = "K3"
    def getText(self, *_): return self.value
box = Box("", "text")
toolbar = Node("Formula Tool Bar", "tool bar", [Node("", "panel", [box]), Node("", "separator"), Box("F3", "text")])
grid = Grid("Sheet", "table", states=[STATE_FOCUSED])
grid.childCount = 2**30
book = Node("Calc", children=[toolbar, Node("Sheet1", "document spreadsheet", [grid])])
app.children[1] = book
def read(address="B1:E30", **options):
    calls.clear()
    r = agent["atspi_walk"](dict(window_title="Calc", cell_range=address, **options))
    return dict(r, probes=len(calls))
full = read()
one = read("F3")
box.value = "F3:F8"
multi = read("F3")
box.value = "F3"
grid.states = []
inactive = read("F3")
print(json.dumps([full, one, multi, inactive, read(max_elements=4), read("A1:XFD100")]))
`, script]).stdout);
  const [range, one, multi, inactive, paged, oversize] = result;
  assert.equal(range.probes, 120);
  assert.equal(range.elements.length, 118);
  assert.equal(range.truncated, true);
  assert.equal(range.elements.find(e => e.label === "C2").value, "");
  assert.equal(range.elements.at(-1).label, "E30");
  assert.deepEqual(range.elements.at(-1).path, [1, 1, 0, 29 * 16384 + 4]);
  assert.equal(one.probes, 1);
  assert.equal(one.elements[0].label, "F3");
  assert.equal(one.active_cell, "K3");
  assert.equal(one.truncated, false);
  assert.equal(multi.active_cell, null);
  assert.equal(multi.selection_range, "F3:F8");
  assert.equal(inactive.active_cell, null);
  assert.equal(paged.elements.length, 4);
  assert.equal(paged.truncated, true);
  assert.equal(oversize.code, "bad_args");
  assert.equal(oversize.probes, 0);
});

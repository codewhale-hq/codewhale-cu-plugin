import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { create } from "../src/backends/linux.mjs";

const skip = spawnSync("python3", ["--version"]).status !== 0;
const script = fileURLToPath(new URL("../src/backends/linux-agent.py", import.meta.url));

// Exercise the actual reader without importing a native display or bus. The
// grid exposes a billion cells but only a small scrolled viewport is visible.
const fixture = `
import sys, types
sys.modules["pyatspi"] = sys.modules[__name__]
STATE_SHOWING, DESKTOP_COORDS = 1, 2
cols = 1024
class Node:
    def __init__(self, role, name="", children=()):
        self.role, self.name, self.children = role, name, children
        self.childCount = len(children)
    def getRoleName(self): return self.role
    def get_process_id(self): return 57
    def get_toolkit_name(self): return "soffice"
    def getChildAtIndex(self, i): return self.children[i]
    def getState(self): return self
    def contains(self, state): return True

class Cell(Node):
    def __init__(self, parent, i):
        self.parent, self.index = parent, i
        self.row, self.col = divmod(i, cols)
        super().__init__("table cell", chr(65+self.col) + str(self.row+1))
    def contains(self, state): return 1000 <= self.row < 1012 and 2 <= self.col < 12
    def getIndexInParent(self): return self.index
    def queryText(self): return self
    characterCount = 7
    def getText(self, start, end): return "Revenue" if self.name == "C1001" else "42"

class Grid(Node):
    nColumns = cols
    def queryTable(self): return self
    def queryComponent(self): return self
    def getExtents(self, coords): return types.SimpleNamespace(x=12,y=9,width=700,height=900)
    def getAccessibleAtPoint(self, x, y, coords): return Cell(self, 1000*cols+2)
    def getChildAtIndex(self, i):
        if i < 1000*cols: raise SystemExit("walk started at the top of an offscreen sheet")
        return Cell(self, i)

class Broken(Node):
    calls = 0
    def getChildAtIndex(self, i):
        self.calls += 1
        if self.calls > 1800: raise SystemExit("unbounded enumeration")
        raise RuntimeError("unreadable child")

grid, broken = Grid("table"), Broken("list")
grid.childCount = broken.childCount = 2**30
menus = Node("menu bar", children=[Node("menu item")] * 1500)
app = Node("application", "Sheet", [menus, Node("document spreadsheet", children=[grid]), broken])
class Registry:
    @staticmethod
    def getDesktop(_): return Node("desktop", children=[app])
`;

function python(code, ...args) {
  const result = spawnSync("python3", ["-B", "-c", fixture + code, ...args], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

test("Linux virtual tables use visible cells with native indices and bounded traversal", { skip }, async () => {
  const opts = { max_elements: 10, detail: "compact" };
  const walk = (args) => JSON.parse(python(`
import json, runpy
agent = runpy.run_path(sys.argv[1])
print(json.dumps(agent["atspi_walk"](json.loads(sys.argv[2]))))
`, script, JSON.stringify(args)));

  const result = walk(opts);
  assert.equal(result.tree_pid, 57);
  assert.equal(result.elements.length, opts.max_elements);
  assert.equal(result.truncated, true);
  const cells = result.elements.filter((el) => el.role === "table cell");
  assert.equal(cells[0].label, "C1001");
  assert.equal(cells[0].value, "Revenue");
  assert.deepEqual(cells[0].path, [1, 0, 1000 * 1024 + 2]);
  const scoped = walk({ root_path: [1, 0], max_elements: 2, query: "l1012" });
  assert.equal(scoped.elements[1].label, "L1012");
  assert.deepEqual(scoped.elements[1].path, [1, 0, 1011 * 1024 + 11]);
  const visible = walk({ root_path: [1, 0], detail: "full", query: "M1002" });
  assert.equal(visible.elements.length, 1 + 12 * 10);
  assert.ok(!visible.elements.some((el) => el.label === "M1002"));
  const unreadable = walk({ root_path: [2] });
  assert.equal(unreadable.truncated, true);
  assert.equal(unreadable.visited, 1800);

  const backend = create({ exec: {
    have: async () => false,
    run: async (cmd, args) => {
      if (cmd === "xprop") return { code: 1, stdout: "", stderr: "no X11 windows" };
      assert.equal(cmd, "python3");
      assert.equal(args[0], "-c");
      return { code: 0, stdout: python(...args.slice(1)) };
    },
  } });
  const fallback = await backend.get_app_state({ ...opts, app_ref: { name: "Sheet" } });
  assert.deepEqual(fallback.elements, result.elements);
});

test("a hidden row and hidden column do not mask the remaining visible cells", { skip }, () => {
  const visible = JSON.parse(python(`
import json, runpy
agent = runpy.run_path(sys.argv[1])
original = Cell.contains
Cell.contains = lambda self, state: original(self, state) and self.row != 1001 and self.col != 4
result = agent["atspi_walk"]({"root_path": [1,0], "detail": "full"})
print(json.dumps([e["label"] for e in result["elements"] if e["role"] == "table cell"]))
`, script));
  assert.equal(visible.length, 11 * 9);
  assert.ok(visible.includes("G1004"));
  assert.ok(!visible.includes("E1004"));
  assert.ok(!visible.includes("G1002"));
});

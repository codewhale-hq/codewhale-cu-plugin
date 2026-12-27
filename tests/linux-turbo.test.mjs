import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { create, x11GrabArgs } from "../src/backends/linux.mjs";
import {
  discoverLinuxEndpoints,
  matchesLinuxRenderer,
  resolveLinuxWebRect,
  linuxChromiumPointer,
  linuxChromiumInsertText,
  clearLinuxCdpPool,
} from "../src/backends/linux-chromium.mjs";
import { withStepPacing, noteRecordingActive, clearActiveRecordings } from "../src/step-pacing.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LINUX_AGENT = path.join(ROOT, "src", "backends", "linux-agent.py");
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

function x11Env(t) {
  const saved = Object.fromEntries(["DISPLAY", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "CODEWHALE_CU_DEMO_MODE", "CODEWHALE_CU_REDUCE_MOTION", "CODEWHALE_CU_AGENT"].map((k) => [k, process.env[k]]));
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.CODEWHALE_CU_DEMO_MODE;
  delete process.env.CODEWHALE_CU_REDUCE_MOTION;
  delete process.env.CODEWHALE_CU_AGENT;
  process.env.XDG_SESSION_TYPE = "x11";
  process.env.DISPLAY = ":99";
  t.after(() => {
    clearActiveRecordings();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

function makeFakeAgent(handler) {
  const requests = [];
  let closed = false;
  const link = {
    get alive() { return !closed; },
    async request(cmd, body = {}) {
      requests.push({ cmd, body });
      return handler(cmd, body);
    },
    close() { closed = true; },
  };
  return { link, requests, isClosed: () => closed };
}

test("linux resident agent serves X11 windowing, input, dialog checks, set_window_frame, liveFrame ETag, and AT-SPI without subprocesses", async (t) => {
  x11Env(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-linux-agent-"));
  const savedRec = process.env.CODEWHALE_CU_RECORDINGS_DIR;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = dir;
  t.after(() => {
    if (savedRec === undefined) delete process.env.CODEWHALE_CU_RECORDINGS_DIR;
    else process.env.CODEWHALE_CU_RECORDINGS_DIR = savedRec;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let dialogOpen = false;
  let frameRect = { x: 10, y: 20, w: 640, h: 480 };
  const fakeWindows = () => [
    {
      id: "0x00800003", pid: 4100, wm_class: "mousepad.Mousepad", name: "mousepad", comm: "mousepad",
      title: "Doc - Mousepad", viewable: true,
      client: { x: frameRect.x + 1, y: frameRect.y + 20, w: frameRect.w - 2, h: frameRect.h - 25 },
      extents: { left: 1, right: 1, top: 20, bottom: 5 },
      frame: { ...frameRect },
      transient_for: null, is_dialog: false,
    },
    ...(dialogOpen ? [{
      id: "0x00800009", pid: 4100, wm_class: "mousepad.Mousepad", name: "mousepad", comm: "mousepad",
      title: "Save Changes", viewable: true,
      client: { x: 200, y: 200, w: 300, h: 140 },
      extents: { left: 0, right: 0, top: 0, bottom: 0 },
      frame: { x: 200, y: 200, w: 300, h: 140 },
      transient_for: "0x00800003", is_dialog: true,
    }] : []),
  ];

  const agent = makeFakeAgent((cmd, body) => {
    if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: true, atspi_ready: true };
    if (cmd === "x11_snapshot") {
      return { ok: true, has_ewmh: true, active: "0x00800003", cursor: { x: 120, y: 140 }, display_size: { w: 1280, h: 800 }, windows: fakeWindows() };
    }
    if (cmd === "x11_click") return { ok: true, at: { x: body.x, y: body.y } };
    if (cmd === "x11_scroll") return { ok: true };
    if (cmd === "x11_type_ascii") return { ok: true, chars: body.text.length };
    if (cmd === "x11_key") return body.text === "XF86Custom" ? { ok: false, fallback: true } : { ok: true };
    if (cmd === "x11_set_window_frame") {
      const before = { ...frameRect };
      frameRect = { x: body.x, y: body.y, w: body.w, h: body.h };
      return { ok: true, id: body.window_id, title: "Doc - Mousepad", before, after: { ...frameRect }, requested: { ...frameRect }, verified: true };
    }
    if (cmd === "x11_capture") {
      if (body.if_none_match === "abc123etag") {
        return { ok: true, unchanged: true, frame_hash: "abc123etag", frame: { x: 0, y: 0, w: 1280, h: 800 }, pixels: { w: 960, h: 600 }, orig_pixels: { w: 1280, h: 800 } };
      }
      if (body.file) {
        fs.writeFileSync(body.file, PNG_1X1);
        return { ok: true, file: body.file, bytes: PNG_1X1.length, frame_hash: "abc123etag", frame: { x: 0, y: 0, w: 1280, h: 800 }, pixels: { w: 1, h: 1 }, orig_pixels: { w: 1280, h: 800 } };
      }
      return { ok: true, mime: "image/png", data: PNG_1X1.toString("base64"), bytes: PNG_1X1.length, frame_hash: "abc123etag", frame: { x: 0, y: 0, w: 1280, h: 800 }, pixels: { w: 960, h: 600 }, orig_pixels: { w: 1280, h: 800 } };
    }
    if (cmd === "atspi_apps") return { ok: true, apps: [{ name: "mousepad", pid: 4100 }] };
    if (cmd === "atspi_popup") return { ok: true, found: true, popup: null, visited: 3 };
    if (cmd === "atspi_walk") {
      return { ok: true, found: true, name: "mousepad", pid: 4100, elements: [{ index: 0, path: [0], role: "push button", label: "Save", focused: false, enabled: true, position: { x: 30, y: 40 }, size: { w: 80, h: 28 }, actions: ["click"] }], truncated: false, visited: 2 };
    }
    if (cmd === "atspi_resolve") {
      return { ok: true, found: true, reason: null, element: { role: "push button", label: "Save", position: { x: 30, y: 40 }, size: { w: 80, h: 28 } } };
    }
    if (cmd === "atspi_focused") return { ok: true, found: true, control: { role: "text", label: "Editor", description: null }, visited: 4 };
    if (cmd === "atspi_action") {
      if (body.op === "perform_action") return { ok: true, sent: true };
      if (body.op === "get_value") return { ok: true, kind: "text", value: "hello", characters: 5, truncated: false };
      return { ok: true };
    }
    return { ok: false, code: "unexpected" };
  });

  const subprocessCalls = [];
  const backend = create({
    exec: {
      have: async (tool) => tool === "python3" || tool === "xdotool",
      run: async (cmd, args) => {
        subprocessCalls.push({ cmd, args });
        if (cmd === "python3" && args[0] === "-c" && args[1] === "import pyatspi") return { code: 0, stdout: "", stderr: "" };
        return { code: 0, stdout: "", stderr: "" };
      },
      startAgent: () => agent.link,
    },
  });

  const probe = await backend.probe();
  assert.equal(probe.capabilities.resident_agent, true);
  assert.equal(probe.capabilities.screenshot, true);
  assert.equal(probe.permissions.input, "ok");
  assert.equal(probe.permissions.screen_capture, "ok");
  assert.equal(probe.permissions.accessibility, "ok");

  const subprocessesAfterProbe = subprocessCalls.length;
  const { apps } = await backend.list_apps();
  assert.equal(apps[0].name, "mousepad");
  const { windows } = await backend.list_windows();
  assert.equal(windows[0].id, "0x00800003");

  await backend.left_click({ target: { x: 100, y: 100 } });
  await backend.scroll({ target: { x: 100, y: 100 }, direction: "down", amount: 4 });
  await backend.type({ text: "hello linux" });
  await backend.key({ text: "Return" });
  const state = await backend.get_app_state({ app_ref: { name: "mousepad" }, interactive: true, max_elements: 50, max_depth: 12, timeout_ms: 1000 });
  assert.equal(state.elements[0].label, "Save");
  assert.equal((await backend.resolve_element({ app_ref: { name: "mousepad" }, path: [0] })).element.label, "Save");
  assert.equal((await backend.focused_control()).label, "Editor");
  assert.equal((await backend.get_value({ target: { app_ref: { name: "mousepad" }, path: [0] } })).value, "hello");
  await backend.perform_action({ target: { app_ref: { name: "mousepad" }, path: [0] }, action: "click" });

  const shot = await backend.screenshot();
  assert.ok(fs.existsSync(shot.file));
  assert.deepEqual(shot.points, { x: 0, y: 0, w: 1280, h: 800 });

  const live1 = await backend.liveFrame({ max_dimension: 960 });
  assert.equal(live1.ok, true);
  assert.equal(live1.streaming, true);
  assert.equal(live1.frame_hash, "abc123etag");
  assert.match(live1.data_url, /^data:image\/png;base64,/);
  assert.deepEqual(live1.pointer, { x: 120, y: 140 });
  assert.deepEqual(live1.target, { name: "mousepad", pid: 4100 });

  const live2 = await backend.liveFrame({ max_dimension: 960, if_none_match: "abc123etag" });
  assert.equal(live2.unchanged, true);
  assert.equal(live2.data_url, null);

  const moved = await backend.set_window_frame({ window_id: 0, frame: { x: 50, y: 60, w: 800, h: 600 } });
  assert.equal(moved.verified, true);
  assert.deepEqual(moved.after, { x: 50, y: 60, w: 800, h: 600 });

  assert.equal(subprocessCalls.length, subprocessesAfterProbe, "zero subprocesses spawned for windowing, input, capture, liveFrame, set_window_frame, and AT-SPI");

  dialogOpen = true;
  await assert.rejects(backend.left_click({ target: { x: 100, y: 100 } }), (err) => err.code === "window_blocked_by_dialog");
  dialogOpen = false;

  await backend.key({ text: "XF86Custom" });
  assert.ok(subprocessCalls.some((c) => c.cmd === "xdotool" && c.args.includes("XF86Custom")));

  await backend.closeSession();
  assert.equal(agent.isClosed(), true);
});

test("linux StepPacing and recording-aware Demo Mode control glide, dwell, typing cadence, open_application, and settle waits", async (t) => {
  x11Env(t);
  process.env.CODEWHALE_CU_DEMO_MODE = "1";
  const agent = makeFakeAgent((cmd) => {
    if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: false, atspi_ready: false };
    if (cmd === "x11_snapshot") {
      return {
        ok: true, has_ewmh: true, active: "0x00800003", cursor: { x: 10, y: 10 }, display_size: { w: 1280, h: 800 },
        windows: [{ id: "0x00800003", pid: 4100, wm_class: "app.App", name: "app", comm: "app", title: "App", viewable: true, client: { x: 0, y: 0, w: 800, h: 600 }, extents: { left: 0, right: 0, top: 0, bottom: 0 }, frame: { x: 0, y: 0, w: 800, h: 600 }, transient_for: null, is_dialog: false }],
      };
    }
    if (cmd === "x11_click" || cmd === "x11_type_ascii" || cmd === "x11_key" || cmd === "x11_activate_window") return { ok: true };
    return { ok: true };
  });

  const backend = create({
    exec: {
      have: async () => true,
      run: async () => ({ code: 1, stdout: "", stderr: "" }),
      startAgent: () => agent.link,
    },
  });

  await backend.left_click({ target: { x: 400, y: 300 } });
  const singleClick = agent.requests.findLast((r) => r.cmd === "x11_click").body;
  assert.ok(singleClick.glide_ms >= 120);
  assert.equal(singleClick.dwell_ms, 65);

  await backend.left_click({ target: { x: 500, y: 350 }, _step_pacing: "batched" });
  const batchedClick = agent.requests.findLast((r) => r.cmd === "x11_click").body;
  assert.equal(batchedClick.glide_ms, 0);
  assert.equal(batchedClick.dwell_ms, 0);

  await backend.type({ text: "fast", _step_pacing: "batched" });
  const batchedType = agent.requests.findLast((r) => r.cmd === "x11_type_ascii").body;
  assert.equal(batchedType.demo_mode, false);
  assert.equal(batchedType.delay_ms, 1);

  const t0 = performance.now();
  await backend.key({ text: "Return", _step_pacing: "batched" });
  assert.ok(performance.now() - t0 < 200);

  noteRecordingActive("rec-demo", true);
  await withStepPacing({ batched: true }, async () => {
    await backend.left_click({ target: { x: 600, y: 400 } });
    await backend.type({ text: "paced" });
  });
  noteRecordingActive("rec-demo", false);
  const recClick = agent.requests.findLast((r) => r.cmd === "x11_click").body;
  const recType = agent.requests.findLast((r) => r.cmd === "x11_type_ascii").body;
  assert.ok(recClick.glide_ms >= 120);
  assert.equal(recClick.dwell_ms, 65);
  assert.equal(recType.demo_mode, true);

  const openStart = performance.now();
  await backend.open_application({ name: "true", post_action_wait: "none" });
  assert.ok(performance.now() - openStart < 350);

  const demoArgs = x11GrabArgs({ display: ":99", rect: [0, 0, 1280, 720], fps: 30, file: "/tmp/demo.mp4", demoMode: true });
  assert.equal(demoArgs[demoArgs.indexOf("-crf") + 1], "18");
  assert.ok(demoArgs.includes("bt709"));
  await backend.closeSession();
});

test("linux-agent.py AT-SPI engine performs BFS, lazy passive-wrapper skip, collapsed-node pruning, RELATION_LABELLED_BY fallback, root_path, and deep O(depth) resolve", { skip: spawnSync("python3", ["--version"]).status !== 0 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-linux-atspi-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pyFixture = path.join(dir, "pyatspi.py");
  fs.writeFileSync(pyFixture, `
STATE_FOCUSED = 1
STATE_ENABLED = 2
STATE_SENSITIVE = 3
STATE_SHOWING = 4
STATE_EDITABLE = 5
STATE_FOCUSABLE = 6
DESKTOP_COORDS = 0
RELATION_LABELLED_BY = 7

action_queries = []

class Ext:
    def __init__(self, x, y, w, h):
        self.x, self.y, self.width, self.height = x, y, w, h

class Rel:
    def __init__(self, targets):
        self._targets = targets
    def getRelationType(self):
        return RELATION_LABELLED_BY
    def getNTargets(self):
        return len(self._targets)
    def getTarget(self, i):
        return self._targets[i]

class Node:
    def __init__(self, name="", role="panel", children=(), ext=(0, 0, 100, 30), focused=False, enabled=True, desc="", labelled_by=None, actions=()):
        self.name = name
        self._role = role
        self.children = list(children)
        self.childCount = len(self.children)
        self._ext = Ext(*ext) if ext else None
        self._focused = focused
        self._enabled = enabled
        self.description = desc
        self._labelled_by = labelled_by or []
        self._actions = list(actions)
        self.nActions = len(self._actions)
    def getRoleName(self):
        return self._role
    def getChildAtIndex(self, i):
        return self.children[i]
    def getState(self):
        return self
    def contains(self, st):
        if st == STATE_FOCUSED: return self._focused
        if st in (STATE_ENABLED, STATE_SENSITIVE, STATE_SHOWING): return self._enabled
        return False
    def queryComponent(self):
        return self
    def getExtents(self, _):
        return self._ext
    def queryAction(self):
        action_queries.append((self._role, self.name))
        return self
    def getName(self, i):
        return self._actions[i]
    def getRelationSet(self):
        return [Rel(self._labelled_by)] if self._labelled_by else []
    def get_process_id(self):
        return 7777

deep = Node("Deep Leaf", "push button", ext=(10, 10, 50, 20), actions=("click",))
for i in range(14):
    deep = Node(f"level-{i}", "panel", [deep], ext=(0, 0, 200, 200))

label_node = Node("Accept Terms", "label", ext=(10, 50, 100, 20))
unnamed_cb = Node("", "check box", ext=(10, 50, 20, 20), labelled_by=[label_node], actions=("click",))
collapsed_wrap = Node("HiddenWrap", "panel", [Node("Inner Visible", "push button", ext=(20, 80, 90, 28), actions=("click",))], ext=(0, 0, 0, 0))
passive_wrap = Node("", "panel", [unnamed_cb, collapsed_wrap], ext=(0, 0, 400, 400))
shallow_btn = Node("Submit", "push button", ext=(300, 20, 80, 30), actions=("click",))
app_root = Node("TestApp", "application", [deep, passive_wrap, shallow_btn], ext=(0, 0, 800, 600))

class Registry:
    @staticmethod
    def getDesktop(_):
        return Node("desktop", "desktop", [app_root])
`);

  const runner = `
import sys
sys.path.insert(0, ${JSON.stringify(dir)})
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "src", "backends"))})
import json, pyatspi
mod = __import__("linux-agent")
walk_inter = mod.atspi_walk({"app_name": "TestApp", "interactive": True})
queries_after_inter = list(pyatspi.action_queries)
walk_sub = mod.atspi_walk({"app_name": "TestApp", "root_path": [1], "interactive": True})
walk_budget = mod.atspi_walk({"app_name": "TestApp", "max_elements": 2})
resolved = mod.atspi_resolve({"app_name": "TestApp", "path": [0] * 15})
stale = mod.atspi_walk({"app_name": "TestApp", "root_path": [99]})
print(json.dumps({"walk_inter": walk_inter, "queries": queries_after_inter, "walk_sub": walk_sub, "walk_budget": walk_budget, "resolved": resolved, "stale": stale}))
`;
  const res = spawnSync("python3", ["-B", "-c", runner], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout.trim());

  assert.equal(out.walk_inter.name, "TestApp");
  assert.equal("pid" in out.walk_inter, false);
  const labels = out.walk_inter.elements.map((e) => e.label);
  assert.ok(labels.includes("Submit"));
  assert.ok(labels.includes("Accept Terms"), "RELATION_LABELLED_BY provides label for unnamed checkbox");
  assert.ok(labels.includes("Inner Visible"), "descends through collapsed parent into visible child");
  assert.ok(!labels.includes("HiddenWrap"), "collapsed non-focused parent omitted when interactive");
  assert.ok(labels.indexOf("Submit") < labels.indexOf("Deep Leaf"), "BFS emits shallow Submit before deep leaf");
  assert.ok(!out.queries.some(([role, name]) => role === "panel" && name === ""), "passive unlabeled panel skips queryAction RPC");

  assert.deepEqual(out.walk_sub.root_path, [1]);
  assert.ok(out.walk_sub.elements.every((e) => e.path[0] === 1));
  assert.equal(out.walk_budget.truncated, true);
  assert.equal(out.walk_budget.elements.length, 2);
  assert.equal(out.resolved.element.label, "Deep Leaf");
  assert.equal(out.stale.code, "element_stale");
});

function startMockCdpServer(title = "Demo App") {
  const cdpCalls = [];
  let wsConnections = 0;
  let isolatedWorldCount = 0;
  const server = http.createServer((req, res) => {
    if (req.url === "/json/list") {
      const port = server.address().port;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ type: "page", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/1` }]));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket) => {
    wsConnections += 1;
    const key = req.headers["sec-websocket-key"];
    const accept = crypto.createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const sendFrame = (obj) => {
      const payload = Buffer.from(JSON.stringify(obj), "utf8");
      const header = payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    };
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const data = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        buf = buf.subarray(need);
        if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        if (opcode === 8) { socket.end(); return; }
        if (opcode !== 1) continue;
        const msg = JSON.parse(data.toString("utf8"));
        cdpCalls.push({ method: msg.method, params: msg.params });
        if (msg.method === "Page.getFrameTree") {
          sendFrame({ id: msg.id, result: { frameTree: { frame: { id: "F1", loaderId: "L1" } } } });
        } else if (msg.method === "Page.createIsolatedWorld") {
          isolatedWorldCount += 1;
          sendFrame({ id: msg.id, result: { executionContextId: 100 + isolatedWorldCount } });
        } else if (msg.method === "Runtime.evaluate") {
          sendFrame({
            id: msg.id,
            result: {
              result: {
                value: JSON.stringify({ x: 100, y: 50, w: 1000, h: 700, iw: 1000, ih: 620, dpr: 1, title, url: "http://localhost:3000/", hidden: false }),
              },
            },
          });
        } else {
          sendFrame({ id: msg.id, result: {} });
        }
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      port: server.address().port,
      cdpCalls,
      stats: () => ({ wsConnections, isolatedWorldCount }),
      close: () => new Promise((r) => server.close(r)),
    }));
  });
}

test("linux-chromium discovers loopback CDP endpoints via /proc without spawning, pools WS channels, aligns toolbar offsets, and inserts Unicode text", async (t) => {
  const srv = await startMockCdpServer("Inbox");
  t.after(async () => {
    clearLinuxCdpPool();
    await srv.close();
  });

  const portHex = srv.port.toString(16).toUpperCase().padStart(4, "0");
  let procReads = 0;
  const procFs = {
    readFileSync(p) {
      procReads += 1;
      if (p === "/proc/5555/cmdline") return `/usr/bin/chromium\0--remote-debugging-port=${srv.port}\0`;
      if (p === "/proc/9999/cmdline") return "/usr/bin/gedit\0";
      if (p === "/proc/9999/stat") return "9999 (gedit) S 1 1 1";
      if (p === "/proc/net/tcp") {
        return `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:${portHex} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 424242 1 0\n`;
      }
      if (p === "/proc/net/tcp6") return "  sl local_address rem_address st\n";
      throw new Error("ENOENT");
    },
    readdirSync(p) {
      if (p === "/proc/5555/fd") return ["10"];
      return [];
    },
    readlinkSync(p) {
      if (p === "/proc/5555/fd/10") return "socket:[424242]";
      throw new Error("ENOENT");
    },
  };

  const urls = await discoverLinuxEndpoints(5555, null, { procFs });
  assert.deepEqual(urls, [`http://127.0.0.1:${srv.port}`]);
  await assert.rejects(discoverLinuxEndpoints(9999, null, { procFs }), (err) => err.code === "chromium_pointer_unavailable");

  const context = {
    pid: 5555,
    window: { id: "0x00a00001", x: 100, y: 50, w: 1000, h: 700 },
    client: { x: 100, y: 50, w: 1000, h: 700 },
    title: "Inbox - Google Chrome",
  };
  assert.equal(matchesLinuxRenderer(context, { x: 100, y: 50, w: 1000, h: 700, iw: 1000, ih: 620, dpr: 1, title: "Inbox", hidden: false }, "page"), true);
  assert.deepEqual(resolveLinuxWebRect(context, { x: 100, y: 50, w: 1000, h: 700, iw: 1000, ih: 620, dpr: 1 }), { x: 100, y: 130, w: 1000, h: 620 });

  procReads = 0;
  const r1 = await linuxChromiumPointer(context, [
    { type: 5, x: 250, y: 230, button: 0 },
    { type: 1, x: 250, y: 230, button: 0, clickState: 1 },
    { type: 2, x: 250, y: 230, button: 0, clickState: 1 },
  ], { extra: { procFs, poolKey: procFs, cacheNegative: true } });
  assert.equal(r1.strategy, "chromium-cdp");
  const readsAfterFirst = procReads;
  assert.ok(readsAfterFirst > 0);

  const mouseEvents = srv.cdpCalls.filter((c) => c.method === "Input.dispatchMouseEvent");
  assert.equal(mouseEvents[0].params.x, 150);
  assert.equal(mouseEvents[0].params.y, 100);

  await linuxChromiumInsertText(context, "Hello 🚀", { paced: false, extra: { procFs, poolKey: procFs, cacheNegative: true } });
  assert.equal(procReads, readsAfterFirst, "cached /proc endpoints avoid repeat /proc reads");
  assert.equal(srv.stats().wsConnections, 1, "pooled WebSocket reused across click and text insert");
  assert.equal(srv.stats().isolatedWorldCount, 1, "isolated world reused across gestures");
  assert.ok(srv.cdpCalls.some((c) => c.method === "Input.insertText" && c.params.text === "Hello 🚀"));

  await assert.rejects(
    linuxChromiumPointer(context, [{ type: 5, x: 250, y: 80, button: 0 }], { extra: { procFs, poolKey: procFs } }),
    (err) => err.code === "chromium_pointer_unavailable",
  );
});

test("linux set_window_frame supports X11 fallback (wmctrl) and Wayland (sway and Hyprland)", async (t) => {
  x11Env(t);
  let rect = [10, 30, 500, 400];
  const calls = [];
  const x11Backend = create({
    exec: {
      have: async () => true,
      run: async (cmd, args) => {
        calls.push({ cmd, args });
        const ok = (stdout) => ({ code: 0, stdout, stderr: "" });
        if (cmd === "xprop" && args[0] === "-root") return ok("_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x800003\n");
        if (cmd === "wmctrl" && args[0] === "-lpx") return ok("0x800003  0 1000 mousepad.Mousepad vm Doc\n");
        if (cmd === "xwininfo") return ok(`  Absolute upper-left X: ${rect[0]}\n  Absolute upper-left Y: ${rect[1]}\n  Width: ${rect[2]}\n  Height: ${rect[3]}\n  Map State: IsViewable\n`);
        if (cmd === "xprop" && args[0] === "-id") return ok("_NET_FRAME_EXTENTS(CARDINAL) = 0, 0, 0, 0\n");
        if (cmd === "wmctrl" && args[3] === "-e") {
          const [, x, y, w, h] = args[4].split(",").map(Number);
          rect = [x, y, w, h];
          return ok("");
        }
        return ok("");
      },
    },
  });

  await assert.rejects(x11Backend.set_window_frame({ window_id: -1, frame: { x: 0, y: 0, w: 100, h: 100 } }), (err) => err.code === "bad_args");
  await assert.rejects(x11Backend.set_window_frame({ window_id: 0, frame: { x: 0, y: 0, w: 0, h: 100 } }), (err) => err.code === "bad_args");
  await assert.rejects(x11Backend.set_window_frame({ window_id: 99, frame: { x: 0, y: 0, w: 100, h: 100 } }), (err) => err.code === "window_not_found");

  const moved = await x11Backend.set_window_frame({ window_id: 0, frame: { x: 120, y: 80, w: 700, h: 520 }, post_action_wait: "none" });
  assert.equal(moved.verified, true);
  assert.deepEqual(moved.before, { x: 10, y: 30, w: 500, h: 400 });
  assert.deepEqual(moved.after, { x: 120, y: 80, w: 700, h: 520 });

  delete process.env.DISPLAY;
  process.env.WAYLAND_DISPLAY = "wayland-1";
  process.env.XDG_SESSION_TYPE = "wayland";
  let swayRect = { x: 0, y: 0, width: 640, height: 480 };
  const swayCalls = [];
  const swayBackend = create({
    exec: {
      have: async () => true,
      run: async (cmd, args) => {
        swayCalls.push({ cmd, args });
        if (cmd === "hyprctl") return { code: 1, stdout: "", stderr: "" };
        if (cmd === "swaymsg" && args.includes("get_tree")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              type: "root",
              nodes: [{
                type: "output", name: "DP-1", current_workspace: "1", rect: { x: 0, y: 0, width: 1280, height: 800 },
                nodes: [{
                  type: "workspace", name: "1",
                  nodes: [{ type: "con", id: 42, pid: 101, app_id: "foot", name: "Term", visible: true, focused: true, rect: swayRect }],
                  floating_nodes: [],
                }],
              }],
            }),
            stderr: "",
          };
        }
        if (cmd === "swaymsg" && args[0] === "[con_id=42]") {
          swayRect = { x: 40, y: 50, width: 900, height: 600 };
          return { code: 0, stdout: "[]", stderr: "" };
        }
        return { code: 0, stdout: '{"human_readable":"1.9"}', stderr: "" };
      },
    },
  });
  const swayMoved = await swayBackend.set_window_frame({ window_id: 42, frame: { x: 40, y: 50, w: 900, h: 600 }, post_action_wait: "none" });
  assert.equal(swayMoved.verified, true);
  assert.deepEqual(swayMoved.after, { x: 40, y: 50, w: 900, h: 600 });
  assert.ok(swayCalls.some((c) => c.cmd === "swaymsg" && c.args[0] === "[con_id=42]" && c.args[1].includes("floating enable")));
});

test("linux-chromium handles Chromium SetProcessTitleFromCommandLine space-joined cmdline and linux settles transient X11 focus after click", async (t) => {
  x11Env(t);
  const procFs = {
    readFileSync(p) {
      if (p === "/proc/5556/cmdline") return "/opt/google/chrome/chrome --no-sandbox --remote-debugging-port=9222 about:blank\u0000";
      if (p === "/proc/net/tcp") {
        return "  sl local_address rem_address st tx rx tr tm retrnsmt uid timeout inode\n   0: 0100007F:2406 00000000:0000 0A 00:00 00:00 00 1000 0 98765 1 0\n";
      }
      if (p === "/proc/net/tcp6") return "  sl local_address rem_address st\n";
      throw new Error("ENOENT");
    },
    readdirSync(p) { return p === "/proc/5556/fd" ? ["9"] : []; },
    readlinkSync(p) { return p === "/proc/5556/fd/9" ? "socket:[98765]" : ""; },
  };
  assert.deepEqual(await discoverLinuxEndpoints(5556, null, { procFs }), ["http://127.0.0.1:9222"]);

  let snapCount = 0;
  const agent = makeFakeAgent((cmd) => {
    if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: false, atspi_ready: false };
    if (cmd === "x11_snapshot") {
      snapCount += 1;
      const active = snapCount === 2 ? null : "0x00800003";
      return {
        ok: true, has_ewmh: true, active, cursor: { x: 10, y: 10 }, display_size: { w: 1280, h: 800 },
        windows: [{ id: "0x00800003", pid: 4100, wm_class: "app.App", name: "app", comm: "app", title: "App", viewable: true, client: { x: 0, y: 0, w: 800, h: 600 }, extents: { left: 0, right: 0, top: 0, bottom: 0 }, frame: { x: 0, y: 0, w: 800, h: 600 }, transient_for: null, is_dialog: false }],
      };
    }
    return { ok: true };
  });
  const backend = create({
    exec: { have: async () => true, run: async () => ({ code: 1, stdout: "", stderr: "" }), startAgent: () => agent.link },
  });
  await backend.left_click({ target: { x: 100, y: 100 }, _step_pacing: "batched" });
  const typed = await backend.type({ text: "ok", _step_pacing: "batched" });
  assert.equal(typed.action_sent, true);
  assert.ok(snapCount >= 3);
  await backend.closeSession();
});

test("X11 binds the observed foreground window only with independent tree and window evidence", async (t) => {
  x11Env(t);
  const window = { id: "0x00000042", pid: 28, name: "editor", viewable: true, frame: { x: 5, y: 5, w: 300, h: 200 }, transient_for: null };
  const other = { ...window, id: "0x00000043", pid: 30, name: "other" };
  const windows = [window, other];
  let treePid = window.pid, active = window, stealFocus = false, keys = 0;
  const agent = makeFakeAgent((cmd) => {
    if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: true, atspi_ready: true };
    if (cmd === "x11_snapshot") return { ok: true, has_ewmh: true, active: active?.id, windows };
    if (cmd === "atspi_apps") return { ok: true, apps: [{ pid: 1, name: "shell" }, { pid: 28, name: "editor" }] };
    if (cmd === "atspi_walk") return { ok: true, found: true, name: "editor", elements: [], tree_pid: treePid };
    if (cmd === "atspi_popup") {
      if (stealFocus) active = other;
      return { ok: true, found: true, popup: null };
    }
    if (cmd === "x11_key") { keys++; return { ok: true }; }
    throw new Error(cmd);
  });
  const backend = create({ exec: {
    have: async (cmd) => cmd === "python3" || cmd === "xmodmap",
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    startAgent: () => agent.link,
  } });
  t.after(() => backend.closeSession());
  const state = await backend.get_app_state();
  const expected = state.auto_bound;
  assert.deepEqual(expected, { name: "editor", pid: 28, x11_window: window.id });
  assert.equal(state.tree_pid, undefined);
  assert.equal(agent.requests.find(r => r.cmd === "atspi_walk").body.app_name, "editor");
  await backend.key({ text: "Tab", expected });
  await assert.rejects(backend.type({ text: "√", expected }), /xdotool.*Unicode/);
  stealFocus = true;
  await assert.rejects(backend.key({ text: "Tab", expected }), { code: "window_not_active" });
  await assert.rejects(backend.type({ text: "wrong", expected }), { code: "window_not_active" });
  active = window;
  other.pid = 28;
  assert.equal((await backend.get_app_state()).auto_bound, undefined);
  other.pid = 30;
  treePid = 30;
  assert.equal((await backend.get_app_state()).auto_bound, undefined);
  other.name = "editor";
  await assert.rejects(backend.get_app_state(), { code: "input_owner_unknown" });
  active = null;
  await assert.rejects(backend.get_app_state(), { code: "input_owner_unknown" });
  assert.equal(keys, 1);
});

test("the helper displays the latest X11 observation without making it an input grant", async t => {
  const { handle, closeSession, controlStatus } = await import("../src/app-handler.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-observe-x11-"));
  const sessionId = "observed-x11";
  const settings = {
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "fake-backend.mjs"),
    CODEWHALE_CU_CONSENT: "standard",
    FAKE_BACKEND_CONTROL: path.join(dir, "control.json"),
    FAKE_BACKEND_CALLS: path.join(dir, "calls.jsonl"),
    FAKE_BACKEND_OWNER: "unknown",
  };
  const saved = Object.fromEntries(Object.keys(settings).map(k => [k, process.env[k]]));
  Object.assign(process.env, settings);
  t.after(async () => {
    await closeSession(sessionId, "local");
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const pid of [4242, 5050]) {
    const name = "Fixture" + pid;
    const observation = { name, auto_bound: { pid, name, x11_window: String(pid) }, elements: [] };
    fs.writeFileSync(settings.FAKE_BACKEND_CONTROL, JSON.stringify({ observation }));
    const r = await handle({ tool: "get_app_state", args: { app_ref: { name } } }, { sessionId });
    assert.equal(r.ok, true, JSON.stringify(r));
    const session = controlStatus().sessions.find(s => s.sessionId === sessionId);
    assert.equal(session.target.pid, pid);
    assert.equal(session.target.observedOnly, true);
  }
  const key = await handle({ tool: "key", args: { text: "return" } }, { sessionId });
  assert.equal(key.error?.code, "input_owner_unknown", JSON.stringify(key));
});

test("pinned Escape rechecks focus after dialog inspection and repeats stop without replay", async (t) => {
  x11Env(t);
  const editor = { id: "0x00000010", pid: 5, viewable: true, frame: { x: 5, y: 5, w: 50, h: 50 }, name: "edit", transient_for: null };
  const other = { ...editor, id: "0x00000011", pid: 6, name: "other" };
  const expected = { x11_window: editor.id, pid: editor.pid };
  let active = editor, probes = 0, sent = 0, fallback = false;
  const agent = makeFakeAgent((cmd, body) => {
    if (cmd === "ping") return { ok: true, x11: true, xtest: true, pyatspi: true, atspi_ready: true };
    if (cmd === "x11_snapshot") {
      if (++probes === 2) active = other;
      return { ok: true, has_ewmh: true, active: active.id, windows: [editor, other] };
    }
    if (cmd === "atspi_popup") return { ok: true, popup: null };
    if (cmd === "x11_key") {
      assert.deepEqual(body.expected, expected);
      assert.equal(body.repeat, 3);
      return fallback ? { ok: false, fallback: true } : { ok: false, code: "window_not_active", completed_repeats: 1 };
    }
    throw new Error(cmd);
  });
  const backend = create({ exec: {
    have: async (cmd) => ["python3", "xdotool"].includes(cmd),
    startAgent: () => agent.link,
    run: async (cmd, args) => {
      if (cmd === "xdotool") {
        assert.deepEqual(args.slice(0, 3), ["key", "--repeat", "1"]);
        sent++;
        active = other;
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  } });
  t.after(() => backend.closeSession());
  await assert.rejects(backend.key({ text: "Escape", expected }), { code: "window_not_active" });
  assert.equal(agent.requests.filter(r => r.cmd === "x11_key").length, 0);
  active = editor;
  for (fallback of [false, true]) {
    await assert.rejects(backend.key({ text: "ctrl+q", repeat: 3, expected }), {
      code: "window_not_active", requestDispatched: true, extra: { action_sent: true, completed_repeats: 1 },
    });
    assert.equal(sent, Number(fallback));
  }
});

test("XTest checks the pinned window and PID between repetitions", { skip: spawnSync("python3", ["--version"]).status !== 0 }, () => {
  const result = spawnSync("python3", ["-B", "-c", `
import runpy, sys
from types import SimpleNamespace
client = runpy.run_path(sys.argv[1])["X11Client"]
x = object.__new__(client)
events = []
# spawnSync supplies closed stdin. Simulate a live owner, then drop the
# pipe between repetitions and ensure the key has already been released.
closed = False
client.send_key.__globals__["input_pipe"] = lambda: SimpleNamespace(poll=lambda _: closed and events)
x.display = x.root = 1
x.ready = lambda: True
x._ensure_keymap = lambda: None
x.keymap = {97: (38, False)}
x.xlib = SimpleNamespace(XStringToKeysym=lambda s: 97, XFlush=lambda *_: None, XSync=lambda *_: None)
x.xtst = SimpleNamespace(XTestFakeKeyEvent=lambda d,k,v,t: events.append(v))
x._window_geometry = lambda wid: {"viewable": True, "w": 300, "h": 200}
for new_id, new_pid in ((17, 5), (16, 6)):
    events.clear()
    def prop(wid, name, length=4096):
        if name == "_NET_CLIENT_LIST_STACKING": return [16], 32
        if name == "_NET_ACTIVE_WINDOW": return [new_id if events else 16], 32
        return [new_pid if events else 5], 32
    x._get_prop = prop
    reply = x.send_key("a", repeat=3, delay_ms=0, expected={"x11_window": "0x00000010", "pid": 5})
    assert reply == {"ok": False, "code": "window_not_active", "completed_repeats": 1}, reply
    assert events == [1, 0], events
closed = True
events.clear()
reply = x.send_key("a", repeat=3, delay_ms=0)
assert reply["code"] == "cancelled" and reply["completed_repeats"] == 1
assert events == [1, 0], events
# No queued press after cancellation. Releasing a previously held key is always safe.
assert x.send_key("a", down_only=True)["action_sent"] is False
assert events == [1, 0], events
assert x.send_key("a", up_only=True)["ok"]
assert events == [1, 0, 0], events
# Disconnect as soon as the down event lands. The owner cleans up itself.
events.clear()
assert x.send_key("a", down_only=True)["action_sent"] is True
assert events == [1, 0], events
`, LINUX_AGENT], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
});

test("X11 document selection verifies a unique live window and activates it only once", async t => {
  x11Env(t);
  const first = { id: "0x0000002a", pid: 99, name: "editor", title: "One", viewable: true, frame: { x: 0, y: 0, w: 320, h: 300 }, transient_for: null };
  const second = { ...first, id: "0x0000002b", title: "Two" };
  const windows = [first, second];
  let active = first, pending = 0;
  const agent = makeFakeAgent((cmd, args) => {
    if (cmd === "ping") return { ok: true, x11: true, pyatspi: true, atspi_ready: true };
    if (cmd === "x11_snapshot") {
      if (pending && --pending === 0) active = second;
      return { ok: true, has_ewmh: true, windows, active: active.id };
    }
    if (cmd === "x11_activate_window") { pending = 2; return { ok: true }; }
    if (cmd === "atspi_walk") {
      assert.equal(args.window_title, second.title);
      assert.equal(args.pid, first.pid);
      return { ok: true, found: true, name: "editor", elements: [], tree_pid: args.pid };
    }
    if (cmd === "atspi_resolve") return { ok: true, found: true, element: { label: "Title" } };
    if (cmd === "atspi_action") {
      assert.equal(args.window_title, "Two");
      assert.equal(args.op, "get_value");
      return { ok: true, kind: "text", value: "Background" };
    }
    if (cmd === "atspi_apps") return { ok: true, apps: [{ name: "editor", pid: 99 }] };
    throw Error(cmd);
  });
  const backend = create({ exec: {
    have: async cmd => cmd === "python3", run: async () => ({ code: 0, stdout: "", stderr: "" }),
    startAgent: () => agent.link,
  } });
  t.after(() => backend.closeSession());
  const target = { app_ref: { name: "editor" }, window_id: 43 };
  const state = await backend.get_app_state(target);
  assert.equal(state.auto_bound, undefined);
  assert.equal(state.window_pin.title, "Two");
  const pinned = { ...target, window_pin: state.window_pin, path: [1], read_only: true };
  assert.equal((await backend.resolve_element(pinned)).element.label, "Title");
  assert.equal((await backend.get_value({ target: pinned })).value, "Background");
  await assert.rejects(backend.resolve_element({ ...pinned, read_only: false }), { code: "window_not_active" });
  await assert.rejects(backend.set_value({ target: pinned, value: "Changed" }), { code: "window_not_active" });
  assert.equal(active, first);
  await assert.rejects(backend.open_application({ name: "editor", window_id: 43 }), { code: "bad_args" });
  const opened = await backend.open_application({ name: "editor", window_id: 43, activate: true });
  assert.equal(opened.launched, false);
  assert.equal(opened.resolved.x11_window, second.id);
  assert.equal(agent.requests.filter(r => r.cmd === "x11_activate_window").length, 1);
  assert.equal((await backend.get_app_state(target)).auto_bound.pid, 99);
  windows.push({ ...second, id: "0x0000002c", title: "Confirm", transient_for: second.id, is_dialog: true });
  await assert.rejects(backend.get_app_state(target), { code: "window_blocked_by_dialog" });
  windows.pop();
  second.title = first.title;
  await assert.rejects(backend.get_app_state(target), { code: "window_not_found" });
  second.title = "Another";
  await assert.rejects(backend.get_app_state({ ...target, window_pin: state.window_pin }), { code: "window_not_found" });
  windows.pop();
  await assert.rejects(backend.get_app_state(target), { code: "window_not_found" });
});

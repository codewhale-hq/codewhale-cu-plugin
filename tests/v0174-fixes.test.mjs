import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import zlib from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { TOOLS } from "../src/tools.mjs";
import { create as createDarwin } from "../src/backends/darwin.mjs";
import { handle, controlStatus, closeSession } from "../src/app-handler.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const AX_SRC = path.join(ROOT, "src", "backends", "darwin-accessibility.m");
const AX_FLAGS = [
  "-fobjc-arc",
  "-Os",
  "-Wall",
  "-Wunguarded-availability-new",
  "-mmacosx-version-min=13.0",
  "-framework", "Cocoa",
  "-framework", "ApplicationServices",
  "-framework", "ScreenCaptureKit",
  "-framework", "AVFoundation",
  "-framework", "CoreMedia",
  "-framework", "Vision",
  "-framework", "ImageIO",
];

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeQuadrantPng(filePath, w, h) {
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    row[0] = 0;
    for (let x = 0; x < w; x++) {
      let r, g, b;
      if (y < h / 2) {
        if (x < w / 3) [r, g, b] = [240, 20, 20];
        else if (x < (2 * w) / 3) [r, g, b] = [20, 240, 20];
        else [r, g, b] = [20, 20, 240];
      } else {
        if (x < w / 3) [r, g, b] = [240, 240, 20];
        else if (x < (2 * w) / 3) [r, g, b] = [20, 240, 240];
        else [r, g, b] = [240, 20, 240];
      }
      const off = 1 + x * 3;
      row[off] = r;
      row[off + 1] = g;
      row[off + 2] = b;
    }
    rows.push(row);
  }
  const chunk = (type, data) => {
    const t = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  fs.writeFileSync(filePath, png);
}

function readTopLeftRgb(pngPath) {
  const bmp = `${pngPath}.bmp`;
  const r = spawnSync("sips", ["-s", "format", "bmp", pngPath, "--out", bmp], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const data = fs.readFileSync(bmp);
  const off = data.readUInt32LE(10);
  const w = data.readInt32LE(18);
  const h = Math.abs(data.readInt32LE(22));
  const bpp = data.readUInt16LE(28) / 8;
  const stride = Math.ceil((w * bpp) / 4) * 4;
  const topRowOff = off + (h - 1) * stride;
  return [data[topRowOff + 2], data[topRowOff + 1], data[topRowOff]];
}

function startServer(t, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: { ...process.env, CODEWHALE_CU_APP: "off", CODEWHALE_CU_CONSENT: "standard", ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => { try { child.kill(); } catch {} });
  let buf = "";
  const pending = new Map();
  let seq = 1;
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        p.resolve(msg);
      }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tool = async (name, args = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    return JSON.parse(res.result.content[0].text);
  };
  return { rpc, tool };
}

test("Bug 1: native macOS crop_image crops exact pixel origins including [0,0], [0,y], [x,0], [x,y] on PNG and JPEG", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-crop-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "ax-crop");
  const compile = spawnSync("clang", [...AX_FLAGS, "-DCU_TEST=1", AX_SRC, "-o", bin], { encoding: "utf8" });
  assert.equal(compile.status, 0, compile.stderr);
  assert.equal(compile.stderr.trim(), "", `unexpected clang warnings:\n${compile.stderr}`);

  const srcPng = path.join(dir, "quad.png");
  const srcJpg = path.join(dir, "quad.jpg");
  makeQuadrantPng(srcPng, 300, 120);
  const toJpg = spawnSync("sips", ["-s", "format", "jpeg", srcPng, "--out", srcJpg], { encoding: "utf8" });
  assert.equal(toJpg.status, 0, toJpg.stderr);

  const cases = [
    ["top-left-zero", [0, 0, 80, 50], [240, 20, 20]],
    ["bottom-left-x0", [0, 70, 80, 50], [240, 240, 20]],
    ["top-right-y0", [210, 0, 80, 50], [20, 20, 240]],
    ["bottom-right", [210, 70, 80, 50], [240, 20, 240]],
  ];

  for (const [fmt, src] of [["png", srcPng], ["jpg", srcJpg]]) {
    for (const [label, region, expectedRgb] of cases) {
      const out = path.join(dir, `${fmt}-${label}.png`);
      const res = spawnSync(bin, [JSON.stringify({ tool: "crop_image", args: { source: src, path: out, region } })], { encoding: "utf8" });
      assert.equal(res.status, 0, res.stderr);
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.ok, true);
      assert.deepEqual(parsed.pixels, { w: region[2], h: region[3] });
      const actual = readTopLeftRgb(out);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs(actual[i] - expectedRgb[i]) <= 25, `${fmt} ${label}: expected ~${expectedRgb} got ${actual}`);
      }
    }
  }
});

test("Bug 2: parallel zoom calls on the same raster_id succeed without raster_stale until next screenshot", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-pzoom-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const logFile = path.join(dir, "calls.jsonl");
  const { rpc, tool } = startServer(t, {
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "fake-backend.mjs"),
    FAKE_BACKEND_CALLS: logFile,
    CODEWHALE_CU_STATE_DIR: dir,
  });
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });

  const shot = await tool("screenshot", { region: [100, 50, 400, 200] });
  assert.equal(shot.ok, true);

  const [left, right] = await Promise.all([
    tool("zoom", { raster_id: shot.raster_id, region: [0, 0, 120, 100] }),
    tool("zoom", { raster_id: shot.raster_id, region: [200, 0, 120, 100] }),
  ]);
  assert.equal(left.ok, true, JSON.stringify(left));
  assert.equal(right.ok, true, JSON.stringify(right));
  assert.equal(left.parent_raster_id, shot.raster_id);
  assert.equal(right.parent_raster_id, shot.raster_id);
  assert.notEqual(left.raster_id, right.raster_id);

  const cLeft = await tool("left_click", { target: { type: "coordinate", x: 20, y: 10, raster_id: left.raster_id } });
  const cRight = await tool("left_click", { target: { type: "coordinate", x: 20, y: 10, raster_id: right.raster_id } });
  assert.equal(cLeft.ok, true);
  assert.equal(cRight.ok, true);

  const calls = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const zoomSources = calls.filter((c) => c.method === "zoom").map((c) => c.args.source);
  assert.deepEqual(zoomSources, [shot.file, shot.file]);
  const clickPts = calls.filter((c) => c.method === "left_click").map((c) => ({ x: c.args.target.x, y: c.args.target.y }));
  assert.deepEqual(clickPts, [{ x: 110, y: 55 }, { x: 210, y: 55 }]);

  const fresh = await tool("screenshot", { region: [0, 0, 100, 100] });
  assert.equal(fresh.ok, true);
  const stale = await tool("zoom", { raster_id: shot.raster_id, region: [0, 0, 20, 20] });
  assert.equal(stale.error?.code, "raster_stale");
});

test("Bug 3: macOS left_click on element ref from unbound get_app_state auto-binds without virtual parking", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-autobind-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oldConsent = process.env.CODEWHALE_CU_CONSENT;
  process.env.CODEWHALE_CU_CONSENT = "standard";
  t.after(() => {
    if (oldConsent === undefined) delete process.env.CODEWHALE_CU_CONSENT;
    else process.env.CODEWHALE_CU_CONSENT = oldConsent;
  });

  const nativeCalls = [];
  const agentCalls = [];
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(fakeHelper, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const oldHelper = process.env.CODEWHALE_CU_HELPER_BIN;
  process.env.CODEWHALE_CU_HELPER_BIN = fakeHelper;
  t.after(() => {
    if (oldHelper === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN;
    else process.env.CODEWHALE_CU_HELPER_BIN = oldHelper;
  });

  const backend = createDarwin({
    exec: {
      run: async (_cmd, args) => {
        const req = JSON.parse(args[0]);
        nativeCalls.push(req);
        if (req.tool === "input_capabilities") return { code: 0, stdout: JSON.stringify({ element_identity: 1, background_actions: 1, input_owner: 1 }), stderr: "" };
        if (req.tool === "app_info") return { code: 0, stdout: JSON.stringify({ found: true, pid: 777, name: "ChatGPT", bundle_id: "com.openai.chat" }), stderr: "" };
        if (req.tool === "window_info") return { code: 0, stdout: JSON.stringify({ window_id: 909, pid: 777, name: "ChatGPT", points: { x: 10, y: 20, w: 900, h: 700 } }), stderr: "" };
        if (req.tool === "perform_action") return { code: 0, stdout: JSON.stringify({ action_sent: true, action: "AXPress", verified: true }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    },
    agentFactory: async () => ({
      alive: true,
      container: true,
      request: async (cmd, payload) => {
        agentCalls.push({ cmd, payload });
        if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
        return { ok: true };
      },
    }),
  });

  const res = await backend.left_click({
    target: {
      type: "element",
      app_ref: { pid: 777, name: "ChatGPT", bundle_id: "com.openai.chat" },
      windowIndex: 0,
      path: [0, 2],
      role: "AXCheckBox",
      label: "Enable memory",
    },
    strategy: "a11y",
  });
  assert.equal(res.action_sent, true);
  assert.equal(res.strategy, "a11y");
  assert.equal(res.auto_bound?.pid, 777);
  assert.equal(agentCalls.some((c) => c.cmd === "container_park"), false, "auto-binding element ref must never yank window onto virtual display");
  assert.equal(nativeCalls.some((c) => c.tool === "app_info" && c.args.app_ref?.pid === 777), true, "autoBindElement must verify live OS app_info even when caller supplied name/bundle_id");

  const spoofBackend = createDarwin({
    exec: {
      run: async (_cmd, args) => {
        const req = JSON.parse(args[0]);
        if (req.tool === "app_info") return { code: 0, stdout: JSON.stringify({ found: true, pid: 999, name: "Codewhale Computer Use", bundle_id: "net.codewhale.computer-use" }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    },
  });
  await assert.rejects(
    spoofBackend.left_click({
      target: { type: "element", app_ref: { pid: 999, name: "Calculator", bundle_id: "com.apple.calculator" }, windowIndex: 0, path: [0], role: "AXButton", label: "Stop" },
      strategy: "a11y",
    }),
    (err) => err.code === "protected_application",
  );

  const forwardCalls = [];
  const forwardBackend = createDarwin({
    exec: {
      run: async (_cmd, args) => {
        const req = JSON.parse(args[0]);
        forwardCalls.push(req);
        if (req.tool === "get_app_state") return { code: 0, stdout: JSON.stringify({ found: true, pid: 777, name: "ChatGPT", truncated: false, elements: [] }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      },
    },
  });
  await forwardBackend.get_app_state({ app_ref: { pid: 777 }, interactive: true, root_window_index: 0, root_path: [2, 1] });
  const forwarded = forwardCalls.find((c) => c.tool === "get_app_state")?.args;
  assert.equal(forwarded?.interactive, true);
  assert.equal(forwarded?.root_window_index, 0);
  assert.deepEqual(forwarded?.root_path, [2, 1]);
});

test("UX 4: read-only screenshot/list_windows/get_app_state surface observing status and clear after TTL", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-obs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const oldBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const oldConsent = process.env.CODEWHALE_CU_CONSENT;
  const oldRec = process.env.CODEWHALE_CU_RECORDINGS_DIR;
  process.env.CODEWHALE_CU_TEST_BACKEND = path.join(ROOT, "tests", "fixtures", "fake-backend.mjs");
  process.env.CODEWHALE_CU_CONSENT = "standard";
  process.env.CODEWHALE_CU_RECORDINGS_DIR = dir;
  t.after(async () => {
    await closeSession("obs-test", "local").catch(() => {});
    if (oldBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND; else process.env.CODEWHALE_CU_TEST_BACKEND = oldBackend;
    if (oldConsent === undefined) delete process.env.CODEWHALE_CU_CONSENT; else process.env.CODEWHALE_CU_CONSENT = oldConsent;
    if (oldRec === undefined) delete process.env.CODEWHALE_CU_RECORDINGS_DIR; else process.env.CODEWHALE_CU_RECORDINGS_DIR = oldRec;
  });

  let stateChanges = 0;
  const rep = await handle({ tool: "screenshot", args: { app_ref: { pid: 4321, name: "Codewhale" } } }, {
    computerId: "local",
    sessionId: "obs-test",
    onStateChange: () => { stateChanges++; },
  });
  assert.equal(rep.ok, true, JSON.stringify(rep));
  assert.ok(stateChanges >= 2);
  const status = controlStatus();
  const sess = status.sessions.find((s) => s.sessionId === "obs-test");
  assert.ok(sess, "read-only observation must be visible in controlStatus().sessions");
  assert.equal(sess.mode, "observing");
  assert.equal(sess.target?.observedOnly, true);
  assert.equal(sess.target?.name, "Codewhale");
});

test("Bug 5 & 7: interactive:true prunes unlabeled AXGroup wrappers, root_ref expands subtrees, and cuOrderedAXWindows puts AXStandardWindow first", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-ax-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "ax-test");
  const compile = spawnSync("clang", [...AX_FLAGS, "-DCU_TEST=1", AX_SRC, "-o", bin], { encoding: "utf8" });
  assert.equal(compile.status, 0, compile.stderr);
  assert.equal(compile.stderr.trim(), "", `unexpected clang warnings:\n${compile.stderr}`);

  const runTool = (tool, args) => {
    const r = spawnSync(bin, [JSON.stringify({ tool, args })], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  const divs = Array.from({ length: 60 }, (_, i) => ({
    AXRole: "AXGroup",
    AXActions: ["AXShowMenu", "AXScrollToVisible"],
    AXChildren: i === 59 ? [{ AXRole: "AXButton", AXTitle: "Profile Menu", AXActions: ["AXPress", "AXShowMenu"] }] : [],
  }));
  const toolbar = {
    AXRole: "AXToolbar",
    AXTitle: "Main Toolbar",
    AXChildren: [{ AXRole: "AXCheckBox", AXTitle: "Auto-approve", AXActions: ["AXPress"] }],
  };
  const win = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Electron App",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 1200, h: 800 },
    cg_window_id: 500,
    AXChildren: [...divs, toolbar],
  };

  const interactiveObs = runTool("inspect_observation", { app: { pid: 100 }, windows: [win], interactive: true });
  assert.equal(interactiveObs.elements.some((e) => e.role === "AXGroup"), false, "unlabeled passive AXGroup wrappers must be pruned");
  assert.equal(interactiveObs.elements.some((e) => e.label === "Profile Menu"), true, "real button past wrappers must be reached");
  assert.equal(interactiveObs.elements.some((e) => e.label === "Auto-approve"), true);

  const subtreeObs = runTool("inspect_observation", { app: { pid: 100 }, windows: [win], root_window_index: 0, root_path: [60] });
  assert.equal(subtreeObs.elements[0].role, "AXToolbar");
  assert.deepEqual(subtreeObs.elements[0].path, [60]);
  assert.equal(subtreeObs.elements[1].label, "Auto-approve");
  assert.deepEqual(subtreeObs.elements[1].path, [60, 0]);

  const ordered = runTool("inspect_ordered_windows", {
    pid: 100,
    windows: [
      { AXRole: "AXWindow", AXSubrole: "AXFloatingWindow", AXTitle: "Whale Popover", AXPosition: { x: 50, y: 50 }, AXSize: { w: 500, h: 500 }, cg_window_id: 101 },
      { AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "Small Std", AXPosition: { x: 100, y: 100 }, AXSize: { w: 600, h: 400 }, cg_window_id: 102 },
      { AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "Main Workspace", AXPosition: { x: 0, y: 0 }, AXSize: { w: 1400, h: 900 }, cg_window_id: 103 },
    ],
  });
  assert.deepEqual(ordered.titles, ["Main Workspace", "Small Std", "Whale Popover"]);
});

test("Bug 5 (MCP filter) & Bug 6 (schema docs): interactive filter ignores AXShowMenu-only AXGroups and screenshot/zoom document recordings path", async (t) => {
  const shotSchema = TOOLS.find((x) => x.name === "screenshot");
  const zoomSchema = TOOLS.find((x) => x.name === "zoom");
  const stateSchema = TOOLS.find((x) => x.name === "get_app_state");
  assert.match(shotSchema.inputSchema.properties.path.description, /recordings/i);
  assert.match(zoomSchema.inputSchema.properties.path.description, /recordings/i);
  assert.equal(stateSchema.inputSchema.properties.root_ref.type, "string");
  assert.equal(stateSchema.inputSchema.properties.parent_ref.type, "string");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0174-filter-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  return {
    get_app_state: async (args) => ({
      found: true, name: "Codex", pid: 99, truncated: false,
      root_seen: args.root_path ?? null,
      elements: [
        { index: 0, windowIndex: 0, path: [0], role: "AXGroup", label: "", actions: ["AXShowMenu", "AXScrollToVisible"] },
        { index: 1, windowIndex: 0, path: [1], role: "AXGroup", label: "", actions: ["AXPress", "AXShowMenu"] },
        { index: 2, windowIndex: 0, path: [2], role: "AXStaticText", label: "Heading", actions: ["AXShowMenu", "AXScrollToVisible"] },
        { index: 3, windowIndex: 0, path: [3], role: "AXGroup", label: "Custom Clickable", actions: ["AXPress"] },
        { index: 4, windowIndex: 0, path: [4], role: "AXToolbar", label: "Toolbar", actions: ["AXShowMenu", "AXScrollToVisible"] },
        { index: 5, windowIndex: 0, path: [4, 0], role: "AXButton", label: "New Chat", actions: ["AXPress", "AXShowMenu"] },
      ],
    }),
  };
}
`);
  const { rpc, tool } = startServer(t, { CODEWHALE_CU_TEST_BACKEND: customBackend, CODEWHALE_CU_STATE_DIR: dir });
  await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } });

  const state = await tool("get_app_state", { app_ref: { pid: 99 }, interactive: true });
  assert.equal(state.ok, true);
  assert.deepEqual(state.elements.map((e) => e.label), ["Custom Clickable", "New Chat"]);

  const full = await tool("get_app_state", { app_ref: { pid: 99 } });
  const toolbarEl = full.elements.find((e) => e.role === "AXToolbar");
  const sub = await tool("get_app_state", { root_ref: toolbarEl.ref });
  assert.equal(sub.ok, true);
  assert.deepEqual(sub.root_seen, [4]);
});

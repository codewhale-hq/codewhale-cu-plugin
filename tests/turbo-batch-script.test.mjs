import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn } from "node:child_process";
import { formatMarkdownTree, formatMarkdownDiff } from "../src/observation-format.mjs";
import { TurnTracker, planFastForward, buildFfmpegFastForwardFilter } from "../src/recordings.mjs";
import { redactCall } from "../src/trajectory.mjs";
import { attestParams, hostKeysLine } from "./fixtures/host-decision.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

function createTurboMockBackend(filePath, stateFile, logFile) {
  const code = `
import fs from "node:fs";
import path from "node:path";

const STATE_FILE = ${JSON.stringify(stateFile)};
const LOG_FILE = ${JSON.stringify(logFile)};

function loadState() {
  return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
}
function saveState(st) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(st));
}
function log(entry) {
  fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + "\\n");
}

export function create() {
  return {
    async list_apps() {
      return { apps: [{ pid: 555, name: "DemoApp", bundle_id: "com.demo.app", frontmost: true }] };
    },
    async open_application(args) {
      log({ method: "open_application", args });
      return { ok: true, resolved: { pid: 555, name: args.name || "DemoApp", bundle_id: "com.demo.app" } };
    },
    async get_app_state(args) {
      const st = loadState();
      st.stateCalls = (st.stateCalls || 0) + 1;
      if (st.delayedAppearAt && st.stateCalls >= st.delayedAppearAt && !st.elements.some((e) => e.label === "Delayed Submit")) {
        const idx = st.elements.length;
        st.elements.push({
          index: idx, windowIndex: 0, path: [0, idx], role: "AXButton", label: "Delayed Submit",
          position: { x: 400, y: 300 }, size: { w: 120, h: 36 }, actions: ["AXPress"],
        });
      }
      saveState(st);
      log({ method: "get_app_state", args, call: st.stateCalls });
      return { found: true, name: "DemoApp", pid: 555, bundle_id: "com.demo.app", truncated: false, elements: st.elements };
    },
    async resolve_element(req) {
      const st = loadState();
      const target = req.target ?? req;
      const hit = st.elements.find((e) => (
        (Array.isArray(target.path) && JSON.stringify(e.path) === JSON.stringify(target.path))
        || (target.index !== undefined && e.index === target.index)
      ));
      if (!hit) return { found: false, element: null, reason: "element_not_found" };
      return { found: true, element: { ...hit, center: { x: (hit.position?.x ?? 10) + 10, y: (hit.position?.y ?? 10) + 10 } } };
    },
    async left_click(args) {
      const st = loadState();
      log({ method: "left_click", args });
      if (st.failStaleOnce) {
        st.failStaleOnce = false;
        saveState(st);
        const err = new Error("element_stale: changed");
        err.code = "element_stale";
        throw err;
      }
      if (st.emitNewWindowOnClick) {
        st.emitNewWindowOnClick = false;
        saveState(st);
        return { ok: true, action_sent: true, window_changes: { new_windows: [{ id: 900, title: "Confirm Modal" }] } };
      }
      if (args.target?.label === "Open Modal") {
        const idx = st.elements.length;
        st.elements.push({
          index: idx, windowIndex: 0, path: [0, idx], role: "AXStaticText", label: "Modal Ready", value: "Ready",
          position: { x: 200, y: 200 }, size: { w: 120, h: 24 }, actions: [],
        });
        saveState(st);
      }
      return { ok: true, action_sent: true, clicked: args.target?.label ?? args.target };
    },
    async mouse_move(args) {
      log({ method: "mouse_move", args });
      return { ok: true, action_sent: true };
    },
    async type(args) {
      const st = loadState();
      log({ method: "type", args });
      const field = st.elements.find((e) => e.role === "AXTextField");
      if (field) field.value = (field.value || "") + String(args.text || "");
      saveState(st);
      return { ok: true, action_sent: true, verified: true };
    },
    async key(args) {
      log({ method: "key", args });
      return { ok: true, action_sent: true };
    },
    async focus(args) {
      log({ method: "focus", args });
      return { ok: true, action_sent: false };
    },
    async scroll(args) {
      log({ method: "scroll", args });
      return { ok: true, action_sent: true };
    },
    async set_value(args) {
      const st = loadState();
      log({ method: "set_value", args });
      const el = st.elements.find((e) => e.index === args.target?.index);
      if (el) el.value = args.value;
      saveState(st);
      return { ok: true, action_sent: true, verified: true, value: args.value };
    },
    async recordingStart(args) {
      const st = loadState();
      const id = "rec-" + ((st.recSeq || 0) + 1);
      st.recSeq = (st.recSeq || 0) + 1;
      const file = path.join(path.dirname(STATE_FILE), id + ".mp4");
      fs.writeFileSync(file, Buffer.from("mp4-bytes"));
      st.activeRec = { id, file };
      saveState(st);
      log({ method: "recordingStart", args, id });
      return { ok: true, id, file, running: true };
    },
    async recordingStop(args) {
      const st = loadState();
      const file = st.activeRec?.file ?? path.join(path.dirname(STATE_FILE), args.id + ".mp4");
      st.activeRec = null;
      saveState(st);
      log({ method: "recordingStop", args });
      return { ok: true, id: args.id, file, durationSec: 12, bytes: 9 };
    },
  };
}
`;
  fs.writeFileSync(filePath, code);
}

function startMcpServer(t, extraEnv = {}) {
  const child = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_APPROVAL: "standard",
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.write(hostKeysLine());
  t.after(() => { try { child.kill("SIGTERM"); } catch {} });
  let buf = "";
  const pending = new Map();
  let seq = 1;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = seq++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timeout: ${method}`)); }, 20_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) })}\n`);
  });
  const tool = async (name, args = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    return JSON.parse(res.result.content[0].text);
  };
  return { rpc, tool };
}

test("a caller budget includes queueing, without letting a successor overtake an active call", async t => {
  const { rpc } = startMcpServer(t);
  const order = [];
  const call = (seconds, budget) => rpc("tools/call", {
    name: "wait", arguments: { seconds }, _meta: { "codewhale/timeout_ms": budget },
  }).then(reply => {
    order.push(seconds);
    return JSON.parse(reply.result.content[0].text);
  });
  const [first, expired, last] = await Promise.all([call(.5, 5000), call(.2, 60), call(.01, 5000)]);
  assert.deepEqual(order, [.2, .5, .01]);
  assert.ok(first.ok && last.ok);
  assert.equal(expired.error.code, "caller_timeout");
  assert.equal(expired.action_sent, false);
});

test("the shorter caller or batch deadline preserves acknowledgements and skips subsequent work", async t => {
  const { rpc } = startMcpServer(t);
  const init = await rpc("initialize", { capabilities: {} });
  // Strict MCP clients require an object for each experimental capability.
  assert.deepEqual(init.result.capabilities.experimental["codewhale/timeout_ms"], {});
  for (const value of Object.values(init.result.capabilities.experimental)) {
    assert.ok(value && typeof value === "object" && !Array.isArray(value));
  }
  const run = (caller, batch) => rpc("tools/call", {
    name: "run_actions", _meta: { "codewhale/timeout_ms": caller },
    arguments: { timeout_ms: batch, steps: [.01, 4, .01].map(seconds => ({ tool: "wait", args: { seconds } })) },
  });
  assert.equal((await run(0, 500)).error.code, -32602);
  for (const [caller, batch, expected] of [[350, 5000, "caller_timeout"], [5000, 350, "batch_timeout"]]) {
    const response = await run(caller, batch);
    const body = JSON.parse(response.result.content[0].text);
    assert.equal(body.error.code, expected);
    assert.equal(body.completed_steps, 1);
    assert.equal(body.attempted_steps, 2);
    assert.equal(body.action_sent, false);
    assert.equal(body.outcome_unknown, false);
  }
});

test("observation-format renders compact markdown trees, collapses wrappers, and computes +/-/~ diffs", () => {
  const raw = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "Editor", position: { x: 0, y: 0 }, size: { w: 1200, h: 800 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXGroup", label: "", position: { x: 0, y: 0 }, size: { w: 1200, h: 800 }, actions: ["AXShowMenu"] },
    { index: 2, windowIndex: 0, path: [0, 0], role: "AXButton", label: "Add attachment", position: { x: 1634, y: 754 }, size: { w: 35, h: 36 }, actions: ["AXPress"] },
    { index: 3, windowIndex: 0, path: [0, 1], role: "AXTextField", label: "Message", value: "Draft", focused: true, position: { x: 200, y: 750 }, size: { w: 400, h: 36 }, actions: ["AXPress"] },
  ];
  const md = formatMarkdownTree(raw, { rawElements: raw, stateId: "s-0123456789abcdef-1" });
  assert.equal(md.collapsed, 1);
  assert.equal(md.count, 3);
  assert.match(md.markdown, /- \[0\] Window "Editor" \(0,0 1200×800\) \[s-0123456789abcdef-1:0\]/);
  assert.match(md.markdown, /  - \[2\] Button "Add attachment" \(1634,754 35×36\) \[s-0123456789abcdef-1:2\]/);
  assert.match(md.markdown, /  - \[3\] TextField "Message" val="Draft" \(focused\)/);

  const next = [
    raw[0],
    raw[1],
    { ...raw[3], value: "Sent!" },
    { index: 4, windowIndex: 0, path: [0, 2], role: "AXStaticText", label: "Delivered", position: { x: 200, y: 700 }, size: { w: 80, h: 20 }, actions: [] },
  ];
  const diff = formatMarkdownDiff(raw, next, { rawElements: next, stateId: "s-0123456789abcdef-2" });
  assert.equal(diff.added, 1);
  assert.equal(diff.changed, 1);
  assert.equal(diff.removed, 1);
  assert.equal(diff.unchanged, 1);
  assert.match(diff.diff, /\+ \[4\] StaticText "Delivered"/);
  assert.match(diff.diff, /~ \[3\] TextField "Message" val="Sent!"/);
  assert.match(diff.diff, /- \[2\] Button "Add attachment"/);
});

test("TurnTracker, planFastForward, and buildFfmpegFastForwardFilter plan speedup and trim segments accurately", () => {
  const tracker = new TurnTracker(1000);
  const s1 = tracker.begin("click", 2000);
  tracker.end(s1, 2500);
  const s2 = tracker.begin("type", 8000);
  tracker.end(s2, 9000);
  const snap = tracker.snapshot(15000);
  assert.equal(snap.turns.length, 2);
  assert.equal(snap.duration_ms, 14000);
  assert.deepEqual(snap.turns[0], { tool: "click", start_ms: 1000, end_ms: 1500 });
  assert.deepEqual(snap.turns[1], { tool: "type", start_ms: 7000, end_ms: 8000 });

  const speedup = planFastForward(snap.turns, 14000, { mode: "speedup" });
  assert.equal(speedup.mode, "speedup");
  assert.ok(speedup.dead_air_ms > 5000);
  assert.ok(speedup.saved_ms > 4000);
  assert.equal(speedup.segments.filter((s) => s.kind === "keep").length, 2);
  assert.equal(speedup.segments.filter((s) => s.kind === "skip").length, 2);
  const ffSpeed = buildFfmpegFastForwardFilter(speedup.segments);
  assert.match(ffSpeed, /trim=start=/);
  assert.match(ffSpeed, /\(PTS-STARTPTS\)\//);
  assert.match(ffSpeed, /concat=n=4:v=1:a=0\[vout\]$/);

  const trimmed = planFastForward(snap.turns, 14000, { mode: "trim" });
  assert.equal(trimmed.mode, "trim");
  assert.equal(trimmed.segments.filter((s) => s.kind === "skip").every((s) => s.output_ms === 0), true);
  const ffTrim = buildFfmpegFastForwardFilter(trimmed.segments);
  assert.match(ffTrim, /concat=n=2:v=1:a=0\[vout\]$/);
});

test("MCP markdown observations, <=1px interactive filter, 64-step run_actions, polling find, expect checks, stale-ref recovery, modal detection, and recording turns sidecar", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-turbo-mcp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const baseElements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "DemoApp", position: { x: 0, y: 0 }, size: { w: 1200, h: 800 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXGroup", label: "", position: { x: 0, y: 0 }, size: { w: 1200, h: 800 }, actions: ["AXShowMenu"] },
    { index: 2, windowIndex: 0, path: [0, 0], role: "AXButton", label: "Save", position: { x: 100, y: 100 }, size: { w: 80, h: 32 }, actions: ["AXPress"] },
    { index: 3, windowIndex: 0, path: [0, 1], role: "AXButton", label: "Save As", position: { x: 200, y: 100 }, size: { w: 90, h: 32 }, actions: ["AXPress"] },
    { index: 4, windowIndex: 0, path: [0, 2], role: "AXButton", label: "Item", position: { x: 100, y: 160 }, size: { w: 80, h: 32 }, actions: ["AXPress"] },
    { index: 5, windowIndex: 0, path: [0, 3], role: "AXButton", label: "Item", position: { x: 200, y: 160 }, size: { w: 80, h: 32 }, actions: ["AXPress"] },
    { index: 6, windowIndex: 0, path: [0, 4], role: "AXTextField", label: "Prompt", value: "", focused: true, position: { x: 100, y: 220 }, size: { w: 300, h: 36 }, actions: ["AXPress"] },
    { index: 7, windowIndex: 0, path: [0, 5], role: "AXButton", label: "Open Modal", position: { x: 100, y: 280 }, size: { w: 100, h: 32 }, actions: ["AXPress"] },
    { index: 8, windowIndex: 0, path: [0, 6], role: "AXButton", label: "Collapsed Zero", position: { x: 0, y: 0 }, size: { w: 0, h: 20 }, actions: ["AXPress"] },
    { index: 9, windowIndex: 0, path: [0, 7], role: "AXButton", label: "Focused 1px", focused: true, position: { x: 0, y: 0 }, size: { w: 1, h: 1 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements: baseElements, stateCalls: 0 }));
  createTurboMockBackend(backendFile, stateFile, logFile);

  const { rpc, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_RECORDINGS_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  const jsonDef = await tool("get_app_state", { interactive: true });
  assert.equal(jsonDef.ok, true);
  assert.ok(Array.isArray(jsonDef.elements));
  assert.equal(jsonDef.elements.some((e) => e.label === "Collapsed Zero"), false);
  assert.equal(jsonDef.elements.some((e) => e.label === "Focused 1px"), true);

  const fullDef = await tool("get_app_state", { interactive: true, detail: "full" });
  assert.equal(fullDef.elements.some((e) => e.label === "Collapsed Zero"), true);

  const md1 = await tool("get_app_state", { format: "markdown" });
  assert.equal(md1.ok, true);
  assert.equal(md1.format, "markdown");
  assert.equal(md1.elements, undefined);
  assert.equal(typeof md1.tree_markdown, "string");
  assert.match(md1.tree_markdown, /Button "Save"/);
  assert.ok(md1.collapsed_wrappers >= 1);

  const stNow = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stNow.elements.push({ index: 10, windowIndex: 0, path: [0, 8], role: "AXButton", label: "New Pill", position: { x: 400, y: 100 }, size: { w: 70, h: 28 }, actions: ["AXPress"] });
  fs.writeFileSync(stateFile, JSON.stringify(stNow));

  const mdDiff = await tool("get_app_state", { format: "markdown", since: "latest" });
  assert.equal(mdDiff.ok, true);
  assert.equal(mdDiff.delta, true);
  assert.equal(mdDiff.elements, undefined);
  assert.equal(mdDiff.tree_markdown, undefined);
  assert.match(mdDiff.tree_diff, /\+ \[10\] Button "New Pill"/);

  const tooMany = await tool("run_actions", { steps: Array.from({ length: 65 }, () => ({ key: { text: "tab" } })) });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.error.code, "bad_args");
  assert.equal(tooMany.plan_valid, false);

  const batch64 = await tool("run_actions", { steps: Array.from({ length: 64 }, () => ({ key: { text: "tab" } })) });
  assert.equal(batch64.ok, true);
  assert.equal(batch64.completed_steps, 64);

  const stDelay = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stDelay.stateCalls = 0;
  stDelay.delayedAppearAt = 2;
  fs.writeFileSync(stateFile, JSON.stringify(stDelay));

  const batchRich = await tool("run_actions", {
    delay_ms: 5,
    steps: [
      { click: { find: { query: "save", role: "AXButton" } } },
      { click: { find: { query: "Item", role: "AXButton", nth: 1 } } },
      { click: { find: { query: "Delayed Submit", timeout_ms: 2000 } } },
      { click: { find: { query: "Open Modal" } }, expect: [{ text: "Modal Ready", timeout_ms: 1000 }] },
      { type: { text: "Hello batch" }, expect: { role: "AXTextField", value_contains: "Hello batch", focused: true } },
      { wait_for: { query: "Modal Ready" }, expect: { query: "Nonexistent Gone", gone: true, timeout_ms: 500 } },
    ],
    observe: { format: "markdown" },
  });
  assert.equal(batchRich.ok, true, JSON.stringify(batchRich));
  assert.equal(batchRich.completed_steps, 6);
  assert.equal(batchRich.steps[0].receipt.clicked, "Save");
  assert.equal(batchRich.observation.format, "markdown");

  const expectFail = await tool("run_actions", {
    steps: [
      { key: { text: "tab" }, expect: { query: "Never Appears", timeout_ms: 150 } },
    ],
  });
  assert.equal(expectFail.ok, false);
  assert.equal(expectFail.phase, "expect");
  assert.ok(Array.isArray(expectFail.candidates));

  const obsForStale = await tool("get_app_state", {});
  const saveRef = obsForStale.elements.find((e) => e.label === "Save").ref;
  const stStale = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stStale.failStaleOnce = true;
  fs.writeFileSync(stateFile, JSON.stringify(stStale));
  const recovered = await tool("run_actions", {
    steps: [{ click: { target: saveRef } }],
  });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.steps[0].receipt.stale_ref_recovered, true);

  const stModal = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stModal.emitNewWindowOnClick = true;
  fs.writeFileSync(stateFile, JSON.stringify(stModal));
  const modalBatch = await tool("run_actions", {
    steps: [
      { click: { find: { query: "Save", exact: true } } },
      { wait_for: { query: "Missing After Modal", timeout_ms: 100 } },
    ],
  });
  assert.equal(modalBatch.ok, false);
  assert.equal(modalBatch.phase, "wait_for");
  assert.equal(modalBatch.modal_dialog_detected, true);
  assert.ok(modalBatch.observation);

  const clickNoWait = await tool("click", { target: saveRef, post_action_wait: "none" });
  assert.equal(clickNoWait.ok, true);

  const recStart = await tool("recording", { action: "start" });
  assert.equal(recStart.ok, true);
  await tool("click", { target: saveRef });
  await new Promise((r) => setTimeout(r, 30));
  const recStop = await tool("recording", { action: "stop", id: recStart.id });
  assert.equal(recStop.ok, true);
  assert.ok(recStop.turns_count >= 1);
  assert.equal(typeof recStop.dead_air_ms, "number");
  assert.ok(recStop.fast_forward_plan && typeof recStop.fast_forward_plan.ffmpeg_filter === "string");
  assert.ok(recStop.turns_file && fs.existsSync(recStop.turns_file));
  const sidecar = JSON.parse(fs.readFileSync(recStop.turns_file, "utf8"));
  assert.equal(sidecar.recording_id, recStart.id);
  assert.equal(sidecar.turns.length, recStop.turns_count);
});

test("MCP run_script executes cu.* workflows, guarantees cu.record cleanup, enforces VM sandbox/timeout/max_calls/nesting/kill-switch, and redacts code", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-turbo-script-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const baseElements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "ScriptApp", position: { x: 0, y: 0 }, size: { w: 1000, h: 700 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Run", position: { x: 50, y: 50 }, size: { w: 80, h: 30 }, actions: ["AXPress"] },
    { index: 2, windowIndex: 0, path: [1], role: "AXTextField", label: "Input", value: "", focused: true, position: { x: 50, y: 100 }, size: { w: 200, h: 30 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements: baseElements, stateCalls: 0 }));
  createTurboMockBackend(backendFile, stateFile, logFile);

  const { rpc, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_RECORDINGS_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  await t.test("log metadata distinguishes omitted entries from shortened lines on success and error", async () => {
    for (const [count, width, fail] of [[100, 500, false], [101, 500, false], [100, 501, false], [101, 501, true]]) {
      const response = await tool("run_script", {
        code: `for (let i = 0; i < ${count}; i++) cu.log("x".repeat(${width}));
          ${fail ? 'throw new Error("after logs");' : 'return true;'}`,
      });
      assert.equal(response.ok, !fail);
      assert.equal(response.logs.length, 100);
      assert.ok(response.logs.every(line => line === "x".repeat(500)));
      assert.equal(response.logs_total, count);
      assert.equal(response.logs_omitted, count - 100);
      assert.equal(response.logs_clipped, width > 500 ? 100 : 0);
      assert.equal(response.logs_truncated, count > 100 || width > 500);
      assert.equal(response.trace_truncated, undefined);
    }
    const unicode = await tool("run_script", { code: 'cu.log("a".repeat(499) + "🐋");' });
    assert.deepEqual(unicode.logs, ["a".repeat(499)]);
    assert.equal(unicode.logs_clipped, 1);
    assert.equal(unicode.logs_omitted, 0);
  });

  const flow = await tool("run_script", {
    code: `
      await cu.open("ScriptApp");
      const st = await cu.state({ format: "markdown" });
      const btn = await cu.find("Run");
      await cu.hover(btn.ref);
      await cu.click(btn.ref);
      await cu.type("hello script", { target: "Input" });
      await cu.key("return");
      await cu.scroll(btn.ref, "down", 2);
      await cu.setValue({ role: "AXTextField", query: "Input" }, "replaced");
      await cu.sleep(10);
      cu.log("finished", { btn: btn.label });
      const rec = await cu.record(async (started) => {
        await cu.click("Run");
        return started.id;
      });
      return { hasMd: typeof st.tree_markdown === "string", recId: rec.result, stoppedId: rec.recording.id };
    `,
  });
  assert.equal(flow.ok, true, JSON.stringify(flow));
  assert.equal(flow.result.hasMd, true);
  assert.equal(flow.result.recId, flow.result.stoppedId);
  assert.ok(flow.calls_count >= 10);
  assert.ok(flow.logs.some((l) => l.includes("finished")));

  const recErr = await tool("run_script", {
    code: `
      await cu.record(async () => {
        await cu.click("Run");
        throw new Error("boom inside record");
      });
    `,
  });
  assert.equal(recErr.ok, false);
  assert.match(recErr.error.message, /boom inside record/);
  const callsAfterErr = fs.readFileSync(logFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(callsAfterErr.filter((c) => c.method === "recordingStart").length, callsAfterErr.filter((c) => c.method === "recordingStop").length);

  const sandboxCheck = await tool("run_script", {
    code: `
      const globals = {
        process: typeof process,
        require: typeof require,
        fetch: typeof fetch,
        Buffer: typeof Buffer,
        WebAssembly: typeof WebAssembly,
        setTimeout: typeof setTimeout,
      };
      const blocked = {};
      try { eval("1+1"); blocked.eval = false; } catch { blocked.eval = true; }
      try { new Function("return 1")(); blocked.fn = false; } catch { blocked.fn = true; }
      try { cu.click.constructor("return process")(); blocked.ctor = false; } catch { blocked.ctor = true; }
      try { await import("node:fs"); blocked.dynImport = false; } catch { blocked.dynImport = true; }
      return { globals, blocked };
    `,
  });
  assert.equal(sandboxCheck.ok, true, JSON.stringify(sandboxCheck));
  assert.deepEqual(sandboxCheck.result.globals, {
    process: "undefined",
    require: "undefined",
    fetch: "undefined",
    Buffer: "undefined",
    WebAssembly: "undefined",
    setTimeout: "undefined",
  });
  assert.deepEqual(sandboxCheck.result.blocked, { eval: true, fn: true, ctor: true, dynImport: true });

  const t0 = Date.now();
  const loopTimeout = await tool("run_script", { code: "while (true) {}", timeout_ms: 250 });
  const elapsed = Date.now() - t0;
  assert.equal(loopTimeout.ok, false);
  assert.equal(loopTimeout.error.code, "script_timeout");
  assert.ok(elapsed < 3000, `worker termination took too long: ${elapsed}ms`);

  const maxCalls = await tool("run_script", {
    max_calls: 2,
    code: `
      await cu.key("tab");
      await cu.key("tab");
      await cu.key("tab");
    `,
  });
  assert.equal(maxCalls.ok, false);
  assert.equal(maxCalls.error.code, "max_calls_exceeded");

  const oversized = await tool("run_script", { code: "a".repeat(65_537) });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.error.code, "bad_args");

  const nestedInScript = await tool("run_script", { code: `await cu.call("run_script", { code: "return 1" });` });
  assert.equal(nestedInScript.ok, false);
  assert.equal(nestedInScript.error.code, "bad_args");

  const nestedInBatch = await tool("run_actions", { steps: [{ tool: "run_script", args: { code: "return 1" } }] });
  assert.equal(nestedInBatch.ok, false);
  assert.equal(nestedInBatch.error.code, "bad_args");

  const scrubbed = redactCall("run_script", { code: "await cu.type('my-secret')" });
  assert.equal(scrubbed.redacted, true);
  assert.equal(scrubbed.args.code, "[redacted]");

  const disabledSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_RECORDINGS_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_DISABLE_RUN_SCRIPT: "1",
  });
  await disabledSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });
  const listed = await disabledSrv.rpc("tools/list", {});
  assert.equal(listed.result.tools.some((x) => x.name === "run_script"), false);
  const blockedCall = await disabledSrv.tool("run_script", { code: "return 1" });
  assert.equal(blockedCall.ok, false);
  assert.equal(blockedCall.error.code, "script_disabled");
});

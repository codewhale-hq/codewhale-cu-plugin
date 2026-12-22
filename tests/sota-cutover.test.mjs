import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { CdpTargetPool, createChromiumEngine, chromiumRefused } from "../src/cdp-pool.mjs";
import { hasCachedNegativeEndpoint as darwinHasCachedNegativeEndpoint } from "../src/backends/darwin-chromium.mjs";
import { create as createDarwin } from "../src/backends/darwin.mjs";
import { formatMarkdownTree, formatMarkdownDiff, roleMatches } from "../src/observation-format.mjs";
import { recoveryHint } from "../src/recovery-hints.mjs";
import { createBrowser } from "../src/browser-cdp.mjs";
import { attestParams, hostKeysLine } from "./fixtures/host-decision.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const AX_SRC = path.join(ROOT, "src", "backends", "darwin-accessibility.m");
const DARWIN_SRC = path.join(ROOT, "src", "backends", "darwin.mjs");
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

function createSotaMockBackend(filePath, stateFile, logFile) {
  const code = `
import fs from "node:fs";
import path from "node:path";

const STATE_FILE = ${JSON.stringify(stateFile)};
const LOG_FILE = ${JSON.stringify(logFile)};
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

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
      return {
        ok: true,
        resolved: {
          pid: args.pid ?? 555,
          name: args.name || "DemoApp",
          bundle_id: args.bundle_id || "com.demo.app",
        },
      };
    },
    async get_app_state(args) {
      const st = loadState();
      st.stateCalls = (st.stateCalls || 0) + 1;
      saveState(st);
      log({ method: "get_app_state", args, call: st.stateCalls });
      return {
        found: true,
        name: args.app_ref?.name || st.appName || "DemoApp",
        pid: args.app_ref?.pid ?? 555,
        bundle_id: args.app_ref?.bundle_id || "com.demo.app",
        truncated: st.truncated === true,
        elements: st.elements,
      };
    },
    async screenshot(args) {
      const st = loadState();
      log({ method: "screenshot", args });
      if (st.failScreenshot) {
        const err = new Error("mock screenshot failure");
        err.code = "capture_failed";
        throw err;
      }
      const shotFile = path.join(path.dirname(STATE_FILE), "shot-" + Date.now() + "-" + Math.random().toString(16).slice(2) + ".png");
      fs.writeFileSync(shotFile, TINY_PNG);
      return {
        ok: true,
        file: shotFile,
        pixels: { w: 400, h: 300 },
        points: { x: 0, y: 0, w: 400, h: 300 },
        scale: 1,
      };
    },
    async resolve_element(req) {
      const st = loadState();
      if (st.resolveFailOnce) {
        st.resolveFailOnce = false;
        saveState(st);
        return { found: false, element: null, reason: "detached" };
      }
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
        const err = new Error("element_stale: node replaced");
        err.code = "element_stale";
        throw err;
      }
      if (st.failStaleAfterSend) {
        st.failStaleAfterSend = false;
        saveState(st);
        const err = new Error("element_stale: changed after dispatch");
        err.code = "element_stale";
        err.extra = { action_sent: true };
        throw err;
      }
      if (st.failOutcomeUnknown) {
        st.failOutcomeUnknown = false;
        saveState(st);
        const err = new Error("background_action_unavailable after partial send");
        err.code = "background_action_unavailable";
        err.inputMayHaveBeenSent = true;
        throw err;
      }
      return { ok: true, action_sent: true, clicked: args.target?.label ?? args.target, target_role: args.target?.role ?? null };
    },
    async double_click(args) {
      log({ method: "double_click", args });
      return { ok: true, action_sent: true, clicked: args.target?.label ?? args.target, clicks: 2 };
    },
    async right_click(args) {
      log({ method: "right_click", args });
      return { ok: true, action_sent: true, clicked: args.target?.label ?? args.target, button: "right" };
    },
    async mouse_move(args) {
      log({ method: "mouse_move", args });
      return { ok: true, action_sent: true, moved: true };
    },
    async type(args) {
      const st = loadState();
      log({ method: "type", args });
      if (st.failFocusRequired) {
        st.failFocusRequired = false;
        saveState(st);
        const err = new Error("focus required on editable control");
        err.code = "focus_required";
        throw err;
      }
      return { ok: true, action_sent: true, verified: true, target_role: args.target?.role ?? null };
    },
    async key(args) {
      log({ method: "key", args });
      return { ok: true, action_sent: true };
    },
    async focus(args) {
      log({ method: "focus", args });
      return { ok: true, action_sent: false, target_role: args.target?.role ?? null };
    },
    async scroll(args) {
      log({ method: "scroll", args });
      return { ok: true, action_sent: true };
    },
    async set_value(args) {
      const st = loadState();
      log({ method: "set_value", args });
      const verified = st.setValueVerified === undefined ? true : Boolean(st.setValueVerified);
      const el = st.elements.find((e) => e.index === args.target?.index);
      if (el && verified) el.value = args.value;
      saveState(st);
      return { ok: true, action_sent: true, verified, value: args.value };
    },
    async get_value(args) {
      const st = loadState();
      log({ method: "get_value", args });
      const el = st.elements.find((e) => e.index === args.target?.index);
      return { ok: true, value: el?.value ?? "" };
    },
    async invoke_menu(args) {
      log({ method: "invoke_menu", args });
      return { ok: true, action_sent: true, path: args.path };
    },
    async kill_app(args) {
      log({ method: "kill_app", args });
      return { ok: true, killed: true };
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
  const callRaw = (name, args = {}) => rpc("tools/call", { name, arguments: args });
  const tool = async (name, args = {}) => {
    const res = await callRaw(name, args);
    return JSON.parse(res.result.content[0].text);
  };
  return { rpc, callRaw, tool };
}

function readLog(logFile) {
  if (!fs.existsSync(logFile)) return [];
  const raw = fs.readFileSync(logFile, "utf8").trim();
  if (!raw) return [];
  return raw.split("\n").map((line) => JSON.parse(line));
}

function clearLog(logFile) {
  fs.writeFileSync(logFile, "");
}

test("Slice 1: CdpTargetPool and createChromiumEngine scope negative endpoint caching to cacheNegative and honor bypassNegative", async (t) => {
  assert.equal(typeof darwinHasCachedNegativeEndpoint, "function");

  let discoverCount = 0;
  let mode = "refuse";
  const pool = new CdpTargetPool(async () => {
    discoverCount += 1;
    if (mode === "refuse") throw chromiumRefused("no debug port");
    if (mode === "transient") throw new Error("temporary failure");
    return ["http://127.0.0.1:9222"];
  });

  assert.equal(pool.hasNegativeEndpoint(4001), false);

  await assert.rejects(pool.getEndpoints(4001, null), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(discoverCount, 1);
  assert.equal(pool.hasNegativeEndpoint(4001), false);

  await assert.rejects(pool.getEndpoints(4001, null, { extra: { cacheNegative: false } }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(discoverCount, 2);
  assert.equal(pool.hasNegativeEndpoint(4001), false);

  await assert.rejects(pool.getEndpoints(4001, null, { extra: { cacheNegative: true } }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(discoverCount, 3);
  assert.equal(pool.hasNegativeEndpoint(4001), true);

  await assert.rejects(pool.getEndpoints(4001, null, { extra: { cacheNegative: true } }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(discoverCount, 3);

  await assert.rejects(pool.getEndpoints(4001, null, { extra: { bypassNegative: true } }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(discoverCount, 4);

  mode = "transient";
  await assert.rejects(pool.getEndpoints(4002, null, { extra: { cacheNegative: true } }), /temporary failure/);
  assert.equal(pool.hasNegativeEndpoint(4002), false);

  mode = "ok";
  const ok = await pool.getEndpoints(4001, null, { extra: { cacheNegative: true, bypassNegative: true } });
  assert.deepEqual(ok, { urls: ["http://127.0.0.1:9222"], fromCache: false });
  assert.equal(pool.hasNegativeEndpoint(4001), false);
  pool.clear();

  let engineCalls = 0;
  const engine = createChromiumEngine({
    discoverEndpoints: async () => {
      engineCalls += 1;
      throw chromiumRefused("no renderer debugger");
    },
  });
  t.after(() => engine.clearCdpPool());

  const runA = async () => ({ code: 0, stdout: "", stderr: "" });
  const runB = async () => ({ code: 0, stdout: "", stderr: "" });
  const ctx = {
    pid: 5123,
    window: { id: 10, x: 0, y: 0, w: 800, h: 600 },
    web: { x: 0, y: 0, w: 800, h: 600, title: "App", url: "http://127.0.0.1/" },
  };

  assert.equal(engine.hasCachedNegativeEndpoint(0, runA), false);
  assert.equal(engine.hasCachedNegativeEndpoint(-1, runA), false);
  assert.equal(engine.hasCachedNegativeEndpoint(5123, runA), false);

  await assert.rejects(engine.resolveTarget(ctx, runA, { cacheNegative: false }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(engineCalls, 1);
  assert.equal(engine.hasCachedNegativeEndpoint(5123, runA), false);

  await assert.rejects(engine.resolveTarget(ctx, runA, { cacheNegative: true }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(engineCalls, 2);
  assert.equal(engine.hasCachedNegativeEndpoint(5123, runA), true);
  assert.equal(engine.hasCachedNegativeEndpoint(5123, runB), false);

  await assert.rejects(engine.resolveTarget(ctx, runA, { cacheNegative: true }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(engineCalls, 2);

  await assert.rejects(engine.resolveTarget(ctx, runA, { bypassNegative: true }), (e) => e.code === "chromium_pointer_unavailable");
  assert.equal(engineCalls, 3);

  engine.clearCdpPool(runA);
  assert.equal(engine.hasCachedNegativeEndpoint(5123, runA), false);
});

test("Slice 1: darwin.mjs default settleMs (80), web_popup_requires_real_click menu_poll_ms (1500), and darwin-accessibility.m cuEmitAgentPointer contracts", async (t) => {
  const darwinSrc = fs.readFileSync(DARWIN_SRC, "utf8");
  assert.match(darwinSrc, /CODEWHALE_CU_SETTLE_MS\s*\?\?\s*80/);
  assert.match(darwinSrc, /a11yReason\s*===\s*"web_popup_requires_real_click"\s*\?\s*\{\s*menu_poll_ms:\s*1500\s*\}\s*:\s*\{\}/);

  const axSrc = fs.readFileSync(AX_SRC, "utf8");
  const emitStart = axSrc.indexOf("static NSDictionary *cuEmitAgentPointer(");
  const emitEnd = axSrc.indexOf("static id execute(", emitStart);
  assert.ok(emitStart > 0 && emitEnd > emitStart);
  const emitBody = axSrc.slice(emitStart, emitEnd);
  assert.doesNotMatch(emitBody, /\busleep\s*\(/);
  assert.doesNotMatch(emitBody, /\bcuDemoSleepMs\s*\(/);
  assert.match(emitBody, /if\s*\(\s*!inContainer\s*&&\s*!demoMode\s*\)/);
  assert.match(axSrc, /cuEmitAgentPointer\(args,\s*nil,\s*args\)/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-darwin-"));
  const fakeHelper = path.join(dir, "fake-helper");
  fs.writeFileSync(fakeHelper, "", { mode: 0o755 });
  const keys = [
    "CODEWHALE_CU_SETTLE_MS",
    "CODEWHALE_CU_STATE_DIR",
    "CODEWHALE_CU_DEMO_MODE",
    "CODEWHALE_CU_AGENT_CURSOR",
    "CODEWHALE_CU_HELPER_BIN",
    "CODEWHALE_CU_APPROVAL",
  ];
  const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) delete process.env[k];
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_HELPER_BIN = fakeHelper;
  process.env.CODEWHALE_CU_APPROVAL = "standard";

  const settleReportMs = [];
  const bgPointerCalls = [];
  const capsData = {
    pid_input: 1,
    input_lease: 1,
    background_focus_guard: 1,
    agent_cursor: 1,
    pointer_context: 1,
    window_record: 1,
  };
  const fakeLink = {
    alive: true,
    nativeRpc: true,
    container: false,
    close() { this.alive = false; },
    async request(method, payload) {
      if (method === "hello") return { ok: true, agent: 1, native_rpc: 1 };
      if (method === "arm" || method === "intent") return { ok: true, action: "act-sota" };
      if (method === "settle") {
        settleReportMs.push(payload?.report_ms);
        return { ok: true, deferred: payload?.report_ms === 0, new_windows: [], earlier_new_windows: [] };
      }
      if (method === "execute") {
        const tool = payload?.tool;
        const reqArgs = payload?.args ?? {};
        if (tool === "input_capabilities") return { ok: true, data: capsData };
        if (tool === "app_info") {
          return { ok: true, data: { found: true, pid: 7777, name: "PopupApp", bundle_id: "com.demo.popup", windows: [{ id: 55, cg_window_id: 55, capturable: true }] } };
        }
        if (tool === "window_info") {
          return { ok: true, data: { found: true, pid: 7777, window_id: 55, cg_window_id: 55, points: { x: 0, y: 0, w: 1200, h: 800 } } };
        }
        if (tool === "pointer_context") {
          return { ok: true, data: { chromium: false, pid: 7777, window: { id: 55, x: 0, y: 0, w: 1200, h: 800 } } };
        }
        if (tool === "hit_test") {
          return { ok: true, data: { action_sent: false, reason: "web_popup_requires_real_click" } };
        }
        if (tool === "bg_pointer") {
          bgPointerCalls.push(reqArgs);
          return { ok: true, data: { action_sent: true, strategy: "pid-routed" } };
        }
        if (tool === "displays" || tool === "list_displays") {
          return { ok: true, data: [{ index: 1, id: 1, points: { x: 0, y: 0, w: 1440, h: 900 }, scale: 2, main: true }] };
        }
        return { ok: true, data: { ok: true } };
      }
      return { ok: true };
    },
  };
  const fakeExec = {
    startAgent: () => fakeLink,
    async run() {
      return { code: 0, stdout: JSON.stringify(capsData), stderr: "" };
    },
    async runInputLease() {
      throw new Error("unexpected runInputLease spawn");
    },
  };
  const backend = createDarwin({ exec: fakeExec });
  t.after(async () => {
    await backend.closeSession?.().catch(() => {});
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await backend.open_application({ name: "PopupApp" });
  settleReportMs.length = 0;
  bgPointerCalls.length = 0;

  const clicked = await backend.left_click({ target: { type: "coordinate", x: 300, y: 250 } });
  assert.equal(clicked.action_sent, true);
  assert.equal(clicked.a11y_reason, "web_popup_requires_real_click");
  assert.equal(bgPointerCalls.length, 1);
  assert.equal(bgPointerCalls[0].menu_poll_ms, 1500);
  assert.equal(settleReportMs[0], 80);
});

test("Slice 1: macOS native clang -DCU_TEST builds with zero warnings and verifies inspect_hit_test_action, overlay AXDialog/AXSheets, and AXShowAlternateUI", { skip: process.platform !== "darwin", timeout: 60_000 }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-native-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const testBin = path.join(dir, "ax-sota-test");
  const c1 = spawnSync("clang", [...AX_FLAGS, "-DCU_TEST=1", AX_SRC, "-o", testBin], { encoding: "utf8" });
  assert.equal(c1.status, 0, c1.stderr);
  assert.equal(c1.stderr.trim(), "", `unexpected CU_TEST clang warnings:\n${c1.stderr}`);

  const releaseBin = path.join(dir, "ax-sota-release");
  const c2 = spawnSync("clang", [...AX_FLAGS, AX_SRC, "-o", releaseBin], { encoding: "utf8" });
  assert.equal(c2.status, 0, c2.stderr);
  assert.equal(c2.stderr.trim(), "", `unexpected release clang warnings:\n${c2.stderr}`);

  const runTool = (tool, args) => {
    const r = spawnSync(testBin, [JSON.stringify({ tool, args })], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXGroup",
        AXTitle: "Card",
        AXSize: { w: 120, h: 40 },
        AXChildren: [{ AXRole: "AXStaticText", AXTitle: "Inner" }],
        actions: ["AXPress", "AXShowMenu"],
      },
    }).action,
    null,
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXGroup",
        AXTitle: "BigGroup",
        AXSize: { w: 450, h: 250 },
        actions: ["AXPress"],
      },
    }).action,
    null,
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXGroup",
        AXTitle: "WideGroup",
        AXSize: { w: 500, h: 90 },
        actions: ["AXPress"],
      },
    }).action,
    null,
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXGroup",
        AXSize: { w: 80, h: 30 },
        actions: ["AXPress"],
      },
    }).action,
    null,
  );
  for (const role of ["AXWindow", "AXScrollArea", "AXWebArea"]) {
    assert.equal(
      runTool("inspect_hit_test_action", {
        element: {
          AXRole: role,
          AXTitle: "Surface",
          AXSize: { w: 120, h: 60 },
          actions: ["AXPress", "AXShowMenu"],
        },
      }).action,
      null,
    );
  }
  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXGroup",
        AXTitle: "TagChip",
        AXSize: { w: 96, h: 28 },
        actions: ["AXPress"],
      },
    }).action,
    "AXPress",
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      element: {
        AXRole: "AXButton",
        AXTitle: "Confirm",
        AXSize: { w: 480, h: 240 },
        actions: ["AXPress"],
      },
    }).action,
    "AXPress",
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      context: true,
      element: {
        AXRole: "AXGroup",
        AXTitle: "Card",
        AXSize: { w: 500, h: 300 },
        AXChildren: [{ AXRole: "AXStaticText", AXTitle: "Inner" }],
        actions: ["AXPress", "AXShowMenu"],
      },
    }).action,
    "AXShowMenu",
  );
  assert.equal(
    runTool("inspect_hit_test_action", {
      context: true,
      element: {
        AXRole: "AXWebArea",
        AXTitle: "Doc",
        AXSize: { w: 800, h: 600 },
        actions: ["AXShowMenu"],
      },
    }).action,
    "AXShowMenu",
  );

  const manyButtons = (prefix) => Array.from({ length: 40 }, (_, i) => ({
    AXRole: "AXButton",
    AXTitle: `${prefix} ${i}`,
    AXPosition: { x: 10, y: 10 + i * 24 },
    AXSize: { w: 100, h: 22 },
    actions: ["AXPress"],
  }));

  const dialogObs = runTool("inspect_observation", {
    app: { pid: 301 },
    max_elements: 15,
    windows: [
      {
        AXRole: "AXWindow",
        AXSubrole: "AXStandardWindow",
        AXTitle: "Primary Workspace",
        AXMain: true,
        AXPosition: { x: 0, y: 0 },
        AXSize: { w: 1200, h: 800 },
        cg_window_id: 901,
        AXChildren: manyButtons("MainBtn"),
      },
      {
        AXRole: "AXWindow",
        AXSubrole: "AXDialog",
        AXTitle: "Confirm Modal",
        AXPosition: { x: 300, y: 200 },
        AXSize: { w: 360, h: 180 },
        cg_window_id: 902,
        AXChildren: [
          { AXRole: "AXButton", AXTitle: "Confirm Delete", AXPosition: { x: 340, y: 320 }, AXSize: { w: 110, h: 30 }, actions: ["AXPress"] },
        ],
      },
    ],
  });
  assert.equal(dialogObs.truncated, true);
  assert.equal(dialogObs.elements[0].label, "Primary Workspace");
  assert.equal(dialogObs.elements.some((e) => e.label === "Confirm Delete"), true);

  const sheetObs = runTool("inspect_observation", {
    app: { pid: 302 },
    max_elements: 15,
    windows: [
      {
        AXRole: "AXWindow",
        AXSubrole: "AXStandardWindow",
        AXTitle: "Document Window",
        AXMain: true,
        AXPosition: { x: 0, y: 0 },
        AXSize: { w: 1200, h: 800 },
        cg_window_id: 903,
        AXChildren: manyButtons("DocBtn"),
        AXSheets: [
          {
            AXRole: "AXSheet",
            AXTitle: "Export Sheet",
            AXPosition: { x: 200, y: 100 },
            AXSize: { w: 400, h: 220 },
            AXChildren: [
              { AXRole: "AXButton", AXTitle: "Export Now", AXPosition: { x: 320, y: 260 }, AXSize: { w: 100, h: 28 }, actions: ["AXPress"] },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(sheetObs.truncated, true);
  assert.equal(sheetObs.elements[0].label, "Document Window");
  assert.equal(sheetObs.elements.some((e) => e.label === "Export Now"), true);

  const altWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Alt UI Window",
    AXMain: true,
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 800, h: 600 },
    cg_window_id: 904,
    AXChildren: [
      {
        AXRole: "AXGroup",
        AXPosition: { x: 20, y: 20 },
        AXSize: { w: 160, h: 36 },
        AXActions: ["AXShowAlternateUI"],
      },
      {
        AXRole: "AXGroup",
        AXTitle: "Hover Row",
        AXPosition: { x: 20, y: 70 },
        AXSize: { w: 260, h: 36 },
        AXActions: ["AXShowAlternateUI"],
        AXChildren: [
          { AXRole: "AXStaticText", AXTitle: "Row Title", AXPosition: { x: 28, y: 76 }, AXSize: { w: 100, h: 20 } },
        ],
      },
      {
        AXRole: "AXGroup",
        AXPosition: { x: 20, y: 120 },
        AXSize: { w: 260, h: 36 },
        AXActions: ["AXShowMenu"],
        AXChildren: [
          { AXRole: "AXButton", AXTitle: "Plain Child", AXPosition: { x: 28, y: 124 }, AXSize: { w: 80, h: 24 }, AXActions: ["AXPress"] },
        ],
      },
    ],
  };
  const altInteractive = runTool("inspect_observation", { app: { pid: 303 }, windows: [altWin], interactive: true });
  const altGroups = altInteractive.elements.filter((e) => e.role === "AXGroup" && Array.isArray(e.actions) && e.actions.includes("AXShowAlternateUI"));
  assert.equal(altGroups.length, 2);
  assert.equal(altInteractive.elements.some((e) => e.role === "AXGroup" && !e.actions?.includes("AXShowAlternateUI")), false);
});

test("Slice 2: get_app_state include_screenshot/max_dimension, GRANT enforcement, graceful degradation, default json format, markdown footer, id/help/AXShowAlternateUI, and identity-keyed diffing", async (t) => {
  const unitRows = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "Inbox", position: { x: 0, y: 0 }, size: { w: 900, h: 600 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Compose", identifier: "compose-btn", help: "Create a new draft", position: { x: 20, y: 20 }, size: { w: 90, h: 30 }, actions: ["AXPress"] },
    { index: 2, windowIndex: 0, path: [1], role: "AXGroup", label: "Thread Row", position: { x: 20, y: 100 }, size: { w: 400, h: 36 }, actions: ["AXShowAlternateUI"] },
    { index: 3, windowIndex: 0, path: [2], role: "AXButton", label: "Row A", position: { x: 20, y: 140 }, size: { w: 300, h: 32 }, actions: ["AXPress"] },
    { index: 4, windowIndex: 0, path: [3], role: "AXButton", label: "Row B", position: { x: 20, y: 180 }, size: { w: 300, h: 32 }, actions: ["AXPress"] },
    { index: 5, windowIndex: 0, path: [4], role: "AXButton", label: "Row C", position: { x: 20, y: 220 }, size: { w: 300, h: 32 }, actions: ["AXPress"] },
  ];
  const mdTree = formatMarkdownTree(unitRows, { rawElements: unitRows, stateId: "s-0123456789abcdef-1" });
  assert.match(mdTree.markdown, /Button "Compose" id=compose-btn help="Create a new draft"/);
  assert.match(mdTree.markdown, /Group "Thread Row" actions=\[AXShowAlternateUI\]/);

  const prependedRows = [
    unitRows[0],
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Row New", position: { x: 20, y: 20 }, size: { w: 300, h: 32 }, actions: ["AXPress"] },
    { ...unitRows[1], index: 2, path: [1], position: { x: 20, y: 60 } },
    { ...unitRows[2], index: 3, path: [2], position: { x: 20, y: 140 } },
    { ...unitRows[3], index: 4, path: [3], position: { x: 20, y: 180 } },
    { ...unitRows[4], index: 5, path: [4], position: { x: 20, y: 220 } },
    { ...unitRows[5], index: 6, path: [5], position: { x: 20, y: 260 } },
  ];
  const unitDiff = formatMarkdownDiff(unitRows, prependedRows, {
    prevRawElements: unitRows,
    rawElements: prependedRows,
    stateId: "s-0123456789abcdef-2",
  });
  assert.equal(unitDiff.added, 1);
  assert.equal(unitDiff.changed, 0);
  assert.equal(unitDiff.removed, 0);
  assert.equal(unitDiff.reindexed, 5);
  assert.equal(unitDiff.unchanged, 6);
  assert.match(unitDiff.diff, /^\+ \[1\] Button "Row New"/m);
  const reindexedLines = unitDiff.diff.split("\n").filter((l) => l.startsWith("reindexed:"));
  assert.equal(reindexedLines.length, 1);
  assert.doesNotMatch(unitDiff.diff, /^~ /m);
  assert.doesNotMatch(unitDiff.diff, /^- /m);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-slice2-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const baseElements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "DemoApp", position: { x: 0, y: 0 }, size: { w: 900, h: 600 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Compose", identifier: "compose-btn", help: "Start a new draft", position: { x: 20, y: 20 }, size: { w: 90, h: 30 }, actions: ["AXPress"] },
    { index: 2, windowIndex: 0, path: [1], role: "AXGroup", label: "", position: { x: 20, y: 60 }, size: { w: 300, h: 32 }, actions: ["AXShowAlternateUI"] },
    { index: 3, windowIndex: 0, path: [2], role: "AXButton", label: "Row 1", position: { x: 20, y: 100 }, size: { w: 200, h: 30 }, actions: ["AXPress"] },
    { index: 4, windowIndex: 0, path: [3], role: "AXButton", label: "Row 2", position: { x: 20, y: 140 }, size: { w: 200, h: 30 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements: baseElements, truncated: false, failScreenshot: false, stateCalls: 0 }));
  createSotaMockBackend(backendFile, stateFile, logFile);

  const { rpc, callRaw, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  const defaultObs = await tool("get_app_state", {});
  assert.equal(defaultObs.ok, true);
  assert.ok(Array.isArray(defaultObs.elements));
  assert.equal(defaultObs.tree_markdown, undefined);

  clearLog(logFile);
  const pairedRaw = await callRaw("get_app_state", { include_screenshot: true, max_dimension: 1024 });
  assert.equal(pairedRaw.result.content.length, 2);
  assert.equal(pairedRaw.result.content[1].type, "image");
  assert.equal(pairedRaw.result.content[1].mimeType, "image/png");
  assert.ok(pairedRaw.result.content[1].data.length > 0);
  const paired = JSON.parse(pairedRaw.result.content[0].text);
  assert.equal(paired.ok, true);
  assert.equal(paired.screenshot.ok, true);
  assert.equal(typeof paired.raster_id, "string");
  assert.equal(paired.screenshot.raster_id, paired.raster_id);
  const shotLog = readLog(logFile).find((e) => e.method === "screenshot");
  assert.equal(shotLog?.args?.max_dimension, 1024);

  const mdFull = await tool("get_app_state", { format: "markdown", interactive: true });
  assert.equal(mdFull.ok, true);
  assert.equal(mdFull.format, "markdown");
  assert.match(mdFull.tree_markdown, /Button "Compose" id=compose-btn help="Start a new draft"/);
  assert.match(mdFull.tree_markdown, /Group actions=\[AXShowAlternateUI\]/);
  assert.doesNotMatch(mdFull.tree_markdown, /\[partial tree:/);

  const stTrunc = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stTrunc.truncated = true;
  fs.writeFileSync(stateFile, JSON.stringify(stTrunc));
  const mdTrunc = await tool("get_app_state", { format: "markdown", interactive: true });
  assert.equal(mdTrunc.ok, true);
  assert.equal(mdTrunc.tree_truncated, true);
  assert.equal(
    mdTrunc.tree_markdown.split("\n").at(-1),
    "[partial tree: listed controls are real; narrow with query, role, interactive:true, or root_ref]",
  );

  const stBaseline = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stBaseline.truncated = false;
  fs.writeFileSync(stateFile, JSON.stringify(stBaseline));
  const mdBase = await tool("get_app_state", { format: "markdown" });
  assert.equal(mdBase.ok, true);

  const stPrepend = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stPrepend.elements = [
    baseElements[0],
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Prepended Row", position: { x: 20, y: 20 }, size: { w: 200, h: 30 }, actions: ["AXPress"] },
    ...baseElements.slice(1).map((el, i) => ({
      ...el,
      index: i + 2,
      path: [i + 1],
      position: { x: el.position.x, y: el.position.y + 40 },
    })),
  ];
  fs.writeFileSync(stateFile, JSON.stringify(stPrepend));
  const mdDiff = await tool("get_app_state", { format: "markdown", since: "latest" });
  assert.equal(mdDiff.ok, true);
  assert.equal(mdDiff.delta, true);
  assert.equal(mdDiff.reindexed, 4);
  assert.deepEqual(mdDiff.removed_indices, []);
  assert.match(mdDiff.tree_diff, /^\+ \[1\] Button "Prepended Row"/m);
  assert.match(mdDiff.tree_diff, /^reindexed: 4 unchanged elements shifted \(/m);
  assert.doesNotMatch(mdDiff.tree_diff, /^~ /m);
  assert.doesNotMatch(mdDiff.tree_diff, /^- /m);

  const stFailShot = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stFailShot.failScreenshot = true;
  fs.writeFileSync(stateFile, JSON.stringify(stFailShot));
  const degradedRaw = await callRaw("get_app_state", { include_screenshot: true });
  assert.equal(degradedRaw.result.content.length, 1);
  const degraded = JSON.parse(degradedRaw.result.content[0].text);
  assert.equal(degraded.ok, true);
  assert.ok(Array.isArray(degraded.elements));
  assert.equal(degraded.screenshot.ok, false);
  assert.equal(degraded.screenshot.error.code, "capture_failed");
  assert.match(degraded.screenshot.error.message, /mock screenshot failure/);

  const grantSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_GRANT: "get_app_state,click",
  });
  await grantSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });
  const denied = await grantSrv.tool("get_app_state", {
    app_ref: { name: "DemoApp", bundle_id: "com.demo.app" },
    include_screenshot: true,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, "not_granted");
});

test("Slice 3: roleMatches cross-platform roles, name alias, truncated-tree find, action-compatible tie-breaking, root_ref forwarding, and top-level run_actions scope inheritance", async (t) => {
  const positivePairs = [
    ["button", ["AXButton", "push button", "toggle button", "Button"]],
    ["textfield", ["AXTextField", "AXSearchField", "AXSecureTextField", "entry", "Edit"]],
    ["input", ["AXTextField", "AXSearchField", "AXSecureTextField", "entry", "Edit"]],
    ["textarea", ["AXTextArea", "Document", "document"]],
    ["menuitem", ["AXMenuItem", "menu item", "MenuItem"]],
    ["dropdown", ["AXPopUpButton", "AXMenuButton", "AXComboBox", "combo box", "ComboBox"]],
    ["popupbutton", ["AXPopUpButton", "AXMenuButton", "AXComboBox", "ComboBox"]],
    ["link", ["AXLink", "hyperlink", "Hyperlink"]],
    ["checkbox", ["AXCheckBox", "AXSwitch", "check box", "CheckBox"]],
    ["radiobutton", ["AXRadioButton", "radio button", "RadioButton"]],
    ["tab", ["AXTab", "AXRadioButton", "page tab", "TabItem"]],
    ["statictext", ["AXStaticText", "label", "text"]],
    ["slider", ["AXSlider", "slider"]],
  ];
  for (const [wanted, actuals] of positivePairs) {
    for (const actual of actuals) {
      assert.equal(roleMatches(actual, wanted), true, `expected ${wanted} to match ${actual}`);
    }
  }
  assert.equal(roleMatches("AXStaticText", "textfield"), false);
  assert.equal(roleMatches("AXStaticText", "input"), false);
  assert.equal(roleMatches("AXTab", "radiobutton"), false);
  assert.equal(roleMatches("AXButton", "textfield"), false);
  assert.equal(roleMatches(null, "button"), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-slice3-batch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const elements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "DemoApp", position: { x: 0, y: 0 }, size: { w: 1000, h: 700 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXGroup", label: "Sidebar", position: { x: 0, y: 0 }, size: { w: 300, h: 700 }, actions: [] },
    { index: 2, windowIndex: 0, path: [0, 0], role: "AXButton", label: "Deploy", identifier: "deploy-cta", help: "Ship release", position: { x: 20, y: 40 }, size: { w: 90, h: 32 }, actions: ["AXPress"] },
    { index: 3, windowIndex: 0, path: [1], role: "AXStaticText", label: "Publish", position: { x: 350, y: 40 }, size: { w: 80, h: 20 }, actions: [] },
    { index: 4, windowIndex: 0, path: [2], role: "AXButton", label: "Publish", position: { x: 450, y: 40 }, size: { w: 90, h: 32 }, actions: ["AXPress"] },
    { index: 5, windowIndex: 0, path: [3], role: "AXStaticText", label: "Email", position: { x: 350, y: 100 }, size: { w: 80, h: 20 }, actions: [] },
    { index: 6, windowIndex: 0, path: [4], role: "AXTextField", label: "Email", value: "", position: { x: 450, y: 100 }, size: { w: 220, h: 32 }, actions: ["AXPress"] },
    { index: 7, windowIndex: 0, path: [5], role: "AXPopUpButton", label: "Environment", position: { x: 450, y: 150 }, size: { w: 140, h: 30 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements, truncated: false, stateCalls: 0 }));
  createSotaMockBackend(backendFile, stateFile, logFile);

  const { rpc, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  const stateBtns = await tool("get_app_state", { role: "button" });
  assert.equal(stateBtns.ok, true);
  assert.equal(stateBtns.elements.every((e) => e.role === "AXButton"), true);
  assert.equal(stateBtns.elements.length, 2);

  const stateInputs = await tool("get_app_state", { role: "textfield" });
  assert.equal(stateInputs.ok, true);
  assert.equal(stateInputs.elements.length, 1);
  assert.equal(stateInputs.elements[0].role, "AXTextField");

  const stateDrops = await tool("get_app_state", { role: "dropdown" });
  assert.equal(stateDrops.ok, true);
  assert.equal(stateDrops.elements.length, 1);
  assert.equal(stateDrops.elements[0].role, "AXPopUpButton");

  const byIdent = await tool("get_app_state", { query: "deploy-cta" });
  assert.equal(byIdent.elements.length, 1);
  assert.equal(byIdent.elements[0].label, "Deploy");

  const byHelp = await tool("get_app_state", { query: "Ship release" });
  assert.equal(byHelp.elements.length, 1);
  assert.equal(byHelp.elements[0].label, "Deploy");

  const byTopName = await tool("get_app_state", { name: "Deploy", role: "button" });
  assert.equal(byTopName.ok, true);
  assert.equal(byTopName.elements.length, 1);
  assert.equal(byTopName.elements[0].label, "Deploy");

  const topNameConflict = await tool("get_app_state", { name: "Deploy", query: "Deploy" });
  assert.equal(topNameConflict.ok, false);
  assert.equal(topNameConflict.error.code, "bad_args");

  const waitByTopName = await tool("wait_for", { name: "Deploy", role: "button", timeout: 1 });
  assert.equal(waitByTopName.ok, true);
  assert.equal(waitByTopName.matched, true);

  const helpWrapperMd = formatMarkdownTree([
    { index: 0, windowIndex: 0, path: [], role: "AXGroup", label: "", help: "Account Panel", position: { x: 0, y: 0 }, size: { w: 200, h: 80 }, actions: ["AXShowMenu"] },
  ], { stateId: "s-0123456789abcdef-9" });
  assert.equal(helpWrapperMd.count, 1);
  assert.match(helpWrapperMd.markdown, /help="Account Panel"/);

  const fullState = await tool("get_app_state", {});
  const sidebarRef = fullState.elements.find((e) => e.label === "Sidebar").ref;

  clearLog(logFile);
  const rootForwarded = await tool("run_actions", {
    steps: [{ click: { find: { query: "Deploy", root_ref: sidebarRef } } }],
  });
  assert.equal(rootForwarded.ok, true, JSON.stringify(rootForwarded));
  const rootObsCall = readLog(logFile).find((e) => e.method === "get_app_state");
  assert.equal(rootObsCall?.args?.root_window_index, 0);
  assert.deepEqual(rootObsCall?.args?.root_path, [0]);

  clearLog(logFile);
  const tieBreak = await tool("run_actions", {
    steps: [
      { click: { find: { query: "Publish" } } },
      { type: { text: "dev@example.com", find: { query: "Email" } } },
    ],
  });
  assert.equal(tieBreak.ok, true, JSON.stringify(tieBreak));
  assert.equal(tieBreak.steps[0].receipt.target_role, "AXButton");
  const focusCall = readLog(logFile).find((e) => e.method === "focus");
  assert.equal(focusCall?.args?.target?.role, "AXTextField");

  const nameAlias = await tool("run_actions", {
    steps: [
      {
        wait_for: { name: "deploy-cta", role: "button" },
        click: { find: { name: "Deploy", role: "button" } },
        expect: { query: "Ship release", role: "button" },
      },
    ],
  });
  assert.equal(nameAlias.ok, true, JSON.stringify(nameAlias));

  const shortClick = await tool("run_actions", { steps: [{ click: { name: "Ship release", role: "button" } }] });
  assert.equal(shortClick.ok, true, JSON.stringify(shortClick));

  await tool("run_actions", { steps: [{ click: { name: "Ship release", role: "button", window_id: 7 } }] });
  assert.equal(readLog(logFile).filter((e) => e.method === "get_app_state").at(-1).args.window_id, 7, "a window named in a short click limits the search");

  const bothNameAndQuery = await tool("run_actions", {
    steps: [{ click: { find: { name: "Deploy", query: "Deploy" } } }],
  });
  assert.equal(bothNameAndQuery.ok, false);
  assert.equal(bothNameAndQuery.error.code, "bad_args");

  clearLog(logFile);
  const scopedBatch = await tool("run_actions", {
    app_ref: { name: "ScopedApp", pid: 777 },
    window_id: 2,
    steps: [
      {
        wait_for: { name: "Deploy", role: "button" },
        click: { find: { name: "Deploy", role: "button" } },
        expect: { name: "Deploy", role: "button" },
      },
    ],
    observe: { format: "markdown" },
  });
  assert.equal(scopedBatch.ok, true, JSON.stringify(scopedBatch));
  const scopedObsCalls = readLog(logFile).filter((e) => e.method === "get_app_state");
  assert.equal(scopedObsCalls.length, 4);
  for (const call of scopedObsCalls) {
    assert.deepEqual(call.args.app_ref, { name: "ScopedApp", pid: 777 });
    assert.equal(call.args.window_id, 2);
  }

  const stTrunc = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stTrunc.truncated = true;
  stTrunc.elements = [
    elements[0],
    { ...elements[2], index: 1 },
  ];
  fs.writeFileSync(stateFile, JSON.stringify(stTrunc));

  const truncUnique = await tool("run_actions", {
    steps: [{ click: { find: { query: "Deploy" } } }],
  });
  assert.equal(truncUnique.ok, true, JSON.stringify(truncUnique));

  clearLog(logFile);
  const truncZero = await tool("run_actions", {
    steps: [{ click: { find: { query: "NeverExists", timeout_ms: 250 } } }],
  });
  assert.equal(truncZero.ok, false);
  assert.equal(truncZero.phase, "find");
  assert.equal(truncZero.error.code, "observation_incomplete");
  const zeroPolls = readLog(logFile).filter((e) => e.method === "get_app_state").length;
  assert.ok(zeroPolls >= 2, `expected truncated 0-hit find to poll >= 2 times, got ${zeroPolls}`);

  clearLog(logFile);
  const t0 = Date.now();
  const truncRoleOnly = await tool("run_actions", {
    steps: [{ click: { find: { role: "button", timeout_ms: 2000 } } }],
  });
  const roleElapsed = Date.now() - t0;
  assert.equal(truncRoleOnly.ok, false);
  assert.equal(truncRoleOnly.phase, "find");
  assert.equal(truncRoleOnly.error.code, "observation_incomplete");
  assert.equal(readLog(logFile).filter((e) => e.method === "get_app_state").length, 1);
  assert.ok(roleElapsed < 1000, `expected role-only truncated find to hard-fail immediately, took ${roleElapsed}ms`);
});

test("Slice 3: run_script cu.app(...) bound handle, 1-shot element_stale auto-recovery (and no retry if action_sent:true), kill_app refusal, and bounded redacted trace", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-slice3-script-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const elements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "DemoApp", position: { x: 0, y: 0 }, size: { w: 1000, h: 700 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "Run", position: { x: 50, y: 50 }, size: { w: 80, h: 30 }, actions: ["AXPress"] },
    { index: 2, windowIndex: 0, path: [1], role: "AXTextField", label: "SecretBox", value: "initial", focused: true, position: { x: 50, y: 100 }, size: { w: 200, h: 30 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements, truncated: false, stateCalls: 0 }));
  createSotaMockBackend(backendFile, stateFile, logFile);

  const { rpc, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  clearLog(logFile);
  const appFlow = await tool("run_script", {
    code: `
      const app = await cu.app("DemoApp");
      const st = await app.state({ format: "markdown" });
      const btn = await app.find({ name: "Run", role: "button" });
      const waited = await app.waitFor({ name: "Run", role: "button" });
      await app.click(btn.ref);
      await app.doubleClick(btn.ref);
      await app.rightClick(btn.ref);
      await app.hover(btn.ref);
      await app.type("TOP_SECRET_TYPE_9911", { target: "SecretBox" });
      await app.key("return");
      await app.scroll(btn.ref, "down", 2);
      await app.setValue({ name: "SecretBox", role: "textfield" }, "TOP_SECRET_VAL_8822");
      const readBack = await app.getValue({ name: "SecretBox", role: "textfield" });
      const shot = await app.screenshot();
      const menuRes = await app.menu(["File", "Export"]);
      return {
        ref: app.ref,
        openedOk: app.opened.ok,
        hasMd: typeof st.tree_markdown === "string",
        waitedOk: waited.ok,
        readBack: readBack.value,
        hasRaster: typeof shot.raster_id === "string",
        menuPath: menuRes.path,
      };
    `,
  });
  assert.equal(appFlow.ok, true, JSON.stringify(appFlow));
  assert.deepEqual(appFlow.result.ref, { pid: 555, bundle_id: "com.demo.app", name: "DemoApp" });
  assert.equal(appFlow.result.openedOk, true);
  assert.equal(appFlow.result.hasMd, true);
  assert.equal(appFlow.result.waitedOk, true);
  assert.equal(appFlow.result.readBack, "TOP_SECRET_VAL_8822");
  assert.equal(appFlow.result.hasRaster, true);
  assert.deepEqual(appFlow.result.menuPath, ["File", "Export"]);
  assert.ok(Array.isArray(appFlow.trace) && appFlow.trace.length > 0);
  const traceJson = JSON.stringify(appFlow.trace);
  assert.equal(traceJson.includes("TOP_SECRET_TYPE_9911"), false);
  assert.equal(traceJson.includes("TOP_SECRET_VAL_8822"), false);

  const calls = readLog(logFile);
  for (const m of ["open_application", "get_app_state", "left_click", "double_click", "right_click", "mouse_move", "type", "key", "scroll", "set_value", "get_value", "screenshot", "invoke_menu"]) {
    assert.ok(calls.some((c) => c.method === m), `expected backend method ${m} to be invoked`);
  }
  assert.deepEqual(calls.find((c) => c.method === "screenshot")?.args?.app_ref, { pid: 555, bundle_id: "com.demo.app", name: "DemoApp" });
  assert.deepEqual(calls.find((c) => c.method === "invoke_menu")?.args?.app_ref, { pid: 555, bundle_id: "com.demo.app", name: "DemoApp" });

  const stStale = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stStale.failStaleOnce = true;
  fs.writeFileSync(stateFile, JSON.stringify(stStale));
  const recovered = await tool("run_script", {
    code: `
      const btn = await cu.find("Run");
      return await cu.click(btn.ref);
    `,
  });
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.result.stale_ref_recovered, true);

  clearLog(logFile);
  const stSent = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stSent.failStaleAfterSend = true;
  fs.writeFileSync(stateFile, JSON.stringify(stSent));
  const noRetry = await tool("run_script", {
    code: `
      const btn = await cu.find("Run");
      return await cu.click(btn.ref);
    `,
  });
  assert.equal(noRetry.ok, false);
  assert.equal(noRetry.error.code, "element_stale");
  assert.equal(readLog(logFile).filter((c) => c.method === "left_click").length, 1);
  assert.ok(Array.isArray(noRetry.trace) && noRetry.trace.length > 0);

  const killRefused = await tool("run_script", {
    code: `await cu.call("kill_app", { name: "DemoApp" });`,
  });
  assert.equal(killRefused.ok, false);
  assert.equal(killRefused.error.code, "bad_args");
  assert.ok(Array.isArray(killRefused.trace) && killRefused.trace.some((e) => e.tool === "kill_app" && e.error_code === "bad_args"));

  const bounded = await tool("run_script", {
    max_calls: 60,
    code: `
      for (let i = 0; i < 55; i += 1) await cu.key("tab");
      return 55;
    `,
  });
  assert.equal(bounded.ok, true, JSON.stringify(bounded));
  assert.equal(bounded.calls_count, 55);
  assert.equal(bounded.trace.length, 50);
  assert.equal(bounded.trace_truncated, true);
});

test("Slice 4: recoveryHint unit and MCP end-to-end, GRANT filtering, current_state_id on unknown_state/element_stale, set_value verified:false standard vs strict, and batch_nudge on 2nd action", async (t) => {
  const actionableCodes = [
    "element_stale",
    "element_not_found",
    "element_ambiguous",
    "observation_incomplete",
    "no_state",
    "state_expired",
    "state_wrong_computer",
    "no_raster",
    "raster_stale",
    "target_outside_raster",
    "raster_geometry_unavailable",
    "app_not_found",
    "app_not_bound",
    "app_required",
    "degenerate_frame",
    "modal_sheet_blocking",
    "window_blocked_by_modal_sheet",
    "background_action_unavailable",
    "bg_dispatch_unavailable",
    "background_scroll_unavailable",
    "focus_required",
    "text_focus_unconfirmed",
    "not_text_control",
    "window_not_capturable",
    "window_off_space",
    "window_minimized",
    "point_covered",
    "point_off_window",
    "app_not_responding",
    "option_not_found",
    "dialog_open",
    "foreground_refused",
    "condition_not_met",
    "batch_timeout",
    "script_timeout",
    "chromium_pointer_unavailable",
    "computer_not_found",
    "observation_required",
  ];
  for (const code of actionableCodes) {
    const h = recoveryHint(code, { app_ref: { pid: 555, name: "DemoApp", extraIgnored: "x" } });
    assert.ok(h && typeof h.hint === "string" && h.hint.length > 0 && h.hint.length <= 240, `bad hint for ${code}`);
    assert.ok(h.next_call && typeof h.next_call.tool === "string" && typeof h.next_call.arguments === "object", `missing next_call for ${code}`);
    if (h.next_call.arguments.app_ref) {
      assert.deepEqual(h.next_call.arguments.app_ref, { pid: 555, name: "DemoApp" });
    }
    const sent = recoveryHint(code, { action_sent: true });
    assert.equal(sent.next_call, undefined, `must omit next_call when action_sent:true for ${code}`);
    const unknown = recoveryHint(code, { outcome_unknown: true });
    assert.equal(unknown.next_call, undefined, `must omit next_call when outcome_unknown:true for ${code}`);
    const dispatched = recoveryHint(code, { request_dispatched: true });
    assert.equal(dispatched.next_call, undefined, `must omit next_call when request_dispatched:true for ${code}`);
  }

  const noNextCallCodes = [
    "control_stopped",
    "session_paused",
    "sharing_stopped",
    "screen_locked",
    "app_denied",
    "foreground_denied",
    "protected_application",
    "confirmation_required",
    "consent_required",
    "consent_pending",
    "consent_needs_user",
    "not_granted",
    "script_disabled",
    "host_key_untrusted",
    "value_not_verified",
  ];
  for (const code of noNextCallCodes) {
    const h = recoveryHint(code, {});
    assert.equal(h?.next_call, undefined, `must not emit next_call for ${code}`);
  }
  const vnv = recoveryHint("value_not_verified", {});
  assert.ok(vnv && typeof vnv.hint === "string" && vnv.hint.length <= 240);
  assert.equal(vnv.next_call, undefined);
  assert.equal(recoveryHint("totally_unknown_code", {}), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-slice4-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const elements = [
    { index: 0, windowIndex: 0, path: [], role: "AXWindow", label: "DemoApp", position: { x: 0, y: 0 }, size: { w: 1000, h: 700 }, actions: [] },
    { index: 1, windowIndex: 0, path: [0], role: "AXButton", label: "ActionBtn", position: { x: 40, y: 40 }, size: { w: 100, h: 32 }, actions: ["AXPress"] },
    { index: 2, windowIndex: 0, path: [1], role: "AXTextField", label: "Field", value: "old", position: { x: 40, y: 90 }, size: { w: 200, h: 32 }, actions: ["AXPress"] },
  ];
  fs.writeFileSync(stateFile, JSON.stringify({ elements, truncated: false, setValueVerified: false, stateCalls: 0 }));
  createSotaMockBackend(backendFile, stateFile, logFile);

  const stdSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_APPROVAL: "standard",
  });
  await stdSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  const noRaster = await stdSrv.tool("click", { target: { type: "coordinate", x: 10, y: 10 } });
  assert.equal(noRaster.ok, false);
  assert.deepEqual(Object.keys(noRaster.error).sort(), ["code", "message"]);
  assert.equal(noRaster.error.code, "no_raster");
  assert.ok(typeof noRaster.hint === "string" && noRaster.hint.length <= 240);
  assert.equal(noRaster.next_call?.tool, "screenshot");

  const s1 = await stdSrv.tool("get_app_state", {});
  const s2 = await stdSrv.tool("get_app_state", {});
  assert.notEqual(s1.state_id, s2.state_id);

  const unknownClickRaw = await stdSrv.callRaw("click", { target: "s-0000000000000000-99:1" });
  const unknownClickText = unknownClickRaw.result.content[0].text;
  const unknownClick = JSON.parse(unknownClickText);
  assert.equal(unknownClick.ok, false);
  assert.equal(unknownClick.error.code, "unknown_state");
  assert.equal(unknownClick.current_state_id, s2.state_id);
  assert.equal(unknownClickText.includes(s2.state_id), true);

  const unknownFindRaw = await stdSrv.callRaw("find_elements", { state_id: "s-0000000000000000-99", query: "ActionBtn" });
  const unknownFind = JSON.parse(unknownFindRaw.result.content[0].text);
  assert.equal(unknownFind.ok, false);
  assert.equal(unknownFind.error.code, "unknown_state");
  assert.equal(unknownFind.current_state_id, s2.state_id);

  const btnRef = s1.elements.find((e) => e.label === "ActionBtn").ref;
  const stResolveFail = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stResolveFail.resolveFailOnce = true;
  fs.writeFileSync(stateFile, JSON.stringify(stResolveFail));
  const staleResolveRaw = await stdSrv.callRaw("click", { target: btnRef });
  const staleResolveText = staleResolveRaw.result.content[0].text;
  const staleResolve = JSON.parse(staleResolveText);
  assert.equal(staleResolve.ok, false);
  assert.equal(staleResolve.error.code, "element_stale");
  assert.equal(staleResolve.current_state_id, s2.state_id);
  assert.equal(staleResolveText.includes(s2.state_id), true);
  assert.equal(staleResolve.next_call?.tool, "get_app_state");

  const stUnknownOut = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stUnknownOut.failOutcomeUnknown = true;
  fs.writeFileSync(stateFile, JSON.stringify(stUnknownOut));
  const unknownOutRes = await stdSrv.tool("click", { target: btnRef });
  assert.equal(unknownOutRes.ok, false);
  assert.equal(unknownOutRes.error.code, "background_action_unavailable");
  assert.equal(unknownOutRes.outcome_unknown, true);
  assert.ok(typeof unknownOutRes.hint === "string" && unknownOutRes.hint.length <= 240);
  assert.equal(unknownOutRes.next_call, undefined);

  const fieldRef = s2.elements.find((e) => e.label === "Field").ref;
  const stdSetVal = await stdSrv.tool("set_value", { target: fieldRef, value: "new-text" });
  assert.equal(stdSetVal.ok, true);
  assert.equal(stdSetVal.verified, false);
  assert.match(stdSetVal.hint, /click/i);
  assert.match(stdSetVal.hint, /type/i);

  await stdSrv.tool("run_actions", { steps: [{ key: { text: "tab" } }] });
  const single1 = await stdSrv.tool("key", { text: "tab" });
  assert.equal(single1.ok, true);
  assert.doesNotMatch(single1.hint ?? "", /run_actions/);
  const single2 = await stdSrv.tool("key", { text: "tab" });
  assert.equal(single2.ok, true);
  assert.match(single2.hint ?? "", /run_actions/);
  assert.match(single2.hint ?? "", /run_script/);

  const strictDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-strict-"));
  t.after(() => fs.rmSync(strictDir, { recursive: true, force: true }));
  const strictSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: strictDir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_APPROVAL: "strict",
  });
  await strictSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });
  const allowed = await strictSrv.tool("consent", { action: "allow", name: "DemoApp", bundle_id: "com.demo.app" });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  const strictObs = await strictSrv.tool("get_app_state", { app_ref: { name: "DemoApp", bundle_id: "com.demo.app" } });
  assert.equal(strictObs.ok, true, JSON.stringify(strictObs));
  const strictFieldRef = strictObs.elements.find((e) => e.label === "Field").ref;
  const strictSetVal = await strictSrv.tool("set_value", { target: strictFieldRef, value: "strict-text" });
  assert.equal(strictSetVal.ok, false);
  assert.deepEqual(Object.keys(strictSetVal.error).sort(), ["code", "message"]);
  assert.equal(strictSetVal.error.code, "value_not_verified");
  assert.ok(typeof strictSetVal.hint === "string" && strictSetVal.hint.length <= 240);
  assert.equal(strictSetVal.next_call, undefined);

  const stTruncForGrant = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stTruncForGrant.truncated = true;
  stTruncForGrant.elements = [elements[0], elements[1]];
  fs.writeFileSync(stateFile, JSON.stringify(stTruncForGrant));

  const noShotGrantSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_GRANT: "get_app_state,click,run_actions",
  });
  await noShotGrantSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });
  const obsInc = await noShotGrantSrv.tool("run_actions", {
    app_ref: { name: "DemoApp", bundle_id: "com.demo.app" },
    steps: [{ click: { find: { role: "button", timeout_ms: 500 } } }],
  });
  assert.equal(obsInc.ok, false);
  assert.equal(obsInc.error.code, "observation_incomplete");
  assert.equal(obsInc.next_call?.tool, "get_app_state");
  assert.equal(obsInc.next_call?.arguments?.include_screenshot, undefined);

  const stFocusErr = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  stFocusErr.failFocusRequired = true;
  fs.writeFileSync(stateFile, JSON.stringify(stFocusErr));
  const noObsGrantSrv = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
    CODEWHALE_CU_GRANT: "click,type",
  });
  await noObsGrantSrv.rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });
  const noRasterFiltered = await noObsGrantSrv.tool("click", { target: { type: "coordinate", x: 10, y: 10 } });
  assert.equal(noRasterFiltered.ok, false);
  assert.equal(noRasterFiltered.error.code, "no_raster");
  assert.ok(typeof noRasterFiltered.hint === "string");
  assert.equal(noRasterFiltered.next_call, undefined);

  const focusFiltered = await noObsGrantSrv.tool("type", { text: "hello" });
  assert.equal(focusFiltered.ok, false);
  assert.equal(focusFiltered.error.code, "focus_required");
  assert.ok(typeof focusFiltered.hint === "string");
  assert.equal(focusFiltered.next_call, undefined);
});

test("Addendum #2: browser-cdp selector click refuses outside_viewport and covered (with covered_by), and degrades cleanly when DOM.resolveNode is unsupported", async (t) => {
  class FakeCdpWs {
    constructor(script) {
      this.listeners = {};
      this.sent = [];
      this.script = script;
      this.closed = false;
    }
    addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
    emit(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
    close() { if (!this.closed) { this.closed = true; queueMicrotask(() => this.emit("close", {})); } }
    send(raw) {
      const msg = JSON.parse(raw);
      this.sent.push(msg);
      queueMicrotask(() => {
        const respond = this.script[msg.method];
        const out = typeof respond === "function" ? respond(msg.params) : respond;
        if (out === undefined) return;
        if (out && out.__cdpError) {
          this.emit("message", { data: JSON.stringify({ id: msg.id, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}), error: out.__cdpError }) });
          return;
        }
        this.emit("message", { data: JSON.stringify({ id: msg.id, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}), result: out }) });
      });
    }
    sentOf(method) { return this.sent.filter((m) => m.method === method); }
  }

  function makeHarness(scriptOverrides) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-browser-"));
    const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-browser-rec-"));
    t.after(() => {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(recDir, { recursive: true, force: true });
    });
    const prior = process.env.CODEWHALE_CU_STATE_DIR;
    process.env.CODEWHALE_CU_STATE_DIR = dir;
    t.after(() => {
      if (prior === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
      else process.env.CODEWHALE_CU_STATE_DIR = prior;
    });
    const baseScript = {
      "Target.attachToTarget": { sessionId: "S1" },
      "Page.enable": {},
      "Target.getTargetInfo": { targetInfo: { url: "https://example.test/", title: "Test" } },
      "Target.getTargets": { targetInfos: [{ type: "page", targetId: "T1", url: "https://example.test/", title: "Test" }] },
      "Target.closeTarget": {},
      "Browser.close": {},
      "Page.getLayoutMetrics": { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 }, cssVisualViewport: { scale: 1 } },
      "DOM.enable": {},
      "DOM.getDocument": { root: { nodeId: 1 } },
      "DOM.querySelector": { nodeId: 7 },
      "DOM.scrollIntoViewIfNeeded": {},
      "DOM.getBoxModel": { model: { content: [10, 20, 30, 20, 30, 40, 10, 40] } },
      "Input.dispatchMouseEvent": {},
      ...scriptOverrides,
    };
    let ws = null;
    const browser = createBrowser({
      platform: "darwin",
      findApp: () => "/Applications/Google Chrome.app",
      launch: async ({ profileDir }) => {
        fs.mkdirSync(profileDir, { recursive: true });
        fs.writeFileSync(path.join(profileDir, "DevToolsActivePort"), "4343\n/devtools/browser/sota\n");
      },
      connect: async () => {
        ws = new FakeCdpWs(baseScript);
        return ws;
      },
      recordingsDir: () => recDir,
    });
    return { browser, getWs: () => ws };
  }

  {
    const { browser, getWs } = makeHarness({
      "DOM.getBoxModel": { model: { content: [900, 20, 940, 20, 940, 60, 900, 60] } },
    });
    await browser.start({});
    await assert.rejects(
      browser.click({ selector: "#offscreen" }),
      (e) => e.code === "outside_viewport" && e.extra?.point?.x === 920 && e.extra?.point?.y === 40 && e.extra?.viewport?.w === 800 && e.extra?.selector === "#offscreen",
    );
    assert.equal(getWs().sentOf("Input.dispatchMouseEvent").length, 0);
  }

  {
    const { browser, getWs } = makeHarness({
      "DOM.resolveNode": { object: { objectId: "obj-target" } },
      "Runtime.callFunctionOn": (params) => {
        const fn = new Function("document", `return (${params.functionDeclaration});`);
        const overlay = {
          tagName: "DIV",
          id: "cookie-banner",
          className: "modal overlay extra",
          getAttribute: (k) => (k === "role" ? "dialog" : k === "aria-label" ? "Cookie Notice" : null),
          innerText: "Accept",
          contains: () => false,
        };
        const target = {
          contains: () => false,
          getRootNode: () => ({ host: null }),
        };
        const fakeDoc = { elementFromPoint: () => overlay };
        const value = fn(fakeDoc).apply(target, params.arguments.map((a) => a.value));
        return { result: { value } };
      },
    });
    await browser.start({});
    await assert.rejects(
      browser.click({ selector: "#blocked" }),
      (e) => e.code === "covered"
        && e.extra?.covered_by === 'div#cookie-banner.modal.overlay[role="dialog"] "Cookie Notice"'
        && e.extra?.point?.x === 20
        && e.extra?.point?.y === 30
        && e.extra?.selector === "#blocked",
    );
    assert.equal(getWs().sentOf("Input.dispatchMouseEvent").length, 0);
  }

  {
    const { browser, getWs } = makeHarness({
      "DOM.resolveNode": { object: { objectId: "obj-target" } },
      "Runtime.callFunctionOn": (params) => {
        const fn = new Function("document", `return (${params.functionDeclaration});`);
        const childSpan = { contains: () => false };
        const target = {
          contains: (el) => el === childSpan,
          getRootNode: () => ({ host: null }),
        };
        const fakeDoc = { elementFromPoint: () => childSpan };
        const value = fn(fakeDoc).apply(target, params.arguments.map((a) => a.value));
        return { result: { value } };
      },
    });
    await browser.start({});
    const okClick = await browser.click({ selector: "#visible-btn" });
    assert.deepEqual(okClick.point, { x: 20, y: 30 });
    assert.equal(getWs().sentOf("Input.dispatchMouseEvent").length, 3);
  }

  {
    const { browser, getWs } = makeHarness({
      "DOM.resolveNode": { __cdpError: { code: -32601, message: "'DOM.resolveNode' wasn't found" } },
    });
    await browser.start({});
    const fallbackClick = await browser.click({ selector: "#mock-btn" });
    assert.deepEqual(fallbackClick.point, { x: 20, y: 30 });
    assert.equal(fallbackClick.selector, "#mock-btn");
    assert.deepEqual(
      getWs().sentOf("Input.dispatchMouseEvent").map((m) => m.params.type),
      ["mouseMoved", "mousePressed", "mouseReleased"],
    );
  }
});

test("pollCheck forwards trimmed query/text/role/exact, guards gone against body.truncated, and win32 delegates cross-platform role/query filtering to MCP", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-sota-pollcheck-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const logFile = path.join(dir, "calls.jsonl");
  const backendFile = path.join(dir, "backend.mjs");

  const filler = Array.from({ length: 240 }, (_, i) => ({
    index: i,
    windowIndex: 0,
    path: [0, i],
    role: "AXStaticText",
    label: `Sidebar history item ${i} with long filler text to exceed summary char budget quickly`,
    value: i === 235 ? "still-here" : `payload-${i}-`.repeat(12),
    position: { x: 10, y: 20 + i * 24 },
    size: { w: 240, h: 20 },
    actions: [],
  }));
  const deepTarget = {
    index: 240,
    windowIndex: 0,
    path: [0, 240],
    role: "AXButton",
    label: "Show sidebar",
    description: "Expand navigation rail",
    position: { x: 298, y: 268 },
    size: { w: 28, h: 28 },
    actions: ["AXPress"],
  };
  const exactDeepTarget = {
    index: 241,
    windowIndex: 0,
    path: [0, 241],
    role: "AXStaticText",
    label: "Sidebar history item",
    position: { x: 10, y: 5800 },
    size: { w: 240, h: 20 },
    actions: [],
  };
  fs.writeFileSync(stateFile, JSON.stringify({ elements: [...filler, deepTarget, exactDeepTarget], truncated: false, stateCalls: 0 }));
  createSotaMockBackend(backendFile, stateFile, logFile);

  const { rpc, tool } = startMcpServer(t, {
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_TEST_BACKEND: backendFile,
  });
  await rpc("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "test", version: "1" } });

  clearLog(logFile);
  const batchRes = await tool("run_actions", {
    app_ref: { name: "SotaApp" },
    steps: [
      { wait_for: { role: " button ", name: "  Show sidebar  ", timeout_ms: 1000 } },
      { expect: { text: "  Expand navigation rail  ", timeout_ms: 1000 } },
      { expect: { query: "  Sidebar history item  ", exact: true, timeout_ms: 1000 } },
      { expect: { query: "Show", text: "Expand navigation rail", timeout_ms: 1000 } },
    ],
  });
  assert.equal(batchRes.ok, true, JSON.stringify(batchRes));
  const stateCalls = readLog(logFile).filter((e) => e.method === "get_app_state");
  assert.ok(stateCalls.some((c) => c.args?.query === "Show sidebar" && c.args?.role === "button"));
  assert.ok(stateCalls.some((c) => c.args?.query === "Expand navigation rail"));
  assert.ok(stateCalls.some((c) => c.args?.query === "Sidebar history item"));

  const paddedGonePresent = await tool("run_actions", {
    app_ref: { name: "SotaApp" },
    steps: [{ wait_for: { role: "button", query: "  Show sidebar  ", gone: true, timeout_ms: 150 } }],
  });
  assert.equal(paddedGonePresent.ok, false, JSON.stringify(paddedGonePresent));
  assert.equal(paddedGonePresent.error.code, "condition_not_met");

  const truncatedGone = await tool("run_actions", {
    app_ref: { name: "SotaApp" },
    steps: [{ wait_for: { role: "statictext", query: "Sidebar history item", value: "still-here", gone: true, timeout_ms: 150 } }],
  });
  assert.equal(truncatedGone.ok, false, JSON.stringify(truncatedGone));
  assert.equal(truncatedGone.error.code, "condition_not_met");

  const goneAbsent = await tool("run_actions", {
    app_ref: { name: "SotaApp" },
    steps: [{ wait_for: { role: "button", query: "  Nonexistent button  ", gone: true, timeout_ms: 400 } }],
  });
  assert.equal(goneAbsent.ok, true, JSON.stringify(goneAbsent));

  const scriptRes = await tool("run_script", {
    code: `
      const app = await cu.app("SotaApp");
      const hit = await app.waitFor({ role: "button", name: "  Show sidebar  ", timeout_ms: 1000 });
      return hit;
    `,
  });
  assert.equal(scriptRes.ok, true, JSON.stringify(scriptRes));
  assert.equal(scriptRes.result.ok, true);

  const win32Mod = await import("../src/backends/win32.mjs");
  const winCalls = [];
  const winBackend = win32Mod.default.create({
    exec: {
      persistentInputOwner: true,
      win32Agent: {
        async request(toolName, reqArgs) {
          winCalls.push({ tool: toolName, args: reqArgs });
          if (toolName === "get_app_state") {
            return { found: true, name: "Notepad", window_id: 90001, truncated: false, elements: [] };
          }
          return { ok: true };
        },
        async close() {},
      },
    },
  });
  await winBackend.get_app_state({ app_ref: { name: "Notepad" }, detail: "summary", role: "textfield", query: "Search" });
  await winBackend.get_app_state({ app_ref: { name: "Notepad" }, detail: "summary" });
  const filteredWinCall = winCalls[0];
  const plainWinCall = winCalls[1];
  assert.equal(filteredWinCall.args.detail, "full");
  assert.equal("role" in filteredWinCall.args, false);
  assert.equal("query" in filteredWinCall.args, false);
  assert.equal(plainWinCall.args.detail, "summary");
});

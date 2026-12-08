import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn, spawnSync } from "node:child_process";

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

test("darwin-accessibility.m declares 10-attr AXChildren batch, messaging timeout, lazy actions, collapsed pruning, TitleUIElement fallback, and immediate detached settle", () => {
  const src = fs.readFileSync(AX_SRC, "utf8");
  assert.match(src, /@"AXRole",@"AXSubrole",@"AXValue",@"AXEnabled",@"AXFocused",@"AXTitle",@"AXDescription",@"AXPosition",@"AXSize",@"AXChildren"/);
  assert.match(src, /AXUIElementSetMessagingTimeout\(app,\s*1\.5f\)/);
  assert.match(src, /cuTitleUIElementAttrNames/);
  assert.match(src, /cuIsPassiveWrapperMeta/);
  assert.match(src, /cuIsCollapsedNode/);
  const passivePos = src.indexOf("BOOL earlyPassive = lazyActions && cuIsPassiveWrapperMeta");
  const actionPos = src.indexOf("AXUIElementCopyActionNames(el,&actions)");
  assert.ok(passivePos > 0 && actionPos > passivePos, "passive check must precede AXUIElementCopyActionNames");
  assert.match(src, /result\[@"deferred"\]\s*=\s*@YES/);
  const settleSlice = src.slice(src.indexOf("static void cuAgentSettle("), src.indexOf("static void cuAgentWait("));
  assert.match(settleSlice, /cuWatchStart\(/);
});

test("native macOS AX engine compiles cleanly and enforces 10-attr batch, lazy actions, adaptive budgets/deadline, collapsed pruning, TitleUIElement fallback, and 0ms deferred settle", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-ax-turbo-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const testBin = path.join(dir, "ax-test");
  const c1 = spawnSync("clang", [...AX_FLAGS, "-DCU_TEST=1", AX_SRC, "-o", testBin], { encoding: "utf8" });
  assert.equal(c1.status, 0, c1.stderr);
  assert.equal(c1.stderr.trim(), "", `unexpected CU_TEST clang warnings:\n${c1.stderr}`);

  const releaseBin = path.join(dir, "ax-release");
  const c2 = spawnSync("clang", [...AX_FLAGS, AX_SRC, "-o", releaseBin], { encoding: "utf8" });
  assert.equal(c2.status, 0, c2.stderr);
  assert.equal(c2.stderr.trim(), "", `unexpected release clang warnings:\n${c2.stderr}`);

  const runTool = (tool, args) => {
    const r = spawnSync(testBin, [JSON.stringify({ tool, args })], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  let chain = {
    AXRole: "AXButton",
    AXTitle: "Deep Action",
    AXPosition: { x: 100, y: 100 },
    AXSize: { w: 80, h: 30 },
    AXActions: ["AXPress", "AXShowMenu"],
  };
  for (let i = 0; i < 20; i += 1) {
    chain = {
      AXRole: "AXGroup",
      AXPosition: { x: 0, y: 0 },
      AXSize: { w: 800, h: 600 },
      AXActions: ["AXShowMenu", "AXScrollToVisible"],
      AXChildren: [chain],
    };
  }
  const flatWrappers = Array.from({ length: 30 }, () => ({
    AXRole: "AXGroup",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 200, h: 40 },
    AXActions: ["AXShowMenu"],
    AXChildren: [{ AXRole: "AXGroup", AXSubrole: "AXEmptyGroup", AXChildren: [] }],
  }));
  const passiveWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Electron Shell",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 1200, h: 800 },
    cg_window_id: 700,
    AXChildren: [
      chain,
      ...flatWrappers,
      { AXRole: "AXButton", AXTitle: "Top Action", AXPosition: { x: 10, y: 10 }, AXSize: { w: 60, h: 24 }, AXActions: ["AXPress"] },
    ],
  };

  const passiveRes = runTool("inspect_observation", {
    app: { pid: 200 },
    windows: [passiveWin],
    interactive: true,
    include_stats: true,
  });
  assert.equal(passiveRes.info_attr_names.length, 10);
  assert.ok(passiveRes.info_attr_names.includes("AXChildren"));
  assert.equal(passiveRes.elements.some((e) => e.label === "Deep Action"), true);
  assert.equal(passiveRes.elements.some((e) => e.label === "Top Action"), true);
  assert.equal(passiveRes.elements.some((e) => e.role === "AXGroup"), false);
  assert.ok(passiveRes.action_reads <= 4, `expected <= 4 action reads across 80 passive wrappers, got ${passiveRes.action_reads}`);

  const collapsedWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Collapsed Fixture",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 800, h: 600 },
    cg_window_id: 701,
    AXChildren: [
      {
        AXRole: "AXButton",
        AXTitle: "Hidden Zero",
        AXPosition: { x: 0, y: 0 },
        AXSize: { w: 0, h: 24 },
        AXActions: ["AXPress"],
        AXChildren: [
          { AXRole: "AXButton", AXTitle: "Child Inside Collapsed", AXPosition: { x: 20, y: 20 }, AXSize: { w: 90, h: 28 }, AXActions: ["AXPress"] },
        ],
      },
      { AXRole: "AXButton", AXTitle: "Hidden 1px", AXPosition: { x: 0, y: 0 }, AXSize: { w: 40, h: 1 }, AXActions: ["AXPress"] },
      { AXRole: "AXTextField", AXTitle: "Focused Tiny", AXFocused: true, AXPosition: { x: 0, y: 0 }, AXSize: { w: 1, h: 1 }, AXActions: ["AXPress"] },
    ],
  };

  const interCollapsed = runTool("inspect_observation", { app: { pid: 201 }, windows: [collapsedWin], interactive: true });
  assert.equal(interCollapsed.elements.some((e) => e.label === "Hidden Zero"), false);
  assert.equal(interCollapsed.elements.some((e) => e.label === "Hidden 1px"), false);
  assert.equal(interCollapsed.elements.some((e) => e.label === "Child Inside Collapsed"), true);
  assert.equal(interCollapsed.elements.some((e) => e.label === "Focused Tiny"), true);

  const withHidden = runTool("inspect_observation", { app: { pid: 201 }, windows: [collapsedWin], interactive: true, include_hidden: true });
  assert.equal(withHidden.elements.some((e) => e.label === "Hidden Zero"), true);
  assert.equal(withHidden.elements.some((e) => e.label === "Hidden 1px"), true);

  const fullCollapsed = runTool("inspect_observation", { app: { pid: 201 }, windows: [collapsedWin], interactive: true, detail: "full" });
  assert.equal(fullCollapsed.elements.some((e) => e.label === "Hidden Zero"), true);

  const titleWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Title Fallback Fixture",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 800, h: 600 },
    cg_window_id: 702,
    AXChildren: [
      { AXRole: "AXCheckBox", AXTitle: "", AXTitleUIElement: { AXValue: "Enable alerts" }, AXPosition: { x: 10, y: 10 }, AXSize: { w: 20, h: 20 }, AXActions: ["AXPress"] },
      { AXRole: "AXSwitch", AXTitle: "", AXTitleUIElement: { AXTitle: "Dark mode" }, AXPosition: { x: 10, y: 40 }, AXSize: { w: 40, h: 20 }, AXActions: ["AXPress"] },
      { AXRole: "AXButton", AXTitle: "Already Named", AXTitleUIElement: { AXValue: "Should Not Read" }, AXPosition: { x: 10, y: 70 }, AXSize: { w: 80, h: 24 }, AXActions: ["AXPress"] },
      { AXRole: "AXGroup", AXTitle: "", AXTitleUIElement: { AXValue: "Ignored Group" }, AXPosition: { x: 10, y: 100 }, AXSize: { w: 80, h: 24 } },
    ],
  };
  const titleRes = runTool("inspect_observation", { app: { pid: 202 }, windows: [titleWin], include_stats: true });
  assert.equal(titleRes.elements.find((e) => e.role === "AXCheckBox")?.label, "Enable alerts");
  assert.equal(titleRes.elements.find((e) => e.role === "AXSwitch")?.label, "Dark mode");
  assert.equal(titleRes.elements.find((e) => e.role === "AXButton")?.label, "Already Named");
  assert.equal(titleRes.title_ui_fallbacks, 2);

  const manyWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Budget Fixture",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 800, h: 600 },
    cg_window_id: 703,
    AXChildren: Array.from({ length: 40 }, (_, i) => ({
      AXRole: "AXButton",
      AXTitle: `Btn ${i}`,
      AXPosition: { x: 10, y: i * 10 },
      AXSize: { w: 60, h: 20 },
      AXActions: ["AXPress"],
    })),
  };
  const maxCap = runTool("inspect_observation", { app: { pid: 203 }, windows: [manyWin], max_elements: 10 });
  assert.equal(maxCap.elements.length, 10);
  assert.equal(maxCap.truncated, true);

  let deep = { AXRole: "AXButton", AXTitle: "Too Deep", AXPosition: { x: 10, y: 10 }, AXSize: { w: 50, h: 20 } };
  for (let i = 0; i < 6; i += 1) {
    deep = { AXRole: "AXToolbar", AXTitle: `Level ${i}`, AXPosition: { x: 0, y: 0 }, AXSize: { w: 400, h: 400 }, AXChildren: [deep] };
  }
  const depthCap = runTool("inspect_observation", {
    app: { pid: 204 },
    windows: [{ AXRole: "AXWindow", AXTitle: "Depth", AXPosition: { x: 0, y: 0 }, AXSize: { w: 500, h: 500 }, AXChildren: [deep] }],
    max_depth: 3,
  });
  assert.equal(depthCap.truncated, true);
  assert.equal(depthCap.elements.some((e) => e.label === "Too Deep"), false);

  const deadlineRes = runTool("inspect_observation", {
    app: { pid: 205 },
    windows: [manyWin],
    timeout_ms: 200,
    test_node_delay_us: 20000,
  });
  assert.equal(deadlineRes.truncated, true);
  assert.ok(deadlineRes.elements.length < 41, `expected deadline to cut walk short, got ${deadlineRes.elements.length}`);

  const agent = spawn(testBin, [JSON.stringify({ tool: "agent", args: {} })], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { try { agent.kill("SIGKILL"); } catch {} });
  let abuf = "";
  const replies = new Map();
  agent.stdout.setEncoding("utf8");
  agent.stdout.on("data", (chunk) => {
    abuf += chunk;
    let idx;
    while ((idx = abuf.indexOf("\n")) !== -1) {
      const line = abuf.slice(0, idx).trim();
      abuf = abuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id && replies.has(msg.id)) {
        const resolve = replies.get(msg.id);
        replies.delete(msg.id);
        resolve(msg);
      }
    }
  });
  let seq = 1;
  const req = (cmd, payload = {}) => new Promise((resolve, reject) => {
    const id = `r-${seq++}`;
    const timer = setTimeout(() => { replies.delete(id); reject(new Error(`agent timeout on ${cmd}`)); }, 5000);
    replies.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    agent.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
  });

  const helloRes = await req("hello");
  assert.equal(helloRes.ok, true);
  assert.equal(helloRes.native_rpc, 1);

  const armRes = await req("arm", { target_pid: process.pid, above: false });
  assert.equal(armRes.ok, true);
  assert.ok(armRes.action);

  const t0 = Date.now();
  const settleRes = await req("settle", { action: armRes.action, report_ms: 0 });
  const elapsed = Date.now() - t0;
  assert.equal(settleRes.ok, true);
  assert.equal(settleRes.deferred, true);
  assert.ok(Array.isArray(settleRes.new_windows));
  assert.ok(Array.isArray(settleRes.earlier_new_windows));
  assert.ok(typeof settleRes.foreground_changed === "boolean" || typeof settleRes.foreground_changed === "number");
  assert.equal(typeof settleRes.key_focus_released, "number");
  assert.ok(elapsed < 250, `expected 0ms deferred settle to return promptly, took ${elapsed}ms`);
});

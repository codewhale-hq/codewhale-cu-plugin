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

test("darwin-accessibility.m declares 12-attr AXChildren/AXIdentifier/AXHelp batch, messaging timeout, lazy actions, collapsed pruning, TitleUIElement/AXHelp fallback, cuInvokeMenu available items, and immediate detached settle", () => {
  const src = fs.readFileSync(AX_SRC, "utf8");
  assert.match(src, /@"AXRole",@"AXSubrole",@"AXValue",@"AXEnabled",@"AXFocused",@"AXTitle",@"AXDescription",@"AXPosition",@"AXSize",@"AXChildren",@"AXIdentifier",@"AXHelp"/);
  assert.match(src, /arr\.count\s*==\s*12/);
  assert.match(src, /AXUIElementSetMessagingTimeout\(app,\s*1\.5f\)/);
  assert.match(src, /cuTitleUIElementAttrNames/);
  assert.match(src, /cuIsPassiveWrapperMeta/);
  assert.match(src, /@\[@"label",\s*@"title",\s*@"description",\s*@"help"\]/);
  assert.match(src, /d\[@"identifier"\]\s*=\s*ident/);
  assert.match(src, /d\[@"help"\]\s*=\s*help/);
  assert.match(src, /d\[@"label"\]\s*=\s*d\[@"help"\]/);
  assert.match(src, /cuIsCollapsedNode/);
  const passivePos = src.indexOf("BOOL earlyPassive = lazyActions && cuIsPassiveWrapperMeta");
  const actionPos = src.indexOf("AXUIElementCopyActionNames(el,&actions)");
  assert.ok(passivePos > 0 && actionPos > passivePos, "passive check must precede AXUIElementCopyActionNames");
  assert.match(src, /cuMenuAvailableLabels/);
  assert.match(src, /cuMenuNotFoundReason/);
  assert.match(src, /menu_item_not_found: %@ under %@; available: %@; use the exact observed title/);
  assert.match(src, /inspect_menu_items/);
  assert.match(src, /result\[@"deferred"\]\s*=\s*@YES/);
  const settleSlice = src.slice(src.indexOf("static void cuAgentSettle("), src.indexOf("static void cuAgentWait("));
  assert.match(settleSlice, /cuWatchStart\(/);
});

test("native macOS AX engine compiles cleanly and enforces 12-attr batch, AXIdentifier/AXHelp, lazy actions, adaptive budgets/deadline, collapsed pruning, TitleUIElement/AXHelp fallback, cuInvokeMenu available items, and 0ms deferred settle", { skip: process.platform !== "darwin" }, async (t) => {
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

  const controls = runTool("inspect_observation", {
    app: { pid: 200 },
    windows: [{ ...passiveWin, AXChildren: ["AXCloseButton", "AXMinimizeButton", "AXZoomButton", "AXFullScreenButton"].map((AXSubrole, i) => ({
      AXRole: "AXButton", AXSubrole, AXPosition: { x: 10 + i * 20, y: 10 }, AXSize: { w: 14, h: 14 }, AXActions: ["AXPress"],
    })) }],
    interactive: true,
  });
  assert.deepEqual(controls.elements.filter((e) => e.role === "AXButton").map((e) => e.label), ["Close", "Minimize", "Zoom", "Full Screen"]);

  const rebuiltRow = (label, extra = {}) => ({
    AXRole: "AXRow", AXPosition: { x: 0, y: 900 }, AXSize: { w: 200, h: 40 }, AXActions: ["AXShowDefaultUI"],
    AXChildren: [{}], AXChildrenLater: [{ AXRole: "AXButton", AXTitle: label, AXPosition: { x: 0, y: 1440 }, AXSize: { w: 0, h: 0 }, AXActions: ["AXPress"], ...extra }],
  });
  const rebuilt = (args) => runTool("inspect_observation", { app: { pid: 200 }, windows: [{ ...passiveWin, AXChildren: [rebuiltRow("Sound")] }], ...args }).elements;
  assert.equal(rebuilt({ detail: "full" }).find((e) => e.role === "AXButton")?.label, "Sound", "a child the app replaced during the read is read again");
  assert.equal(rebuilt({ interactive: true }).find((e) => e.role === "AXRow")?.hidden_text, "Sound", "a row out of view keeps the name of its hidden button");

  const remove = (extra = {}) => ({ AXRole: "AXButton", AXTitle: "Delete", AXIdentifier: "row.delete", ...extra });
  const listRow = (text, button = remove()) => ({ AXRole: "AXRow", AXChildren: [{ AXRole: "AXCell", AXChildren: [{ AXRole: "AXStaticText", AXValue: text }, button] }] });
  const key = "AXButton\x1frow.delete";
  const identity = (args) => runTool("inspect_rebuilt_identity", {
    retained: { gone: true }, observed_row: listRow("Item A"), row: listRow("Item A"), element: remove(), rebuilt: { role: "AXButton", identifier: "row.delete" },
    identifiers: [key], label: "Delete", ...args }).refused;
  assert.equal(identity({}), null, "the same control rebuilt in an unchanged row is accepted");
  assert.match(identity({ row: listRow("Item B") }), /element_stale/, "another item moved into this row");
  assert.match(identity({ observed_row: { ...listRow(""), AXTitle: "Item A" }, row: { ...listRow(""), AXTitle: "Item B" } }), /element_stale/, "the row's own name counts");
  const described = (AXDescription) => listRow("", remove({ AXDescription }));
  assert.match(identity({ observed_row: described("Delete Item A"), row: described("Delete Item B") }), /element_stale/, "a description beside a title counts");
  const [one, two] = ["one", "two"].map((id) => ({ AXRole: "AXWindow", AXTitle: "Settings", id }));
  const sameWindow = (args) => runTool("inspect_same_window", { seen: [one, two], live: [one, two], index: 0, ...args }).same;
  assert.equal(sameWindow({}), true);
  assert.equal(sameWindow({ live: [two] }), false, "another window took this place in the list");
  assert.equal(sameWindow({ titles: ["Other", "Settings"] }), false);
  assert.equal(sameWindow({ index: -1 }), false);
  assert.match(identity({ identifiers: [key, key] }), /element_stale/, "rows that share an identifier are never matched by it");
  assert.match(identity({ retained: remove({ elsewhere: true }) }), /element_stale/, "the observed control still exists elsewhere");
  assert.match(identity({ complete: false }), /element_stale/, "a cut-off read cannot show that an identifier is unique");
  const blank = remove({ AXTitle: "" });
  assert.match(identity({ observed_row: listRow("Item A", blank), row: listRow("Item A", blank), element: blank, label: null }), /element_stale/, "a control with no name is never matched");
  assert.match(identity({ element: remove({ AXIdentifier: "row.archive" }) }), /element_stale/);
  assert.match(identity({ row: { AXRole: "AXGroup" } }), /element_stale/, "outside a row there is nothing to compare");
  assert.match(identity({ rebuilt: undefined }), /element_stale/, "ordinary controls still need the same native object");

  const passiveRes = runTool("inspect_observation", {
    app: { pid: 200 },
    windows: [passiveWin],
    interactive: true,
    include_stats: true,
  });
  assert.equal(passiveRes.info_attr_names.length, 12);
  assert.equal(passiveRes.info_attr_names[9], "AXChildren");
  assert.equal(passiveRes.info_attr_names[10], "AXIdentifier");
  assert.equal(passiveRes.info_attr_names[11], "AXHelp");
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

  const identHelpWin = {
    AXRole: "AXWindow",
    AXSubrole: "AXStandardWindow",
    AXTitle: "Identifier And Help Fixture",
    AXPosition: { x: 0, y: 0 },
    AXSize: { w: 800, h: 600 },
    cg_window_id: 704,
    AXChildren: [
      {
        AXRole: "AXGroup",
        AXIdentifier: "react-wrapper-div",
        AXPosition: { x: 0, y: 0 },
        AXSize: { w: 400, h: 100 },
        AXActions: ["AXShowMenu"],
        AXChildren: [
          {
            AXRole: "AXButton",
            AXTitle: "Inside Wrapper",
            AXIdentifier: "submit-btn",
            AXHelp: "Submit the form",
            AXPosition: { x: 10, y: 10 },
            AXSize: { w: 100, h: 30 },
            AXActions: ["AXPress"],
          },
        ],
      },
      {
        AXRole: "AXButton",
        AXTitle: "",
        AXIdentifier: "sidebar-btn",
        AXHelp: "Toggle Sidebar",
        AXPosition: { x: 20, y: 50 },
        AXSize: { w: 28, h: 28 },
        AXActions: ["AXPress"],
      },
      {
        AXRole: "AXCheckBox",
        AXTitle: "",
        AXTitleUIElement: { AXValue: "Notifications" },
        AXHelp: "Show banner alerts",
        AXPosition: { x: 20, y: 90 },
        AXSize: { w: 20, h: 20 },
        AXActions: ["AXPress"],
      },
      {
        AXRole: "AXGroup",
        AXHelp: "Account Panel",
        AXPosition: { x: 0, y: 130 },
        AXSize: { w: 200, h: 40 },
        AXActions: ["AXShowMenu"],
        AXChildren: [
          {
            AXRole: "AXButton",
            AXTitle: "Sign Out",
            AXPosition: { x: 10, y: 135 },
            AXSize: { w: 70, h: 24 },
            AXActions: ["AXPress"],
          },
        ],
      },
      {
        AXRole: "AXButton",
        AXTitle: "Blank Meta",
        AXIdentifier: "   ",
        AXHelp: "\n\t ",
        AXPosition: { x: 20, y: 190 },
        AXSize: { w: 80, h: 24 },
        AXActions: ["AXPress"],
      },
      {
        AXRole: "AXButton",
        AXTitle: "Clipped Meta",
        AXIdentifier: "i".repeat(600),
        AXHelp: "h".repeat(600),
        AXPosition: { x: 20, y: 230 },
        AXSize: { w: 80, h: 24 },
        AXActions: ["AXPress"],
      },
    ],
  };
  const identHelpRes = runTool("inspect_observation", { app: { pid: 206 }, windows: [identHelpWin], interactive: true });
  assert.equal(identHelpRes.elements.some((e) => e.identifier === "react-wrapper-div"), false);
  const insideBtn = identHelpRes.elements.find((e) => e.label === "Inside Wrapper");
  assert.equal(insideBtn?.identifier, "submit-btn");
  assert.equal(insideBtn?.help, "Submit the form");
  const iconBtn = identHelpRes.elements.find((e) => e.identifier === "sidebar-btn");
  assert.equal(iconBtn?.label, "Toggle Sidebar");
  assert.equal(iconBtn?.help, "Toggle Sidebar");
  const notifCb = identHelpRes.elements.find((e) => e.role === "AXCheckBox");
  assert.equal(notifCb?.label, "Notifications");
  assert.equal(notifCb?.help, "Show banner alerts");
  const helpGroup = identHelpRes.elements.find((e) => e.role === "AXGroup");
  assert.equal(helpGroup?.help, "Account Panel");
  assert.equal(helpGroup?.label, undefined);
  const blankBtn = identHelpRes.elements.find((e) => e.label === "Blank Meta");
  assert.equal(blankBtn?.identifier, undefined);
  assert.equal(blankBtn?.help, undefined);
  const clippedBtn = identHelpRes.elements.find((e) => e.label === "Clipped Meta");
  assert.equal(clippedBtn?.identifier?.length, 512);
  assert.equal(clippedBtn?.help?.length, 512);

  const menuItems = [
    { AXRole: "AXMenuItem", AXTitle: "New", actions: ["AXPress"] },
    { AXRole: "AXMenuItem", AXTitle: "", actions: [] },
    { AXRole: "AXMenuItem", AXTitle: "Open…", actions: ["AXPress"] },
    { AXRole: "AXMenuItem", AXTitle: "Save", actions: ["AXPress"] },
    { AXRole: "AXMenuItem", AXTitle: "Save", actions: ["AXPress"] },
    { AXRole: "AXMenuItem", AXTitle: "Save As…", actions: ["AXPress"] },
    ...Array.from({ length: 22 }, (_, i) => ({ AXRole: "AXMenuItem", AXTitle: `Extra ${i + 1}`, actions: ["AXPress"] })),
  ];
  const menuApp = {
    AXMenuBar: {
      AXRole: "AXMenuBar",
      AXChildren: [
        {
          AXRole: "AXMenuBarItem",
          AXTitle: "File",
          actions: ["AXPress"],
          AXChildren: [{ AXRole: "AXMenu", AXChildren: menuItems }],
        },
        {
          AXRole: "AXMenuBarItem",
          AXTitle: "Edit",
          actions: ["AXPress"],
          AXChildren: [{ AXRole: "AXMenu", AXChildren: [{ AXRole: "AXMenuItem", AXTitle: "" }] }],
        },
      ],
    },
  };
  const missSub = runTool("inspect_menu_items", { app: menuApp, path: ["File", "Save Everything"] });
  assert.equal(missSub.ok, false);
  assert.equal(missSub.name, "menu_item_not_found");
  assert.match(missSub.reason, /^menu_item_not_found: Save Everything under File; available: New, Open…, Save, Save As…, Extra 1, /);
  assert.match(missSub.reason, /; use the exact observed title;/);
  const availMatch = missSub.reason.match(/; available: ([^;]+); use the exact observed title/);
  assert.ok(availMatch);
  const availItems = availMatch[1].split(", ");
  assert.equal(availItems.length, 20);
  assert.equal(new Set(availItems).size, 20);
  assert.equal(availItems[0], "New");
  assert.equal(availItems[3], "Save As…");
  assert.equal(availItems[19], "Extra 16");
  assert.equal(availItems.includes("Extra 17"), false);

  const missTop = runTool("inspect_menu_items", { app: menuApp, path: ["Window"] });
  assert.equal(missTop.ok, false);
  assert.equal(missTop.name, "menu_item_not_found");
  assert.match(missTop.reason, /^menu_item_not_found: Window under ; available: File, Edit; use the exact observed title/);

  const missEmpty = runTool("inspect_menu_items", { app: menuApp, path: ["Edit", "Undo"] });
  assert.equal(missEmpty.ok, false);
  assert.equal(missEmpty.name, "menu_item_not_found");
  assert.match(missEmpty.reason, /^menu_item_not_found: Undo under Edit; use the exact observed title/);
  assert.doesNotMatch(missEmpty.reason, /available:/);

  const hitMenu = runTool("inspect_menu_items", { app: menuApp, path: ["File", "Save As…"] });
  assert.equal(hitMenu.ok, true);
  assert.deepEqual(hitMenu.result.menu, ["File", "Save As…"]);

  assert.deepEqual(hitMenu.presses, ["Save As…"], "a listed item is pressed directly, without opening its menu first");
  for (const spelling of ["Save As...", "save as", "SAVE AS…"]) {
    const loose = runTool("inspect_menu_items", { app: menuApp, path: ["file", spelling] });
    assert.equal(loose.ok, true, spelling);
    assert.deepEqual(loose.result.menu, ["File", "Save As…"]);
  }
  const buyApp = { AXMenuBar: { AXRole: "AXMenuBar", AXChildren: [{ AXRole: "AXMenuBarItem", AXTitle: "File", actions: ["AXPress"],
    AXChildren: [{ AXRole: "AXMenu", AXChildren: [{ AXRole: "AXMenuItem", AXTitle: "Check Out", actions: ["AXPress"] }] }] }] } };
  const disguised = runTool("inspect_menu_items", { app: buyApp, path: ["File", "chec\u212A out"] });
  assert.equal(disguised.name, "menu_item_not_found", "a look-alike letter that the purchase check does not read must not match");
  assert.deepEqual(disguised.presses, ["File"]);
  assert.equal(runTool("inspect_menu_items", { app: buyApp, path: ["File", "check out..."] }).ok, true);
  const lazyApp = { AXMenuBar: { AXRole: "AXMenuBar", AXChildren: [{ AXRole: "AXMenuBarItem", AXTitle: "File", actions: ["AXPress"],
    AXChildren: [{ AXRole: "AXMenu", AXChildren: [{ AXRole: "AXMenuItem", AXTitle: "Open Recent", actions: ["AXPress"] }] }] }] } };
  const lazy = runTool("inspect_menu_items", { app: lazyApp, path: ["File", "Open Recent", "a.txt"] });
  assert.deepEqual(lazy.presses, ["File", "Open Recent"], "a submenu that fills in when opened is opened from the top");
  for (const [file, follows] of [["libvclplug_osxlo.dylib", true], ["libvcllo.dylib", false], ["libvclplug_osxlo.txt", false]])
    assert.equal(runTool("inspect_follows_cursor", { file }).follows, follows, file);
  const win = (id, onscreen) => ({ kCGWindowNumber: id, kCGWindowOwnerPID: 7, kCGWindowLayer: 0, kCGWindowBounds: { X: 10, Y: 20, Width: 300, Height: 200 }, ...(onscreen ? { kCGWindowIsOnscreen: true } : {}) });
  assert.equal(runTool("inspect_window_match", { minimized: true, pid: 7, bounds: { x: 10, y: 20, w: 300, h: 200 }, windows: [win(1, true), win(2, false)] }).window_id, 2, "a visible window with the same frame is not the minimized one");
  const inWindow = (AXMinimized) => ({ AXRole: "AXButton", AXParent: { AXRole: "AXGroup", AXParent: { AXRole: "AXWindow", AXMinimized } } });
  assert.equal(runTool("inspect_minimized", { element: inWindow(true) }).minimized, true);
  assert.equal(runTool("inspect_minimized", { element: inWindow(false) }).minimized, false);
  const doubled = runTool("inspect_menu_items", { app: menuApp, path: ["File", "Save"] });
  assert.equal(doubled.name, "menu_item_ambiguous");
  assert.deepEqual(doubled.presses, []);
  const greyApp = { AXMenuBar: { AXRole: "AXMenuBar", AXChildren: [{ AXRole: "AXMenuBarItem", AXTitle: "Edit", actions: ["AXPress"],
    AXChildren: [{ AXRole: "AXMenu", AXChildren: [{ AXRole: "AXMenuItem", AXTitle: "Paste", AXEnabled: false, actions: ["AXPress"] }] }] }] } };
  const grey = runTool("inspect_menu_items", { app: greyApp, path: ["Edit", "Paste"] });
  assert.equal(grey.name, "menu_item_disabled");
  assert.deepEqual(grey.presses, ["Edit"], "a closed menu can hold a stale disabled state, so it is opened once before refusing");

  const ask = runTool("inspect_web_ask", { pid: 4242, times: [100, 100.5, 102.9, 103, 105.9, 106.5] });
  assert.deepEqual(ask.due, [true, false, false, true, false, true], "repeating the write restarts Chromium's two-second wait");
  assert.deepEqual(ask.entry, [106.5, 3]);
  const page = { AXRole: "AXWindow", AXChildren: [{ AXRole: "AXGroup", AXChildren: [{ AXRole: "AXWebArea", AXChildren: [] }] }] };
  assert.equal(runTool("inspect_web_area", { windows: [page] }).found, true);
  assert.equal(runTool("inspect_web_area", { windows: [{ AXRole: "AXWindow", AXChildren: [{ AXRole: "AXGroup" }] }] }).found, false);
  const crowded = { AXRole: "AXWindow", AXChildren: [{ AXRole: "AXTabGroup", AXChildren: Array.from({ length: 2100 }, () => ({ AXRole: "AXRadioButton" })) }] };
  assert.equal(runTool("inspect_web_area", { windows: [crowded] }).found, true, "a search that was cut short must not claim there is no page");
  assert.deepEqual(runTool("inspect_window_point", { origin: { x: 1146, y: 234 }, x: 1200, y: 300 }), { x: 54, y: 66 });

  assert.deepEqual(runTool("inspect_no_caret", {}), { none: [true, true], some: [false, false] }, "a control without a caret is typed into with key events");

  const sizedBar = (w, h, extra = {}) => ({ AXRole: "AXScrollBar", AXValue: 5, AXPosition: { x: 0, y: 0 }, AXSize: { w, h }, ...extra });
  const runsAlong = (element, horizontal) => runTool("inspect_scroll_bar", { element, horizontal }).value;
  assert.equal(runsAlong(sizedBar(17, 873), false), 5);
  assert.equal(runsAlong(sizedBar(17, 873), true), null);
  assert.equal(runsAlong(sizedBar(1980, 17), true), 5);
  assert.equal(runsAlong(sizedBar(17, 873, { AXOrientation: "AXHorizontalOrientation" }), true), 5, "a reported orientation wins over the shape");
  assert.equal(runsAlong(sizedBar(20, 20), false), null);

  const directAvail = runTool("inspect_menu_items", { parent: menuApp.AXMenuBar, role: "AXMenuBarItem" });
  assert.deepEqual(directAvail.available, ["File", "Edit"]);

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

  const slowApp = runTool("inspect_observation", { app: { pid: 206 }, windows: [manyWin], test_node_delay_us: 50000 });
  assert.equal(slowApp.truncated, false, "a slow background app with few controls is read to the end");
  assert.equal(slowApp.elements.length, 41);

  const slowMenu = runTool("inspect_observation", {
    app: { pid: 207, AXMenuBar: { AXRole: "AXMenuBar", AXChildren: Array.from({ length: 200 }, (_, i) => ({ AXRole: "AXMenuBarItem", AXTitle: `Menu ${i}` })) } },
    windows: [manyWin], detail: "full", test_node_delay_us: 20000,
  });
  assert.equal(slowMenu.elements.filter((e) => /^Btn /.test(e.label ?? "")).length, 40, "menus cannot use up the window's reading time");

  assert.deepEqual(runTool("inspect_scroll", { before: 0.2, after: 0.4, forward: true }), { before: 0.2, after: 0.4, moved: true, verified: true });
  assert.deepEqual(runTool("inspect_scroll", { before: 0.4, after: 0.2, forward: true }), { before: 0.4, after: 0.2, verified: false }, "a list that grew while scrolling is unverified, not unmoved");
  const stuck = runTool("inspect_scroll", { before: 0, after: 0, forward: true });
  assert.equal(stuck.moved, false);
  assert.match(stuck.note, /^Nothing moved: this app ignored background scrolling/);
  assert.match(runTool("inspect_scroll", { before: 1, after: 1, forward: true }).note, /already at the end/);
  assert.match(runTool("inspect_scroll", { before: 0, after: 0, forward: false }).note, /already at the end/);
  assert.match(runTool("inspect_scroll", { before: 0.9995, after: 0.9995, forward: true }).note, /^Nothing moved/, "the last rows of a long list stay reachable");
  assert.match(runTool("inspect_scroll", { before: 45, after: 45, forward: true }).note, /^Nothing moved/, "a scrollbar in other units is not at its end");

  const text = (value) => ({ AXRole: "AXStaticText", AXValue: value });
  assert.equal(runTool("inspect_inner_label", { element: { AXRole: "AXButton", AXChildren: [{ AXRole: "AXGroup", AXChildren: [text("Buy now")] }] } }).label, "Buy now");
  const bar = (AXOrientation, AXValue) => ({ AXRole: "AXScrollBar", AXOrientation, AXValue });
  const area = { AXRole: "AXScrollArea", AXChildren: [bar("AXHorizontalOrientation", 0.1), text("Body"), bar("AXVerticalOrientation", 0.3)] };
  assert.equal(runTool("inspect_scroll_bar", { element: area }).value, 0.3, "a scrollbar listed only as a child is found");
  assert.equal(runTool("inspect_scroll_bar", { element: area, horizontal: true }).value, 0.1);
  assert.equal(runTool("inspect_scroll_bar", { element: { ...area, AXVerticalScrollBar: bar("AXVerticalOrientation", 0.7) } }).value, 0.7);
  assert.equal(runTool("inspect_scroll_bar", { element: { ...area, AXRole: "AXGroup" } }).value, null);
  assert.equal(runTool("inspect_nearest_scroll_bar", { element: { AXRole: "AXButton", AXParent: { AXRole: "AXGroup", AXParent: area } } }).value, 0.3);
  assert.equal(runTool("inspect_nearest_scroll_bar", { element: { AXRole: "AXButton", AXParent: { AXRole: "AXPopover", AXParent: area } } }).value, null, "scrolling inside a popover never reaches the list behind it");
  const list = { ...area, name: "list", AXPosition: { x: 0, y: 0 }, AXSize: { w: 10, h: 10 } };
  const button = { AXRole: "AXButton", name: "row" };
  const panel = { AXRole: "AXGroup", name: "panel" };
  const found = (hit, children, extra = {}) => runTool("inspect_scroll_bars_in", { hit, window: { AXRole: "AXWindow", AXChildren: children, ...extra } });
  assert.deepEqual(found(button, [{ ...list, AXChildren: [button, bar("AXVerticalOrientation", 0.3)] }]), { values: [0.3], may_write: true }, "a control inside the list scrolls it even when the app hides the link upwards");
  assert.deepEqual(found(panel, [list, panel]), { values: [0.3], may_write: false }, "a list behind a panel is watched, never written");
  assert.deepEqual(found({ AXRole: "AXPopover", AXParent: list }, [list]).values, [], "a popover does not lead to the list under it");
  assert.deepEqual(found(null, [list], { AXSheets: [{ AXRole: "AXSheet" }] }).values, [], "an open sheet blocks the list behind it");
  assert.equal(runTool("inspect_inner_label", { element: { AXRole: "AXTextField", AXChildren: [text("Buy now")] } }).label, null);

  const odd = runTool("inspect_nonfinite", {});
  assert.deepEqual(odd.rows[0], { label: "Moving", value: "ab\uFFFD", position: { x: null, y: null } });
  const custom = "Name:Move previous\nTarget:0x0\nSelector:(null)";
  assert.equal(runTool("inspect_action", { action: "Move previous", names: ["AXPress", custom] }).action, custom);
  assert.equal(runTool("inspect_action", { action: "AXPress", names: ["AXPress", custom] }).action, "AXPress");
  const twice = spawnSync(testBin, [JSON.stringify({ tool: "inspect_action", args: { action: "Move previous", names: [custom, `${custom}2`] } })], { encoding: "utf8" });
  assert.equal(twice.status, 1);
  assert.match(twice.stderr, /more than one action on this element has that name/);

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

  const slow = path.join(dir, "slow-quit");
  fs.writeFileSync(`${slow}.m`, `#import <Cocoa/Cocoa.h>
@interface D : NSObject <NSApplicationDelegate> @end
@implementation D
- (void)applicationDidFinishLaunching:(NSNotification *)n { puts("ready"); fflush(stdout); }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)a { usleep(600000); return NSTerminateNow; }
@end
int main(void) { @autoreleasepool { NSApplication *a=NSApplication.sharedApplication; [a setActivationPolicy:NSApplicationActivationPolicyAccessory]; D *d=[D new]; a.delegate=d; [a run]; } return 0; }`);
  const built = spawnSync("clang", ["-fobjc-arc", "-framework", "Cocoa", `${slow}.m`, "-o", slow], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const app = spawn(slow, [], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => { try { app.kill("SIGKILL"); } catch {} });
  await new Promise((resolve) => app.stdout.once("data", resolve));
  const quit = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("kill_app did not reply")), 8_000);
    replies.set(9001, (msg) => { clearTimeout(timer); resolve(msg); });
    agent.stdin.write(`${JSON.stringify({ id: 9001, cmd: "execute", tool: "kill_app", args: { pid: app.pid } })}\n`);
  });
  assert.equal(quit.ok, true, JSON.stringify(quit));
  assert.equal(quit.data.killed, true);
  assert.equal(quit.data.force_used, false);
});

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

function compileAx(binary, extra = []) {
  const res = spawnSync("clang", [...AX_FLAGS, ...extra, AX_SRC, "-o", binary], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr.trim(), "", `unexpected clang warnings:\n${res.stderr}`);
}

test("native primary-window selector, list_windows metadata, get_app_state ordering, capturableWindow tolerance, and recording crop clamping", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-ax-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "ax-test");
  compileAx(bin, ["-DCU_TEST=1"]);

  const runTool = (tool, args) => {
    const r = spawnSync(bin, [JSON.stringify({ tool, args })], { encoding: "utf8" });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  };

  const electronWindows = [
    {
      AXRole: "AXWindow", AXSubrole: "AXDialog", AXTitle: "Window",
      AXPosition: { x: 100, y: 100 }, AXSize: { w: 66, h: 20 },
      cg_window_id: 901, AXChildren: [{ AXRole: "AXStaticText", AXTitle: "Indicator" }],
    },
    {
      AXRole: "AXWindow", AXSubrole: "AXDialog", AXTitle: "Quick Palette",
      AXPosition: { x: 200, y: 120 }, AXSize: { w: 320, h: 180 },
      cg_window_id: 902, AXChildren: [{ AXRole: "AXButton", AXTitle: "PaletteBtn" }],
    },
    {
      AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "Main Electron App",
      AXMain: true, AXPosition: { x: 80, y: 60 }, AXSize: { w: 1280, h: 820 },
      cg_window_id: 13881, AXChildren: [{ AXRole: "AXButton", AXTitle: "PrimaryAction" }],
    },
    {
      AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "Secondary Window",
      AXPosition: { x: 140, y: 90 }, AXSize: { w: 900, h: 700 },
      cg_window_id: 13882, AXChildren: [{ AXRole: "AXButton", AXTitle: "SecondaryAction" }],
    },
  ];

  const primary = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows });
  assert.equal(primary.status, 0, primary.stderr);
  assert.equal(primary.json.found, true);
  assert.equal(primary.json.window_index, 2);
  assert.equal(primary.json.cg_window_id, 13881);

  const preferred = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows, preferred_window_id: 13882 });
  assert.equal(preferred.status, 0, preferred.stderr);
  assert.equal(preferred.json.window_index, 3);
  assert.equal(preferred.json.cg_window_id, 13882);

  const indicatorPref = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows, preferred_window_id: 901 });
  assert.equal(indicatorPref.status, 0, indicatorPref.stderr);
  assert.equal(indicatorPref.json.window_index, 2);
  assert.equal(indicatorPref.json.cg_window_id, 13881);

  const cgResolve = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows, window_id: 13881 });
  assert.equal(cgResolve.status, 0, cgResolve.stderr);
  assert.equal(cgResolve.json.resolved_window_index, 2);

  const idxResolve = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows, window_id: 1 });
  assert.equal(idxResolve.status, 0, idxResolve.stderr);
  assert.equal(idxResolve.json.resolved_window_index, 1);

  const missResolve = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: electronWindows, window_id: 99999 });
  assert.equal(missResolve.status, 0, missResolve.stderr);
  assert.equal(missResolve.json.resolved_window_index, null);

  const zeroWidWins = [
    { AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "ZeroWidHuge", AXPosition: { x: 0, y: 0 }, AXSize: { w: 2000, h: 1200 }, cg_window_id: 0 },
    { AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "RealWid", AXPosition: { x: 50, y: 50 }, AXSize: { w: 800, h: 600 }, cg_window_id: 505 },
  ];
  const nonZeroChoice = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: zeroWidWins });
  assert.equal(nonZeroChoice.json.window_index, 1);
  assert.equal(nonZeroChoice.json.cg_window_id, 505);

  const withCG = (win, layer = 0) => ({
    ...win,
    cg_info: {
      kCGWindowOwnerPID: 42, kCGWindowNumber: win.cg_window_id, kCGWindowLayer: layer, kCGWindowName: win.AXTitle,
      kCGWindowBounds: { X: win.AXPosition.x, Y: win.AXPosition.y, Width: win.AXSize.w, Height: win.AXSize.h },
    },
  });
  const listed = runTool("inspect_observation", { app: { pid: 42 }, windows: electronWindows.map(win => withCG(win)), list_windows: true });
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.json.elements.length, 4);
  assert.deepEqual(listed.json.elements.map((w) => w.windowIndex), [0, 1, 2, 3]);
  assert.equal(listed.json.elements[0].cg_window_id, 901);
  assert.equal(listed.json.elements[0].capturable, false);
  assert.equal(listed.json.elements[0].parked, false);
  assert.equal(listed.json.elements[2].cg_window_id, 13881);
  assert.equal(listed.json.elements[2].capturable, true);
  assert.equal(listed.json.elements[2].parked, false);

  const floating = withCG(electronWindows[1], 3);
  const panel = floating.cg_info;
  const splash = { window_id: 904, pid: 42, layer: 0 };
  const visible = { window_id: 902, pid: 42, layer: 3 };
  const launch = (launch_windows, selected = floating) => {
    const reply = runTool("inspect_primary_window", { app: { pid: 42 }, pid: 42, windows: [selected], launch_windows });
    assert.equal(reply.status, 0, reply.stderr);
    return reply.json.window;
  };
  assert.equal(launch([splash]), null);
  assert.deepEqual(launch([splash, visible]), visible);
  assert.equal(launch([{ ...visible, pid: 43 }]), null);
  assert.equal(launch([{ ...visible, layer: 8 }]), null);
  assert.equal(launch([splash, visible], { ...floating, cg_info: { ...panel, kCGWindowSharingState: 0 } }), null);
  const panelBounds = { x: 200, y: 120, w: 320, h: 180 };
  const match = (windows, exact_window) => runTool("inspect_window_match", { pid: 42, bounds: panelBounds, windows, exact_window });
  const sameFrame = { ...panel, kCGWindowNumber: 903, kCGWindowLayer: 0 };
  const panelShot = match([sameFrame, panel], 902);
  assert.equal(panelShot.status, 0, panelShot.stderr);
  assert.equal(panelShot.json.window_id, 902);
  assert.equal(match([panel]).status, 1);
  assert.equal(match([sameFrame], 902).status, 1);
  const rejected = [
    { ...panel, kCGWindowOwnerPID: 43 },
    { ...panel, kCGWindowSharingState: 0 },
    { ...panel, kCGWindowBounds: null },
    { ...panel, kCGWindowBounds: undefined },
    { ...panel, kCGWindowNumber: 903 },
    { ...panel, kCGWindowBounds: { ...panel.kCGWindowBounds, X: 205 } },
    ...[-1, 8, 24, 101, 1000].map(kCGWindowLayer => ({ ...panel, kCGWindowLayer })),
  ];
  for (const other of rejected) assert.equal(match([other], 902).status, 1);
  const panels = runTool("inspect_observation", {
    app: { pid: 42 }, list_windows: true,
    windows: [floating, ...rejected.map(cg_info => ({ ...floating, cg_info })), withCG(electronWindows[0], 3), { ...floating, AXMinimized: true }],
  });
  assert.equal(panels.status, 0, panels.stderr);
  assert.deepEqual(panels.json.elements.map(w => w.capturable), [true, ...rejected.map(() => false), false, false]);

  const walked = runTool("inspect_observation", { app: { pid: 42 }, windows: electronWindows });
  assert.equal(walked.status, 0, walked.stderr);
  const firstWinEl = walked.json.elements.find((e) => e.windowIndex >= 0);
  assert.equal(firstWinEl.windowIndex, 2);
  assert.equal(firstWinEl.label, "Main Electron App");

  const byCgId = runTool("inspect_observation", { app: { pid: 42 }, windows: electronWindows, window_id: 13882 });
  assert.equal(byCgId.status, 0, byCgId.stderr);
  assert.ok(byCgId.json.elements.length > 0);
  assert.ok(byCgId.json.elements.every((e) => e.windowIndex === 3));

  const tolPass = runTool("inspect_window_match", {
    pid: 42,
    bounds: { x: 100, y: 200, w: 600, h: 400 },
    windows: [{ kCGWindowOwnerPID: 42, kCGWindowLayer: 0, kCGWindowNumber: 777, kCGWindowBounds: { X: 102, Y: 198, Width: 598, Height: 402 } }],
  });
  assert.equal(tolPass.status, 0, tolPass.stderr);
  assert.equal(tolPass.json.window_id, 777);

  const tolFail = runTool("inspect_window_match", {
    pid: 42,
    bounds: { x: 100, y: 200, w: 600, h: 400 },
    windows: [{ kCGWindowOwnerPID: 42, kCGWindowLayer: 0, kCGWindowNumber: 777, kCGWindowBounds: { X: 103, Y: 200, Width: 600, Height: 400 } }],
  });
  assert.equal(tolFail.status, 1);

  const clamped = runTool("inspect_recording_crop", { display: { x: 0, y: 0, w: 1440, h: 900 }, region: [-1, -2, 1443, 904] });
  assert.equal(clamped.status, 0, clamped.stderr);
  assert.equal(clamped.json.valid, true);
  assert.deepEqual(clamped.json.crop, { x: 0, y: 0, w: 1440, h: 900 });

  const outside = runTool("inspect_recording_crop", { display: { x: 0, y: 0, w: 1440, h: 900 }, region: [2000, 0, 400, 300] });
  assert.equal(outside.status, 0, outside.stderr);
  assert.equal(outside.json.valid, false);

  const blankImg = runTool("inspect_image_ops", { w: 400, h: 300, wid: 77, max_dimension: 960, blank: true });
  assert.equal(blankImg.status, 0, blankImg.stderr);
  assert.equal(blankImg.json.blank, true);

  const imgA = runTool("inspect_image_ops", { w: 1200, h: 800, wid: 77, max_dimension: 960, r: 20, g: 40, b: 60 });
  const imgA2 = runTool("inspect_image_ops", { w: 1200, h: 800, wid: 77, max_dimension: 960, r: 20, g: 40, b: 60 });
  const imgDiffColor = runTool("inspect_image_ops", { w: 1200, h: 800, wid: 77, max_dimension: 960, r: 21, g: 40, b: 60 });
  const imgDiffDim = runTool("inspect_image_ops", { w: 1200, h: 800, wid: 77, max_dimension: 640, r: 20, g: 40, b: 60 });
  const imgDiffWid = runTool("inspect_image_ops", { w: 1200, h: 800, wid: 78, max_dimension: 960, r: 20, g: 40, b: 60 });
  assert.equal(imgA.status, 0, imgA.stderr);
  assert.equal(imgA.json.blank, false);
  assert.match(imgA.json.frame_hash, /^h77-1200x800-[0-9a-f]{16}$/);
  assert.equal(imgA.json.frame_hash, imgA2.json.frame_hash);
  assert.notEqual(imgA.json.frame_hash, imgDiffColor.json.frame_hash);
  assert.notEqual(imgA.json.frame_hash, imgDiffDim.json.frame_hash);
  assert.notEqual(imgA.json.frame_hash, imgDiffWid.json.frame_hash);

  const scaledDown = runTool("inspect_image_ops", { w: 2000, h: 1000, wid: 77, max_dimension: 800, r: 10, g: 20, b: 30 });
  assert.equal(scaledDown.status, 0, scaledDown.stderr);
  assert.deepEqual(scaledDown.json.scaled, { w: 800, h: 400 });

  const notUpscaled = runTool("inspect_image_ops", { w: 600, h: 400, wid: 77, max_dimension: 800, r: 10, g: 20, b: 30 });
  assert.equal(notUpscaled.status, 0, notUpscaled.stderr);
  assert.deepEqual(notUpscaled.json.scaled, { w: 600, h: 400 });

  const infoShape = runTool("inspect_observation", {
    app: { pid: 42 },
    windows: [{
      AXRole: "AXWindow", AXSubrole: "AXStandardWindow", AXTitle: "", AXDescription: "Fallback Label",
      AXEnabled: true, AXFocused: false, AXPosition: { x: 10, y: 20 }, AXSize: { w: 500, h: 400 },
      cg_window_id: 555, actions: ["AXRaise"],
      AXChildren: [{ AXRole: "AXTextField", AXTitle: "Email", AXValue: "hi@example.com", AXEnabled: true, AXFocused: true, AXPosition: { x: 20, y: 40 }, AXSize: { w: 200, h: 28 }, actions: ["AXConfirm"] }],
    }],
  });
  assert.equal(infoShape.status, 0, infoShape.stderr);
  const winInfoEl = infoShape.json.elements.find((e) => e.role === "AXWindow");
  const tfEl = infoShape.json.elements.find((e) => e.role === "AXTextField");
  assert.equal(winInfoEl.label, "Fallback Label");
  assert.deepEqual(winInfoEl.actions, ["AXRaise"]);
  assert.equal(tfEl.value, "hi@example.com");
  assert.equal(tfEl.focused, true);
  assert.deepEqual(tfEl.position, { x: 20, y: 40 });
  assert.deepEqual(tfEl.size, { w: 200, h: 28 });

  const mirrorBlocked = runTool("inspect_mirrored_guard", { mirrored: true });
  assert.equal(mirrorBlocked.status, 0, mirrorBlocked.stderr);
  assert.equal(mirrorBlocked.json.blocked, true);
  assert.equal(mirrorBlocked.json.reason, "mirrored_display_active");

  const mirrorAllowed = runTool("inspect_mirrored_guard", { mirrored: true, allow_env: "1" });
  assert.equal(mirrorAllowed.status, 0, mirrorAllowed.stderr);
  assert.equal(mirrorAllowed.json.blocked, false);
  assert.equal(mirrorAllowed.json.reason, null);

  const nonMirrored = runTool("inspect_mirrored_guard", { mirrored: false });
  assert.equal(nonMirrored.status, 0, nonMirrored.stderr);
  assert.equal(nonMirrored.json.blocked, false);
});

test("resolve() narrows duplicate helper processes to NSApplicationActivationPolicyRegular and line-2404 tools honor input_app_ref", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-resolve-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "fixture.m");
  const bin = path.join(dir, "fixture");
  fs.writeFileSync(src, `
#import <Cocoa/Cocoa.h>
@interface CUFakeApp : NSObject
@property pid_t processIdentifier;
@property NSString *localizedName;
@property NSString *bundleIdentifier;
@property NSApplicationActivationPolicy activationPolicy;
@property(getter=isTerminated) BOOL terminated;
@property(getter=isActive) BOOL active;
@end
@implementation CUFakeApp
@end
@interface CUFakeWorkspace : NSObject
+ (instancetype)sharedWorkspace;
- (NSArray *)runningApplications;
- (NSRunningApplication *)frontmostApplication;
@end
@implementation CUFakeWorkspace
+ (instancetype)sharedWorkspace { static id ws; if(!ws) ws = [self new]; return ws; }
- (NSArray *)runningApplications {
  CUFakeApp *front = [CUFakeApp new];
  front.processIdentifier = 999; front.localizedName = @"UserFront"; front.bundleIdentifier = @"com.user.front"; front.activationPolicy = NSApplicationActivationPolicyRegular; front.active = YES;
  CUFakeApp *electronMain = [CUFakeApp new];
  electronMain.processIdentifier = 500; electronMain.localizedName = @"ElectronApp"; electronMain.bundleIdentifier = @"com.example.electron"; electronMain.activationPolicy = NSApplicationActivationPolicyRegular;
  CUFakeApp *electronHelper = [CUFakeApp new];
  electronHelper.processIdentifier = 501; electronHelper.localizedName = @"ElectronApp"; electronHelper.bundleIdentifier = @"com.example.electron"; electronHelper.activationPolicy = NSApplicationActivationPolicyProhibited;
  CUFakeApp *electronGpu = [CUFakeApp new];
  electronGpu.processIdentifier = 502; electronGpu.localizedName = @"ElectronApp"; electronGpu.bundleIdentifier = @"com.example.electron"; electronGpu.activationPolicy = NSApplicationActivationPolicyAccessory;
  CUFakeApp *dupA = [CUFakeApp new];
  dupA.processIdentifier = 600; dupA.localizedName = @"DualRegular"; dupA.bundleIdentifier = @"com.example.dual"; dupA.activationPolicy = NSApplicationActivationPolicyRegular;
  CUFakeApp *dupB = [CUFakeApp new];
  dupB.processIdentifier = 601; dupB.localizedName = @"DualRegular"; dupB.bundleIdentifier = @"com.example.dual"; dupB.activationPolicy = NSApplicationActivationPolicyRegular;
  return @[front, electronMain, electronHelper, electronGpu, dupA, dupB];
}
- (NSRunningApplication *)frontmostApplication { return (NSRunningApplication *)self.runningApplications[0]; }
@end
#define NSWorkspace CUFakeWorkspace
#import <ApplicationServices/ApplicationServices.h>
#include <signal.h>
static int fakeKill(pid_t pid, int sig) { return 0; }
#define kill fakeKill
#define AXIsProcessTrusted() true
#define CU_TEST 1
#define main unusedNativeMain
#include ${JSON.stringify(AX_SRC)}
#undef main
#undef NSWorkspace
int main(int argc, const char *argv[]) { @autoreleasepool {
  if(argc != 2) return 2;
  NSDictionary *req = [NSJSONSerialization JSONObjectWithData:[[NSString stringWithUTF8String:argv[1]] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
  @try {
    if([req[@"mode"] isEqual:@"resolve"]) {
      NSRunningApplication *a = resolve(req[@"ref"]);
      cuPrint(@{ @"pid": a ? @(a.processIdentifier) : NSNull.null, @"name": a.localizedName ?: NSNull.null });
      return 0;
    }
    if([req[@"mode"] isEqual:@"fallback_ref"]) {
      NSDictionary *args = req[@"args"] ?: @{};
      NSDictionary *targetDict = [args[@"target"] isKindOfClass:NSDictionary.class] ? args[@"target"] : nil;
      NSRunningApplication *a = resolve(args[@"app_ref"] ?: targetDict[@"app_ref"] ?: args[@"input_app_ref"]);
      cuPrint(@{ @"pid": a ? @(a.processIdentifier) : NSNull.null });
      return 0;
    }
    return 2;
  } @catch(NSException *e) {
    fprintf(stderr, "%s\\n", e.reason.UTF8String);
    return 1;
  }
} }
`);
  const build = spawnSync("clang", [...AX_FLAGS, "-Wno-unused-function", src, "-o", bin], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const uniqueReg = spawnSync(bin, [JSON.stringify({ mode: "resolve", ref: { bundle_id: "com.example.electron" } })], { encoding: "utf8" });
  assert.equal(uniqueReg.status, 0, uniqueReg.stderr);
  assert.equal(JSON.parse(uniqueReg.stdout).pid, 500);

  const dupReg = spawnSync(bin, [JSON.stringify({ mode: "resolve", ref: { name: "DualRegular" } })], { encoding: "utf8" });
  assert.equal(dupReg.status, 1);
  assert.match(dupReg.stderr, /several running applications match/);

  const fallback = spawnSync(bin, [JSON.stringify({ mode: "fallback_ref", args: { target: { type: "element", windowIndex: 0, path: [] }, input_app_ref: { pid: 500 } } })], { encoding: "utf8" });
  assert.equal(fallback.status, 0, fallback.stderr);
  assert.equal(JSON.parse(fallback.stdout).pid, 500);
});

test("live accessibility agent in window mode reports window_index, batched info(), stream_frame if_none_match, and capture max_dimension without creating a virtual display", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-live-win-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "accessibility");
  const pracBin = path.join(dir, "practice");
  compileAx(bin);

  const perms = JSON.parse(spawnSync(bin, [JSON.stringify({ tool: "permissions", args: {} })], { encoding: "utf8" }).stdout);
  if (!perms.trusted) return t.skip("Accessibility permission unavailable");

  const pracBuild = spawnSync("clang", ["-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "CoreGraphics", path.join(ROOT, "app", "macos", "practice.m"), "-o", pracBin], { encoding: "utf8" });
  assert.equal(pracBuild.status, 0, pracBuild.stderr);

  const isolatedEnv = { ...process.env, HOME: dir, CODEWHALE_CU_TEST_LOCK_DIR: dir };
  const agentProc = spawn(bin, [JSON.stringify({ tool: "agent", args: {} })], { stdio: ["pipe", "pipe", "pipe"], env: isolatedEnv });
  const children = [];
  t.after(() => {
    try { agentProc.stdin.end(); } catch {}
    try { agentProc.kill("SIGTERM"); } catch {}
    for (const c of children) { try { c.kill("SIGKILL"); } catch {} }
  });

  let abuf = "";
  const pending = new Map();
  let reqId = 1;
  agentProc.stdout.on("data", (d) => {
    abuf += d.toString();
    let idx;
    while ((idx = abuf.indexOf("\n")) !== -1) {
      const line = abuf.slice(0, idx).trim();
      abuf = abuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const sendAgent = (cmd, payload = {}) => new Promise((resolve, reject) => {
    const id = reqId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`agent timeout: ${cmd}`)); }, 25_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    agentProc.stdin.write(JSON.stringify({ id, cmd, ...payload }) + "\n");
  });

  const startPractice = async (executable = pracBin) => {
    const p = spawn(executable, [], { stdio: ["ignore", "pipe", "pipe"], env: isolatedEnv });
    children.push(p);
    let ready = false;
    p.stdout.on("data", (d) => { if (d.toString().includes('"ready"')) ready = true; });
    for (let i = 0; i < 120 && !ready; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(ready, "practice app became ready");
    return p;
  };

  const prac1 = await startPractice();
  const waited = await sendAgent("wait_window", { pid: prac1.pid, timeout_ms: 3000 });
  assert.equal(waited.ok, true);
  assert.ok(waited.window && waited.window.window_id > 0 && waited.window.layer === 0);

  const panelBin = path.join(dir, "floating-practice");
  const panelSource = fs.readFileSync(path.join(ROOT, "app", "macos", "practice.m"), "utf8")
    .replace("[self.window orderBack:nil]", "self.window.level = NSFloatingWindowLevel; [self.window orderBack:nil]");
  const panelBuild = spawnSync("clang", ["-x", "objective-c", "-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "CoreGraphics", "-", "-o", panelBin], { input: panelSource, encoding: "utf8" });
  assert.equal(panelBuild.status, 0, panelBuild.stderr);
  const panel = await startPractice(panelBin);
  const launch = await sendAgent("wait_window", { pid: panel.pid, timeout_ms: 3000 });
  assert.equal(launch.window?.layer, 3, JSON.stringify(launch));
  const panelArgs = { app_ref: { pid: panel.pid } };
  const panelList = await sendAgent("execute", { tool: "list_windows", args: panelArgs });
  assert.equal(panelList.data.windows[0].capturable, true);
  assert.equal(panelList.data.windows[0].cg_window_id, launch.window.window_id);
  const panelInfo = await sendAgent("execute", { tool: "window_info", args: { ...panelArgs, window_id: 0 } });
  assert.equal(panelInfo.data.window_id, launch.window.window_id);
  panel.kill("SIGTERM");

  const attachedWin = await sendAgent("container_park", { pid: prac1.pid, virtual_display: false, owner_id: "o1" });
  assert.equal(attachedWin.ok, true, JSON.stringify(attachedWin));
  assert.equal(attachedWin.parked, false, JSON.stringify(attachedWin));
  assert.equal(attachedWin.mode, "window");
  assert.ok(attachedWin.window_id > 0);

  const winfo = await sendAgent("execute", { tool: "window_info", args: { app_ref: { pid: prac1.pid }, preferred_window_id: attachedWin.window_id } });
  assert.equal(winfo.ok, true, JSON.stringify(winfo));
  assert.equal(winfo.data.window_id, attachedWin.window_id);
  assert.equal(winfo.data.window_index, 0);

  const winfoByCg = await sendAgent("execute", { tool: "window_info", args: { app_ref: { pid: prac1.pid }, window_id: attachedWin.window_id } });
  assert.equal(winfoByCg.ok, true, JSON.stringify(winfoByCg));
  assert.equal(winfoByCg.data.window_id, attachedWin.window_id);
  assert.equal(winfoByCg.data.window_index, 0);

  const listed = await sendAgent("execute", { tool: "list_windows", args: { app_ref: { pid: prac1.pid } } });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  const firstWin = listed.data.windows[0];
  assert.equal(firstWin.cg_window_id, attachedWin.window_id);
  assert.equal(firstWin.parked, false);
  assert.equal(firstWin.capturable, true);

  const stateRes = await sendAgent("execute", { tool: "get_app_state", args: { app_ref: { pid: prac1.pid } } });
  assert.equal(stateRes.ok, true, JSON.stringify(stateRes));
  const liveWin = stateRes.data.elements.find((e) => e.role === "AXWindow");
  assert.ok(liveWin, "batched info() returned AXWindow");
  assert.ok(liveWin.position && typeof liveWin.position.x === "number");
  assert.ok(liveWin.size && liveWin.size.w >= 40 && liveWin.size.h >= 40);
  assert.ok(Array.isArray(liveWin.actions));

  const armed = await sendAgent("arm", { target_pid: prac1.pid, awake_s: 2 });
  assert.equal(armed.ok, true, JSON.stringify(armed));
  assert.ok(typeof armed.action === "string" && armed.action.length > 0);
  const settled = await sendAgent("settle", { action: armed.action, target_pid: prac1.pid, report_ms: 120 });
  assert.equal(settled.ok, true, JSON.stringify(settled));
  assert.ok(Array.isArray(settled.new_windows));

  if (perms.screen_recording) {
    let sf1 = await sendAgent("stream_frame", { window_id: attachedWin.window_id, max_dimension: 640 });
    assert.equal(sf1.ok, true, JSON.stringify(sf1));
    assert.equal(sf1.unchanged, false);
    assert.ok(typeof sf1.frame_hash === "string" && sf1.frame_hash.length > 0);
    assert.ok(typeof sf1.data === "string" && sf1.data.length > 100);

    let sf2 = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      sf2 = await sendAgent("stream_frame", { window_id: attachedWin.window_id, max_dimension: 640, if_none_match: sf1.frame_hash });
      assert.equal(sf2.ok, true, JSON.stringify(sf2));
      if (sf2.unchanged === true) break;
      sf1 = sf2;
    }
    assert.equal(sf2.unchanged, true, JSON.stringify(sf2));
    assert.equal(sf2.frame_hash, sf1.frame_hash);
    assert.equal(sf2.data, undefined);
    assert.equal(sf2.window_id, attachedWin.window_id);
    assert.equal(sf2.parked, false);

    const attached = await sendAgent("stream_attach", { window_id: attachedWin.window_id, pid: prac1.pid });
    if (attached.ok && attached.streaming) {
      let streamFrame = null;
      for (let i = 0; i < 15; i++) {
        const probe = await sendAgent("stream_frame", { window_id: attachedWin.window_id, max_dimension: 640 });
        if (probe.ok && probe.source === "stream" && typeof probe.frame_hash === "string" && probe.frame_hash.startsWith("s")) {
          streamFrame = probe;
          break;
        }
        await new Promise((r) => setTimeout(r, 120));
      }
      if (streamFrame) {
        let sfStreamHit = null;
        let expectedHash = streamFrame.frame_hash;
        for (let attempt = 0; attempt < 6; attempt++) {
          sfStreamHit = await sendAgent("stream_frame", { window_id: attachedWin.window_id, max_dimension: 640, if_none_match: expectedHash });
          assert.equal(sfStreamHit.ok, true, JSON.stringify(sfStreamHit));
          if (sfStreamHit.unchanged === true) break;
          if (sfStreamHit.source === "stream" && typeof sfStreamHit.frame_hash === "string") expectedHash = sfStreamHit.frame_hash;
        }
        assert.equal(sfStreamHit.unchanged, true, JSON.stringify(sfStreamHit));
        assert.equal(sfStreamHit.source, "stream");
        assert.equal(sfStreamHit.frame_hash, expectedHash);
        assert.equal(sfStreamHit.data, undefined);
      }
      await sendAgent("stream_detach", { window_id: attachedWin.window_id });
    }

    const capFull = path.join(dir, "cap-full.jpg");
    const capFullRes = await sendAgent("capture", { window_id: attachedWin.window_id, file: capFull, format: "jpg" });
    assert.equal(capFullRes.ok, true, JSON.stringify(capFullRes));
    assert.equal(capFullRes.tried?.[0]?.route, "window-backing-store");
    assert.ok(fs.existsSync(capFull));

    const capSmall = path.join(dir, "cap-small.jpg");
    const capSmallRes = await sendAgent("capture", { window_id: attachedWin.window_id, file: capSmall, format: "jpg", max_dimension: 320 });
    assert.equal(capSmallRes.ok, true, JSON.stringify(capSmallRes));
    assert.ok(capSmallRes.pixels.w <= 320 && capSmallRes.pixels.h <= 320);
    if (Math.max(capFullRes.pixels.w, capFullRes.pixels.h) > 320) {
      assert.equal(Math.max(capSmallRes.pixels.w, capSmallRes.pixels.h), 320);
    }
    const sipsOut = spawnSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", capSmall], { encoding: "utf8" });
    assert.equal(sipsOut.status, 0, sipsOut.stderr);
    const pw = Number(sipsOut.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]);
    const ph = Number(sipsOut.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
    assert.equal(pw, capSmallRes.pixels.w);
    assert.equal(ph, capSmallRes.pixels.h);
  }
});

test("live accessibility agent virtual display park/unpark, keep_display_ttl_ms reuse/expiry, and dead PID pruning", { skip: process.platform !== "darwin" || process.env.CODEWHALE_CU_TEST_VIRTUAL_DISPLAY !== "1" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-live-vdisp-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "accessibility");
  const pracBin = path.join(dir, "practice");
  compileAx(bin);

  const perms = JSON.parse(spawnSync(bin, [JSON.stringify({ tool: "permissions", args: {} })], { encoding: "utf8" }).stdout);
  const caps = JSON.parse(spawnSync(bin, [JSON.stringify({ tool: "input_capabilities", args: {} })], { encoding: "utf8" }).stdout);
  if (!perms.trusted || caps.virtual_display !== 1) return;

  const pracBuild = spawnSync("clang", ["-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "CoreGraphics", path.join(ROOT, "app", "macos", "practice.m"), "-o", pracBin], { encoding: "utf8" });
  assert.equal(pracBuild.status, 0, pracBuild.stderr);

  const isolatedEnv = { ...process.env, HOME: dir, CODEWHALE_CU_TEST_LOCK_DIR: dir, CODEWHALE_CU_VIRTUAL_ALLOW_MIRRORED: "1" };
  const agentProc = spawn(bin, [JSON.stringify({ tool: "agent", args: {} })], { stdio: ["pipe", "pipe", "pipe"], env: isolatedEnv });
  const children = [];
  t.after(() => {
    try { agentProc.stdin.end(); } catch {}
    try { agentProc.kill("SIGTERM"); } catch {}
    for (const c of children) { try { c.kill("SIGKILL"); } catch {} }
  });

  let abuf = "";
  const pending = new Map();
  let reqId = 1;
  agentProc.stdout.on("data", (d) => {
    abuf += d.toString();
    let idx;
    while ((idx = abuf.indexOf("\n")) !== -1) {
      const line = abuf.slice(0, idx).trim();
      abuf = abuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const sendAgent = (cmd, payload = {}) => new Promise((resolve, reject) => {
    const id = reqId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`agent timeout: ${cmd}`)); }, 25_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    agentProc.stdin.write(JSON.stringify({ id, cmd, ...payload }) + "\n");
  });

  const startPractice = async () => {
    const p = spawn(pracBin, [], { stdio: ["ignore", "pipe", "pipe"], env: isolatedEnv });
    children.push(p);
    let ready = false;
    p.stdout.on("data", (d) => { if (d.toString().includes('"ready"')) ready = true; });
    for (let i = 0; i < 120 && !ready; i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(ready, "practice app became ready");
    return p;
  };

  const prac1 = await startPractice();
  await sendAgent("wait_window", { pid: prac1.pid, timeout_ms: 3000 });
  const parked1 = await sendAgent("container_park", { pid: prac1.pid, virtual_display: true, owner_id: "o1" });
  assert.equal(parked1.ok, true, JSON.stringify(parked1));
  assert.equal(parked1.parked, true, JSON.stringify(parked1));
  assert.ok(parked1.window_id > 0);

  const prac2 = await startPractice();
  await sendAgent("wait_window", { pid: prac2.pid, timeout_ms: 3000 });
  const parked2 = await sendAgent("container_park", { pid: prac2.pid, virtual_display: true, owner_id: "o2" });
  assert.equal(parked2.parked, true, JSON.stringify(parked2));

  const unpark1 = await sendAgent("container_unpark", { pid: prac1.pid, window_id: parked1.window_id, owner_id: "o1" });
  assert.equal(unpark1.ok, true, JSON.stringify(unpark1));
  assert.equal(unpark1.restored?.[0]?.restored, true);
  assert.equal(unpark1.restored?.[0]?.removed, true);
  assert.equal(unpark1.restored?.[0]?.kept, false);
  assert.equal(unpark1.virtual_display_active, true);

  await new Promise((resolve) => { prac1.once("exit", resolve); prac1.kill("SIGTERM"); });
  await new Promise((resolve) => { prac2.once("exit", resolve); prac2.kill("SIGKILL"); });
  await new Promise((r) => setTimeout(r, 150));

  const deadUnpark = await sendAgent("container_unpark", { pid: prac2.pid, window_id: parked2.window_id, owner_id: "o2" });
  assert.equal(deadUnpark.ok, true, JSON.stringify(deadUnpark));
  assert.equal(deadUnpark.restored?.[0]?.restored, false);
  assert.equal(deadUnpark.restored?.[0]?.removed, true);
  assert.equal(deadUnpark.restored?.[0]?.kept, false);
  assert.equal(deadUnpark.virtual_display_active, false);

  const prac3 = await startPractice();
  await sendAgent("wait_window", { pid: prac3.pid, timeout_ms: 3000 });
  const parked3 = await sendAgent("container_park", { pid: prac3.pid, virtual_display: true, owner_id: "o3" });
  assert.equal(parked3.parked, true, JSON.stringify(parked3));
  const ttlDispId = parked3.virtual_display_id;
  assert.ok(ttlDispId > 0);

  const unparkKeep = await sendAgent("container_unpark", { pid: prac3.pid, window_id: parked3.window_id, owner_id: "o3", keep_display_ttl_ms: 2000 });
  assert.equal(unparkKeep.ok, true, JSON.stringify(unparkKeep));
  assert.equal(unparkKeep.virtual_display_active, true);
  const statusKept = await sendAgent("container_status");
  assert.equal(statusKept.virtual_display_active, true);
  assert.equal(statusKept.virtual_display_id, ttlDispId);
  assert.deepEqual(statusKept.parked_windows, []);

  const reparked3 = await sendAgent("container_park", { pid: prac3.pid, virtual_display: true, owner_id: "o3" });
  assert.equal(reparked3.parked, true, JSON.stringify(reparked3));
  assert.equal(reparked3.virtual_display_id, ttlDispId);

  const unparkExpire = await sendAgent("container_unpark", { pid: prac3.pid, window_id: reparked3.window_id, owner_id: "o3", keep_display_ttl_ms: 400 });
  assert.equal(unparkExpire.ok, true, JSON.stringify(unparkExpire));
  assert.equal(unparkExpire.virtual_display_active, true);
  await new Promise((r) => setTimeout(r, 650));
  const statusExpired = await sendAgent("container_status");
  assert.equal(statusExpired.virtual_display_active, false, JSON.stringify(statusExpired));

  const parked3Final = await sendAgent("container_park", { pid: prac3.pid, virtual_display: true, owner_id: "o3" });
  assert.equal(parked3Final.parked, true, JSON.stringify(parked3Final));
  await new Promise((resolve) => { prac3.once("exit", resolve); prac3.kill("SIGKILL"); });
  await new Promise((r) => setTimeout(r, 150));

  const statusAfterDead = await sendAgent("container_status");
  assert.equal(statusAfterDead.ok, true, JSON.stringify(statusAfterDead));
  assert.deepEqual(statusAfterDead.parked_windows, []);
  assert.equal(statusAfterDead.virtual_display_active, false);
});

test("rebuilt codewhale-cu universal binary linkage, signature, and native source contracts", { skip: process.platform !== "darwin" }, () => {
  const launcherBin = path.join(ROOT, "assets", "macos", "codewhale-cu");
  assert.ok(fs.existsSync(launcherBin));

  const lipo = spawnSync("lipo", ["-info", launcherBin], { encoding: "utf8" });
  assert.equal(lipo.status, 0, lipo.stderr);
  assert.match(lipo.stdout, /arm64/);
  assert.match(lipo.stdout, /x86_64/);

  const otool = spawnSync("otool", ["-L", launcherBin], { encoding: "utf8" });
  assert.equal(otool.status, 0, otool.stderr);
  for (const fw of ["ScreenCaptureKit", "CoreVideo", "IOSurface", "LocalAuthentication", "QuartzCore"]) {
    assert.match(otool.stdout, new RegExp(fw), `missing framework ${fw}`);
  }
  assert.doesNotMatch(otool.stdout, /AVFoundation/);

  const signed = spawnSync("codesign", ["--verify", "--strict", launcherBin], { encoding: "utf8" });
  assert.equal(signed.status, 0, signed.stderr);

  const previewSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "container-preview.h"), "utf8");
  assert.match(previewSrc, /_userHidden\s*=\s*YES/);
  assert.match(previewSrc, /SCStreamErrorDomain/);
  assert.match(previewSrc, /SCStreamErrorUserStopped/);
  assert.match(previewSrc, /revokedSessionIds/);
  assert.match(previewSrc, /onStateChange/);
  assert.match(previewSrc, /CMTimeMake\(2,\s*1\)/);
  assert.match(previewSrc, /CMTimeMake\(1,\s*12\)/);
  assert.match(previewSrc, /updateConfiguration:/);
  assert.match(previewSrc, /acceptsFirstMouse:/);
  assert.match(previewSrc, /mouseDownCanMoveWindow/);
  assert.match(previewSrc, /onClickZoom/);
  assert.match(previewSrc, /@"focus_session"/);
  assert.match(previewSrc, /@"park_session"/);
  assert.match(previewSrc, /NSTrackingArea/);
  assert.match(previewSrc, /Click to open %@ on your screen/);
  assert.match(previewSrc, /Click to bring %@ to front/);
  assert.match(previewSrc, /reduceMotionOverride/);
  assert.match(previewSrc, /autoShowPreviewPref/);
  assert.match(previewSrc, /containerModeOff/);
  assert.match(previewSrc, /@"chevron\.down"/);
  assert.match(previewSrc, /Hide mini view \(agent keeps running\)/);
  assert.match(previewSrc, /@"stop\.fill"/);
  assert.match(previewSrc, /cuCodewhaleCursorImage/);
  assert.match(previewSrc, /cursorLayer/);
  assert.match(previewSrc, /accessibilityDisplayShouldReduceMotion/);
  assert.doesNotMatch(previewSrc, /systemPurpleColor/);

  const launcherSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "launcher.c"), "utf8");
  assert.match(launcherSrc, /NSTerminateLater/);
  assert.match(launcherSrc, /replyToApplicationShouldTerminate:YES/);
  assert.match(launcherSrc, /previewPanel\.sharingType\s*=\s*NSWindowSharingNone/);
  assert.match(launcherSrc, /setFrame:target display:NO/);

  const pillSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "session-pill.h"), "utf8");
  assert.match(pillSrc, /sharingType\s*=\s*NSWindowSharingNone/);
  assert.match(pillSrc, /acceptsFirstMouse:/);
  assert.match(pillSrc, /\[_panel release\]/);
  assert.match(pillSrc, /NSEqualRects\(self\.panel\.frame,\s*frame\)/);
  assert.match(pillSrc, /target\[@"parked"\]/);
  assert.match(pillSrc, /scheduledTimerWithTimeInterval:0\.75/);
  assert.doesNotMatch(pillSrc, /systemPurpleColor/);

  const panelSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "control-panel.h"), "utf8");
  assert.match(panelSrc, /scheduledTimerWithTimeInterval:1\.5/);
  assert.match(panelSrc, /cp\.isActiveSession/);
  assert.match(panelSrc, /renderedState/);

  const containerSrc = fs.readFileSync(path.join(ROOT, "src", "backends", "darwin-container.h"), "utf8");
  assert.match(containerSrc, /SCStreamErrorDomain/);
  assert.match(containerSrc, /SCStreamErrorUserStopped/);
  assert.match(containerSrc, /SCFrameStatusIdle/);
  assert.match(containerSrc, /cuContainerPruneDeadLocked/);
  assert.match(containerSrc, /CGCancelDisplayConfiguration/);
  assert.match(containerSrc, /CODEWHALE_CU_VIRTUAL_HZ/);
  assert.match(containerSrc, /double virtualHz = 60\.0/);
  assert.match(containerSrc, /keep_display_ttl_ms/);
  assert.match(containerSrc, /frameSeq/);
  assert.match(containerSrc, /cuResidentStreamFrameHash/);
  assert.match(containerSrc, /CGDisplayIsInMirrorSet\(CGMainDisplayID\(\)\)/);
  assert.match(containerSrc, /CODEWHALE_CU_VIRTUAL_ALLOW_MIRRORED/);
  assert.match(containerSrc, /@"mirrored_display_active"/);

  const axSrc = fs.readFileSync(AX_SRC, "utf8");
  assert.match(axSrc, /kCGWindowListOptionIncludingWindow,\s*winNum/);
  assert.match(axSrc, /cuInspectImage/);
  assert.match(axSrc, /AXUIElementCopyMultipleAttributeValues/);
  assert.match(axSrc, /cuTapTeardownGen/);
  assert.match(axSrc, /cuAwakeGen/);
  assert.match(axSrc, /@\[@"window-backing-store",\s*@"screencapturekit"\]/);
});

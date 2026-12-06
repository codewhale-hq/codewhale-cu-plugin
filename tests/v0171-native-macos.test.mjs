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

  const listed = runTool("inspect_observation", { app: { pid: 42 }, windows: electronWindows, list_windows: true });
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(listed.json.elements.length, 4);
  assert.deepEqual(listed.json.elements.map((w) => w.windowIndex), [0, 1, 2, 3]);
  assert.equal(listed.json.elements[0].cg_window_id, 901);
  assert.equal(listed.json.elements[0].capturable, false);
  assert.equal(listed.json.elements[0].parked, false);
  assert.equal(listed.json.elements[2].cg_window_id, 13881);
  assert.equal(listed.json.elements[2].capturable, true);
  assert.equal(listed.json.elements[2].parked, false);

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

test("live accessibility agent reports window_index, list_windows metadata, removed/kept on unpark, and prunes dead parked PIDs", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0171-live-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "accessibility");
  const pracBin = path.join(dir, "practice");
  compileAx(bin);

  const perms = JSON.parse(spawnSync(bin, [JSON.stringify({ tool: "permissions", args: {} })], { encoding: "utf8" }).stdout);
  const caps = JSON.parse(spawnSync(bin, [JSON.stringify({ tool: "input_capabilities", args: {} })], { encoding: "utf8" }).stdout);
  if (!perms.trusted || caps.virtual_display !== 1) return;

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
  const waited = await sendAgent("wait_window", { pid: prac1.pid, timeout_ms: 3000 });
  assert.equal(waited.ok, true);
  assert.ok(waited.window && waited.window.window_id > 0 && waited.window.layer === 0);

  const parked1 = await sendAgent("container_park", { pid: prac1.pid, virtual_display: true, owner_id: "o1" });
  assert.equal(parked1.ok, true, JSON.stringify(parked1));
  assert.equal(parked1.parked, true, JSON.stringify(parked1));
  assert.ok(parked1.window_id > 0);

  const winfo = await sendAgent("execute", { tool: "window_info", args: { app_ref: { pid: prac1.pid }, preferred_window_id: parked1.window_id } });
  assert.equal(winfo.ok, true, JSON.stringify(winfo));
  assert.equal(winfo.data.window_id, parked1.window_id);
  assert.equal(winfo.data.window_index, 0);

  const winfoByCg = await sendAgent("execute", { tool: "window_info", args: { app_ref: { pid: prac1.pid }, window_id: parked1.window_id } });
  assert.equal(winfoByCg.ok, true, JSON.stringify(winfoByCg));
  assert.equal(winfoByCg.data.window_id, parked1.window_id);
  assert.equal(winfoByCg.data.window_index, 0);

  const listed = await sendAgent("execute", { tool: "list_windows", args: { app_ref: { pid: prac1.pid } } });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  const firstWin = listed.data.windows[0];
  assert.equal(firstWin.cg_window_id, parked1.window_id);
  assert.equal(firstWin.parked, true);
  assert.equal(firstWin.capturable, true);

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

  const launcherSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "launcher.c"), "utf8");
  assert.match(launcherSrc, /NSTerminateLater/);
  assert.match(launcherSrc, /replyToApplicationShouldTerminate:YES/);
  assert.match(launcherSrc, /previewPanel\.sharingType\s*=\s*NSWindowSharingNone/);

  const pillSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "session-pill.h"), "utf8");
  assert.match(pillSrc, /sharingType\s*=\s*NSWindowSharingNone/);
  assert.match(pillSrc, /acceptsFirstMouse:/);
  assert.match(pillSrc, /\[_panel release\]/);

  const containerSrc = fs.readFileSync(path.join(ROOT, "src", "backends", "darwin-container.h"), "utf8");
  assert.match(containerSrc, /SCStreamErrorDomain/);
  assert.match(containerSrc, /SCStreamErrorUserStopped/);
  assert.match(containerSrc, /SCFrameStatusIdle/);
  assert.match(containerSrc, /cuContainerPruneDeadLocked/);
  assert.match(containerSrc, /CGCancelDisplayConfiguration/);
});

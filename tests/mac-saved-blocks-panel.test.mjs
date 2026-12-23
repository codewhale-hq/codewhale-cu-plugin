import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

test("the Mac app lists saved blocks with a button to remove them, and nothing when there are none", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-blocks-panel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "probe.m");
  const binary = path.join(dir, "probe");
  fs.writeFileSync(source, `
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#include <ApplicationServices/ApplicationServices.h>
#include <LocalAuthentication/LocalAuthentication.h>
#include ${JSON.stringify(path.join(ROOT, "app", "macos", "control-panel.h"))}
static void collect(NSView *view, NSMutableArray *out) {
  if([view isKindOfClass:NSButton.class]) { NSButton *b=(NSButton *)view; [out addObject:[NSString stringWithFormat:@"button:%@:%d:%@",b.title,b.enabled,NSStringFromSelector(b.action)]]; }
  else if([view isKindOfClass:NSTextField.class]) [out addObject:((NSTextField *)view).stringValue];
  for(NSView *child in view.subviews) collect(child,out);
}
int main(int argc, char **argv) { @autoreleasepool {
  [NSApplication sharedApplication];
  cuHostTrustLoaded=YES; cuHostTrustReady=YES; cuHostTrustRecords=[@[] copy];
  int pair[2]; socketpair(AF_UNIX,SOCK_STREAM,0,pair); cuControlFD=pair[0];
  CUControlPanel *panel=[CUControlPanel new];
  [panel buildWindow];
  panel.settingsVisible=YES; panel.settingsSection.hidden=NO;
  NSMutableDictionary *out=[NSMutableDictionary dictionary];
  NSDictionary *states=@{
    @"blocked":@{@"mode":@"ready",@"approval":@"standard",@"savedBlocks":@{@"count":@4,@"foreground":@YES,@"names":@[@"foo",@"Notes\\u202E"]}},
    @"none":@{@"mode":@"ready",@"approval":@"standard",@"savedBlocks":@{@"count":@0,@"foreground":@NO,@"names":@[]}},
    @"unreadable":@{@"mode":@"ready",@"approval":@"standard",@"savedBlocks":NSNull.null},
    @"odd":@{@"mode":@"ready",@"approval":@"standard",@"savedBlocks":@{@"count":@"x",@"names":@7}},
  };
  for(NSString *key in @[@"none",@"unreadable",@"odd",@"blocked"]) {
    [panel render:states[key]];
    NSMutableArray *seen=[NSMutableArray array]; collect(panel.hostRows,seen); out[key]=seen;
  }
  if(argc>1) {
    panel.window.appearance=[NSAppearance appearanceNamed:NSAppearanceNameAqua];
    [panel layoutWindow]; [panel.window.contentView layoutSubtreeIfNeeded]; [panel renderHosts]; panel.renderedHosts=nil; [panel renderHosts];
    NSView *view=panel.bodyDocument; view.wantsLayer=YES; view.layer.backgroundColor=NSColor.whiteColor.CGColor;
    NSBitmapImageRep *rep=[view bitmapImageRepForCachingDisplayInRect:view.bounds]; [view cacheDisplayInRect:view.bounds toBitmapImageRep:rep];
    [[rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}] writeToFile:@(argv[1]) atomically:YES];
  }
  NSData *json=[NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
  fwrite(json.bytes,1,json.length,stdout);
  return 0;
} }
`);
  const build = spawnSync("clang", [
    "-x", "objective-c", "-Os", "-Wall", "-Wno-deprecated-declarations", "-Wunguarded-availability-new", "-mmacosx-version-min=13.0",
    ...["Cocoa", "ApplicationServices", "ScreenCaptureKit", "CoreMedia", "CoreVideo", "IOSurface", "CoreGraphics", "LocalAuthentication", "Security", "QuartzCore"].flatMap((name) => ["-framework", name]),
    source, "-o", binary,
  ], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const picture = process.env.CU_PANEL_PICTURE;
  const run = spawnSync(binary, picture ? [picture] : [], { encoding: "utf8", env: { ...process.env, CODEWHALE_CU_STATE_DIR: path.join(dir, "state") } });
  assert.equal(run.status, 0, run.stderr);
  const seen = JSON.parse(run.stdout);
  assert.deepEqual(seen.blocked.slice(0, 3), ["Blocked apps", "foo, Notes, foreground control and 1 more", "button:Remove app blocks…:1:clearSavedBlocks:"]);
  for (const key of ["none", "unreadable", "odd"]) assert.equal(seen[key].some((text) => /Remove app blocks|Blocked apps/.test(text)), false, key);
});

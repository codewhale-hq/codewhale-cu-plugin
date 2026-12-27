import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("macOS routes only focused Excel cells and live Finder rename windows with the same verified value", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-editor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "editor.m"), bin = path.join(dir, "editor");
  const helper = fileURLToPath(new URL("../src/backends/darwin-accessibility.m", import.meta.url));
  fs.writeFileSync(source, `
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <dlfcn.h>
static NSDictionary *fixture, *fakeApplication;
@interface MockApp : NSObject
@end
@implementation MockApp
- (NSString *)bundleIdentifier { return fixture[@"bundle"]; }
- (pid_t)processIdentifier { return 77; }
- (BOOL)isTerminated { return NO; }
@end
static AXError fixturePid(AXUIElementRef el,pid_t *pid) { *pid=[((__bridge NSDictionary *)el)[@"pid"] intValue];return kAXErrorSuccess; }
static AXError fixtureNumber(AXUIElementRef el,uint32_t *wid) { *wid=[((__bridge NSDictionary *)el)[@"wid"] unsignedIntValue];return kAXErrorSuccess; }
static AXError fixtureGet(AXUIElementRef el,CFStringRef key,CFTypeRef *out) {
  id value=((__bridge NSDictionary *)el)[(__bridge id)key];
  *out=CFBridgingRetain(value);
  return value?kAXErrorSuccess:kAXErrorNoValue;
}
static AXError fixtureText(AXUIElementRef el,CFStringRef key,CFTypeRef param,CFTypeRef *out) {
  CFRange r;
  if(!CFEqual(key,kAXStringForRangeParameterizedAttribute) || !AXValueGetValue((AXValueRef)param,kAXValueCFRangeType,&r)) return kAXErrorFailure;
  NSString *text=((__bridge NSDictionary *)el)[@"text"];
  if(r.location!=0 || r.length!=text.length) return kAXErrorFailure;
  *out=CFBridgingRetain(text);
  return kAXErrorSuccess;
}
static CFArrayRef fixtureWindows(CGWindowListOption option,CGWindowID wid) {
  return (__bridge_retained CFArrayRef)fixture[@"windows"];
}
static void *fixtureSymbol(void *handle,const char *name) {
  return !strcmp(name,"_AXUIElementGetWindow") ? (void *)fixtureNumber : dlsym(handle,name);
}
#define dlsym fixtureSymbol
#define AXUIElementGetPid fixturePid
#define AXUIElementCreateApplication(pid) ((__bridge_retained AXUIElementRef)fakeApplication)
#define AXUIElementSetMessagingTimeout(el,timeout) ((void)0)
#define AXUIElementCopyAttributeValue fixtureGet
#define AXUIElementCopyParameterizedAttributeValue fixtureText
#define CGWindowListCopyWindowInfo fixtureWindows
#define CU_TEST 1
#define main unusedNativeMain
#include ${JSON.stringify(helper)}
#undef main
int main(int argc,const char **argv) { @autoreleasepool {
  fixture=[NSJSONSerialization JSONObjectWithData:[@(argv[1]) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL];
  fakeApplication=fixture[@"app"];
  id field=fixture[@"field"];
  if(fixture[@"readback"]) {
    cuBgLease route={.postWin=[fixture[@"lease"] unsignedIntValue]};
    BOOL ok=cuSameEditor(field,fixture[@"initial"],fixture[@"lease"]?&route:NULL);
    cuPrint(@{@"ok":@(ok)});
    return 0;
  }
  if(fixture[@"grid"]) {
    cuPrint(@{@"grid":cuExcelGridElement(field)?@YES:@NO});
    return 0;
  }
  NSRunningApplication *app=(id)[MockApp new];
  if(fixture[@"windowOnly"]) {
    @try {
      cuType(@{@"text":@"",@"focus_lease":@YES},app,field,NO);
      cuPrint(@{@"ok":@YES});
    } @catch(NSException *error) { cuPrint(@{@"ok":@NO,@"reason":error.reason}); }
    return 0;
  }
  NSString *kind=fixture[@"kind"]?:cuEditorKind(app.bundleIdentifier,field);
  NSDictionary *live=cuLiveEditor(app,field,kind,NULL);
  if(!live) { cuPrint(@{@"ok":@NO}); return 0; }
  NSDictionary *expected=cuBoundEditor(live,fixture[@"expected"]);
  cuBgLease lease={0};
  @try {
    cuEditorLease(app,field,kind,@{@"focus_lease":fixture[@"allow"],@"expected_editor":expected},&lease);
    cuPrint(@{@"ok":@YES,@"window":@(lease.postWin),@"pid":@(lease.postPid),@"kind":kind});
  } @catch(NSException *error) { cuPrint(@{@"ok":@NO,@"reason":error.reason}); }
}}
`);
  const build = spawnSync("clang", ["-fobjc-arc", "-Os", ...["Cocoa","ApplicationServices","ScreenCaptureKit","AVFoundation","CoreMedia","Vision","ImageIO"].flatMap(f => ["-framework", f]), source, "-o", bin], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const run = args => {
    const p = spawnSync(bin, [JSON.stringify(args)], { encoding: "utf8" });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  for (const field of [undefined, { AXRole:"AXWindow", AXFocused:true }]) {
    const result = run({ windowOnly:true, bundle:"com.microsoft.Excel", field });
    assert.match(result.reason, /^editor_focus_unconfirmed: .*Click the intended cell.*No input was sent/);
  }
  const verifiedEditor = { kind:"excel-cell", pid:77, window:8, origin:[10, 14] };
  const readback = (initial, lease) => run({ readback:true, field:verifiedEditor, initial, lease }).ok;
  assert.equal(readback(verifiedEditor), true);
  assert.equal(readback(undefined), false);
  assert.equal(readback({ ...verifiedEditor, window:9 }), false);
  assert.equal(readback({ ...verifiedEditor, origin:[10, 18] }), false);
  assert.equal(readback(undefined, 8), true);
  assert.equal(readback(verifiedEditor, 8), true);
  assert.equal(readback(verifiedEditor, 9), false);
  assert.equal(readback(verifiedEditor, 0), false);
  const grid = field => run({ grid:true, field }).grid;
  const cell = { AXRole:"AXCell", AXSelected:true, AXParent:{ AXRole:"AXRow", AXParent:{ AXRole:"AXTable" } } };
  assert.equal(grid({ AXRole:"AXLayoutArea" }), true);
  assert.equal(grid(cell), true);
  assert.equal(grid({ AXRole:"AXGroup", AXParent:cell }), true);
  assert.equal(grid({ AXRole:"AXCell", AXSelected:false, AXParent:cell }), true);
  assert.equal(grid({ AXRole:"AXTextArea", AXFocused:true, AXParent:{ AXRole:"AXGroup", AXParent:cell } }), true);
  assert.equal(grid({ AXRole:"AXTextArea", AXFocused:true, AXIdentifier:"XLIncellEditor", AXParent:cell }), false);
  assert.equal(grid({ AXRole:"AXGroup", AXParent:{ ...cell, AXSelected:false } }), false);
  assert.equal(grid({ AXRole:"AXGroup", AXParent:{ ...cell, AXParent:{ AXRole:"AXRow" } } }), false);
  assert.equal(grid({ AXRole:"AXGroup" }), false);
  assert.equal(grid({ AXRole:"AXTextArea", AXParent:cell }), false);
  const window = (id, x, y, width, height) => ({
    kCGWindowNumber: id, kCGWindowOwnerPID: 77, kCGWindowLayer: 0, kCGWindowIsOnscreen: true,
    kCGWindowBounds: { X:x, Y:y, Width:width, Height:height },
  });
  for (const finder of [true, false]) {
    const field = {
      pid:77, wid:finder ? 12 : 8, AXRole:finder ? "AXTextField" : "AXTextArea", AXFocused:true, AXEnabled:true,
      AXIdentifier:finder ? "ShrinkToFit Text Field" : "XLIncellEditor", AXValue:"Case 14",
      AXPosition:{x:103,y:103}, AXSize:{w:150,h:20},
    };
    const doc = { AXRole:"AXWindow", wid:8 };
    const app = { AXFocusedUIElement:field, AXMainWindow:doc, AXWindows:finder ? [field, doc] : [doc], ...(!finder && { AXFocusedWindow:doc }) };
    const windows = [window(8, 0, 10, 900, 600), window(12, 100, 100, 156, 26)];
    const data = { field, app, windows, allow:true, bundle:finder ? "com.apple.finder" : "com.microsoft.Excel", expected:field.AXValue };
    assert.deepEqual(run(data), { ok:true, window:field.wid, pid:77, kind:finder ? "finder-rename" : "excel-cell" });
    assert.match(run({ ...data, expected:"different" }).reason, /editor_focus_unconfirmed/);
    assert.match(run({ ...data, allow:false }).reason, /background_focus_required/);
    for (const change of [
      { AXSubrole:"AXSecureTextField" }, { AXEnabled:false }, { AXFocused:false }, { AXRole:"AXButton" },
      { pid:999 }, { wid:0 }, { AXPosition:{x:901,y:300} }, { AXIdentifier:"Other" },
    ]) {
      const changed = { ...field, ...change };
      assert.equal(run({ ...data, field:changed, app:{ ...app, AXFocusedUIElement:changed, AXWindows:[changed, doc] } }).ok, false, JSON.stringify(change));
    }
    for (const change of [{ kCGWindowOwnerPID:99 }, { kCGWindowIsOnscreen:false }, { kCGWindowLayer:3 }]) {
      assert.equal(run({ ...data, windows:windows.map(w => w.kCGWindowNumber === field.wid ? { ...w, ...change } : w) }).ok, false);
    }
    for (const change of [{ AXFocusedUIElement:doc }, { AXFocusedWindow:{ ...doc, wid:14 } }, finder ? { AXWindows:[doc] } : { AXFocusedWindow:undefined }]) {
      assert.equal(run({ ...data, app:{ ...app, ...change } }).ok, false);
    }
    assert.equal(run({ ...data, bundle:"org.other" }).ok, false);
    if (!finder) {
      const button = { AXRole:"AXButton", AXIdentifier:"EnterButton", AXEnabled:true, wid:8 };
      const bar = { AXRole:"AXTextArea", AXIdentifier:"XLFormulaEditor", AXFocused:true, AXEnabled:true, AXNumberOfCharacters:1, text:"7", wid:8 };
      const mirror = { ...field, AXIdentifier:"", AXEnabled:false, AXValue:"35", AXParent:{ AXRole:"AXGroup", AXParent:cell } };
      const check = (control, fieldChange = {}, buttonChange = {}, expected = "7") => {
        const document = { ...doc, AXChildren:[{ ...bar, ...fieldChange }, { ...button, ...buttonChange }] };
        return run({ ...data, kind:"excel-cell", expected, field:control, app:{ AXFocusedUIElement:control, AXFocusedWindow:document } }).ok;
      };
      assert.equal(check(mirror), true);
      assert.equal(check({ ...mirror, AXFocused:false, AXDescription:"Edit Cell" }), true);
      assert.equal(check(mirror, {}, {}, "35"), false);
      assert.equal(check(mirror, {}, { AXEnabled:false }), false);
      assert.equal(check({ ...mirror, AXParent:undefined }), false);
      for (const change of [{ wid:44 }, { AXFocused:false }, { AXEnabled:false }, { AXNumberOfCharacters:4 }, { AXSubrole:"AXSecureTextField" }]) {
        assert.equal(check(mirror, change), false);
      }
    }
  }
});

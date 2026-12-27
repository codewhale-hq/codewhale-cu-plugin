import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

test("macOS select_text focuses the target and verifies the exact AX range after a single write", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-selection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "selection.m");
  const bin = path.join(dir, "selection");
  const helper = fileURLToPath(new URL("../src/backends/darwin-accessibility.m", import.meta.url));
  fs.writeFileSync(src, `
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
static NSMutableArray *writes;
static AXError fakePid(AXUIElementRef element, pid_t *pid) { *pid=0; return kAXErrorFailure; }
static AXError fakeWrite(AXUIElementRef element, CFStringRef name, CFTypeRef value) {
  NSMutableDictionary *field=(__bridge NSMutableDictionary *)element;
  NSString *key=(__bridge NSString *)name;
  [writes addObject:key];
  if([key isEqual:@"AXFocused"]) {
    if([field[@"refuse"] boolValue]) return kAXErrorFailure;
    if([field[@"replace"] boolValue]) field[@"AXTitle"]=@"Changed";
    if([field[@"disableOnFocus"] boolValue]) field[@"AXEnabled"]=@NO;
    field[key]=(__bridge id)value;
  } else if([key isEqual:@"AXSelectedTextRange"] && [field[@"AXFocused"] boolValue] && ![field[@"ignore"] boolValue]) {
    if([field[@"clamp"] boolValue]) field[key]=CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&(CFRange){6,2}));
    else field[key]=(__bridge id)value;
    if([field[@"blur"] boolValue]) field[@"AXFocused"]=@NO;
    if([field[@"disableAfterSelect"] boolValue]) field[@"AXEnabled"]=@NO;
    if([field[@"editAfterSelect"] boolValue]) field[@"AXValue"]=@"edited";
  } else if([key isEqual:@"AXSelectedText"]) {
    CFRange range;
    if(!AXValueGetValue((__bridge AXValueRef)field[@"AXSelectedTextRange"],kAXValueCFRangeType,&range) || range.location!=0 || range.length!=[field[@"AXValue"] length]) return kAXErrorFailure;
    field[@"AXValue"]=(__bridge id)value;
  }
  return kAXErrorSuccess;
}
#define AXUIElementSetAttributeValue fakeWrite
#define AXUIElementGetPid fakePid
#define CU_TEST 1
#define main unusedNativeMain
#include ${JSON.stringify(helper)}
#undef main
int main(int argc, const char *argv[]) { @autoreleasepool {
  NSData *data=[[NSString stringWithUTF8String:argv[1]] dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *req=[NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:NULL];
  NSMutableDictionary *field=req[@"field"];
  NSDictionary *target=@{@"role":field[@"AXRole"],@"label":field[@"AXTitle"]};
  writes=[NSMutableArray array];
  @try {
    NSMutableDictionary *args=[req[@"args"] mutableCopy];
    args[@"target"]=target;
    args[@"text_range"]=req[@"range"];
    if(args[@"value"]) {
      AXError status=cuReplaceTextArea(field,args,42);
      cuPrint(@{@"writes":writes,@"status":@(status),@"value":field[@"AXValue"]});
      return 0;
    }
    NSDictionary *receipt=cuSelectText(field,args,42);
    cuPrint(@{@"writes":writes,@"receipt":receipt});
  } @catch(NSException *e) {
    cuPrint(@{@"writes":writes,@"error":e.reason});
  }
} }
`);
  const build = spawnSync("clang", [
    "-fobjc-arc", "-Os", "-Wall", "-Werror", "-Wno-unused-function", "-mmacosx-version-min=13.0",
    ...["Cocoa", "ApplicationServices", "ScreenCaptureKit", "AVFoundation", "CoreMedia", "Vision", "ImageIO"].flatMap((f) => ["-framework", f]),
    src, "-o", bin,
  ], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const select = (overrides = {}, range = [6, 6], args = {}) => {
    const field = { AXRole: "AXTextField", AXTitle: "Title", AXNumberOfCharacters: 12, AXFocused: false, settable: ["AXSelectedTextRange"], ...overrides };
    const result = spawnSync(bin, [JSON.stringify({ field, range, args })], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const result = select();
  assert.deepEqual(result.writes, ["AXFocused", "AXSelectedTextRange"]);
  assert.deepEqual(result.receipt, { action_sent: true, strategy: "a11y", verified: true, verification_scope: "selected-text-range", text_range: [6, 6] });
  const caret = select({ AXRole: "AXTextArea", AXFocused: true }, [12, 0]);
  assert.deepEqual(caret.writes, ["AXSelectedTextRange"]);
  assert.equal(caret.receipt.verified, true);
  assert.deepEqual(caret.receipt.text_range, [12, 0]);
  for (const field of [{ ignore: true }, { clamp: true }, { blur: true }]) {
    const failed = select(field);
    assert.deepEqual(failed.writes, ["AXFocused", "AXSelectedTextRange"]);
    assert.equal(failed.receipt.action_sent, true);
    assert.equal(failed.receipt.verified, false);
    assert.equal(failed.receipt.verification_required, "observation");
  }
  for (const field of [{ AXRole: "AXSecureTextField" }, { AXSubrole: "AXSecureTextField" }, { AXEnabled: false }]) {
    const protectedField = select(field);
    assert.deepEqual(protectedField.writes, []);
    assert.match(protectedField.error, /secure or disabled/);
    const combo = select({ AXRole: "AXComboBox", AXChildren: [{ AXRole: "AXTextField", ...field }] });
    assert.deepEqual(combo.writes, []);
    assert.match(combo.error, /secure or disabled/);
  }
  const combo = (child) => select({ AXRole: "AXComboBox", AXChildren: [{ AXRole: "AXTextField", settable: ["AXSelectedTextRange"], ...child }] });
  assert.equal(combo({}).receipt.verified, true);
  assert.deepEqual(combo({ disableOnFocus: true }).writes, ["AXFocused"]);
  for (const input_app_ref of [undefined, { pid: 43 }]) {
    const mismatched = select({}, [0, 1], { focus_lease: true, input_app_ref });
    assert.deepEqual(mismatched.writes, []);
    assert.match(mismatched.error, /text_focus_unconfirmed/);
  }
  const replace = (overrides) => select({ AXRole: "AXTextArea", AXValue: "Fixture text", settable: ["AXSelectedTextRange", "AXSelectedText"], ...overrides }, [1, 1], { value: "New text" });
  assert.deepEqual(replace({}), { writes: ["AXFocused", "AXSelectedTextRange", "AXSelectedText"], status: 0, value: "New text" });
  for (const field of [{ ignore: true }, { clamp: true }, { blur: true }, { editAfterSelect: true }, { disableAfterSelect: true }]) {
    const failed = replace(field);
    assert.deepEqual(failed.writes, ["AXFocused", "AXSelectedTextRange"]);
    assert.match(failed.error, /selection_not_verified/);
  }
  assert.deepEqual(replace({ AXValue: null }).writes, []);
  for (const [field, message] of [[{ refuse: true }, /text_focus_unconfirmed/], [{ replace: true }, /^select_text_failed: .*element changed label/], [{ settable: [] }, /does not support/]]) {
    const refused = select(field);
    assert.deepEqual(refused.writes, ["AXFocused"]);
    assert.match(refused.error, message);
  }
  for (const range of [[-1, 0], [1.5, 1], [false, 0], [0], [0, "1"]]) {
    assert.deepEqual(select({}, range).writes, []);
  }
  assert.match(select({}, [10, 3]).error, /exceeds/);
});

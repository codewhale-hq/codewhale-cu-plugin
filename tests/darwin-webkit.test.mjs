import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("macOS first observation follows a delayed web subtree without losing native paths", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-webkit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "webkit.m"), bin = path.join(dir, "webkit");
  const helper = fileURLToPath(new URL("../src/backends/darwin-accessibility.m", import.meta.url));
  // Simulate a remote AX child arriving on the next read, without accessing
  // the user's windows. Counting sleeps also checks that ordinary views skip it.
  fs.writeFileSync(source, `
#import <Cocoa/Cocoa.h>
#include <unistd.h>
static int waits=0;
static BOOL stop=NO;
static int simulateWait(useconds_t);
#define usleep simulateWait
#define CU_TEST 1
#define main unusedNativeMain
#include ${JSON.stringify(helper)}
#undef main
static int simulateWait(useconds_t delay) {
  waits++;
  if(stop) cuCancelled=1;
  return 0;
}
int main(int argc, const char **argv) { @autoreleasepool {
  NSDictionary *args=[NSJSONSerialization JSONObjectWithData:[@(argv[1]) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL];
  stop=[args[@"cancel"] boolValue];
  cuWebAskDue(77,cuNow()-[args[@"age"] doubleValue]);
  BOOL truncated=NO;
  @try {
    NSArray *rows=observeElements((__bridge AXUIElementRef)@{@"pid":@77},args[@"windows"],args,[args[@"list_windows"] boolValue],&truncated);
    cuPrint(@{@"rows":rows,@"waits":@(waits),@"writes":cuWebAsked()[@77][1]});
  } @catch(NSException *error) { cuPrint(@{@"error":error.name,@"waits":@(waits)}); }
}}
`);
  const frameworks = ["Cocoa","ApplicationServices","ScreenCaptureKit","AVFoundation","CoreMedia","Vision","ImageIO"];
  const build = spawnSync("clang", ["-fobjc-arc", "-Os", ...frameworks.flatMap(f => ["-framework", f]), source, "-o", bin], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const frame = { AXPosition:{ x:10, y:40 }, AXSize:{ w:340, h:290 } };
  const page = { AXRole:"AXWebArea", AXChildren:[{ AXRole:"AXButton", AXTitle:"Continue", actions:["AXPress"] }] };
  const group = { AXRole:"AXGroup", ...frame, AXChildrenLater:[{ AXRole:"AXScrollArea", AXChildren:[page] }] };
  const title = { AXRole:"AXStaticText", AXValue:"Window title" };
  const win = { AXRole:"AXWindow", AXSubrole:"AXStandardWindow", AXTitle:title.AXValue, AXPosition:{ x:10, y:8 }, AXSize:{ w:340, h:322 } };
  const run = (options = {}, children = [group, title]) => {
    const args = { windows:[{ ...win, AXChildren:children }], ...options };
    const p = spawnSync(bin, [JSON.stringify(args)], { encoding:"utf8" });
    assert.equal(p.status, 0, p.stderr);
    return JSON.parse(p.stdout);
  };
  for (const options of [{}, { interactive:true }, { detail:"full" }]) {
    const result = run(options);
    assert.equal(result.waits, 1);
    assert.equal(result.writes, 1);
    const target = result.rows.find(r => r.role === "AXButton");
    assert.equal(target.label, "Continue");
    assert.deepEqual(target.path, [0, 0, 0, 0]);
    assert.equal(target.windowIndex, 0);
    assert.deepEqual(result.rows.find(r => r.role === "AXStaticText").path, [1]);
  }
  for (const options of [{ age:1 }, { list_windows:true }, { query:"missing" }, { role:"AXButton" }, { timeout_ms:30 }, { max_depth:1 }, { root_window_index:0, root_path:[] }]) {
    assert.equal(run(options).waits, 0, JSON.stringify(options));
  }
  for (const children of [[title], [{ ...group, AXChildren:[] }], [{ ...group, AXChildren:[page] }],
    [{ ...group, AXSize:{ w:28, h:20 } }], [{ ...group, AXTitle:"Preferences" }], [{ ...group, actions:["AXPress"] }]]) {
    assert.equal(run({}, children).waits, 0);
  }
  const empty = { AXRole:"AXGroup", ...frame };
  const ready = { ...empty, AXChildren:group.AXChildrenLater };
  const sibling = { ...empty, AXChildren:[{ AXRole:"AXButton", AXTitle:"Back" }] };
  for (const options of [{}, { interactive:true }]) {
    const delayed = run(options, [empty, group, sibling, title]);
    assert.equal(delayed.waits, 8, "all pending groups share a single wait budget");
    assert.equal(delayed.writes, 1);
    const buttons = delayed.rows.filter(row => row.role === "AXButton");
    assert.deepEqual(buttons.map(row => [row.label, row.path]), [["Back", [2, 0]], ["Continue", [1, 0, 0, 0]]]);
    assert.deepEqual(delayed.rows, run(options, [empty, ready, sibling, title]).rows,
      "the delayed group keeps its original paths and breadth-first indices");
  }
  const pair = run({}, [group, sibling, group, title]);
  assert.equal(pair.waits, 1, "one poll resolves both groups");
  assert.deepEqual(pair.rows, run({}, [ready, sibling, ready, title]).rows);
  assert.deepEqual(run({ cancel:true }, [empty, group]), { error:"cancelled", waits:1 });
  assert.deepEqual(run({ cancel:true }), { error:"cancelled", waits:1 });
});

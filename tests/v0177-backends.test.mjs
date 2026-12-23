import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { create as darwin } from "../src/backends/darwin.mjs";
import { create as win32 } from "../src/backends/win32.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const POSIX = { skip: process.platform === "win32" && "POSIX fake executables" };
const MAC = { skip: process.platform !== "darwin" && "needs macOS" };
const AX_FLAGS = ["-fobjc-arc", "-Os", "-Wall", "-Wunguarded-availability-new", "-mmacosx-version-min=13.0",
  ...["Cocoa", "ApplicationServices", "ScreenCaptureKit", "AVFoundation", "CoreMedia", "Vision", "ImageIO"].flatMap((name) => ["-framework", name])];

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0177-backend-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function env(t, values) {
  const saved = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  const put = (from) => { for (const [key, value] of Object.entries(from)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } };
  put(values);
  t.after(() => put(saved));
}
function fakes(t, programs) {
  const dir = temp(t);
  for (const [name, body] of Object.entries(programs)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  env(t, { PATH: `${dir}${path.delimiter}${process.env.PATH}` });
  return dir;
}

function mac(t, reply = () => null) {
  const bundle = temp(t);
  fs.mkdirSync(path.join(bundle, "Contents", "MacOS"), { recursive: true });
  fs.writeFileSync(path.join(bundle, "Contents", "MacOS", "accessibility"), "");
  env(t, { CODEWHALE_CU_APP_BUNDLE: bundle, CODEWHALE_CU_APPROVAL: undefined, CODEWHALE_CU_DEMO_MODE: "0", CODEWHALE_CU_RECORDINGS_DIR: path.join(bundle, "recordings") });
  const calls = [], commands = [];
  const run = async (cmd, args) => {
    if (!args[0]?.startsWith("{")) { commands.push([cmd, ...args]); if (cmd === "screencapture") { fs.mkdirSync(path.dirname(args.at(-1)), { recursive: true }); fs.writeFileSync(args.at(-1), PNG); } return { code: 0, stdout: "", stderr: "" }; }
    const request = JSON.parse(args[0]);
    calls.push(request);
    const custom = reply(request);
    if (custom?.native) return custom.native;
    const body = custom ?? (request.tool === "input_capabilities" ? { input_lease: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, record_owner_pipe: 1 }
      : request.tool === "app_info" ? { found: true, pid: 321, bundle_id: "test.app", name: "Fixture" } : { action_sent: true });
    return { code: 0, stderr: "", stdout: JSON.stringify(body) };
  };
  const backend = darwin({ exec: {
    run,
    async runInputLease(cmd, argv) {
      const result = await run(cmd, argv);
      if (result.code !== 0) throw new Error(result.stderr);
      return { receipt: JSON.parse(result.stdout), release: async () => {}, send: async () => ({ action_sent: true }) };
    },
  } });
  return { backend, calls, commands };
}

test("macOS shortcuts carry the written character so the helper can find its key", async (t) => {
  const { backend, calls } = mac(t);
  await backend.open_application({ name: "Fixture", activate: true });
  const sent = async (text) => {
    await backend.key({ text });
    const { char, char_shift, code } = calls.filter((c) => ["key_event", "bg_key"].includes(c.tool)).at(-1).args;
    return { char, char_shift, code };
  };
  assert.deepEqual(await sent("cmd+a"), { char: "a", char_shift: undefined, code: 0 });
  assert.deepEqual(await sent("cmd+?"), { char: "?", char_shift: true, code: 44 });
  assert.deepEqual(await sent("cmd+shift+?"), { char: "?", char_shift: undefined, code: 44 });
  assert.deepEqual(await sent("return"), { char: undefined, char_shift: undefined, code: 36 });
});

test("macOS reads the shortcut key from the keyboard layout", MAC, (t) => {
  const binary = path.join(temp(t), "ax");
  const build = spawnSync("clang", ["-DCU_TEST=1", ...AX_FLAGS, path.join(ROOT, "src", "backends", "darwin-accessibility.m"), "-o", binary], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  assert.equal(build.stderr, "");
  const CMD = 1 << 20, SHIFT = 1 << 17;
  const key = (layout, char, flags, rest = {}) => {
    const r = spawnSync(binary, [JSON.stringify({ tool: "key_layout", args: { char, flags, code: 999, layout_id: `com.apple.keylayout.${layout}`, ...rest } })], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const { code, flags: used } = JSON.parse(r.stdout);
    return [code, used];
  };
  assert.deepEqual(key("US", "a", CMD), [0, CMD]);
  assert.deepEqual(key("US", "?", CMD | SHIFT, { char_shift: true }), [44, CMD | SHIFT]);
  assert.deepEqual(key("French", "a", CMD), [12, CMD]);
  assert.deepEqual(key("French", "z", CMD), [13, CMD]);
  assert.deepEqual(key("French", "?", CMD | SHIFT, { char_shift: true }), [46, CMD | SHIFT]);
  assert.deepEqual(key("German", "z", CMD), [16, CMD]);
  assert.deepEqual(key("Dvorak", "v", CMD), [47, CMD]);
  assert.deepEqual(key("DVORAK-QWERTYCMD", "v", CMD), [9, CMD]);
  assert.deepEqual(key("French", "[", CMD), [999, CMD], "a character the layout cannot type with this shortcut keeps the given key");
});

test("a macOS recording of a still screen keeps its full length", MAC, (t) => {
  const dir = temp(t), source = path.join(dir, "still.m"), binary = path.join(dir, "still"), movie = path.join(dir, "still.mov");
  fs.writeFileSync(source, `#import <Cocoa/Cocoa.h>
#import <CoreVideo/CoreVideo.h>
#import ${JSON.stringify(path.join(ROOT, "src", "backends", "darwin-recording.h"))}
int main(int argc, char **argv) { @autoreleasepool {
  NSError *error = nil; CURecorder *rec = [CURecorder new];
  rec.writer = [[AVAssetWriter alloc] initWithURL:[NSURL fileURLWithPath:@(argv[1])] fileType:AVFileTypeQuickTimeMovie error:&error];
  rec.input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:@{AVVideoCodecKey:AVVideoCodecTypeH264, AVVideoWidthKey:@64, AVVideoHeightKey:@64}];
  [rec.writer addInput:rec.input]; [rec.writer startWriting];
  CMTime at = CMTimeMake(1000, 1); [rec.writer startSessionAtSourceTime:at];
  CVPixelBufferRef pixels = NULL; CVPixelBufferCreate(NULL, 64, 64, kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)@{(id)kCVPixelBufferIOSurfacePropertiesKey:@{}}, &pixels);
  CMVideoFormatDescriptionRef format; CMVideoFormatDescriptionCreateForImageBuffer(NULL, pixels, &format);
  CMSampleTimingInfo timing = {kCMTimeInvalid, at, kCMTimeInvalid}; CMSampleBufferRef sample;
  CMSampleBufferCreateReadyWithImageBuffer(NULL, pixels, format, &timing, &sample);
  while(!rec.input.readyForMoreMediaData) usleep(1000);
  [rec.input appendSampleBuffer:sample]; rec.last = at;
  cuFinishRecording(rec, CMTimeMake(1005, 1));
  dispatch_semaphore_t done = dispatch_semaphore_create(0);
  [rec.writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }]; dispatch_semaphore_wait(done, DISPATCH_TIME_FOREVER);
  printf("%.2f", CMTimeGetSeconds([AVURLAsset assetWithURL:rec.writer.outputURL].duration));
} }
`);
  const build = spawnSync("clang", ["-w", ...AX_FLAGS, "-framework", "CoreVideo", source, "-o", binary], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);
  const played = spawnSync(binary, [movie], { encoding: "utf8", timeout: 30_000 });
  assert.equal(played.stdout, "5.00", played.stderr);
});

test("a macOS recording cut short reports it and names the file", POSIX, async (t) => {
  const { backend } = mac(t, (r) => (r.tool === "displays" ? [{ index: 1, id: 1, points: { x: 0, y: 0, w: 800, h: 600 } }, { index: 2, id: 2, points: { x: 800, y: 0, w: 800, h: 600 } }] : null));
  const helper = path.join(process.env.CODEWHALE_CU_APP_BUNDLE, "Contents", "MacOS", "accessibility");
  fs.writeFileSync(path.join(process.env.CODEWHALE_CU_APP_BUNDLE, "package.json"), '{"type":"module"}');
  fs.writeFileSync(helper, `#!${process.execPath}
import fs from "node:fs";
const { args } = JSON.parse(process.argv[2]);
fs.writeFileSync(args.file, "video"); fs.writeFileSync(args.file + ".request", process.argv[2]);
console.log(JSON.stringify({ ready: true }));
setTimeout(() => { console.log(JSON.stringify({ finished: true, interrupted: "The display was disconnected" })); }, 60);
setTimeout(() => process.exit(0), 90);
`);
  fs.chmodSync(helper, 0o755);
  const started = await backend.recordingStart({ region: [900, 100, 200, 200] });
  t.after(() => backend.closeSession());
  assert.equal(JSON.parse(fs.readFileSync(`${started.file}.request`, "utf8")).args.displayID, 2, "a region is recorded on the display it lies on");
  const running = () => { try { return process.kill(started.pid, 0); } catch { return false; } };
  for (let i = 0; i < 500 && running(); i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const stopped = await backend.recordingStop({ id: started.id });
  assert.equal(stopped.interrupted, "The display was disconnected");
  assert.equal(stopped.file, started.file);
});

test("macOS never repeats an element press whose answer was lost", async (t) => {
  const { backend, calls } = mac(t, (r) => (["click_element", "perform_action"].includes(r.tool) ? { native: { code: 1, spawned: true, stdout: "", stderr: "accessibility AXPress failed: -25204" } } : null));
  await backend.open_application({ name: "Fixture" });
  const target = { type: "element", app_ref: { pid: 321, bundle_id: "test.app" }, windowIndex: 0, path: [0, 4, 2], role: "AXButton", label: "Send", x: 40, y: 40 };
  await assert.rejects(backend.left_click({ target }), (error) => error.inputMayHaveBeenSent === true);
  assert.ok(!calls.some((c) => ["hit_test", "pointer_sequence", "bg_pointer"].includes(c.tool)));
});

test("a long held drag on macOS stays within what the helper accepts and ends where it was released", async (t) => {
  const { backend, calls } = mac(t, (r) => (r.tool === "input_capabilities" ? { input_lease: 1, window_record: 1, background_focus_guard: 1 } : null));
  await backend.open_application({ name: "Fixture", activate: true });
  await backend.left_mouse_down({ target: { x: 10, y: 10 } });
  for (let i = 0; i < 60; i++) await backend.mouse_move({ target: { x: i % 2 ? 10 : 600, y: 10 + i } });
  await backend.left_mouse_up({ target: { x: 333, y: 222 } });
  const { steps } = calls.findLast((c) => c.tool === "bg_pointer").args;
  assert.ok(steps.length <= 400, `60 moves became ${steps.length} steps`);
  assert.deepEqual([steps.at(-1).x, steps.at(-1).y], [333, 222]);
  assert.ok(steps.some((s) => s.x === 600 && s.y === 10), "the path is kept");
});

test("a macOS click aimed on another app's picture is refused", async (t) => {
  const { backend, calls } = mac(t, (r) => {
    if (r.tool === "app_info") return r.args.app_ref?.name === "Other" ? { found: true, pid: 999, bundle_id: "other.app", name: "Other" } : { found: true, pid: 321, bundle_id: "test.app", name: "Fixture" };
    if (r.tool === "window_info") return { window_id: 7, pid: r.args.app_ref?.name === "Other" || r.args.app_ref?.pid === 999 ? 999 : 321, name: "Other", points: { x: 0, y: 0, w: 400, h: 300 }, scale: 1 };
    if (r.tool === "displays") return [{ index: 1, id: 1, main: true, points: { x: 0, y: 0, w: 800, h: 600 }, scale: 1 }];
    return null;
  });
  await backend.open_application({ name: "Other" });
  await backend.open_application({ name: "Fixture", activate: true });
  await backend.screenshot({ app_ref: { pid: 999, name: "Other" } });
  const before = calls.length;
  await assert.rejects(backend.left_click({ target: { x: 40, y: 40, coordinate_space: "raster" } }), { code: "raster_wrong_app" });
  assert.ok(!calls.slice(before).some((c) => ["bg_pointer", "hid_pointer", "pointer_sequence"].includes(c.tool)));
});

test("the macOS clipboard is always read and written as UTF-8, and failures are reported", POSIX, async (t) => {
  const dir = fakes(t, {
    pbcopy: 'printf %s "$LC_ALL" > "$(dirname "$0")/locale"; cat > "$(dirname "$0")/board"; exit "${CU_FAKE_EXIT:-0}"',
    pbpaste: '[ "$LC_ALL" = en_US.UTF-8 ] || exit 3; cat "$(dirname "$0")/board"; exit "${CU_FAKE_EXIT:-0}"',
  });
  env(t, { LC_ALL: "C", CU_FAKE_EXIT: undefined });
  const { run } = await import("../src/exec.mjs");
  const backend = darwin({ exec: { run } });
  const write = backend.write_clipboard ?? backend.clipboard_write, read = backend.read_clipboard ?? backend.clipboard_read;
  await write({ text: "naïve 世界" });
  assert.equal(fs.readFileSync(path.join(dir, "locale"), "utf8"), "en_US.UTF-8");
  assert.equal((await read()).text, "naïve 世界");
  process.env.CU_FAKE_EXIT = "1";
  await assert.rejects(write({ text: "x" }), /could not be written/);
  await assert.rejects(read(), /could not be read/);
});

test("opening a link in a running macOS app named by pid uses that app", async (t) => {
  const { backend, commands } = mac(t);
  await backend.open_application({ pid: 321, url: "https://example.com/" });
  const open = commands.find(([cmd]) => cmd === "open");
  assert.equal(open[open.indexOf("-b") + 1], "test.app", JSON.stringify(open));
});

test("Windows releases a drag at the point it was given, even if the move fails", POSIX, async (t) => {
  const dir = temp(t), log = path.join(dir, "log");
  fs.writeFileSync(path.join(dir, "ps.mjs"), `import fs from "node:fs";
const a = process.argv.slice(2), script = Buffer.from(a[a.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(script) + "\\n");
if (process.env.CU_FAIL_MOVE && script.includes("SetCursorPos(70, 80)")) { process.stderr.write("cursor_move_failed: refused"); process.exit(1); }
process.stdout.write('{"ok": true}');
`);
  fs.writeFileSync(path.join(dir, "powershell.exe"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(dir, "ps.mjs"))} "$@"\n`, { mode: 0o755 });
  env(t, { PATH: `${dir}${path.delimiter}${process.env.PATH}`, CU_FAIL_MOVE: undefined });
  const scripts = () => fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const act = (script) => script.split("\n").filter((line) => /\[User32\]::(SetCursorPos|mouse_event)\(/.test(line)).join("\n");
  const backend = win32({ exec: { persistentInputOwner: true } });
  await backend.left_mouse_down({ target: { x: 12, y: 34 } });
  const up = await backend.left_mouse_up({ target: { x: 70, y: 80 } });
  assert.deepEqual(up.at, { x: 70, y: 80 });
  const order = scripts().map(act).join("\n");
  assert.ok(order.indexOf("SetCursorPos(70, 80)") > order.indexOf("LEFTDOWN") && order.lastIndexOf("LEFTUP") > order.indexOf("SetCursorPos(70, 80)"), order);
  await backend.left_mouse_down({ target: { x: 12, y: 34 } });
  process.env.CU_FAIL_MOVE = "1";
  const before = scripts().length;
  await assert.rejects(backend.left_mouse_up({ target: { x: 70, y: 80 } }), (error) => error.inputMayHaveBeenSent === true);
  assert.match(scripts().slice(before).map(act).join("\n"), /LEFTUP/);
  await assert.rejects(backend.left_mouse_up({}), { code: "input_not_held" });
});

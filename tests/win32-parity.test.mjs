import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import win32 from "../src/backends/win32.mjs";
import { appRequest } from "../src/app-socket.mjs";
import { buildApp } from "../scripts/build-app.mjs";
import { compileCSharp, findWinCsc } from "../src/win32-compile.mjs";
import { exec as remoteExec } from "../src/remote-runtime.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

test("daemon supports kernel-isolated stdio control channel with settings, approval mode, and fail-closed EOF shutdown", { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-stdio-control-"));
  const log = path.join(dir, "calls.jsonl");
  const endpoint = process.platform === "win32"
    ? `\\\\.\\pipe\\cu-stdio-${process.pid}-${path.basename(dir)}`
    : path.join(dir, "app.sock");
  const prevSocket = process.env.CODEWHALE_CU_APP_SOCKET;
  process.env.CODEWHALE_CU_APP_SOCKET = endpoint;

  const daemon = spawn(process.execPath, [path.join(root, "app/daemon.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_APP_SOCKET: endpoint,
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_TEST_BACKEND: path.join(root, "tests/fixtures/session-backend.mjs"),
      CU_SESSION_CALLS: log,
      CODEWHALE_CU_CONTROL_FD: "stdio",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let errors = "";
  let outBuf = "";
  const replies = [];
  const pending = new Map();
  let seq = 0;

  daemon.stderr.setEncoding("utf8");
  daemon.stderr.on("data", (c) => { errors += c; });
  daemon.stdout.setEncoding("utf8");
  daemon.stdout.on("data", (chunk) => {
    outBuf += chunk;
    let nl;
    while ((nl = outBuf.indexOf("\n")) >= 0) {
      const line = outBuf.slice(0, nl).trim();
      outBuf = outBuf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      replies.push(msg);
      if (msg.id && pending.has(msg.id)) {
        const resolve = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  const exited = new Promise((resolve) => daemon.once("exit", resolve));

  t.after(async () => {
    if (prevSocket === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSocket;
    try { daemon.stdin.end(); } catch {}
    if (daemon.exitCode === null) {
      const killTimer = setTimeout(() => { try { daemon.kill("SIGKILL"); } catch {} }, 3_000);
      try { await exited; } finally { clearTimeout(killTimer); }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sendControl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`stdio control timeout for ${payload.command}: ${errors}`)); }, 5_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdin.write(JSON.stringify({ id, ...payload }) + "\n");
  });

  const caps = await sendControl({ command: "capabilities", consent: 1, hostTrust: 0 });
  assert.equal(caps.mode, "ready");

  for (let i = 0; i < 150 && !fs.existsSync(path.join(dir, "app-run.json")); i++) {
    await delay(20);
  }
  assert.equal(fs.existsSync(path.join(dir, "app-run.json")), true, errors);

  const info = await appRequest({ tool: "hello" }, { timeoutMs: 5_000 });
  assert.equal(info.ok, true);
  assert.equal(info.app.controlOwner, true);
  assert.equal(info.app.controlProtocol, 2);
  assert.equal(info.app.consentProtocol, 1);

  const updated = await sendControl({
    command: "set_settings",
    settings: { containerMode: "window", agentCursor: false, reduceMotion: true, autoShowPreview: true },
  });
  assert.equal(updated.settings.containerMode, "window");
  assert.equal(updated.settings.agentCursor, false);
  assert.equal(updated.settings.reduceMotion, true);
  assert.equal(updated.settings.autoShowPreview, true);

  const strictState = await sendControl({ command: "set_approval_mode", mode: "strict" });
  assert.equal(strictState.approval, "strict");
  const stdState = await sendControl({ command: "set_approval_mode", mode: "standard" });
  assert.equal(stdState.approval, "standard");

  const paused = await sendControl({ command: "pause" });
  assert.equal(paused.mode, "paused");
  const resumed = await sendControl({ command: "resume" });
  assert.equal(resumed.mode, "ready");

  daemon.stdin.end();
  const exitCode = await exited;
  assert.equal(exitCode, 0, errors);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "control.json"), "utf8")).mode, "stopped");
  assert.equal(fs.existsSync(path.join(dir, "app-run.json")), false);
});

test("win32 native agent path supports background capture, liveFrame ETag, focus/park, set_window_frame, kill_app, semantic focus/get_value, and cursor events", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win32-parity-"));
  const prevRec = process.env.CODEWHALE_CU_RECORDINGS_DIR;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = dir;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  t.after(() => {
    if (prevRec === undefined) delete process.env.CODEWHALE_CU_RECORDINGS_DIR; else process.env.CODEWHALE_CU_RECORDINGS_DIR = prevRec;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prevState;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const calls = [];
  const cursorEvents = [];
  let targetExited = false;
  const fakePng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x03, 0x20, 0x00, 0x00, 0x02, 0x58,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);

  const win32Agent = {
    alive: true,
    async request(tool, args) {
      calls.push({ tool, args });
      if (tool === "capabilities") return { pid: 999, capabilities: { background_capture: 1, live_frame: 1, container: 1 } };
      if (tool === "open_application") {
        return {
          launched: true,
          activate: args.activate === true,
          prior_hwnd: 4242,
          resolved: { name: "Notepad", pid: 7777, title: "Untitled - Notepad", frontmost: false },
          first_window: { window_id: 90001, hwnd: 90001, title: "Untitled - Notepad", position: { x: 100, y: 80 }, size: { w: 800, h: 600 } },
        };
      }
      if (tool === "capture_window") {
        fs.writeFileSync(args.path, fakePng);
        return { x: 100, y: 80, w: 800, h: 600, pixels: { w: 800, h: 600 }, window_id: 90001, pid: 7777, name: "Notepad", source: "print_window" };
      }
      if (tool === "live_frame") {
        if (targetExited) return { target_exited: true };
        const hash = "0123456789abcdef";
        if (args.if_none_match === hash) {
          return { unchanged: true, frame_hash: hash, window_id: 90001, frame: { x: 100, y: 80, w: 800, h: 600 }, pixels: { w: 800, h: 600 }, streaming: true, source: "print_window" };
        }
        return { data: Buffer.from("jpeg-bytes").toString("base64"), mime: "image/jpeg", frame_hash: hash, window_id: 90001, frame: { x: 100, y: 80, w: 800, h: 600 }, pixels: { w: 800, h: 600 }, streaming: true, source: "print_window" };
      }
      if (tool === "focus_window") return { focused: true, frontmost: true, window_id: 90001, pid: 7777, name: "Notepad", prior_hwnd: 5555 };
      if (tool === "park_window") return { parked: false, backgrounded: true, returned_focus: true, restored_app: { pid: 1234, name: "Code" }, window_id: 90001 };
      if (tool === "set_window_frame") return { before: { x: 100, y: 80, w: 800, h: 600 }, after: args.frame, verified: true, window_id: 90001, pid: 7777 };
      if (tool === "get_app_state") return { found: true, name: "Notepad", window_id: args.window_id ?? 90001, truncated: false, elements: [] };
      if (tool === "focus_element") return { action_sent: true, strategy: "a11y", focused: true, x: 300, y: 200 };
      if (tool === "get_value") return { value: "hello", role: "Edit", label: "Editor" };
      if (tool === "resolve_element") return { found: true, element: { path: [0, 1], runtime_id: [1, 2], window_runtime_id: [1], role: "Edit", x: 300, y: 200 }, reason: null };
      if (tool === "click") return { ok: true };
      if (tool === "kill_app") {
        if (args.name === "OtherUwp") {
          return { killed: true, pid: 7777, name: "OtherUwp", force: false, uwp_host: true, window_ids: [99999] };
        }
        return { killed: true, pid: 7777, name: "Notepad", force: false };
      }
      return { ok: true };
    },
    async close() {},
  };

  const backend = win32.create({
    exec: { persistentInputOwner: true, win32Agent },
    onCursorEvent: (evt) => cursorEvents.push(evt),
  });

  const probed = await backend.probe();
  assert.equal(probed.native_agent, true);
  assert.equal(probed.capabilities.background_capture, true);
  assert.equal(probed.capabilities.live_frame, true);
  assert.equal(probed.capabilities.container, true);

  const opened = await backend.open_application({ name: "notepad", activate: false });
  assert.equal(opened.launched, true);
  assert.equal(opened.resolved.pid, 7777);
  assert.equal(opened.container.mode, "window");
  assert.equal(opened.container.window_id, 90001);

  const shot = await backend.screenshot();
  assert.equal(shot.source, "print_window");
  assert.equal(shot.window_id, 90001);
  assert.equal(shot.app_ref.pid, 7777);

  const state = await backend.get_app_state();
  assert.equal(state.found, true);
  const stateCall = calls.find((c) => c.tool === "get_app_state");
  assert.equal(stateCall.args.window_id, 90001);
  assert.equal(stateCall.args.app_ref.pid, 7777);

  await backend.left_click({ target: { x: 500, y: 380 } });
  assert.equal(cursorEvents.length, 1);
  assert.equal(cursorEvents[0].x, 500);
  assert.equal(cursorEvents[0].y, 380);
  assert.equal(cursorEvents[0].click, true);

  const frame1 = await backend.liveFrame({ max_dimension: 960 });
  assert.equal(frame1.ok, true);
  assert.match(frame1.data_url, /^data:image\/jpeg;base64,/);
  assert.equal(frame1.frame_hash, "0123456789abcdef");
  assert.equal(frame1.pointer.nx, 0.5);
  assert.equal(frame1.pointer.ny, 0.5);

  const frame2 = await backend.liveFrame({ max_dimension: 960, if_none_match: "0123456789abcdef" });
  assert.equal(frame2.unchanged, true);
  assert.equal(frame2.data_url, null);

  const focused = await backend.focusBoundApp();
  assert.equal(focused.focused, true);

  const parked = await backend.parkContainer();
  assert.equal(parked.backgrounded, true);
  assert.equal(parked.returned_focus, true);
  const parkCall = calls.find((c) => c.tool === "park_window");
  assert.equal(parkCall.args.restore_hwnd, 5555);

  const framed = await backend.set_window_frame({ window_id: 90001, frame: { x: 20, y: 30, w: 640, h: 480 } });
  assert.equal(framed.verified, true);

  const resolved = await backend.resolve_element({ path: [0, 1] });
  assert.equal(resolved.found, true);
  const resolveCall = calls.find((c) => c.tool === "resolve_element");
  assert.equal(resolveCall.args.window_id, 90001);
  assert.equal(resolveCall.args.app_ref.pid, 7777);

  const fRes = await backend.focus({ target: resolved.element });
  assert.equal(fRes.focused, true);
  assert.equal(cursorEvents.length, 2);

  const val = await backend.get_value({ target: resolved.element });
  assert.equal(val.value, "hello");

  targetExited = true;
  const exitedFrame = await backend.liveFrame({});
  assert.equal(exitedFrame.target_exited, true);
  assert.equal(exitedFrame.target, null);

  await backend.open_application({ name: "notepad", activate: false });
  const otherKilled = await backend.kill_app({ name: "OtherUwp" });
  assert.equal(otherKilled.killed, true);
  const stillBoundShot = await backend.screenshot();
  assert.equal(stillBoundShot.window_id, 90001, "killing an unrelated UWP app sharing a host PID must not clear the bound window");
  const killed = await backend.kill_app({ pid: 7777 });
  assert.equal(killed.killed, true);

  await assert.rejects(() => backend.open_application({ name: "shell:startup" }), /plain app or executable name/);
  await assert.rejects(() => backend.open_application({ name: "ms-msdt:id" }), /plain app or executable name/);

  const guardCalls = [];
  const guardBackend = win32.create({
    exec: {
      persistentInputOwner: true,
      win32Agent: {
        alive: true,
        async request(tool, args) {
          guardCalls.push(tool);
          if (tool === "perform_action") {
            const err = new Error(args.target?.forceCode || "unsupported_action");
            err.code = args.target?.forceCode || "unsupported_action";
            throw err;
          }
          return { ok: true };
        },
        async close() {},
      },
    },
  });
  await assert.rejects(
    () => guardBackend.left_click({ target: { type: "element", x: 100, y: 100, forceCode: "protected_application" } }),
    (err) => err.code === "protected_application",
  );
  assert.deepEqual(guardCalls, ["perform_action"], "protected_application must never degrade to coordinate click");
  await assert.rejects(
    () => guardBackend.left_click({ target: { type: "element", x: 100, y: 100, forceCode: "unsupported_selector" } }),
    (err) => err.code === "unsupported_selector",
  );
  assert.deepEqual(guardCalls, ["perform_action", "perform_action"], "unsupported_selector must never degrade to coordinate click");
  const fallbackRes = await guardBackend.left_click({ target: { type: "element", x: 100, y: 100, forceCode: "unsupported_action" } });
  assert.equal(fallbackRes.action_sent, true);
  assert.equal(fallbackRes.fallback_from, "unsupported_action");
  assert.deepEqual(guardCalls, ["perform_action", "perform_action", "perform_action", "click"]);
});

test("Windows native C# agent and launcher compile cleanly with built-in csc.exe and respond to live IPC", {
  skip: process.platform !== "win32",
  timeout: 90_000,
}, async (t) => {
  assert.ok(findWinCsc(), "built-in .NET Framework 4.x csc.exe must exist on Windows");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win32-compile-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const builtDir = buildApp({ platform: "windows", out: dir }).windows;
  const agentExe = path.join(builtDir, "win32-agent.exe");
  const launcherExe = path.join(builtDir, "Codewhale Computer Use.exe");
  assert.equal(fs.existsSync(agentExe), true, "buildApp windows must produce win32-agent.exe");
  assert.equal(fs.existsSync(launcherExe), true, "buildApp windows must produce Codewhale Computer Use.exe");

  const backend = win32.create({ exec: { ...remoteExec, persistentInputOwner: true } });
  t.after(async () => { await backend.closeSession(); });

  const probe = await backend.probe();
  assert.equal(probe.native_agent, true);
  assert.equal(probe.capabilities.background_capture, true);
  assert.equal(probe.capabilities.live_frame, true);

  const displays = await backend.list_displays();
  assert.ok(displays.length >= 1);
  const apps = await backend.list_apps({ all: true });
  assert.ok(Array.isArray(apps.apps));
  const wins = await backend.list_windows();
  assert.ok(Array.isArray(wins.windows));
  const cur = await backend.cursor_position();
  assert.equal(Number.isFinite(cur.x), true);
  assert.equal(Number.isFinite(cur.y), true);

  await assert.rejects(() => backend.kill_app({ pid: process.pid }), (err) => err.code === "protected_application");
  await assert.rejects(() => backend.kill_app({ name: "ApplicationFrameHost" }), (err) => err.code === "protected_application");

  const customOut = path.join(dir, "standalone-agent.exe");
  compileCSharp({ source: path.join(root, "app/windows/win32-agent.cs"), output: customOut, target: "exe", uia: true });
  assert.equal(fs.existsSync(customOut), true);
});

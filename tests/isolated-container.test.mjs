import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn, spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-isolated-container-"));
process.env.CODEWHALE_CU_STATE_DIR = stateDir;
after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

const { create: createDarwin, nativeErrorCode } = await import("../src/backends/darwin.mjs");
const consent = await import("../src/consent.mjs");
const { handle: handleApp, controlStatus, unparkSession, closeSession } = await import("../src/app-handler.mjs");

test("nativeErrorCode maps sharing_stopped cleanly", () => {
  assert.equal(nativeErrorCode("sharing_stopped: Screen sharing was stopped by the user; no input was sent"), "sharing_stopped");
});

test("darwin container lifecycle defaults to zero-reconfig window mode, supports focus/park focus-return, opt-in virtual mode, and off mode", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevContainer = process.env.CODEWHALE_CU_CONTAINER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-container");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_CONTAINER;
  t.after(() => {
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevContainer === undefined) delete process.env.CODEWHALE_CU_CONTAINER; else process.env.CODEWHALE_CU_CONTAINER = prevContainer;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  const agentReqs = [];
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd, payload) => {
      agentReqs.push({ cmd, payload });
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1 };
      if (cmd === "container_park") {
        const parked = payload.virtual_display === true;
        return {
          ok: true,
          parked,
          mode: parked ? "virtual" : "window",
          window_id: 4242,
          ...(parked ? {
            virtual_display_id: 9,
            virtual_bounds: { x: 2560, y: 1440, w: 1440, h: 900 },
            orig_frame: { x: 100, y: 100, w: 600, h: 400 },
            parked_frame: { x: 2600, y: 1480, w: 600, h: 400 },
          } : { frame: { x: 100, y: 100, w: 600, h: 400 } }),
        };
      }
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
      if (cmd === "stream_detach") return { ok: true };
      if (cmd === "container_unpark") return { ok: true, restored: [{ window_id: 4242, pid: 555, restored: true }], virtual_display_active: false };
      if (cmd === "container_status") return { ok: true, virtual_display_active: true, virtual_display_id: 9, parked_windows: [{ window_id: 4242, pid: 555 }] };
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => { fakeLink.alive = false; });

  const nativeCalls = [];
  const runStub = async (_cmd, argv) => {
    const req = JSON.parse(argv[0]);
    nativeCalls.push(req);
    if (req.tool === "input_owner") {
      return { code: 0, stdout: JSON.stringify({ pid: 888, name: "Codewhale", bundle_id: "net.codewhale.desktop" }), stderr: "" };
    }
    if (req.tool === "app_info") {
      if (req.args?.app_ref?.pid === 888) {
        return { code: 0, stdout: JSON.stringify({ found: true, name: "Codewhale", pid: 888, bundle_id: "net.codewhale.desktop", frontmost: req.args.activate === true }), stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ found: true, name: "Notes", pid: 555, bundle_id: "com.apple.Notes", frontmost: req.args.activate === true }), stderr: "" };
    }
    if (req.tool === "input_capabilities") {
      return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, container: 1, virtual_display: 1, window_stream: 1 }), stderr: "" };
    }
    return { code: 0, stdout: JSON.stringify({ action_sent: true }), stderr: "" };
  };

  const directBackend = createDarwin({ exec: { run: runStub, startAgent: () => fakeLink } });
  const defaultOpened = await directBackend.open_application({ name: "Notes", activate: false });
  assert.equal(defaultOpened.isolated_desktop, false);
  assert.equal(defaultOpened.container?.mode, "window");
  assert.equal(defaultOpened.container?.parked, false);
  assert.equal(defaultOpened.container?.window_id, 4242);
  assert.equal(defaultOpened.container?.streaming, true);
  assert.ok(agentReqs.some((r) => r.cmd === "container_park" && r.payload.virtual_display === false));
  assert.equal(agentReqs.some((r) => r.cmd === "container_park" && r.payload.virtual_display === true), false);
  assert.ok(agentReqs.some((r) => r.cmd === "stream_attach" && r.payload.window_id === 4242));

  const focusedWin = await directBackend.focusBoundApp();
  assert.equal(focusedWin.focused, true);
  assert.equal(focusedWin.parked, false);
  assert.equal(focusedWin.mode, "window");
  assert.ok(agentReqs.some((r) => r.cmd === "intent"));
  assert.ok(nativeCalls.some((c) => c.tool === "app_info" && c.args.activate === true && c.args.app_ref?.pid === 555));

  const parkedWin = await directBackend.parkContainer();
  assert.equal(parkedWin.parked, false);
  assert.equal(parkedWin.backgrounded, true);
  assert.equal(parkedWin.returned_focus, true);
  assert.equal(parkedWin.restored_app?.pid, 888);
  assert.ok(nativeCalls.some((c) => c.tool === "app_info" && c.args.activate === true && c.args.app_ref?.pid === 888));

  await directBackend.closeSession();
  assert.ok(agentReqs.some((r) => r.cmd === "stream_detach" && r.payload.window_id === 4242));

  agentReqs.length = 0;
  process.env.CODEWHALE_CU_CONTAINER = "virtual";
  const virtualOpened = await directBackend.open_application({ name: "Notes", activate: false });
  assert.equal(virtualOpened.isolated_desktop, true);
  assert.equal(virtualOpened.container?.parked, true);
  assert.equal(virtualOpened.container?.window_id, 4242);
  assert.equal(virtualOpened.container?.virtual_display_id, 9);
  assert.equal(virtualOpened.container?.streaming, true);
  assert.ok(agentReqs.some((r) => r.cmd === "container_park" && r.payload.virtual_display === true));
  assert.ok(agentReqs.some((r) => r.cmd === "stream_attach" && r.payload.window_id === 4242));

  const unparked = await directBackend.unparkContainer({ keepDisplayTtlMs: 15_000 });
  assert.equal(unparked.unparked, true);
  assert.ok(agentReqs.some((r) => r.cmd === "container_unpark" && r.payload.pid === 555 && r.payload.keep_display_ttl_ms === 15_000));

  const reparked = await directBackend.parkContainer();
  assert.equal(reparked.parked, true);
  assert.equal(reparked.virtual_display_id, 9);

  await directBackend.closeSession();
  assert.ok(agentReqs.some((r) => r.cmd === "stream_detach" && r.payload.window_id === 4242));
  assert.ok(agentReqs.filter((r) => r.cmd === "container_unpark" && r.payload.pid === 555 && r.payload.window_id === 4242).length >= 2);
  assert.equal(agentReqs.some((r) => r.cmd === "container_unpark" && !r.payload?.pid && !r.payload?.window_id), false);

  agentReqs.length = 0;
  const helperBackend = createDarwin({ exec: { run: runStub, startAgent: () => fakeLink, persistentInputOwner: true } });
  const helperOpened = await helperBackend.open_application({ name: "Notes", activate: false });
  assert.equal(helperOpened.isolated_desktop, true);
  assert.equal(agentReqs.some((r) => r.cmd === "stream_attach"), false);

  agentReqs.length = 0;
  process.env.CODEWHALE_CU_CONTAINER = "window";
  const winMode = await helperBackend.open_application({ name: "Notes", activate: false });
  assert.equal(winMode.isolated_desktop, false);
  assert.equal(winMode.container?.mode, "window");
  assert.equal(winMode.container?.parked, false);
  assert.ok(agentReqs.some((r) => r.cmd === "container_park" && r.payload.virtual_display === false));

  agentReqs.length = 0;
  process.env.CODEWHALE_CU_CONTAINER = "off";
  const offMode = await helperBackend.open_application({ name: "Notes", activate: false });
  assert.equal(offMode.isolated_desktop, false);
  assert.equal(offMode.container, undefined);
  assert.equal(agentReqs.some((r) => r.cmd === "container_park"), false);
});

test("auto-bind on unbound coordinate click enforces app_denied and protected_application and never triggers HID takeover", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevTakeover = process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-autobind");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  t.after(() => {
    consent.revoke("local", ["bundle:com.secret.bank", "name:bank"]);
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevTakeover === undefined) delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; else process.env.CODEWHALE_CU_ALLOW_TAKEOVER = prevTakeover;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  let ownerReply = { pid: 901, name: "Bank", bundle_id: "com.secret.bank" };
  const seen = [];
  const backend = createDarwin({
    exec: {
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1 }), stderr: "" };
        }
        if (req.tool === "input_owner") return { code: 0, stdout: JSON.stringify(ownerReply), stderr: "" };
        if (req.tool === "hit_test") return { code: 0, stdout: JSON.stringify({ found: false }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed" }), stderr: "" };
      },
    },
  });

  consent.record("local", ["bundle:com.secret.bank"], "deny", { remember: false });
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 100, y: 100 } }), (err) => err.code === "app_denied");
  assert.equal(seen.some((r) => r.tool === "hid_pointer" || r.tool === "bg_pointer"), false);

  ownerReply = { pid: 902, name: "Codewhale Computer Use", bundle_id: "net.codewhale.computer-use" };
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 100, y: 100 } }), (err) => err.code === "protected_application");
  assert.equal(seen.some((r) => r.tool === "hid_pointer" || r.tool === "bg_pointer"), false);

  ownerReply = { pid: 903, name: "TextEdit", bundle_id: "com.apple.TextEdit" };
  const res = await backend.left_click({ target: { type: "coordinate", x: 120, y: 140 } });
  assert.equal(res.action_sent, true);
  assert.equal(res.pointer_moved, false);
  assert.equal(res.auto_bound?.pid, 903);
  assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);
});

test("pinned click on app-scoped screenshot auto-binds observed window instead of covering app", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevTakeover = process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-pinned");
  const shotFile = path.join(stateDir, "pinned-shot.png");
  fs.writeFileSync(fakeBin, "");
  fs.writeFileSync(shotFile, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  t.after(() => {
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevTakeover === undefined) delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; else process.env.CODEWHALE_CU_ALLOW_TAKEOVER = prevTakeover;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  const seen = [];
  const backend = createDarwin({
    exec: {
      run: async (cmd, argv) => {
        if (cmd === "screencapture") {
          fs.copyFileSync(shotFile, argv.at(-1));
          return { code: 0, stdout: "", stderr: "" };
        }
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "displays") return { code: 0, stdout: JSON.stringify([{ index: 1, id: 1, scale: 1, points: { x: 0, y: 0, w: 1440, h: 900 } }]), stderr: "" };
        if (req.tool === "window_info") return { code: 0, stdout: JSON.stringify({ window_id: 551, pid: 700, name: "TextEdit", points: { x: 100, y: 100, w: 500, h: 400 } }), stderr: "" };
        if (req.tool === "input_capabilities") return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, observed_window_input: 1, background_actions: 1, background_focus_guard: 1 }), stderr: "" };
        if (req.tool === "input_owner") return { code: 0, stdout: JSON.stringify({ pid: 999, window_id: 888, name: "CoveringNotes", bundle_id: "com.apple.Notes" }), stderr: "" };
        if (req.tool === "hit_test") return { code: 0, stdout: JSON.stringify({ action_sent: true, action: "AXPress", element: { role: "AXButton", label: "Save" } }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true }), stderr: "" };
      },
    },
  });

  await backend.screenshot({ app_ref: { name: "TextEdit", bundle_id: "com.apple.TextEdit" } });
  const click = await backend.left_click({ target: { type: "coordinate", coordinate_space: "raster", x: 200, y: 200 } });
  assert.equal(click.action_sent, true);
  assert.equal(click.auto_bound?.pid, 700);
  assert.equal(seen.some((r) => r.tool === "input_owner"), false);
});

test("implicit host trust (setHostAccess) preserves never-takeover default; explicit foreground grant opts in", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevTakeover = process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-host-trust");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const sid = `host-trust-${Date.now()}`;
  t.after(() => {
    consent.withSession(sid, () => consent.dropSession("local"));
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevTakeover === undefined) delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; else process.env.CODEWHALE_CU_ALLOW_TAKEOVER = prevTakeover;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  const seen = [];
  let failBg = false;
  const backend = createDarwin({
    exec: {
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1 }), stderr: "" };
        }
        if (req.tool === "input_owner") return { code: 0, stdout: JSON.stringify({ pid: 404, name: "Notes", bundle_id: "com.apple.Notes" }), stderr: "" };
        if (req.tool === "hit_test") {
          if (failBg) return { code: 1, stdout: "", stderr: "pointer_reading_toolkit: toolkit reads live pointer" };
          return { code: 0, stdout: JSON.stringify({ found: false }), stderr: "" };
        }
        if (req.tool === "bg_pointer" && failBg) return { code: 1, stdout: "", stderr: "pointer_reading_toolkit: toolkit reads live pointer" };
        if (req.tool === "hid_pointer") return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "hid-fallback" }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed" }), stderr: "" };
      },
    },
  });

  await consent.withSession(sid, async () => {
    consent.setHostAccess(sid, { persisted: true, exclusions: [] });
    const fg = consent.foregroundDecision("local");
    assert.equal(fg.state, "allowed");
    assert.equal(fg.via, "scope:host");

    const r1 = await backend.left_click({ target: { type: "coordinate", x: 100, y: 120 } });
    assert.equal(r1.pointer_moved, false);
    assert.equal(r1.auto_bound?.pid, 404);
    assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

    failBg = true;
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 100, y: 120 } }), (err) => err.code === "pointer_reading_toolkit");
    assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

    consent.recordForeground("local", "allow", { remember: false });
    assert.equal(consent.foregroundDecision("local").via, undefined);
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 100, y: 120 } }), (err) => err.code === "pointer_reading_toolkit");
    assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

    process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1";
    const r2 = await backend.left_click({ target: { type: "coordinate", x: 100, y: 120 } });
    assert.equal(r2.strategy, "hid-fallback");
    assert.equal(r2.fallback_from, "pointer_reading_toolkit");
  });
});

test("auto-bind rolls back on failure, enforces mid-session app_denied, and supports mouse_move when foreground is denied", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevTakeover = process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-rollback");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const sid = `rollback-${Date.now()}`;
  const agentReqs = [];
  const fakeLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd, payload) => {
      agentReqs.push({ cmd, payload });
      if (cmd === "hello") return { agent: 1, native_rpc: 0, container: 1, virtual_display: 1, window_stream: 1 };
      if (cmd === "container_park") return { ok: true, parked: false, mode: "window", window_id: 8801 };
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
      if (cmd === "stream_detach") return { ok: true };
      if (cmd === "container_unpark") return { ok: true, restored: [] };
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => {
    fakeLink.alive = false;
    consent.withSession(sid, () => consent.dropSession("local"));
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevTakeover === undefined) delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; else process.env.CODEWHALE_CU_ALLOW_TAKEOVER = prevTakeover;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  let failPointer = true;
  const seen = [];
  const backend = createDarwin({
    exec: {
      startAgent: () => fakeLink,
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1 }), stderr: "" };
        }
        if (req.tool === "input_owner") return { code: 0, stdout: JSON.stringify({ pid: 711, name: "Calc", bundle_id: "org.libreoffice.script" }), stderr: "" };
        if (req.tool === "hit_test") return { code: 1, stdout: "", stderr: "pointer_reading_toolkit: needs real cursor" };
        if (req.tool === "bg_pointer" && failPointer) return { code: 1, stdout: "", stderr: "pointer_reading_toolkit: needs real cursor" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed" }), stderr: "" };
      },
    },
  });

  await consent.withSession(sid, async () => {
    consent.recordForeground("local", "deny", { remember: false });
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 100, y: 100 } }), (err) => err.code === "pointer_reading_toolkit");
    const sessAfterFail = await backend.list_sessions();
    assert.equal(sessAfterFail.sessions[0].target, null);
    assert.ok(agentReqs.some((r) => r.cmd === "stream_detach" && r.payload.window_id === 8801));
    assert.ok(agentReqs.some((r) => r.cmd === "container_unpark" && r.payload.pid === 711 && r.payload.window_id === 8801));

    failPointer = false;
    const moved = await backend.mouse_move({ target: { type: "coordinate", x: 110, y: 120 } });
    assert.equal(moved.action_sent, true);
    assert.equal(moved.auto_bound?.pid, 711);

    consent.record("local", ["bundle:org.libreoffice.script"], "deny", { remember: false });
    const beforeDenied = seen.length;
    await assert.rejects(() => backend.type({ text: "secret" }), (err) => err.code === "app_denied");
    await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 110, y: 120 } }), (err) => err.code === "app_denied");
    assert.equal(seen.slice(beforeDenied).some((r) => r.tool === "type" || r.tool === "hit_test" || r.tool === "bg_pointer"), false);
  });
});

test("multi-session detachContainer scopes unpark/stream_detach to its own pid/window_id and sharing_stopped latches permanently", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevContainer = process.env.CODEWHALE_CU_CONTAINER;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-multisession");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  process.env.CODEWHALE_CU_CONTAINER = "virtual";
  delete process.env.CODEWHALE_CU_APPROVAL;

  const agentReqs = [];
  let streamRevoked = false;
  const fakeLink = {
    alive: true,
    nativeRpc: true,
    request: async (cmd, payload) => {
      agentReqs.push({ cmd, payload });
      if (cmd === "hello") return { agent: 1, native_rpc: 1, container: 1, virtual_display: 1, window_stream: 1 };
      if (cmd === "container_park") {
        const wid = payload.pid === 501 ? 9101 : 9202;
        return { ok: true, parked: true, mode: "virtual", window_id: wid, virtual_display_id: 12 };
      }
      if (cmd === "stream_attach") return { ok: true, streaming: true, window_id: payload.window_id, pid: payload.pid };
      if (cmd === "stream_detach") return { ok: true };
      if (cmd === "container_unpark") return { ok: true, restored: [] };
      if (cmd === "container_status") return { ok: true, stream: { active: !streamRevoked, revoked: streamRevoked, revoke_reason: streamRevoked ? "User clicked Stop Sharing" : null } };
      if (cmd === "execute") {
        if (payload.tool === "app_info") {
          const pid = payload.args.app_ref?.name === "AppA" ? 501 : 502;
          return { ok: true, data: { found: true, name: payload.args.app_ref?.name, pid, bundle_id: `com.test.${pid}`, frontmost: false } };
        }
        if (payload.tool === "input_capabilities") {
          return { ok: true, data: { input_lease: 1, window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, background_actions: 1, background_focus_guard: 1 } };
        }
        if (streamRevoked && !["agent_cursor", "displays", "permissions", "list_apps"].includes(payload.tool)) {
          return { ok: false, error: "sharing_stopped: User clicked Stop Sharing; no input was sent" };
        }
        return { ok: true, data: { action_sent: true } };
      }
      return { ok: true };
    },
    close: () => { fakeLink.alive = false; },
  };
  t.after(() => {
    fakeLink.alive = false;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevContainer === undefined) delete process.env.CODEWHALE_CU_CONTAINER; else process.env.CODEWHALE_CU_CONTAINER = prevContainer;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  let leaseCalls = 0;
  const sharedExec = {
    startAgent: () => fakeLink,
    run: async () => ({ code: 0, stdout: "{}", stderr: "" }),
    runInputLease: async () => { leaseCalls++; return { receipt: { action_sent: true }, release: async () => {} }; },
  };
  const sessionA = createDarwin({ exec: sharedExec });
  const sessionB = createDarwin({ exec: sharedExec });

  await sessionA.open_application({ name: "AppA", activate: false });
  await sessionB.open_application({ name: "AppB", activate: false });

  agentReqs.length = 0;
  await sessionA.closeSession();
  const detaches = agentReqs.filter((r) => r.cmd === "stream_detach");
  const unparks = agentReqs.filter((r) => r.cmd === "container_unpark");
  assert.deepEqual(detaches.map((r) => r.payload), [{ window_id: 9101 }]);
  assert.equal(unparks.length, 1);
  assert.equal(unparks[0].payload.pid, 501);
  assert.equal(unparks[0].payload.window_id, 9101);
  assert.equal(typeof unparks[0].payload.owner_id, "string");
  assert.ok(unparks[0].payload.owner_id.length > 0);

  streamRevoked = true;
  await assert.rejects(() => sessionB.hold_key({ text: "a", duration: 0.1 }), (err) => err.code === "sharing_stopped");
  assert.equal(leaseCalls, 0);
  await assert.rejects(() => sessionB.screenshot({ display: 1 }), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.open_application({ name: "AppA", activate: false }), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.type({ text: "blocked" }), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.recordingStart({ display: 1 }), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.app_script({ script: 'return "ok"' }), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.read_clipboard(), (err) => err.code === "sharing_stopped");
  await assert.rejects(() => sessionB.write_clipboard({ text: "x" }), (err) => err.code === "sharing_stopped");
  assert.equal(agentReqs.some((r) => r.cmd === "stream_detach" && r.payload?.clear_revoked === true), false);
});

test("app-handler rolls back container binding when open_application fails or aborts", async (t) => {
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-handler-rollback-"));
  const logFile = path.join(dir, "rollbacks.json");
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
import fs from "node:fs";
export function create() {
  let rollbacks = 0;
  const save = () => fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify({ rollbacks }));
  return {
    platform: "darwin",
    async open_application(args) {
      if (!args?.name) throw new Error("open_application needs name, bundle_id or pid");
      if (args.name === "SlowAbort") {
        await new Promise((r) => setTimeout(r, 40));
      }
      return {
        launched: false,
        activate: false,
        isolated_desktop: true,
        container: { mode: "virtual", window_id: 7788, parked: true, virtual_display_id: 14 },
        resolved: { name: args.name, pid: 4444, bundle_id: "com.test.app", frontmost: false },
      };
    },
    async rollbackBinding() {
      rollbacks++;
      save();
    },
    async closeSession() {},
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = customBackend;
  delete process.env.CODEWHALE_CU_APPROVAL;
  const sessionId = `rollback-session-${Date.now()}`;
  t.after(async () => {
    await closeSession(sessionId).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND; else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
  });

  const ok = await handleApp({ tool: "open_application", args: { name: "Notes" } }, { computerId: "local", sessionId });
  assert.equal(ok.ok, true);

  const bad = await handleApp({ tool: "open_application", args: {} }, { computerId: "local", sessionId });
  assert.equal(bad.ok, false);
  assert.equal(JSON.parse(fs.readFileSync(logFile, "utf8")).rollbacks, 1);

  const ac = new AbortController();
  const pending = handleApp({ tool: "open_application", args: { name: "SlowAbort" } }, { computerId: "local", sessionId, signal: ac.signal });
  setTimeout(() => ac.abort(), 10);
  const aborted = await pending;
  assert.equal(aborted.ok, false);
  assert.equal(aborted.error.code, "cancelled");
  assert.equal(JSON.parse(fs.readFileSync(logFile, "utf8")).rollbacks, 2);
});

test("app-handler propagates container metadata into controlStatus and unparkSession clears parked flag", async (t) => {
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-handler-container-"));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  let parked = false;
  return {
    platform: "darwin",
    async open_application() {
      parked = true;
      return {
        launched: false,
        activate: false,
        isolated_desktop: true,
        container: { mode: "virtual", window_id: 7771, parked: true, virtual_display_id: 11 },
        resolved: { name: "Notes", pid: 3333, bundle_id: "com.apple.Notes", frontmost: false },
      };
    },
    async unparkContainer() {
      parked = false;
      return { unparked: true, restored: [{ window_id: 7771, pid: 3333, restored: true }] };
    },
    async closeSession() { parked = false; },
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = customBackend;
  delete process.env.CODEWHALE_CU_APPROVAL;
  const sessionId = `container-session-${Date.now()}`;
  t.after(async () => {
    await closeSession(sessionId).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND; else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
  });

  const opened = await handleApp({ tool: "open_application", args: { name: "Notes" } }, { computerId: "local", sessionId });
  assert.equal(opened.ok, true);
  const s1 = controlStatus().sessions.find((s) => s.sessionId === sessionId);
  assert.equal(s1?.target?.windowId, 7771);
  assert.equal(s1?.target?.parked, true);
  assert.equal(s1?.target?.virtualDisplayId, 11);

  const unparked = await unparkSession(sessionId);
  assert.equal(unparked.unparked, true);
  const s2 = controlStatus().sessions.find((s) => s.sessionId === sessionId);
  assert.equal(s2?.target?.parked, false);
  assert.equal(s2?.target?.virtualDisplayId, 0);
});

test("native Obj-C skips macOS purple sharing indicator pill in windowAtPoint and capturableWindow and passes live virtual-display park/input/unpark", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-native-container-"));
  const testBin = path.join(dir, "ax-test");
  const releaseBin = path.join(dir, "ax-release");
  const pracBin = path.join(dir, "practice");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const common = ["-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "ApplicationServices", "-framework", "ScreenCaptureKit", "-framework", "AVFoundation", "-framework", "CoreMedia", "-framework", "Vision"];
  const c1 = spawnSync("clang", [...common, "-DCU_TEST=1", path.join(ROOT, "src/backends/darwin-accessibility.m"), "-o", testBin], { encoding: "utf8" });
  assert.equal(c1.status, 0, c1.stderr);

  const hit = spawnSync(testBin, [JSON.stringify({
    tool: "inspect_window_at_point",
    args: {
      x: 110, y: 110,
      windows: [
        { kCGWindowOwnerPID: 42, kCGWindowOwnerName: "TextEdit", kCGWindowName: "Window", kCGWindowNumber: 901, kCGWindowLayer: 0, kCGWindowAlpha: 1, kCGWindowBounds: { X: 100, Y: 100, Width: 66, Height: 20 } },
        { kCGWindowOwnerPID: 42, kCGWindowOwnerName: "TextEdit", kCGWindowName: "Document.txt", kCGWindowNumber: 902, kCGWindowLayer: 0, kCGWindowAlpha: 1, kCGWindowBounds: { X: 80, Y: 80, Width: 600, Height: 400 } },
      ],
    },
  })], { encoding: "utf8" });
  assert.equal(hit.status, 0, hit.stderr);
  const parsedHit = JSON.parse(hit.stdout);
  assert.equal(parsedHit.found, true);
  assert.equal(parsedHit.window_id, 902);
  assert.equal(parsedHit.skipped.some((s) => s.why === "sharing_indicator"), true);

  const cap = spawnSync(testBin, [JSON.stringify({
    tool: "inspect_window_match",
    args: {
      pid: 42,
      bounds: { x: 100, y: 100, w: 66, h: 20 },
      windows: [
        { kCGWindowOwnerPID: 42, kCGWindowOwnerName: "TextEdit", kCGWindowName: "Window", kCGWindowNumber: 901, kCGWindowLayer: 0, kCGWindowAlpha: 1, kCGWindowBounds: { X: 100, Y: 100, Width: 66, Height: 20 } },
      ],
    },
  })], { encoding: "utf8" });
  assert.notEqual(cap.status, 0);
  assert.match(cap.stderr, /not capturable/);

  const caps = JSON.parse(spawnSync(testBin, [JSON.stringify({ tool: "input_capabilities", args: {} })], { encoding: "utf8" }).stdout);
  assert.equal(caps.container, 1);
  assert.equal(caps.window_stream, 1);

  if (process.env.CODEWHALE_CU_TEST_VIRTUAL_DISPLAY !== "1") return;
  const perms = JSON.parse(spawnSync(testBin, [JSON.stringify({ tool: "permissions", args: {} })], { encoding: "utf8" }).stdout);
  if (!perms.trusted || caps.virtual_display !== 1) return;

  const c2 = spawnSync("clang", [...common, path.join(ROOT, "src/backends/darwin-accessibility.m"), "-o", releaseBin], { encoding: "utf8" });
  assert.equal(c2.status, 0, c2.stderr);
  const c3 = spawnSync("clang", ["-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "CoreGraphics", path.join(ROOT, "app/macos/practice.m"), "-o", pracBin], { encoding: "utf8" });
  assert.equal(c3.status, 0, c3.stderr);

  const isolatedEnv = { ...process.env, HOME: dir, CODEWHALE_CU_TEST_LOCK_DIR: dir };
  const displaysBefore = JSON.parse(spawnSync(releaseBin, [JSON.stringify({ tool: "displays", args: {} })], { encoding: "utf8", env: isolatedEnv }).stdout);

  const prac = spawn(pracBin, [], { stdio: ["ignore", "pipe", "pipe"], env: isolatedEnv });
  const pracEvents = [];
  prac.stdout.on("data", (d) => {
    for (const line of d.toString().split("\n").filter(Boolean)) {
      try { pracEvents.push(JSON.parse(line)); } catch {}
    }
  });
  const agentProc = spawn(testBin, [JSON.stringify({ tool: "agent", args: {} })], { stdio: ["pipe", "pipe", "pipe"], env: isolatedEnv });
  t.after(() => {
    try { agentProc.stdin.end(); } catch {}
    try { agentProc.kill("SIGTERM"); } catch {}
    try { prac.kill("SIGTERM"); } catch {}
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
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`agent timeout: ${cmd}`)); }, 12_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    agentProc.stdin.write(JSON.stringify({ id, cmd, ...payload }) + "\n");
  });

  for (let i = 0; i < 30 && !pracEvents.some((e) => e.event === "ready"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(pracEvents.some((e) => e.event === "ready"), "practice window ready");

  const hello = await sendAgent("hello");
  assert.equal(hello.container, 1);
  assert.equal(hello.virtual_display, 1);
  assert.equal(hello.stream_frame, 1);

  const parked = await sendAgent("container_park", { pid: prac.pid, virtual_display: true, owner_id: "sess-a" });
  assert.equal(parked.ok, true, JSON.stringify(parked));
  assert.equal(parked.parked, true, JSON.stringify(parked));
  assert.ok(parked.virtual_display_id > 0);
  assert.ok(parked.window_id > 0);
  const parkedSecondOwner = await sendAgent("container_park", { pid: prac.pid, virtual_display: true, owner_id: "sess-b" });
  assert.equal(parkedSecondOwner.ok, true, JSON.stringify(parkedSecondOwner));
  assert.equal(parkedSecondOwner.already_parked, true, JSON.stringify(parkedSecondOwner));
  const liveFrame = await sendAgent("stream_frame", { window_id: parked.window_id, max_dimension: 640 });
  if (perms.screen_recording) {
    assert.equal(liveFrame.ok, true, JSON.stringify(liveFrame));
    assert.equal(liveFrame.mime, "image/jpeg");
    assert.ok(Buffer.from(liveFrame.data, "base64").length > 500);
    assert.equal(liveFrame.parked, true);
    assert.ok(liveFrame.pixels.w <= 640 && liveFrame.pixels.h <= 640);
  }

  const displaysDuring = (await sendAgent("execute", { tool: "displays", args: {} })).data;
  const vdispEntry = displaysDuring.find((d) => d.id === parked.virtual_display_id);
  assert.ok(vdispEntry, "virtual display listed");
  assert.equal(vdispEntry.virtual, true);
  assert.equal(vdispEntry.container, true);
  const displaysDuringExternal = JSON.parse(spawnSync(releaseBin, [JSON.stringify({ tool: "displays", args: {} })], { encoding: "utf8", env: isolatedEnv }).stdout);
  assert.equal(displaysDuringExternal.filter((d) => !d.container).length, displaysBefore.filter((d) => !d.container).length);
  assert.ok(displaysDuringExternal.some((d) => d.id === parked.virtual_display_id && d.container === true));

  const observed = (await sendAgent("execute", { tool: "get_app_state", args: { app_ref: { pid: prac.pid } } })).data;
  const tf = observed.elements.find((e) => e.role === "AXTextField");
  const btn = observed.elements.find((e) => e.role === "AXButton" && e.label === "Apply");
  assert.ok(tf && btn, "practice controls observed on virtual display");

  const cx = tf.position.x + tf.size.w / 2;
  const cy = tf.position.y + tf.size.h / 2;
  const clicked = await sendAgent("execute", {
    tool: "bg_pointer",
    args: {
      input_app_ref: { pid: prac.pid },
      focus_lease: true,
      steps: [
        { type: 5, x: cx, y: cy, button: 0, clickState: 0 },
        { type: 1, x: cx, y: cy, button: 0, clickState: 1 },
        { type: 2, x: cx, y: cy, button: 0, clickState: 1 },
      ],
    },
  });
  assert.equal(clicked.ok, true, JSON.stringify(clicked));
  assert.equal(clicked.data.pointer_moved, false);

  const typed = await sendAgent("execute", {
    tool: "type",
    args: { input_app_ref: { pid: prac.pid }, focus_lease: true, delivery: "events", text: "isolated-container-ok" },
  });
  assert.equal(typed.ok, true, JSON.stringify(typed));
  assert.equal(typed.data.verified, true);

  const bx = btn.position.x + btn.size.w / 2;
  const by = btn.position.y + btn.size.h / 2;
  const pressed = await sendAgent("execute", {
    tool: "bg_pointer",
    args: {
      input_app_ref: { pid: prac.pid },
      focus_lease: true,
      steps: [
        { type: 5, x: bx, y: by, button: 0, clickState: 0 },
        { type: 1, x: bx, y: by, button: 0, clickState: 1 },
        { type: 2, x: bx, y: by, button: 0, clickState: 1 },
      ],
    },
  });
  assert.equal(pressed.ok, true, JSON.stringify(pressed));

  for (let i = 0; i < 20 && !pracEvents.some((e) => e.event === "applied"); i++) await new Promise((r) => setTimeout(r, 50));
  const applied = pracEvents.find((e) => e.event === "applied");
  assert.equal(applied?.value, "isolated-container-ok");

  const unparkFirst = await sendAgent("container_unpark", { pid: prac.pid, window_id: parked.window_id, owner_id: "sess-a" });
  assert.equal(unparkFirst.ok, true);
  assert.equal(unparkFirst.virtual_display_active, true);
  assert.equal(unparkFirst.restored?.length, 0);

  const unparked = await sendAgent("container_unpark", { pid: prac.pid, window_id: parked.window_id, owner_id: "sess-b" });
  assert.equal(unparked.ok, true);
  assert.equal(unparked.restored?.[0]?.restored, true);
  assert.equal(unparked.virtual_display_active, false);

  await new Promise((r) => setTimeout(r, 250));
  const physicalBefore = displaysBefore.filter((d) => !d.container).length;
  const displaysAfterAgent = (await sendAgent("execute", { tool: "displays", args: {} })).data;
  assert.equal(displaysAfterAgent.filter((d) => !d.container).length, physicalBefore);
  assert.equal(displaysAfterAgent.some((d) => d.id === parked.virtual_display_id), false);
  const displaysAfterExternal = JSON.parse(spawnSync(releaseBin, [JSON.stringify({ tool: "displays", args: {} })], { encoding: "utf8", env: isolatedEnv }).stdout);
  assert.equal(displaysAfterExternal.filter((d) => !d.container).length, physicalBefore);
  assert.equal(displaysAfterExternal.some((d) => d.id === parked.virtual_display_id), false);

  const reparked = await sendAgent("container_park", { pid: prac.pid, virtual_display: true });
  assert.equal(reparked.ok, true);
  assert.equal(reparked.parked, true);
  const origFrame = reparked.orig_frame;
  const exitResult = await new Promise((resolve) => {
    agentProc.once("exit", (code, signal) => resolve({ code, signal }));
    agentProc.kill("SIGTERM");
  });
  assert.equal(exitResult.code, 0, JSON.stringify(exitResult));
  assert.equal(exitResult.signal, null);
  await new Promise((r) => setTimeout(r, 250));
  const displaysAfterTerm = JSON.parse(spawnSync(releaseBin, [JSON.stringify({ tool: "displays", args: {} })], { encoding: "utf8", env: isolatedEnv }).stdout);
  assert.equal(displaysAfterTerm.filter((d) => !d.container).length, physicalBefore);
  assert.equal(displaysAfterTerm.some((d) => d.id === reparked.virtual_display_id), false);
  const winAfterTerm = JSON.parse(spawnSync(releaseBin, [JSON.stringify({ tool: "window_info", args: { app_ref: { pid: prac.pid } } })], { encoding: "utf8", env: isolatedEnv }).stdout);
  assert.ok(Math.abs(winAfterTerm.points.x - origFrame.x) <= 20 && Math.abs(winAfterTerm.points.y - origFrame.y) <= 20, JSON.stringify({ winAfterTerm: winAfterTerm.points, origFrame }));
});

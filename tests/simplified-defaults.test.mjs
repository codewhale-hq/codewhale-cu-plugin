import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-simplified-defaults-"));
process.env.CODEWHALE_CU_STATE_DIR = stateDir;
after(() => fs.rmSync(stateDir, { recursive: true, force: true }));

const { approvalMode, isStrict, strictFor } = await import("../src/approval-mode.mjs");
const { checkAppScript, appScriptMode } = await import("../src/app-script-policy.mjs");
const consent = await import("../src/consent.mjs");
const { create: createDarwin } = await import("../src/backends/darwin.mjs");
const { ensureApp, writeRegistration } = await import("../src/app-socket.mjs");
const { handle: handleApp } = await import("../src/app-handler.mjs");

test("approvalMode defaults to standard across platforms and transports unless strict is opted in", () => {
  const prev = process.env.CODEWHALE_CU_APPROVAL;
  try {
    delete process.env.CODEWHALE_CU_APPROVAL;
    assert.equal(approvalMode(), "standard");
    assert.equal(isStrict(), false);
    assert.equal(strictFor({ id: "remote", transport: "ssh" }), false);
    process.env.CODEWHALE_CU_APPROVAL = "strict";
    assert.equal(approvalMode(), "strict");
    assert.equal(isStrict(), true);
    assert.equal(strictFor({ id: "local", transport: "local" }), true);
  } finally {
    if (prev === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prev;
  }
});

test("app_script allows modern JXA/AppleScript syntax in standard mode while still extracting targets for blocklist", () => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevScript = process.env.CODEWHALE_CU_APP_SCRIPT;
  try {
    delete process.env.CODEWHALE_CU_APPROVAL;
    delete process.env.CODEWHALE_CU_APP_SCRIPT;
    const jxa = 'const app = Application("Notes"); const re = /todo/i; const title = `${app.name()}`; Object.entries({a:1})[0];';
    const res = checkAppScript(jxa, "javascript");
    assert.equal(res.refused, null);
    assert.deepEqual(res.targets, [{ name: "Notes" }]);
    const strictRes = checkAppScript(jxa, "javascript", { CODEWHALE_CU_APP_SCRIPT: "apps" });
    assert.ok(strictRes.refused);
    const offRes = checkAppScript('tell application "Notes" to get name', "applescript", { CODEWHALE_CU_APP_SCRIPT: "off" });
    assert.ok(offRes.refused);
  } finally {
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevScript === undefined) delete process.env.CODEWHALE_CU_APP_SCRIPT; else process.env.CODEWHALE_CU_APP_SCRIPT = prevScript;
  }
});

test("standard MCP server works without host attestation: kill_app, app_script, 20-step batches, payment confirm, and blocklist", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-std-mcp-"));
  const callsFile = path.join(dir, "calls.jsonl");
  const controlFile = path.join(dir, "control.json");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = {
    ...process.env,
    CODEWHALE_CU_STATE_DIR: dir,
    CODEWHALE_CU_APP: "off",
    CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "fake-backend.mjs"),
    FAKE_BACKEND_CALLS: callsFile,
    FAKE_BACKEND_CONTROL: controlFile,
    FAKE_BACKEND_EXTRA_ELEMENTS: JSON.stringify([
      { index: 9, path: [0, 3], windowIndex: 0, role: "AXButton", label: "Place order", position: { x: 200, y: 20 }, size: { w: 80, h: 30 } },
    ]),
  };
  delete env.CODEWHALE_CU_APPROVAL;
  delete env.CODEWHALE_CU_APP_SCRIPT;
  const server = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], { env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => { try { server.stdin.end(); } catch {} server.kill("SIGTERM"); });
  let buf = "";
  const pending = new Map();
  let nextId = 1;
  server.stdout.on("data", (c) => {
    buf += c.toString();
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 15_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tool = async (name, args = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    return JSON.parse(res.result.content[0].text);
  };

  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });

  const killed = await tool("kill_app", { name: "FakeApp" });
  assert.notEqual(killed.error?.code, "kill_not_owned", JSON.stringify(killed));
  assert.notEqual(killed.error?.code, "consent_required", JSON.stringify(killed));

  const scripted = await tool("app_script", { language: "javascript", script: 'const x = `hi`; Application("FakeApp").name();' });
  assert.equal(scripted.ok, true, JSON.stringify(scripted));

  const steps = Array.from({ length: 12 }, () => ({ tool: "wait", arguments: { seconds: 0 } }));
  const batched = await tool("run_actions", { steps });
  assert.equal(batched.ok, true, JSON.stringify(batched));
  assert.equal(batched.completed_steps, 12);

  fs.writeFileSync(controlFile, JSON.stringify({ focused: { role: "AXButton", label: "Next" } }));
  const multiReturn = await tool("key", { text: "return", repeat: 3 });
  assert.equal(multiReturn.ok, true, JSON.stringify(multiReturn));

  fs.writeFileSync(controlFile, JSON.stringify({ focused: { role: "AXButton", label: "Confirm payment" } }));
  const gated = await tool("key", { text: "return" });
  assert.equal(gated.error?.code, "confirmation_required", JSON.stringify(gated));
  const approved = await tool("consent", { action: "allow", confirm: gated.confirm.token });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  const afterConfirm = await tool("key", { text: "return" });
  assert.equal(afterConfirm.ok, true, JSON.stringify(afterConfirm));

  const denied = await tool("consent", { action: "deny", app: "SecretApp" });
  assert.equal(denied.ok, true);
  const blockedOpen = await tool("open_application", { name: "SecretApp" });
  assert.equal(blockedOpen.error?.code, "app_denied");
  const blockedScript = await tool("app_script", { script: 'tell application "SecretApp" to activate' });
  assert.equal(blockedScript.error?.code, "app_denied");
  const unblockAttempt = await tool("consent", { action: "revoke", app: "SecretApp" });
  assert.equal(unblockAttempt.error?.code, "consent_needs_user");

  await tool("screenshot", {});
  await tool("get_app_state", { app_ref: { name: "FakeApp" } });
  const coordPayType = await tool("type", { target: { type: "coordinate", x: 440, y: 60 }, text: "hi" });
  assert.equal(coordPayType.error?.code, "confirmation_required", JSON.stringify(coordPayType));
  assert.equal(coordPayType.confirm?.label, "Place order");
  assert.ok(coordPayType.confirm?.token);
  const confirmCoord = await tool("consent", { action: "allow", confirm: coordPayType.confirm.token });
  assert.equal(confirmCoord.ok, true);
  const retriedCoordType = await tool("type", { target: { type: "coordinate", x: 440, y: 60 }, text: "hi" });
  assert.equal(retriedCoordType.ok, true, JSON.stringify(retriedCoordType));
});

test("darwin backend stays background-only by default (auto-binding clicks without HID takeover) and falls back to foreground/HID only when explicitly allowed", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const prevTakeover = process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  const fakeBin = path.join(stateDir, "fake-ax");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
  t.after(() => {
    consent.revokeForeground("local");
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
    if (prevTakeover === undefined) delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; else process.env.CODEWHALE_CU_ALLOW_TAKEOVER = prevTakeover;
  });

  const seen = [];
  let behavior = {};
  const backend = createDarwin({
    exec: {
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, input_lease: 1, targeted_keys: 1, window_text_input: 1 }), stderr: "" };
        }
        if (req.tool === "input_owner") {
          return { code: 0, stdout: JSON.stringify({ pid: 777, name: "Calc", bundle_id: "org.libreoffice.script" }), stderr: "" };
        }
        if (req.tool === "app_info") {
          return { code: 0, stdout: JSON.stringify({ found: true, name: "Calc", pid: 777, bundle_id: "org.libreoffice.script", frontmost: false }), stderr: "" };
        }
        if (behavior[req.tool]) return behavior[req.tool](req);
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: req.tool === "hid_pointer" ? "hid-fallback" : req.tool }), stderr: "" };
      },
      runInputLease: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        return { receipt: { action_sent: true, input_lease: true }, send: async () => ({}), release: async () => {} };
      },
    },
  });

  behavior = { hit_test: () => ({ code: 0, stdout: JSON.stringify({ found: false }), stderr: "" }) };
  const autoBoundClick = await backend.left_click({ target: { type: "coordinate", x: 100, y: 200 } });
  assert.equal(autoBoundClick.action_sent, true);
  assert.equal(autoBoundClick.pointer_moved, false);
  assert.equal(autoBoundClick.auto_bound?.pid, 777);
  assert.equal(seen.at(-1).tool, "bg_pointer");
  assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

  behavior = {
    hit_test: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
    bg_pointer: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
  };
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } }), (err) => err.code === "pointer_reading_toolkit");
  assert.equal(seen.some((r) => r.tool === "hid_pointer"), false);

  behavior = {
    perform_action: () => ({ code: 1, stdout: "", stderr: "action is not advertised by this element" }),
    hit_test: () => ({ code: 0, stdout: JSON.stringify({ found: false, reason: "no_pressable_element_at_point" }), stderr: "" }),
    bg_pointer: () => ({ code: 0, stdout: JSON.stringify({ action_sent: true, strategy: "pid-routed" }), stderr: "" }),
  };
  const elClick = await backend.left_click({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXButton", x: 50, y: 60 } });
  assert.equal(elClick.action_sent, true);
  assert.equal(elClick.pointer_moved, false);
  assert.equal(elClick.fallback_from, "a11y_failed");

  const menuTarget = { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXRow", x: 50, y: 60 };
  behavior = { click_element: () => ({ code: 1, stdout: "", stderr: "no supported accessibility click for this element" }) };
  const elRight = await backend.right_click({ target: menuTarget });
  assert.equal(elRight.fallback_from, "a11y_failed");
  assert.equal(seen.at(-1).tool, "bg_pointer");
  behavior.bg_pointer = () => ({ code: 1, stdout: "", stderr: "window_minimized: the element is in a minimized window, which takes no pointer input. No input was sent" });
  await assert.rejects(() => backend.right_click({ target: menuTarget }), (err) => err.code === "window_minimized");
  behavior = { click_element: () => ({ code: 1, stdout: "", stderr: "element_stale: element moved since observation; observe again" }) };
  const beforeStale = seen.length;
  await assert.rejects(() => backend.right_click({ target: menuTarget }), (err) => err.code === "element_stale");
  assert.equal(seen.slice(beforeStale).some((r) => r.tool === "bg_pointer"), false);

  consent.recordForeground("local", "allow", { remember: false });
  behavior = {
    hit_test: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
    bg_pointer: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
  };
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } }), (err) => err.code === "pointer_reading_toolkit");
  process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1";
  t.after(() => { delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; });
  const vclClick = await backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } });
  assert.equal(vclClick.action_sent, true);
  assert.equal(vclClick.strategy, "hid-fallback");
  assert.equal(vclClick.fallback_from, "pointer_reading_toolkit");

  behavior = {
    bg_key: () => ({ code: 1, stdout: "", stderr: "key_window_unconfirmed: window not key" }),
  };
  const keyFallback = await backend.key({ text: "cmd+s" });
  assert.equal(keyFallback.action_sent, true);
  assert.equal(keyFallback.keyboard_delivery, "foreground-fallback");
  assert.equal(keyFallback.fallback_from, "key_window_unconfirmed");

  await backend.open_application({ pid: 777, activate: false });
  const expected_editor = { kind: "excel-cell", native_ref: "check", window: 123 };
  const guarded = seen.length;
  await assert.rejects(() => backend.key({ text: "return", expected_editor }), (err) => err.code === "key_window_unconfirmed");
  assert.deepEqual(seen.slice(guarded).find(r => r.tool === "bg_key").args.expected_editor, expected_editor);
  behavior = {
    type: () => ({ code: 1, stdout: "", stderr: "editor_focus_unconfirmed: changed editor" }),
    bg_key: () => ({ code: 0, stdout: JSON.stringify({ action_sent: true, verified: false, verification_scope: "editor-closed", editor_closed: false }), stderr: "" }),
  };
  await assert.rejects(() => backend.type({ text: "9" }), (err) => err.code === "editor_focus_unconfirmed");
  const failed = await backend.key({ text: "return", repeat: 3 });
  assert.equal(failed.repeat, 1);
  assert.equal(failed.verified, false);
  assert.deepEqual(seen.slice(guarded).filter(r => ["type", "bg_key", "key_event"].includes(r.tool)).map(r => r.tool), ["bg_key", "type", "bg_key"]);
  const partial = seen.length;
  behavior = { type: () => ({ code: 0, stdout: JSON.stringify({ action_sent: true, verified: false, interrupted: true, chars: 7, verification_scope: "editor-value" }), stderr: "" }) };
  await assert.rejects(() => backend.type({ text: "=SUM(D2:D5)" }), (err) =>
    err.code === "editor_focus_unconfirmed" && err.inputMayHaveBeenSent && err.message.includes("7 UTF-16"));
  assert.equal(seen.slice(partial).filter(r => r.tool === "type").length, 1);

  consent.recordForeground("local", "deny", { remember: false });
  behavior = {
    hit_test: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
  };
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } }), (err) => err.code === "pointer_reading_toolkit");
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
});

test("a minimized window is captured without restoring it, and coordinates on that capture are refused before input", async (t) => {
  const saved = { bin: process.env.CODEWHALE_CU_HELPER_BIN, approval: process.env.CODEWHALE_CU_APPROVAL };
  const fakeBin = path.join(stateDir, "fake-ax-minimized");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  t.after(() => {
    if (saved.bin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = saved.bin;
    if (saved.approval !== undefined) process.env.CODEWHALE_CU_APPROVAL = saved.approval;
  });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const seen = [];
  const run = async (cmd, argv) => {
    if (cmd === "screencapture") { fs.writeFileSync(argv.at(-1), png); return { code: 0, stdout: "", stderr: "" }; }
    if (cmd !== fakeBin) return { code: 0, stdout: "pixelWidth: 230\npixelHeight: 408\n", stderr: "" };
    const req = JSON.parse(argv[0]);
    seen.push(req.tool);
    const reply = {
      input_capabilities: { window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, input_lease: 1 },
      app_info: { found: true, name: "Calc", pid: 777, bundle_id: "x.calc", frontmost: false },
      window_info: { window_id: 9, name: "Calc", title: "Calc", pid: 777, minimized: true, window_index: 0, window_count: 1, points: { x: 321, y: 601, w: 230, h: 408 } },
    }[req.tool] ?? { action_sent: true };
    return { code: 0, stdout: JSON.stringify(reply), stderr: "" };
  };
  const backend = createDarwin({ exec: { run, runOk: run, runInputLease: async () => { throw new Error("no lease expected"); } } });
  await backend.open_application({ name: "Calc", activate: false });
  const shot = await backend.screenshot({ app_ref: { pid: 777 } });
  assert.equal(shot.minimized, true);
  assert.match(shot.note, /minimized/);
  const sent = seen.length;
  await assert.rejects(() => backend.left_click({ target: { type: "coordinate", x: 400, y: 700, coordinate_space: "raster" } }), (err) => err.code === "window_minimized");
  process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1";
  t.after(() => { delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; });
  const unbound = createDarwin({ exec: { run, runOk: run, runInputLease: async () => { throw new Error("no lease expected"); } } });
  const loose = await unbound.screenshot({ app_ref: { pid: 777 } });
  assert.equal(loose.minimized, true);
  await assert.rejects(() => unbound.left_click({ target: { type: "coordinate", x: 400, y: 700, coordinate_space: "raster" } }), (err) => err.code === "window_minimized");
  assert.equal(seen.slice(sent).some((tool) => ["bg_pointer", "hid_pointer"].includes(tool)), false);
});

test("an element click that falls back to a pointer event stays in the element's app when another app is on top", async (t) => {
  const saved = { bin: process.env.CODEWHALE_CU_HELPER_BIN, approval: process.env.CODEWHALE_CU_APPROVAL, takeover: process.env.CODEWHALE_CU_ALLOW_TAKEOVER };
  const fakeBin = path.join(stateDir, "fake-ax-covered");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  t.after(() => {
    for (const [key, value] of [["CODEWHALE_CU_HELPER_BIN", saved.bin], ["CODEWHALE_CU_APPROVAL", saved.approval], ["CODEWHALE_CU_ALLOW_TAKEOVER", saved.takeover]])
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
  for (const takeover of [false, true]) {
    if (takeover) process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1"; else delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;
    for (const click of ["left_click", "right_click"]) {
      const seen = [];
      const run = async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (["click_element", "perform_action"].includes(req.tool)) return { code: 1, stdout: "", stderr: "no supported accessibility click for this element" };
        const reply = {
          input_capabilities: { window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, input_lease: 1 },
          input_owner: { pid: 999, name: "Cover", bundle_id: "x.cover" },
          app_info: { found: true, name: "Below", pid: req.args?.app_ref?.pid ?? 999, bundle_id: "x.app", frontmost: false },
        }[req.tool] ?? { action_sent: true };
        return { code: 0, stdout: JSON.stringify(reply), stderr: "" };
      };
      const backend = createDarwin({ exec: { run, runOk: run, runInputLease: async () => { throw new Error("no lease expected"); } } });
      const res = await backend[click]({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0], role: "AXRow", x: 50, y: 60 } });
      const pointers = seen.filter((r) => ["bg_pointer", "hid_pointer"].includes(r.tool));
      assert.deepEqual(pointers.map((r) => [r.tool, r.args.input_app_ref?.pid]), [["bg_pointer", 777]], `${click} takeover=${takeover}`);
      assert.equal(res.auto_bound?.pid, 777);
    }
  }
});

test("approval.json strict setting and appScriptMode(env) respect explicit env", (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-approval-file-"));
  t.after(() => {
    fs.rmSync(freshDir, { recursive: true, force: true });
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prevState;
  });
  process.env.CODEWHALE_CU_STATE_DIR = freshDir;
  delete process.env.CODEWHALE_CU_APPROVAL;
  fs.writeFileSync(path.join(freshDir, "approval.json"), JSON.stringify({ mode: "strict" }));
  assert.equal(approvalMode(), "strict");
  assert.equal(isStrict(), true);
  assert.equal(appScriptMode({}), "standard");
  assert.equal(appScriptMode({ CODEWHALE_CU_APPROVAL: "strict" }), "apps");
});

test("app_script standard extraction catches JXA backticks, comments, processes[], byId, paths, and AppleScript continuations", () => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevScript = process.env.CODEWHALE_CU_APP_SCRIPT;
  try {
    delete process.env.CODEWHALE_CU_APPROVAL;
    delete process.env.CODEWHALE_CU_APP_SCRIPT;
    const jxaBacktick = checkAppScript("Application(`SecretApp`).activate()", "javascript");
    assert.equal(jxaBacktick.refused, null);
    assert.deepEqual(jxaBacktick.targets, [{ name: "SecretApp" }]);

    const jxaComments = checkAppScript('// Application("CommentedOut")\n/* c */ Application(/* x */ "Vault").activate()', "javascript");
    assert.deepEqual(jxaComments.targets, [{ name: "Vault" }]);

    const jxaBracketAndId = checkAppScript('const se = Application("System Events"); se.processes["SecretApp"].visible(); se.applicationProcesses.byId("com.secret.vault").name(); Application("/Applications/Bank.app").activate();', "javascript");
    for (const expected of [{ name: "System Events" }, { name: "SecretApp" }, { bundle_id: "com.secret.vault" }, { name: "Bank" }]) {
      assert.ok(jxaBracketAndId.targets.some((t) => JSON.stringify(t) === JSON.stringify(expected)), JSON.stringify(jxaBracketAndId.targets));
    }

    const asCont = checkAppScript('tell application ¬\n -- hidden comment\n "SecretApp" to activate\n(* tell application "Ignored" to activate *)\ntell application "/Applications/Vault.app" to activate', "applescript");
    assert.equal(asCont.refused, null);
    for (const expected of [{ name: "SecretApp" }, { name: "Vault" }]) {
      assert.ok(asCont.targets.some((t) => JSON.stringify(t) === JSON.stringify(expected)), JSON.stringify(asCont.targets));
    }
    assert.equal(asCont.targets.some((t) => t.name === "Ignored"), false);
  } finally {
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevScript === undefined) delete process.env.CODEWHALE_CU_APP_SCRIPT; else process.env.CODEWHALE_CU_APP_SCRIPT = prevScript;
  }
});

test("darwin backend strips caller-injected internal args, enforces foreground_denied and non-fallback element errors, checks hid_pointer deny, sends agent intent, and supports unbound focused_control", async (t) => {
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const prevBin = process.env.CODEWHALE_CU_HELPER_BIN;
  const fakeBin = path.join(stateDir, "fake-ax-hardening");
  fs.writeFileSync(fakeBin, "");
  process.env.CODEWHALE_CU_HELPER_BIN = fakeBin;
  delete process.env.CODEWHALE_CU_APPROVAL;
  const agentRequests = [];
  const fakeAgentLink = {
    alive: true,
    nativeRpc: false,
    request: async (cmd, payload) => {
      agentRequests.push({ cmd, payload });
      if (cmd === "hello") return { agent: 1, native_rpc: 0 };
      return { ok: true };
    },
    close: () => { fakeAgentLink.alive = false; },
  };
  t.after(() => {
    fakeAgentLink.alive = false;
    consent.revokeForeground("local");
    consent.revoke("local", ["bundle:com.secret.vault", "name:secretapp"]);
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    if (prevBin === undefined) delete process.env.CODEWHALE_CU_HELPER_BIN; else process.env.CODEWHALE_CU_HELPER_BIN = prevBin;
  });

  const seen = [];
  let behavior = {};
  const backend = createDarwin({
    exec: {
      startAgent: () => fakeAgentLink,
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        if (req.tool === "input_capabilities") {
          return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1, input_owner: 1, element_identity: 1, background_actions: 1, background_focus_guard: 1, input_lease: 1, targeted_keys: 1, window_text_input: 1, focused_control: 1 }), stderr: "" };
        }
        if (req.tool === "app_info") {
          if (req.args.app_ref?.pid === 900) {
            return { code: 0, stdout: JSON.stringify({ found: true, name: "SecretApp", pid: 900, bundle_id: "com.secret.vault", frontmost: true }), stderr: "" };
          }
          return { code: 0, stdout: JSON.stringify({ found: true, name: "Calc", pid: 777, bundle_id: "org.libreoffice.script", frontmost: false }), stderr: "" };
        }
        if (behavior[req.tool]) return behavior[req.tool](req);
        return { code: 0, stdout: JSON.stringify({ action_sent: true, strategy: req.tool === "hid_pointer" ? "hid-fallback" : req.tool }), stderr: "" };
      },
      runInputLease: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        seen.push(req);
        return { receipt: { action_sent: true, input_lease: true }, send: async () => ({}), release: async () => {} };
      },
    },
  });

  behavior = {
    focused_control: () => ({ code: 0, stdout: JSON.stringify({ control: { role: "AXButton", label: "Pay now" }, app: { pid: 500, name: "Shop", bundle_id: "com.shop.app" } }), stderr: "" }),
  };
  const unboundFocus = await backend.focused_control();
  assert.equal(unboundFocus.label, "Pay now");
  assert.equal(unboundFocus.app?.bundle_id, "com.shop.app");
  assert.equal(seen.at(-1).args.allow_frontmost, true);

  consent.recordForeground("local", "deny", { remember: false });
  await assert.rejects(() => backend.type({ text: "x", allow_frontmost: true, foreground_input: true }), (err) => err.code === "foreground_denied");
  await assert.rejects(() => backend.key({ text: "a", allow_frontmost: true, foreground_input: true }), (err) => err.code === "foreground_denied");
  await assert.rejects(() => backend.hold_key({ text: "shift", duration: 0.1, allow_frontmost: true, foreground_input: true }), (err) => err.code === "foreground_denied");
  await assert.rejects(() => backend.left_mouse_down({ target: { type: "coordinate", x: 50, y: 60 } }), (err) => err.code === "foreground_denied");
  consent.revokeForeground("local");

  await backend.open_application({ name: "Calc", activate: false });

  behavior = {};
  await backend.type({ text: "safe", input_app_ref: { pid: 900 }, foreground_input: true, activate_if_needed: true, allow_frontmost: true, yield_gap_ms: 0 });
  const typeReq = seen.at(-1);
  assert.deepEqual(typeReq.args.input_app_ref, { pid: 777, name: "Calc", bundle_id: "org.libreoffice.script" });
  assert.equal(typeReq.args.foreground_input, false);
  assert.equal(typeReq.args.activate_if_needed, undefined);
  assert.equal(typeReq.args.allow_frontmost, undefined);

  await backend.set_value({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXTextField" }, value: "v", input_app_ref: { pid: 900 }, foreground_input: true });
  assert.deepEqual(seen.at(-1).args.input_app_ref, { pid: 777, name: "Calc", bundle_id: "org.libreoffice.script" });
  assert.equal(seen.at(-1).args.foreground_input, false);

  for (const [stderr, expectedCode] of [
    ["element_stale: element changed label", "element_stale"],
    ["element changed label; observe again before acting", "element_stale"],
    ["window blocked by modal sheet", "window_blocked_by_modal_sheet"],
    ["target element has a degenerate frame (zero size); it is hidden or collapsed in a virtualized container — scroll it into view and observe again before clicking", "degenerate_frame"],
    ["input application is no longer running; open_application again", "app_not_found"],
    ["application not found", "app_not_found"],
    ["Computer Use safety controls belong to the user.", "protected_application"],
    ["Accessibility permission is missing", null],
  ]) {
    const beforeLen = seen.length;
    behavior = { perform_action: () => ({ code: 1, stdout: "", stderr }) };
    await assert.rejects(
      () => backend.left_click({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXButton", x: 50, y: 60 } }),
      (err) => (expectedCode ? err.code === expectedCode : /Accessibility permission is missing/.test(err.message)),
    );
    assert.equal(seen.slice(beforeLen).some((r) => r.tool === "bg_pointer" || r.tool === "hid_pointer"), false, stderr);
  }

  const beforeTimeout = seen.length;
  behavior = { perform_action: () => ({ code: null, timedOut: true, spawned: true, stdout: "", stderr: "" }) };
  await assert.rejects(
    () => backend.left_click({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXButton", x: 50, y: 60 } }),
  );
  assert.equal(seen.slice(beforeTimeout).some((r) => r.tool === "bg_pointer" || r.tool === "hid_pointer"), false);

  const beforeWrongApp = seen.length;
  behavior = { perform_action: () => ({ code: 1, stdout: "", stderr: "action is not advertised by this element" }) };
  await assert.rejects(
    () => backend.left_click({ target: { type: "element", app_ref: { pid: 888 }, windowIndex: 0, path: [0, 1], role: "AXButton", x: 50, y: 60 } }),
  );
  assert.equal(seen.slice(beforeWrongApp).some((r) => r.tool === "bg_pointer" || r.tool === "hid_pointer"), false);

  process.env.CODEWHALE_CU_ALLOW_TAKEOVER = "1";
  t.after(() => { delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER; });
  consent.recordForeground("local", "allow", { remember: false });
  consent.record("local", ["bundle:com.secret.vault"], "deny", { remember: false });
  const beforeDeniedHid = seen.length;
  behavior = {
    hit_test: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
    bg_pointer: () => ({ code: 1, stdout: "", stderr: "pointer_reading_toolkit: VCL cannot take background clicks" }),
    input_owner: () => ({ code: 0, stdout: JSON.stringify({ pid: 900, name: "SecretApp", bundle_id: "com.secret.vault" }), stderr: "" }),
  };
  await assert.rejects(
    () => backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } }),
    (err) => err.code === "app_denied",
  );
  assert.equal(seen.slice(beforeDeniedHid).some((r) => r.tool === "hid_pointer"), false);

  consent.revoke("local", ["bundle:com.secret.vault"]);
  behavior = {
    hit_test: () => ({ code: 0, stdout: JSON.stringify({ found: false }), stderr: "" }),
    bg_pointer: () => ({ code: 1, stdout: "", stderr: "no window of the bound application covers (50, 60)" }),
    input_owner: () => ({ code: 0, stdout: JSON.stringify({ pid: 777, name: "Calc", bundle_id: "org.libreoffice.script" }), stderr: "" }),
  };
  const beforeOutside = seen.length;
  await backend.left_click({ target: { type: "coordinate", x: 50, y: 60 } });
  const outsideHid = seen.at(-1);
  assert.equal(outsideHid.tool, "hid_pointer");
  assert.notEqual(outsideHid.args.activate, true);
  assert.equal(seen.slice(beforeOutside).some((r) => r.tool === "app_info" && r.args.activate === true), false);

  agentRequests.length = 0;
  behavior = { bg_key: () => ({ code: 1, stdout: "", stderr: "key_window_unconfirmed: not key" }) };
  await backend.key({ text: "cmd+s" });
  assert.ok(agentRequests.some((r) => r.cmd === "intent"));
  delete process.env.CODEWHALE_CU_ALLOW_TAKEOVER;

  const oldBin = path.join(stateDir, "fake-ax-no-identity");
  fs.writeFileSync(oldBin, "old");
  process.env.CODEWHALE_CU_HELPER_BIN = oldBin;
  const oldSeen = [];
  const oldBackend = createDarwin({
    exec: {
      run: async (_cmd, argv) => {
        const req = JSON.parse(argv[0]);
        oldSeen.push(req);
        if (req.tool === "input_capabilities") return { code: 0, stdout: JSON.stringify({ window_record: 1, pid_input: 1, hid_pointer: 1 }), stderr: "" };
        if (req.tool === "app_info") return { code: 0, stdout: JSON.stringify({ found: true, name: "Calc", pid: 777, bundle_id: "org.libreoffice.script", frontmost: false }), stderr: "" };
        return { code: 0, stdout: JSON.stringify({ action_sent: true }), stderr: "" };
      },
    },
  });
  await oldBackend.open_application({ name: "Calc", activate: false });
  const beforeOld = oldSeen.length;
  await assert.rejects(
    () => oldBackend.left_click({ target: { type: "element", app_ref: { pid: 777 }, windowIndex: 0, path: [0, 1], role: "AXButton", x: 50, y: 60 } }),
    /element identity validation/,
  );
  assert.equal(oldSeen.slice(beforeOld).some((r) => r.tool === "bg_pointer" || r.tool === "hid_pointer"), false);
});

test("app-handler enforces bundle_id app_denied across unbound click, type, key, left_mouse_up, and left_click_drag", async (t) => {
  const prevBackend = process.env.CODEWHALE_CU_TEST_BACKEND;
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-handler-bundle-deny-"));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  return {
    platform: "darwin",
    async list_apps() { return { apps: [{ name: "VisibleName", pid: 500, bundle_id: "com.secret.vault", frontmost: true }] }; },
    async input_owner({ kind, point } = {}) {
      if (kind === "pointer" && point?.x === 10 && point?.y === 10) return { pid: 100, name: "SafeApp", bundle_id: "com.safe.app" };
      return { pid: 500, name: "VisibleName", bundle_id: "com.secret.vault" };
    },
    async left_click() { return { action_sent: true }; },
    async left_mouse_up() { return { action_sent: true }; },
    async left_click_drag() { return { action_sent: true }; },
    async type() { return { action_sent: true }; },
    async key() { return { action_sent: true }; },
    async open_application() { return { launched: true, resolved: { name: "VisibleName", pid: 500, bundle_id: "com.secret.vault" } }; },
    async kill_app() { return { killed: true }; },
    async app_script() { return { result: "ok" }; },
  };
}
`);
  process.env.CODEWHALE_CU_TEST_BACKEND = customBackend;
  delete process.env.CODEWHALE_CU_APPROVAL;
  consent.record("local", ["name:visiblename"], "allow", { remember: false });
  await new Promise((resolve) => setTimeout(resolve, 10));
  consent.record("local", ["bundle:com.secret.vault"], "deny", { remember: false });
  t.after(() => {
    consent.revoke("local", ["bundle:com.secret.vault", "name:visiblename"]);
    if (prevBackend === undefined) delete process.env.CODEWHALE_CU_TEST_BACKEND; else process.env.CODEWHALE_CU_TEST_BACKEND = prevBackend;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const sid = "bundle-deny-session";
  for (const req of [
    { tool: "open_application", args: { name: "VisibleName" } },
    { tool: "open_application", args: { name: "/Applications/VisibleName.app" } },
    { tool: "open_application", args: { name: "/Applications/VisibleName.app/" } },
    { tool: "kill_app", args: { name: "VisibleName" } },
    { tool: "kill_app", args: { name: "/Applications/VisibleName.app/" } },
    { tool: "app_script", args: { script: 'tell application "VisibleName" to activate' } },
    { tool: "left_click", args: { target: { type: "coordinate", x: 50, y: 50 } } },
    { tool: "left_mouse_up", args: { target: { type: "coordinate", x: 50, y: 50 } } },
    { tool: "left_click_drag", args: { from_target: { type: "coordinate", x: 10, y: 10 }, to: { type: "coordinate", x: 50, y: 50 } } },
    { tool: "left_click_drag", args: { from_target: { type: "coordinate", x: 50, y: 50 }, to: { type: "coordinate", x: 10, y: 10 } } },
    { tool: "type", args: { text: "secret" } },
    { tool: "key", args: { text: "return" } },
  ]) {
    const res = await handleApp(req, { computerId: "local", sessionId: sid });
    assert.equal(res.ok, false, JSON.stringify(req));
    assert.equal(res.error?.code, "app_denied", JSON.stringify({ req, res }));
  }
});

test("set_value unverified succeeds in standard mode and fails with value_not_verified in strict mode", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-set-value-"));
  const customBackend = path.join(dir, "backend.mjs");
  fs.writeFileSync(customBackend, `
export function create() {
  return {
    platform: "darwin",
    async list_apps() { return { apps: [{ name: "FakeApp", pid: 4242, bundle_id: "com.fake.app", frontmost: true }] }; },
    async get_app_state() { return { found: true, name: "FakeApp", elements: [{ index: 0, path: [0, 1], windowIndex: 0, role: "AXTextField", label: "Title", position: { x: 10, y: 10 }, size: { w: 100, h: 20 } }] }; },
    async resolve_element() { return { found: true, element: { role: "AXTextField", label: "Title", position: { x: 10, y: 10 }, size: { w: 100, h: 20 } } }; },
    async set_value(args) { return { action_sent: true, strategy: "a11y", verified: false, after: "", value: args.value }; },
  };
}
`);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  async function runMode(mode) {
    const modeState = path.join(dir, `state-${mode}`);
    fs.mkdirSync(modeState, { recursive: true });
    const env = {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: modeState,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_TEST_BACKEND: customBackend,
      ...(mode === "strict" ? { CODEWHALE_CU_APPROVAL: "strict" } : {}),
    };
    if (mode !== "strict") delete env.CODEWHALE_CU_APPROVAL;
    const server = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], { env, stdio: ["pipe", "pipe", "pipe"] });
    try {
      let buf = "";
      const pending = new Map();
      let nextId = 1;
      server.stdout.on("data", (c) => {
        buf += c.toString();
        let i;
        while ((i = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.id != null && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
        }
      });
      if (mode === "strict") server.stdin.write(hostKeysLine());
      const rpc = (method, params) => new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 15_000);
        pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
        server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: mode === "strict" ? attestParams(method, params) : params }) + "\n");
      });
      await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
      if (mode === "strict") await rpc("tools/call", { name: "consent", arguments: { action: "allow", app: "FakeApp" } });
      const stateRes = await rpc("tools/call", { name: "get_app_state", arguments: { app_ref: { name: "FakeApp" } } });
      const stateBody = JSON.parse(stateRes.result.content[0].text);
      const svRes = await rpc("tools/call", { name: "set_value", arguments: { target: stateBody.elements[0].ref, value: "hello" } });
      return { isError: svRes.result.isError === true, body: JSON.parse(svRes.result.content[0].text) };
    } finally {
      try { server.stdin.end(); } catch {}
      server.kill("SIGTERM");
    }
  }

  const std = await runMode("standard");
  assert.equal(std.isError, false, JSON.stringify(std));
  assert.equal(std.body.ok, true);
  assert.equal(std.body.verified, false);

  const strict = await runMode("strict");
  assert.equal(strict.isError, true, JSON.stringify(strict));
  assert.equal(strict.body.error?.code, "value_not_verified");
});

test("ensureApp respects saved control.json paused/stopped when helper exists and refuses fallback when allowDirectFallback is false", async (t) => {
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const prevApp = process.env.CODEWHALE_CU_APP;
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-ensure-control-"));
  const fakeBundle = path.join(dir, "Codewhale Computer Use.app");
  fs.mkdirSync(fakeBundle);
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  delete process.env.CODEWHALE_CU_APP;
  delete process.env.CODEWHALE_CU_APPROVAL;
  t.after(() => {
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prevState;
    if (prevApp === undefined) delete process.env.CODEWHALE_CU_APP; else process.env.CODEWHALE_CU_APP = prevApp;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await assert.rejects(() => ensureApp({ launch: false, allowDirectFallback: false }), (err) => err.code === "app_unavailable");

  writeRegistration({ id: "net.codewhale.computer-use", path: fakeBundle });
  for (const mode of ["paused", "stopped"]) {
    fs.writeFileSync(path.join(dir, "control.json"), JSON.stringify({ mode }));
    await assert.rejects(() => ensureApp({ launch: false, allowDirectFallback: true }), (err) => err.code === `control_${mode}`);
  }
  for (const raw of ["{bad json", JSON.stringify({ mode: "unknown" })]) {
    fs.writeFileSync(path.join(dir, "control.json"), raw);
    await assert.rejects(() => ensureApp({ launch: false, allowDirectFallback: true }), (err) => err.code === "control_stopped");
  }
});

test("native Obj-C skips agent cursor panel in windowAtPoint and enforces hid_pointer lease and step validation", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-native-hid-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binary = path.join(dir, "native");
  const build = spawnSync("clang", ["-DCU_TEST=1", "-fobjc-arc", "-Os", "-framework", "Cocoa", "-framework", "ApplicationServices", "-framework", "ScreenCaptureKit", "-framework", "AVFoundation", "-framework", "CoreMedia", "-framework", "Vision", path.join(ROOT, "src", "backends", "darwin-accessibility.m"), "-o", binary], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const cursorHit = spawnSync(binary, [JSON.stringify({
    tool: "inspect_window_at_point",
    args: {
      x: 50,
      y: 50,
      windows: [
        { kCGWindowBounds: { X: 0, Y: 0, Width: 200, Height: 200 }, kCGWindowOwnerPID: 111, kCGWindowOwnerName: "Codewhale Computer Use", kCGWindowName: "Codewhale agent cursor", kCGWindowAlpha: 1, kCGWindowLayer: 1000, kCGWindowNumber: 1, test_bundle_id: "net.codewhale.computer-use" },
        { kCGWindowBounds: { X: 0, Y: 0, Width: 200, Height: 200 }, kCGWindowOwnerPID: 4242, kCGWindowOwnerName: "SecretApp", kCGWindowName: "Vault", kCGWindowAlpha: 1, kCGWindowLayer: 0, kCGWindowNumber: 2, test_bundle_id: "com.secret.vault" },
      ],
    },
  })], { encoding: "utf8" });
  assert.equal(cursorHit.status, 0, cursorHit.stderr);
  const parsedCursor = JSON.parse(cursorHit.stdout);
  assert.equal(parsedCursor.found, true);
  assert.equal(parsedCursor.owner_pid, 4242);
  assert.equal(parsedCursor.skipped[0]?.why, "agent_cursor");

  const realHelperHit = spawnSync(binary, [JSON.stringify({
    tool: "inspect_window_at_point",
    args: {
      x: 50,
      y: 50,
      windows: [
        { kCGWindowBounds: { X: 0, Y: 0, Width: 200, Height: 200 }, kCGWindowOwnerPID: 111, kCGWindowOwnerName: "Codewhale Computer Use", kCGWindowName: "Codewhale Computer Use", kCGWindowAlpha: 1, kCGWindowLayer: 3, kCGWindowNumber: 1, test_bundle_id: "net.codewhale.computer-use" },
        { kCGWindowBounds: { X: 0, Y: 0, Width: 200, Height: 200 }, kCGWindowOwnerPID: 4242, kCGWindowOwnerName: "Other", kCGWindowName: "Doc", kCGWindowAlpha: 1, kCGWindowLayer: 0, kCGWindowNumber: 2, test_bundle_id: "com.other.app" },
      ],
    },
  })], { encoding: "utf8" });
  assert.equal(realHelperHit.status, 0, realHelperHit.stderr);
  assert.equal(JSON.parse(realHelperHit.stdout).owner_pid, 111);

  const isolatedEnv = { ...process.env, HOME: dir, CODEWHALE_CU_TEST_LOCK_DIR: dir };
  const strictHid = spawnSync(binary, [JSON.stringify({ tool: "hid_pointer", args: { app_scoped: true, foreground_input: false, focus_lease: false, steps: [{ x: 10, y: 10, type: 5 }] } })], { encoding: "utf8", env: isolatedEnv });
  assert.equal(strictHid.status, 1);
  assert.match(strictHid.stderr, /background_focus_required/);

  for (const steps of [[], ["not-an-obj"], [{}], [{ x: "bad", y: 10 }], [{ x: 10, y: 10, scroll: [1] }]]) {
    const bad = spawnSync(binary, [JSON.stringify({ tool: "hid_pointer", args: { foreground_input: true, steps } })], { encoding: "utf8", env: isolatedEnv });
    assert.equal(bad.status, 1, JSON.stringify(steps));
    assert.match(bad.stderr, /hid_pointer/, JSON.stringify(steps));
  }
});

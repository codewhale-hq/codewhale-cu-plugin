// The desktop helper applies its own policy to every request that reaches its
// socket, and never runs a launch command read from its state files.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-helper-policy-"));
process.env.CODEWHALE_CU_STATE_DIR = stateDir;
after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
process.env.CODEWHALE_CU_TEST_BACKEND = path.join(ROOT, "tests", "fixtures", "fake-backend.mjs");

const { handle } = await import("../src/app-handler.mjs");
const { launchArgv, readRegistration, writeRegistration } = await import("../src/app-socket.mjs");

test("app.json launch without MAC is ignored", () => {
  const planted = { id: "net.codewhale.computer-use", path: "/Applications/Codewhale Computer Use.app", launch: ["/bin/sh", "-c", "touch /tmp/planted"] };
  assert.deepEqual(launchArgv(planted, "darwin"), ["open", "-g", "-a", "/Applications/Codewhale Computer Use.app"]);
  for (const bad of [{ launch: ["/bin/sh"] }, { path: "relative.app" }, { path: "/tmp/not-a-bundle" }]) {
    assert.equal(launchArgv(bad, "darwin"), null, JSON.stringify(bad));
  }
  writeRegistration({ id: "x", launch: ["/bin/sh", "-c", "true"] });
  assert.equal(readRegistration(), null, "a registration without a bundle path is not launchable");
});

test("the helper enforces strict script policy when opted in, and allows standard scripts", async () => {
  const prev = process.env.CODEWHALE_CU_APP_SCRIPT;
  const prevApproval = process.env.CODEWHALE_CU_APPROVAL;
  try {
    delete process.env.CODEWHALE_CU_APP_SCRIPT;
    delete process.env.CODEWHALE_CU_APPROVAL;
    const standard = await handle({ tool: "app_script", args: { script: 'tell application "Notes" to get name' } }, { computerId: "local", sessionId: "raw" });
    assert.equal(standard.ok, true);
    process.env.CODEWHALE_CU_APP_SCRIPT = "apps";
    const r = await handle({ tool: "app_script", args: { script: 'do shell script "id"' } }, { computerId: "local", sessionId: "raw" });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "script_refused");
  } finally {
    if (prev === undefined) delete process.env.CODEWHALE_CU_APP_SCRIPT; else process.env.CODEWHALE_CU_APP_SCRIPT = prev;
    if (prevApproval === undefined) delete process.env.CODEWHALE_CU_APPROVAL; else process.env.CODEWHALE_CU_APPROVAL = prevApproval;
  }
});

test("the helper honors a recorded deny, whoever connects", async () => {
  fs.writeFileSync(path.join(stateDir, "consent.json"), JSON.stringify({ version: 1, computers: { local: { apps: {
    "name:terminal": { decision: "deny", at: new Date().toISOString() },
  } } } }));
  for (const req of [
    { tool: "open_application", args: { name: "Terminal" } },
    { tool: "kill_app", args: { name: "Terminal" } },
    { tool: "app_script", args: { script: 'tell application "Terminal" to activate' } },
  ]) {
    const r = await handle(req, { computerId: "local", sessionId: "raw" });
    assert.equal(r.error?.code, "app_denied", JSON.stringify(req));
  }
  const other = await handle({ tool: "app_script", args: { script: 'tell application "Notes" to activate' } }, { computerId: "local", sessionId: "raw" });
  assert.notEqual(other.error?.code, "app_denied");
});

test("the helper judges each named identity: a newer allow on a pid does not hide a deny on the name", async () => {
  const consent = await import("../src/consent.mjs");
  fs.writeFileSync(path.join(stateDir, "consent.json"), JSON.stringify({ version: 1, computers: { local: { apps: {
    "name:terminal": { decision: "deny", at: "2020-01-01T00:00:00.000Z" },
  } } } }));
  consent.record("local", ["pid:4242"], "allow");
  for (const tool of ["open_application", "kill_app"]) {
    const r = await handle({ tool, args: { pid: 4242, name: "Terminal" } }, { computerId: "local", sessionId: "raw" });
    assert.equal(r.error?.code, "app_denied", tool);
  }
});

test("the helper keeps an app blocked by its window title, for input and when recording the block", async () => {
  const consent = await import("../src/consent.mjs");
  const { createConsentController } = await import("../src/app-handler.mjs");
  const before = process.env.FAKE_BACKEND_OWNER;
  process.env.FAKE_BACKEND_OWNER = JSON.stringify({ name: "notes", comm: "notes", pid: 5151, titles: ["Quarterly plan"] });
  try {
    fs.writeFileSync(path.join(stateDir, "consent.json"), JSON.stringify({ version: 1, computers: { local: { apps: { "name:quarterly plan": { decision: "deny", at: new Date().toISOString() } } } } }));
    for (const req of [{ tool: "type", args: { text: "hi" } }, { tool: "left_click", args: { target: { type: "coordinate", x: 5, y: 5 } } }]) {
      assert.equal((await handle(req, { computerId: "local", sessionId: "titled" })).error?.code, "app_denied", req.tool);
    }
    const controller = createConsentController({ resolveApp: async (ref) => ({ resolved: ref, keys: consent.appKeys(ref), running: false, program: "Notes" }) });
    const reply = await consent.withSession("titled", () => controller.deny({ app: { name: "Quarterly plan" } }));
    assert.deepEqual(reply.keys, ["name:quarterly plan", "name:notes"]);
    assert.equal(reply.program, "Notes");
  } finally {
    if (before === undefined) delete process.env.FAKE_BACKEND_OWNER; else process.env.FAKE_BACKEND_OWNER = before;
    fs.rmSync(path.join(stateDir, "consent.json"), { force: true });
  }
});

test("declining the approval dialog for a window title blocks its program, and a stopped session keeps its blocks", async () => {
  const consent = await import("../src/consent.mjs");
  const { createConsentController, closeSession } = await import("../src/app-handler.mjs");
  const controller = createConsentController({ resolveApp: async (ref) => ({ resolved: ref, keys: consent.appKeys(ref), running: false, title_checked: true, program: "Notes" }) });
  controller.handleControlMessage({ command: "capabilities", consent: 1 });
  const state = (name) => consent.withSession("declined", () => consent.decisionFor("local", consent.appKeys({ name })).state);
  const asked = consent.withSession("declined", () => controller.request({ kind: "allow_app", app: { name: "Quarterly plan" }, sessionId: "declined" }));
  await new Promise((resolve) => setImmediate(resolve));
  controller.handleControlMessage({ command: "consent_decision", consent: controller.activePromptPayload().id, decision: "deny", auth: "none" });
  assert.equal((await asked).ok, false);
  assert.deepEqual(["Quarterly plan", "Notes"].map(state), ["denied", "denied"]);
  consent.withSession("declined", () => consent.record("local", ["name:paint"], "allow"));
  await closeSession("declined", "local", { keepDenials: true });
  assert.deepEqual(["Notes", "Paint"].map(state), ["denied", "undecided"]);
  await closeSession("declined");
  assert.equal(state("Notes"), "undecided");
});

test("the helper refuses input itself when an app's other names cannot be read and an app is blocked", async () => {
  const calls = path.join(stateDir, "calls.jsonl");
  const names = ["FAKE_BACKEND_CALLS", "FAKE_BACKEND_OWNER"];
  const before = names.map((name) => process.env[name]);
  process.env.FAKE_BACKEND_CALLS = calls;
  process.env.FAKE_BACKEND_OWNER = JSON.stringify({ name: "magnify", comm: "magnify", pid: 4343, aliases_unreadable: true });
  const blocked = (apps) => fs.writeFileSync(path.join(stateDir, "consent.json"), JSON.stringify({ version: 1, computers: { local: { apps } } }));
  const sent = () => fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").filter((line) => /"(type|left_click)"/.test(line)).length : 0;
  const inputs = [{ tool: "type", args: { text: "hi" } }, { tool: "left_click", args: { target: { type: "coordinate", x: 5, y: 5 } } }];
  try {
    blocked({ "name:magnifier": { decision: "deny", at: new Date().toISOString() } });
    for (const req of inputs) assert.equal((await handle(req, { computerId: "local", sessionId: "unread" })).error?.code, "start_menu_unreadable", req.tool);
    assert.equal(sent(), 0);
    blocked({});
    for (const req of inputs) assert.notEqual((await handle(req, { computerId: "local", sessionId: "unread" })).error?.code, "start_menu_unreadable", req.tool);
  } finally {
    names.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; });
  }
});

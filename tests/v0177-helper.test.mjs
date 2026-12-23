import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { TEST_LEDGER_KEY } from "./fixtures/host-decision.mjs";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "cu-v0177-helper-"));
process.env.CODEWHALE_CU_STATE_DIR = root;
process.env.CODEWHALE_CU_TEST_BACKEND = path.join(ROOT, "tests", "fixtures", "slow-backend.mjs");
process.env.LIVE_FRAME = "1";
process.env.FAKE_BACKEND_CALLS = path.join(root, "calls.jsonl");
process.env.FAKE_BACKEND_CONTROL = path.join(root, "control.json");
process.env.FAKE_BACKEND_STATE = path.join(root, "backend-state.json");
after(() => fs.rmSync(root, { recursive: true, force: true }));

const consent = await import("../src/consent.mjs");
const { handle, closeSession, liveFrameSession } = await import("../src/app-handler.mjs");
const { checkAppScript } = await import("../src/app-script-policy.mjs");
const { createBridgeServer } = await import("../src/bridge-server.mjs");
const { removeStagedRelease } = await import("../app/updates.mjs");
const { run } = await import("../src/exec.mjs");
consent.setLedgerKey(Buffer.from(TEST_LEDGER_KEY, "hex"));

function fresh() {
  const dir = fs.mkdtempSync(path.join(root, "state-"));
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  return dir;
}
const saved = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "consent.json"), "utf8"));

test("blocks saved by several processes at once are all kept", async () => {
  const dir = fresh();
  const script = `import * as consent from ${JSON.stringify(url.pathToFileURL(path.join(ROOT, "src", "consent.mjs")).href)};
    for (let i = 0; i < 15; i++) consent.record("local", ["name:app-" + process.argv[1] + "-" + i], "deny", { remember: true });`;
  const codes = await Promise.all(["a", "b", "c", "d"].map((id) => new Promise((resolve) => {
    spawn(process.execPath, ["--input-type=module", "-e", script, id], { env: process.env, stdio: ["ignore", "ignore", "inherit"] }).once("exit", resolve);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0]);
  assert.equal(Object.keys(saved(dir).computers.local.apps).length, 60);
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name !== "consent.json"), [], "no lock or temporary file is left");
});

test("a lock left by a crashed process does not stop a block from being saved", () => {
  const dir = fresh();
  const lock = path.join(dir, "consent.json.lock");
  fs.writeFileSync(lock, "gone");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  consent.record("local", ["name:notes"], "deny", { remember: true });
  assert.equal(saved(dir).computers.local.apps["name:notes"].decision, "deny");
  assert.equal(fs.existsSync(lock), false);
});

test("a damaged block list stops work instead of reading as empty", async () => {
  const dir = fresh();
  const damaged = '{"version":1,"computers":{"local":{"apps":{"name:notes":{"decision":"de';
  fs.writeFileSync(path.join(dir, "consent.json"), damaged);
  const reply = await handle({ tool: "open_application", args: { name: "Notes" } }, { sessionId: "damaged" });
  assert.equal(reply.error?.code, "consent_unreadable", JSON.stringify(reply));
  assert.throws(() => consent.record("local", ["name:mail"], "deny", { remember: true }), { code: "consent_unreadable" });
  assert.equal(fs.readFileSync(path.join(dir, "consent.json"), "utf8"), damaged, "the damaged list is left for the person to repair");
});

test("ending all access removes approvals and keeps blocks", async (t) => {
  const dir = fresh();
  consent.record("local", ["name:mail"], "allow", { remember: true });
  consent.record("local", ["name:notes"], "deny", { remember: true });
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\cu-v0177-${process.pid}` : path.join(root, "b.sock");
  const bridge = createBridgeServer({ socketPath, readPermissions: async () => ({}) });
  await bridge.start();
  t.after(() => bridge.stop());
  await bridge.revokeAll();
  const { apps } = saved(dir).computers.local;
  assert.equal(apps["name:notes"].decision, "deny");
  assert.equal(apps["name:mail"], undefined);
  assert.equal(consent.decisionFor("local", ["name:notes"]).state, "denied");
});

test("ending all access with a damaged block list leaves the bridge ready", async (t) => {
  const dir = fresh();
  const states = [];
  const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\cu-v0177-d-${process.pid}` : path.join(root, "d.sock");
  const bridge = createBridgeServer({ socketPath, readPermissions: async () => ({}), onStateChange: (next) => states.push(next) });
  await bridge.start();
  t.after(() => bridge.stop());
  await bridge.stopControl();
  states.length = 0;
  fs.writeFileSync(path.join(dir, "consent.json"), "{");
  await assert.rejects(bridge.revokeAll(), { code: "consent_unreadable" });
  assert.ok(states.length > 0);
  assert.notEqual(states.at(-1).mode ?? states.at(-1).control?.mode, "stopped", JSON.stringify(states.at(-1)));
});

test("a lock left behind with a future date does not stop changes", () => {
  const dir = fresh();
  fs.mkdirSync(dir, { recursive: true });
  const lock = path.join(dir, "consent.json.lock");
  fs.writeFileSync(lock, "gone");
  const later = new Date(Date.now() + 86_400_000);
  fs.utimesSync(lock, later, later);
  consent.record("local", ["name:notes"], "deny", { remember: true });
  assert.equal(saved(dir).computers.local.apps["name:notes"].decision, "deny");
});

test("a session that was idle for over an hour asks for its app again and then works", async (t) => {
  fresh();
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  const opened = await handle({ tool: "open_application", args: { name: "Calendar" } }, { sessionId: "idle" });
  assert.equal(opened.ok, true, JSON.stringify(opened));
  Date.now = () => realNow() + 3_700_000;
  await handle({ tool: "list_apps", args: {} }, { sessionId: "other" });
  const refused = await handle({ tool: "key", args: { text: "a" } }, { sessionId: "idle" });
  assert.equal(refused.error?.code, "computer_observation_required", JSON.stringify(refused));
  assert.equal((await handle({ tool: "open_application", args: { name: "Calendar" } }, { sessionId: "idle" })).ok, true);
  const typed = await handle({ tool: "key", args: { text: "a" } }, { sessionId: "idle" });
  assert.equal(typed.ok, true, JSON.stringify(typed));
  await closeSession("idle");
  await closeSession("other");
});

test("a live picture of a blocked app is refused", async () => {
  fresh();
  assert.equal((await handle({ tool: "open_application", args: { name: "Photos" } }, { sessionId: "live" })).ok, true);
  assert.equal((await liveFrameSession("live")).data_url, "data:image/png;base64,AA==");
  consent.record("local", ["name:photos"], "deny", { remember: true });
  const frame = await liveFrameSession("live");
  assert.equal(frame.ok, false);
  assert.equal(frame.error?.code, "app_denied", JSON.stringify(frame));
  await closeSession("live");
});

test("while an app is blocked, a script must name every app it reaches", async () => {
  const hidden = 'set target to "No" & "tes"\ntell application target to activate';
  const plain = 'tell application "Finder" to get name of every disk';
  const env = {};
  assert.equal(checkAppScript(hidden, "applescript", env).refused, null);
  assert.match(checkAppScript(hidden, "applescript", env, { blocked: true }).refused, /blocked an app/);
  assert.equal(checkAppScript(plain, "applescript", env, { blocked: true }).refused, null);
  assert.equal(checkAppScript(hidden, "applescript", { CODEWHALE_CU_APP_SCRIPT: "unrestricted" }, { blocked: true }).refused, null);
  fresh();
  consent.record("local", ["name:notes"], "deny", { remember: true });
  const reply = await handle({ tool: "app_script", args: { script: hidden } }, { sessionId: "script" });
  assert.equal(reply.error?.code, "script_refused", JSON.stringify(reply));
  const named = await handle({ tool: "app_script", args: { script: 'tell application "Notes" to activate' } }, { sessionId: "script" });
  assert.equal(named.error?.code, "app_denied", JSON.stringify(named));
  await closeSession("script");
});

test("characters split between two reads arrive whole", async () => {
  const text = "naïve 世界 🐋";
  const bytes = [...Buffer.from(text)];
  const script = `const b = Buffer.from(${JSON.stringify(bytes)}); let i = 0; const next = () => { if (i < b.length) process.stdout.write(b.subarray(i, ++i), () => setTimeout(next, 4)); }; next();`;
  const result = await run(process.execPath, ["-e", script], { timeoutMs: 20_000 });
  assert.equal(result.stdout, text);
});

test("only the updater's own download folder is removed after an update", () => {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "codewhale-cu-release-"));
  const bundle = path.join(stage, "Codewhale Computer Use.app");
  fs.mkdirSync(bundle);
  removeStagedRelease(bundle);
  assert.equal(fs.existsSync(stage), false);
  const elsewhere = path.join(root, "codewhale-cu-release-x", "Codewhale Computer Use.app");
  fs.mkdirSync(elsewhere, { recursive: true });
  removeStagedRelease(elsewhere);
  assert.equal(fs.existsSync(elsewhere), true);
});

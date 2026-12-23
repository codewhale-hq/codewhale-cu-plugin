import { TEST_LEDGER_KEY, hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { appHostPublicKey, appRequest, hello, openAppSession, setAppHostIdentity } from "../src/app-socket.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BACKEND = path.join(ROOT, "tests", "fixtures", "many-names-backend.mjs");
const nativeStores = (key) => [...key].length <= 240 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(key) && /^(?:scope:foreground$|name:.*\S|bundle:[a-z0-9._-]+$)/.test(key);
setAppHostIdentity({ ledgerKey: Buffer.from(TEST_LEDGER_KEY, "hex") });
const publicKey = appHostPublicKey();

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-host-blocks-"));
  const env = { ...process.env, CODEWHALE_CU_STATE_DIR: path.join(dir, "state"), CODEWHALE_CU_RECORDINGS_DIR: path.join(dir, "rec"), CODEWHALE_CU_APP: "", CODEWHALE_CU_APP_WARM: "off",
    CODEWHALE_CU_APPROVAL: "standard", CODEWHALE_CU_TEST_BACKEND: BACKEND, FAKE_BACKEND_PLATFORM: "darwin", CU_SELECTOR_PLATFORM: "darwin", FAKE_BACKEND_CALLS: path.join(dir, "calls.jsonl"), FAKE_BACKEND_CONTROL: path.join(dir, "control.json") };
  delete env.CODEWHALE_CU_APP_SOCKET;
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return env;
}

async function server(t, env) {
  const child = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], { stdio: ["pipe", "pipe", "ignore"], env });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => { child.kill(); await exited; });
  child.stdin.write(hostKeysLine());
  const pending = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => { const message = JSON.parse(line); pending.get(message.id)?.(message); });
  let next = 0;
  return async (name, args = {}) => {
    const id = ++next;
    const reply = await new Promise((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: attestParams("tools/call", { name, arguments: args }) })}\n`);
    });
    return JSON.parse(reply.result.content[0].text);
  };
}

async function macApp(t, env, { trusted = false, exclusions = [] } = {}) {
  let records = trusted ? [{ publicKey, label: "Codewhale", decision: "allow", exclusions }] : [];
  let child;
  let exited;
  let next = 0;
  let saves = true;
  let locked = false;
  let removeOnSave = false;
  const replies = new Map();
  const write = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const send = (command, extra = {}) => new Promise((resolve) => {
    const id = `t${next += 1}`;
    replies.set(id, resolve);
    write({ id, command, ...extra });
  });
  const start = async () => {
    child = spawn(process.execPath, [path.join(ROOT, "app", "daemon.mjs")], { stdio: ["pipe", "pipe", "ignore"], env: { ...env, CODEWHALE_CU_CONTROL_FD: "stdio" } });
    exited = new Promise((resolve) => child.once("exit", resolve));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line);
      if (message.host_exclusion) {
        const { publicKey: key, keys } = message.host_exclusion;
        const record = records.find((entry) => entry.publicKey === key);
        const merged = [...new Set([...record?.exclusions ?? [], ...keys])].sort();
        if (!saves || !record || merged.length > 128 || !keys.every(nativeStores)) return write({ command: "host_trust_state", hosts: [], error: "The app exclusion could not be saved." });
        record.exclusions = merged;
        const states = [{ command: "host_trust_state", hosts: records }];
        if (removeOnSave) {
          removeOnSave = false;
          records = records.map((entry) => ({ ...entry, exclusions: [] }));
          states.push({ command: "host_trust_state", hosts: records });
        }
        child.stdin.write(states.map((state) => `${JSON.stringify(state)}\n`).join(""));
        return;
      }
      replies.get(message.id)?.(message);
    });
    await Promise.all([send("host_trust_state", locked ? { hosts: [], error: "Unlock your login Keychain." } : { hosts: records }), send("capabilities", { consent: 1, hostTrust: 1 })]);
    const before = process.env.CODEWHALE_CU_STATE_DIR;
    process.env.CODEWHALE_CU_STATE_DIR = env.CODEWHALE_CU_STATE_DIR;
    try {
      let ready = null;
      for (let i = 0; i < 100 && !ready; i += 1) {
        ready = await hello({ timeoutMs: 200 });
        if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      assert.equal(ready?.hostTrustProtocol, 1, "the Mac-style helper never started");
    } finally {
      if (before === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = before;
    }
  };
  const stop = async () => { child.kill(); await exited; };
  await start();
  t.after(stop);
  return {
    send, start, stop,
    restart: async () => { await stop(); await start(); },
    exclusions: () => records[0]?.exclusions ?? null,
    failSaves: (fail) => { saves = !fail; },
    lockKeychain: () => { locked = true; },
    unlockKeychain: () => { locked = false; return send("host_trust_state", { hosts: records }); },
    removeRestrictionsOnNextSave: () => { removeOnSave = true; },
    trust: () => { records = [{ publicKey, label: "Codewhale", decision: "allow", exclusions: records[0]?.exclusions ?? [] }]; return send("host_trust_state", { hosts: records }); },
    forgetTrust: () => { records = []; },
    removeRestrictions: () => { records = records.map((record) => ({ ...record, exclusions: [] })); return send("host_trust_state", { hosts: records }); },
  };
}

const NOTES = [["get_app_state", { app_ref: { name: "Notes" } }], ["get_app_state", { app_ref: { pid: 5151 } }], ["screenshot", { app_ref: { name: "Notes" } }], ["open_application", { name: "Notes" }]];
async function blocked(tool, when) {
  for (const [name, args] of NOTES) assert.equal((await tool(name, args)).error?.code, "app_denied", `${when}: ${name} ${JSON.stringify(args)}`);
  const other = await tool("get_app_state", { app_ref: { name: "Calculator" } });
  assert.equal(other.ok, true, `${when}: ${JSON.stringify(other)}`);
}
async function open(tool, when) {
  const seen = await tool("get_app_state", { app_ref: { name: "Notes" } });
  assert.equal(seen.ok, true, `${when}: ${JSON.stringify(seen)}`);
}
const deny = async (tool, app = "Notes") => {
  const reply = await tool("consent", { action: "deny", app });
  assert.equal(reply.ok, true, JSON.stringify(reply));
  return reply;
};

for (const trusted of [false, true]) {
  const kind = trusted ? "saved" : "unsaved";

  test(`${kind} trust: an app blocked before the Mac helper starts stays blocked, also after a restart`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const tool = await server(t, env);
    await deny(tool);
    const app = await macApp(t, env, { trusted });
    await blocked(tool, "first start");
    assert.equal(app.exclusions()?.includes("name:notes") ?? false, trusted);
    await app.restart();
    await blocked(tool, "after a restart");
  });

  test(`${kind} trust: an app blocked while the Mac helper runs stays blocked after restarts`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const app = await macApp(t, env, { trusted });
    const tool = await server(t, env);
    await open(tool, "nothing is blocked yet");
    assert.equal((await deny(tool)).persisted === true, trusted);
    await blocked(tool, "before the restart");
    for (const when of ["first restart", "second restart"]) {
      await app.restart();
      await blocked(tool, when);
    }
  });

  test(`${kind} trust: a foreground block survives a restart`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const app = await macApp(t, env, { trusted });
    const tool = await server(t, env);
    assert.equal((await tool("consent", { action: "deny", scope: "foreground" })).ok, true);
    await app.restart();
    await tool("list_apps");
    assert.equal((await tool("open_application", { name: "Calculator", activate: true })).error?.code, "foreground_denied");
  });

  test(`${kind} trust: a block made while Computer Use is stopped holds after it is resumed`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const app = await macApp(t, env, { trusted });
    const tool = await server(t, env);
    await open(tool, "nothing is blocked yet");
    await app.send("stop");
    await deny(tool);
    assert.equal((await tool("get_app_state", { app_ref: { name: "Calculator" } })).error?.code, "control_stopped");
    await app.send("resume");
    await blocked(tool, "after resume");
    await app.restart();
    await blocked(tool, "after a restart");
  });
}

test("revoking a block through the model never lifts it on a Mac helper, also after a restart", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await deny(tool);
  await tool("consent", { action: "revoke", app: "Notes" });
  await blocked(tool, "after revoke");
  await app.restart();
  await blocked(tool, "after a restart");
});

test("the block is reported right after a restart, before anything else is asked", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await deny(tool);
  await app.restart();
  const status = await tool("consent", { action: "status" });
  assert.equal(status.apps["name:notes"]?.decision, "deny", JSON.stringify(status));
});

test("a saved exclusion the person removes stays removed while connected and after a restart", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  await deny(tool);
  await app.removeRestrictions();
  await open(tool, "right after removal");
  await deny(tool, "Calculator");
  await open(tool, "after another app is blocked");
  await app.restart();
  await open(tool, "after a restart");
  assert.equal((await tool("get_app_state", { app_ref: { name: "Calculator" } })).error?.code, "app_denied");
  assert.equal(app.exclusions().includes("name:notes"), false);
});

test("a saved exclusion removed before the server reconnects is not sent again", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const tool = await server(t, env);
  await deny(tool);
  const app = await macApp(t, env, { trusted: true });
  await blocked(tool, "first start");
  await app.restart();
  await app.removeRestrictions();
  await open(tool, "after removal");
  assert.deepEqual(app.exclusions(), []);
});

test("removing restrictions also lifts a block made before the connection was trusted", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await deny(tool);
  await app.trust();
  await blocked(tool, "trusted later");
  await deny(tool, "Calculator");
  await app.removeRestrictions();
  await open(tool, "after removal");
  await app.restart();
  await open(tool, "after a restart");
  assert.deepEqual(app.exclusions(), []);
});

test("a saved block is sent again when the Mac app no longer trusts the connection", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  await deny(tool);
  app.forgetTrust();
  await app.restart();
  await blocked(tool, "trust record gone");
});

test("a block the Mac app could not save is sent again after a restart", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  app.failSaves(true);
  assert.match((await deny(tool)).note, /could not be saved/);
  assert.equal((await tool("get_app_state", { app_ref: { name: "Notes" } })).ok, false);
  app.failSaves(false);
  await app.restart();
  await blocked(tool, "after a restart");
  assert.equal(app.exclusions().includes("name:notes"), true);
});

test("a name the Mac app cannot store is still blocked, without shutting out other apps", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  const hidden = "\u200eWhatsApp";
  assert.notEqual((await deny(tool, hidden)).persisted, true);
  for (const when of ["before the restart", "after the restart"]) {
    assert.equal((await tool("get_app_state", { app_ref: { name: hidden } })).error?.code, "app_denied", when);
    assert.equal((await tool("get_app_state", { app_ref: { name: "Calculator" } })).ok, true, when);
    await app.restart();
  }
});

for (const [why, block, exclusions] of [
  ["a bundle id it refuses", { bundle_id: "com.foo/bar" }, []],
  ["a name that is too long", { name: "n".repeat(245) }, []],
  ["more exclusions than it keeps", { name: "One more" }, Array.from({ length: 128 }, (_, i) => `name:app ${i}`)],
]) {
  test(`${why} is still blocked, and no restart locks the connection out`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const app = await macApp(t, env, { trusted: true, exclusions });
    const tool = await server(t, env);
    const denied = await tool("consent", { action: "deny", ...block });
    assert.equal(denied.ok, true, JSON.stringify(denied));
    assert.notEqual(denied.persisted, true);
    for (const when of ["before the restart", "first restart", "second restart"]) {
      const other = await tool("get_app_state", { app_ref: { name: "Calculator" } });
      assert.equal(other.ok, true, `${when}: ${JSON.stringify(other)}`);
      assert.equal((await tool("get_app_state", { app_ref: block })).error?.code, "app_denied", when);
      await app.restart();
    }
  });
}

test("every name of a partly saved block holds after a restart", { timeout: 60_000 }, async (t) => {
  const env = { ...setup(t), FAKE_APPS: JSON.stringify([{ name: "\u200eWhatsApp", bundle_id: "net.whatsapp.whatsapp", pid: 6161 }]) };
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  assert.deepEqual((await deny(tool, "\u200eWhatsApp")).keys, ["bundle:net.whatsapp.whatsapp", "name:\u200ewhatsapp", "pid:6161"]);
  assert.deepEqual(app.exclusions(), ["bundle:net.whatsapp.whatsapp"]);
  await app.restart();
  await tool("list_apps");
  const keys = (await tool("consent", { action: "status" })).apps;
  assert.equal(keys["name:\u200ewhatsapp"]?.decision, "deny", JSON.stringify(keys));
  assert.equal((await tool("open_application", { bundle_id: "net.whatsapp.whatsapp" })).error?.code, "app_denied");
});

test("restrictions removed while blocks are being sent stay removed", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const tool = await server(t, env);
  await deny(tool, "Calculator");
  await deny(tool);
  const app = await macApp(t, env, { trusted: true });
  app.removeRestrictionsOnNextSave();
  await tool("list_apps");
  await open(tool, "after removal");
  assert.deepEqual(app.exclusions(), []);
});

test("the helper ignores a block sent before it reported a removal", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const before = process.env.CODEWHALE_CU_STATE_DIR;
  process.env.CODEWHALE_CU_STATE_DIR = env.CODEWHALE_CU_STATE_DIR;
  t.after(() => { if (before === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = before; });
  const lease = await openAppSession("late-block");
  t.after(() => lease.socket.destroy());
  const send = (extra) => appRequest({ tool: "consent_deny", scope: "app", keys: ["name:notes"], sessionId: "late-block", leaseToken: lease.token, ...extra });
  assert.equal((await send({ lifts: 0 })).persisted, true);
  await app.removeRestrictions();
  assert.deepEqual(await send({ lifts: 0 }), { ok: true, recorded: false, lifts: 1 });
  assert.deepEqual(app.exclusions(), []);
  assert.equal((await send({})).persisted, true);
});

test("status names a block the helper does not have yet", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await open(tool, "nothing is blocked yet");
  await app.send("stop");
  await deny(tool);
  const status = await tool("consent", { action: "status" });
  assert.deepEqual(status.blocks_not_applied_yet, ["name:notes"], JSON.stringify(status));
  await app.send("resume");
  await blocked(tool, "after resume");
  assert.equal((await tool("consent", { action: "status" })).blocks_not_applied_yet, undefined);
});

for (const stopped of [false, true]) {
  test(`a block made after the Mac app quit${stopped ? " while stopped" : ""} holds when it is back`, { timeout: 60_000 }, async (t) => {
    const env = setup(t);
    const app = await macApp(t, env);
    const tool = await server(t, env);
    await open(tool, "nothing is blocked yet");
    if (stopped) await app.send("stop");
    await app.stop();
    const { note } = await deny(tool);
    assert.match(note, /has not recorded this yet/);
    assert.doesNotMatch(note, /start a new session/);
    await app.start();
    await app.send("resume");
    await blocked(tool, "when it is back");
  });
}

test("a saved block holds when the Keychain was locked at start and then has no trust record", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  await deny(tool);
  app.lockKeychain();
  await app.restart();
  assert.equal((await tool("get_app_state", { app_ref: { name: "Notes" } })).ok, false);
  app.forgetTrust();
  await app.unlockKeychain();
  await blocked(tool, "after unlocking");
});

function saveBlocks(env, apps, foreground) {
  fs.mkdirSync(env.CODEWHALE_CU_STATE_DIR, { recursive: true });
  const at = "2026-12-23T00:06:43.000Z";
  const file = path.join(env.CODEWHALE_CU_STATE_DIR, "consent.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, computers: { local: { apps: Object.fromEntries(Object.entries(apps).map(([key, entry]) => [key, { at, ...entry }])), ...(foreground ? { foreground: { decision: "deny", at } } : {}) } } }));
  return () => JSON.parse(fs.readFileSync(file, "utf8")).computers.local;
}

test("the person can lift saved blocks in the Mac app, and an agent cannot", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const allowed = { decision: "allow", name: "Terminal", mac: "00" };
  const saved = saveBlocks(env, { "name:notes": { decision: "deny", name: "Notes" }, "bundle:com.apple.notes": { decision: "deny", name: "Notes" }, "name:terminal": allowed }, true);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await blocked(tool, "saved earlier");
  const revoked = await tool("consent", { action: "revoke", app: "Notes" });
  assert.match(revoked.note, /stays blocked/);
  await tool("consent", { action: "allow", app: "Notes" });
  await blocked(tool, "after the agent tried");
  assert.deepEqual((await app.send("status")).savedBlocks, { count: 2, foreground: true, names: ["Notes"] });
  const lifted = await app.send("clear_saved_blocks");
  assert.deepEqual(lifted.savedBlocks, { count: 0, foreground: false, names: [] });
  await open(tool, "right after lifting");
  assert.deepEqual(Object.keys(saved().apps), ["name:terminal"]);
  assert.equal(saved().foreground, undefined);
  await app.restart();
  await open(tool, "after a restart");
});

test("lifting saved blocks leaves a trusted connection's own restrictions in place", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  saveBlocks(env, { "name:foo": { decision: "deny", name: "foo" } });
  const app = await macApp(t, env, { trusted: true });
  const tool = await server(t, env);
  await deny(tool);
  await app.send("clear_saved_blocks");
  await blocked(tool, "own restriction");
  assert.equal(app.exclusions().includes("name:notes"), true);
});

test("a damaged block list is reported when lifting and is not replaced", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const file = path.join(env.CODEWHALE_CU_STATE_DIR, "consent.json");
  fs.writeFileSync(file, "{");
  const reply = await app.send("clear_saved_blocks");
  assert.match(reply.error, /damaged/);
  assert.equal(reply.savedBlocks, null);
  assert.equal(fs.readFileSync(file, "utf8"), "{");
});

test("a block made in an open session is listed for the person and can be lifted", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  const app = await macApp(t, env);
  const tool = await server(t, env);
  await deny(tool);
  assert.deepEqual((await app.send("status")).savedBlocks, { count: 1, foreground: false, names: ["notes"] });
  assert.equal((await app.send("clear_saved_blocks")).savedBlocks.count, 0);
  await open(tool, "after lifting");
});

test("a block with a broken character in its name does not break the Mac app's status", { timeout: 60_000 }, async (t) => {
  const env = setup(t);
  saveBlocks(env, { "name:\ud800evil": { decision: "deny", name: "\ud800Evil" } });
  const app = await macApp(t, env);
  const { savedBlocks } = await app.send("status");
  assert.deepEqual(savedBlocks.names, ["\ufffdEvil"]);
  assert.equal((await app.send("clear_saved_blocks")).savedBlocks.count, 0);
});

test("the built-in browser asks before a purchase through the desktop helper", { timeout: 60_000 }, async (t) => {
  const env = { ...setup(t), CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests", "fixtures", "slow-backend.mjs"), SHOP_PAGE: "1" };
  env.FAKE_BACKEND_STATE = `${env.FAKE_BACKEND_CALLS}.state`;
  fs.writeFileSync(env.FAKE_BACKEND_CONTROL, JSON.stringify({ page: { names: ["Pay now"], url: "https://shop.example/", document: "D", tab: "T" } }));
  await macApp(t, env);
  const tool = await server(t, env);
  const sent = () => fs.readFileSync(env.FAKE_BACKEND_CALLS, "utf8").split("\n").filter((line) => line && JSON.parse(line).method === "browser_click").length;
  const press = () => tool("browser", { action: "click", selector: "#pay" });
  const asked = await press();
  assert.equal(asked.error?.code, "confirmation_required", JSON.stringify(asked));
  assert.equal(sent(), 0);
  await tool("consent", { action: "allow", confirm: asked.confirm.token });
  assert.equal((await press()).ok, true);
  assert.equal((await press()).error?.code, "confirmation_required");
  assert.equal(sent(), 1);
});

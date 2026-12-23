// Input ownership at the MCP boundary: keystrokes and pointer events are judged
// against the app that owns the window receiving them, not the app the agent
// last observed. Runs the real server with the fake backend, which reports the
// owner it is told about (FAKE_BACKEND_OWNER) and records every backend call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
process.env.CODEWHALE_CU_APPROVAL = "strict";

const ROOT = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const XTERM = { name: "xterm", comm: "xterm", pid: 4242, wm_class: "xterm.XTerm", title: "root", window: "0x00e0000c" };

function startServer(t, owner, route = "direct", env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = path.join(dir, "calls.jsonl");
  const server = spawn("node", [path.join(ROOT, "mcp/server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: path.join(dir, "state"),
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_RECORDINGS_DIR: path.join(dir, "rec"),
      CODEWHALE_CU_TEST_BACKEND: path.join(ROOT, "tests/fixtures/fake-backend.mjs"),
      FAKE_BACKEND_CALLS: calls,
      FAKE_BACKEND_STATE: `${calls}.state.json`,
      FAKE_BACKEND_OWNER: owner === null ? "null" : typeof owner === "string" ? owner : JSON.stringify(owner),
      // "helper" sends every call over the desktop helper's wire handler.
      CODEWHALE_CU_TEST_REMOTE: route === "helper" ? "1" : "",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => { try { server.kill("SIGTERM"); } catch {} });
  const pending = new Map();
  const prompts = [];
  let buf = "";
  let nextId = 1;
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === "elicitation/create" && msg.id !== undefined) {
        // The user approves only these consent requests.
        prompts.push(msg.params.message);
        const approve = ['Computer Use asks for your decision: consent_allow {"app":"xterm"}', 'Computer Use asks for your decision: consent_allow {"app":"unrelated"}', 'Computer Use asks for your decision: consent_allow {"app":"org.gnome.Nautilus"}'].includes(msg.params.message);
        server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { action: approve ? "accept" : "decline" } }) + "\n");
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    }
  });
  const rpc = (method, params) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const tool = async (name, args = {}) => {
    const res = await rpc("tools/call", { name, arguments: args });
    const parsed = JSON.parse(res.result.content[0].text);
    return { ...parsed, isError: res.result.isError === true };
  };
  const backendCalls = () => (fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    init: () => rpc("initialize", { protocolVersion: "2025-06-18", capabilities: { elicitation: {} }, clientInfo: { name: "owner-test", version: "0" } }),
    tool,
    prompts,
    backendCalls,
    setApps: (apps) => fs.writeFileSync(`${calls}.state.json`, JSON.stringify({ apps })),
    ledger: path.join(dir, "state", "consent.json"),
    methods: () => backendCalls().map((c) => c.method),
  };
}

for (const route of ["direct", "helper"]) {
  test(`${route}: keystrokes are refused when the app that owns the active window has no decision, before the backend sees them`, async (t) => {
    const s = startServer(t, XTERM, route);
    await s.init();
    const r = await s.tool("type", { text: "hello" });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "consent_required");
    assert.match(r.error.message, /xterm/);
    assert.ok(!s.methods().includes("type"), "the backend must not receive the keystrokes");
    assert.ok(s.methods().includes("input_owner"), "the owner is resolved before input");
  });

  test(`${route}: pointer input is judged against the window under the point, after a screenshot pins the frame`, async (t) => {
    const s = startServer(t, XTERM, route);
    await s.init();
    assert.equal((await s.tool("consent", { action: "allow", app: "unrelated" })).ok, true);
    assert.equal((await s.tool("screenshot", {})).ok, true);
    const r = await s.tool("left_click", { target: { type: "coordinate", x: 10, y: 20 } });
    assert.equal(r.error.code, "consent_required");
    assert.match(r.error.message, /xterm/);
    assert.ok(!s.methods().includes("left_click"));
    const owner = s.backendCalls().find((c) => c.method === "input_owner");
    assert.equal(owner.args.kind, "pointer");
    // The raster pixel (10,20) is converted to screen points before ownership
    // is judged; the fake screenshot is at scale 2, so the point is (5,10).
    assert.deepEqual(owner.args.point, { x: 5, y: 10 });
  });

  test(`${route}: an app the user approved receives input; the approval is recorded through the host, not by the model`, async (t) => {
    const s = startServer(t, XTERM, route);
    await s.init();
    const refused = await s.tool("consent", { action: "allow", app: "xterm" });
    assert.equal(refused.ok, true, "the user approves through elicitation, which this test answers");
    assert.deepEqual(s.prompts, ['Computer Use asks for your decision: consent_allow {"app":"xterm"}']);
    const typed = await s.tool("type", { text: "hi" });
    assert.equal(typed.ok, true);
    assert.ok(s.methods().includes("type"));
  });

  test(`${route}: a denied app is refused with app_denied even when it is the only window`, async (t) => {
    const s = startServer(t, XTERM, route);
    await s.init();
    assert.equal((await s.tool("consent", { action: "deny", app: "xterm" })).ok, true);
    const r = await s.tool("key", { text: "Return" });
    assert.equal(r.error.code, "app_denied");
    assert.ok(!s.methods().includes("key"));
  });

  test(`${route}: with the desktop as owner there is no application to consent to`, async (t) => {
    const s = startServer(t, null, route);
    await s.init();
    const r = await s.tool("type", { text: "desktop" });
    assert.equal(r.ok, true);
    assert.ok(s.methods().includes("type"));
  });

  test(`${route}: an owner that cannot be determined refuses the input`, async (t) => {
    const s = startServer(t, "unknown", route);
    await s.init();
    const r = await s.tool("type", { text: "hello" });
    assert.equal(r.ok, false);
    assert.equal(r.error.code, "input_owner_unknown");
    assert.ok(!s.methods().includes("type"));
  });

  test(`${route}: a block on a dotted app name covers input to a window known by another name`, async (t) => {
    const s = startServer(t, { ...XTERM, aliases: ["org.gnome.Calculator"], titles: ["xterm", "org.gnome.Calculator"] }, route);
    await s.init();
    assert.equal((await s.tool("consent", { action: "allow", app: "xterm" })).ok, true);
    assert.equal((await s.tool("consent", { action: "deny", app: "org.gnome.Calculator" })).ok, true);
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
    assert.ok(!s.methods().includes("type"));
  });

  test(`${route}: on Linux, approving a dotted app name the way the refusal says lets its input through`, async (t) => {
    const s = startServer(t, { ...XTERM, name: "org.gnome.Nautilus", comm: "nautilus", titles: ["org.gnome.Nautilus", "nautilus"] }, route, { CU_SELECTOR_PLATFORM: "linux" });
    await s.init();
    const refused = await s.tool("type", { text: "hello" });
    assert.equal(refused.error?.code, "consent_required");
    assert.match(refused.error.message, /app:\s*"org\.gnome\.Nautilus"/);
    const allowed = await s.tool("consent", { action: "allow", app: "org.gnome.Nautilus" });
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
    const typed = await s.tool("type", { text: "hello" });
    assert.equal(typed.ok, true, JSON.stringify(typed));
    assert.equal((await s.tool("consent", { action: "revoke", app: "org.gnome.Nautilus" })).ok, true);
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "consent_required");
  });

  for (const approval of ["strict", "standard"]) {
    test(`${route}: on Linux, removing an allow never lifts a block on the same dotted name without the user (${approval})`, async (t) => {
      const app = "org.gnome.Nautilus";
      const s = startServer(t, { ...XTERM, name: app, titles: [app] }, route, { CU_SELECTOR_PLATFORM: "linux", CODEWHALE_CU_APPROVAL: approval });
      await s.init();
      assert.equal((await s.tool("consent", { action: "allow", app })).ok, true);
      assert.equal((await s.tool("consent", { action: "deny", bundle_id: app })).ok, true);
      for (const ref of [{ app }, { name: app }, { bundle_id: app }]) {
        assert.equal((await s.tool("consent", { action: "revoke", ...ref })).error?.code, "consent_declined", JSON.stringify(ref));
        assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
      }
      assert.ok(!s.methods().includes("type"));
    });
  }

  test(`${route}: removing an allow by name does not drop a block saved under the app's other name`, async (t) => {
    const bundle_id = "com.example.xterm";
    const s = startServer(t, { ...XTERM, bundle_id }, route);
    await s.init();
    s.setApps([]);
    assert.equal((await s.tool("consent", { action: "allow", app: "xterm" })).ok, true);
    assert.equal((await s.tool("consent", { action: "deny", bundle_id })).ok, true);
    s.setApps([{ name: "xterm", pid: 4242, bundle_id }]);
    assert.equal((await s.tool("consent", { action: "revoke", app: "xterm" })).error?.code, "consent_declined");
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
  });

  test(`${route}: opening an app by its approved name does not override a newer block under its other name`, async (t) => {
    const s = startServer(t, { ...XTERM, bundle_id: "com.fake.app" }, route);
    await s.init();
    s.setApps([]);
    assert.equal((await s.tool("consent", { action: "allow", app: "xterm" })).ok, true);
    assert.equal((await s.tool("consent", { action: "deny", bundle_id: "com.fake.app" })).ok, true);
    s.setApps([{ name: "xterm", pid: 4242, bundle_id: "com.fake.app" }]);
    assert.equal((await s.tool("open_application", { name: "xterm" })).error?.code, "app_denied");
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
    assert.ok(!s.methods().includes("type"));
  });

  test(`${route}: opening a blocked app by another name while it is closed says it is blocked`, async (t) => {
    const s = startServer(t, { ...XTERM, bundle_id: "com.fake.app" }, route, { CODEWHALE_CU_APPROVAL: "standard" });
    s.setApps([]);
    fs.mkdirSync(path.dirname(s.ledger), { recursive: true });
    fs.writeFileSync(s.ledger, JSON.stringify({ computers: { local: { apps: { "bundle:com.fake.app": { decision: "deny", at: "2026-01-01T00:00:00.000Z" } } } } }));
    await s.init();
    const opened = await s.tool("open_application", { name: "xterm" });
    assert.equal(opened.error?.code, "app_denied", JSON.stringify(opened));
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
  });

  test(`${route}: a dotted name blocked on a Mac stays blocked when the platform is overridden to Linux`, async (t) => {
    const s = startServer(t, { ...XTERM, name: "Notes", bundle_id: "com.apple.Notes" }, route, { CU_SELECTOR_PLATFORM: "linux", CODEWHALE_CU_APPROVAL: "standard" });
    await s.init();
    assert.equal((await s.tool("consent", { action: "deny", app: "com.apple.Notes" })).ok, true);
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
  });

  test(`${route}: a block saved by an earlier version is lifted only by the user, and allow says so`, async (t) => {
    const app = "org.gnome.Nautilus";
    const s = startServer(t, { ...XTERM, name: app, titles: [app] }, route, { CU_SELECTOR_PLATFORM: "linux", CODEWHALE_CU_APPROVAL: "standard" });
    fs.mkdirSync(path.dirname(s.ledger), { recursive: true });
    fs.writeFileSync(s.ledger, JSON.stringify({ computers: { local: { apps: { "bundle:org.gnome.nautilus": { decision: "deny", at: "2026-01-01T00:00:00.000Z" } } } } }));
    await s.init();
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "app_denied");
    assert.equal((await s.tool("consent", { action: "allow", app })).ok, true);
    assert.deepEqual(s.prompts, [`Computer Use asks for your decision: consent_allow {"app":"${app}"}`]);
    assert.equal((await s.tool("type", { text: "hello" })).ok, true);
    assert.equal((await s.tool("consent", { action: "revoke", app })).error?.code, "consent_declined", "the saved block outlives a session allow");
  });

  test(`${route}: an owner whose accessibility name cannot be read is refused while an app is blocked`, async (t) => {
    const s = startServer(t, { ...XTERM, aliases_unreadable: "accessibility" }, route);
    await s.init();
    assert.equal((await s.tool("consent", { action: "allow", app: "xterm" })).ok, true);
    assert.equal((await s.tool("type", { text: "hello" })).ok, true);
    assert.equal((await s.tool("consent", { action: "deny", app: "Notes" })).ok, true);
    const refused = await s.tool("type", { text: "hello" });
    assert.equal(refused.error?.code, "consent_identity_ambiguous");
    assert.match(refused.error.message, /accessibility name/);
    assert.equal(s.methods().filter((method) => method === "type").length, 1);
  });

  test(`${route}: an owner whose other names cannot be read is refused only while an app is blocked`, async (t) => {
    const s = startServer(t, { ...XTERM, aliases_unreadable: true }, route);
    await s.init();
    assert.equal((await s.tool("consent", { action: "allow", app: "xterm" })).ok, true);
    assert.equal((await s.tool("type", { text: "hello" })).ok, true);
    assert.equal((await s.tool("consent", { action: "deny", app: "Notes" })).ok, true);
    const before = s.methods().filter((method) => method === "type").length;
    assert.equal((await s.tool("type", { text: "hello" })).error?.code, "start_menu_unreadable");
    assert.equal(s.methods().filter((method) => method === "type").length, before);
  });
}

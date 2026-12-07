import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import vm from "node:vm";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
  readSettings,
  writeSettings,
  effectiveUnbranded,
} from "../src/settings.mjs";
import { APP_VERSION, appRequest, appSessionRequest, hello } from "../src/app-socket.mjs";
import { createBridgeServer } from "../src/bridge-server.mjs";
import { createNativePrompt, DIALOG_TITLE } from "../src/native-prompt.mjs";
import { hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("settings.mjs normalizes, persists, and overrides unbranded via CODEWHALE_CU_UNBRANDED", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-settings-"));
  const savedEnv = {
    CODEWHALE_CU_STATE_DIR: process.env.CODEWHALE_CU_STATE_DIR,
    CODEWHALE_CU_UNBRANDED: process.env.CODEWHALE_CU_UNBRANDED,
  };
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  delete process.env.CODEWHALE_CU_UNBRANDED;
  t.after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  assert.equal(DEFAULT_SETTINGS.unbranded, false);
  assert.deepEqual(readSettings({ fresh: true }), DEFAULT_SETTINGS);
  assert.equal(effectiveUnbranded(), false);

  assert.deepEqual(normalizeSettings({ unbranded: "yes" }), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({ unbranded: true }), { ...DEFAULT_SETTINGS, unbranded: true });

  const first = writeSettings({ containerMode: "virtual", showMenuBarLabel: false });
  assert.equal(first.unbranded, false);

  const enabled = writeSettings({ unbranded: true });
  assert.equal(enabled.unbranded, true);
  assert.equal(enabled.containerMode, "virtual");
  assert.equal(enabled.showMenuBarLabel, false);
  assert.equal(effectiveUnbranded(), true);

  process.env.CODEWHALE_CU_UNBRANDED = "0";
  assert.equal(effectiveUnbranded(), false);
  process.env.CODEWHALE_CU_UNBRANDED = "false";
  assert.equal(effectiveUnbranded(), false);

  writeSettings({ unbranded: false });
  delete process.env.CODEWHALE_CU_UNBRANDED;
  assert.equal(effectiveUnbranded(), false);

  process.env.CODEWHALE_CU_UNBRANDED = "1";
  assert.equal(effectiveUnbranded(), true);
  process.env.CODEWHALE_CU_UNBRANDED = "true";
  assert.equal(effectiveUnbranded(), true);
});

test("daemon FD3 control channel propagates unbranded state, hello reports it, and set_settings toggles it live", { timeout: 20_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-daemon-"));
  const sock = process.platform === "win32"
    ? `\\\\.\\pipe\\cu-unbranded-${process.pid}-${path.basename(dir)}`
    : path.join(dir, "app.sock");
  const prevSocket = process.env.CODEWHALE_CU_APP_SOCKET;
  const prevState = process.env.CODEWHALE_CU_STATE_DIR;
  const prevUnbranded = process.env.CODEWHALE_CU_UNBRANDED;
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  delete process.env.CODEWHALE_CU_UNBRANDED;

  const mockBackend = path.join(dir, "mock-backend.mjs");
  fs.writeFileSync(mockBackend, `export function create() {
  return {
    platform: process.platform,
    async liveFrame() { return { ok: true, data_url: null, target: null, mode: "background" }; },
    async releaseInput() {},
    async closeSession() {},
  };
}
`);

  const daemon = spawn(process.execPath, [path.join(ROOT, "app", "daemon.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_STATE_DIR: dir,
      CODEWHALE_CU_APP_SOCKET: sock,
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_TEST_BACKEND: mockBackend,
      CODEWHALE_CU_CONTROL_FD: "3",
    },
    stdio: ["ignore", "ignore", "pipe", "overlapped"],
  });
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  let cbuf = "";
  let seq = 0;
  const pending = new Map();
  daemon.stdio[3].setEncoding("utf8");
  daemon.stdio[3].on("data", (chunk) => {
    cbuf += chunk;
    let idx;
    while ((idx = cbuf.indexOf("\n")) >= 0) {
      const line = cbuf.slice(0, idx);
      cbuf = cbuf.slice(idx + 1);
      try {
        const msg = JSON.parse(line);
        if (msg.id != null && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      } catch {}
    }
  });
  const sendCtrl = (payload) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`FD3 timeout: ${payload.command}`)); }, 5_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    daemon.stdio[3].write(JSON.stringify({ id, ...payload }) + "\n");
  });

  t.after(async () => {
    if (prevSocket === undefined) delete process.env.CODEWHALE_CU_APP_SOCKET;
    else process.env.CODEWHALE_CU_APP_SOCKET = prevSocket;
    if (prevState === undefined) delete process.env.CODEWHALE_CU_STATE_DIR;
    else process.env.CODEWHALE_CU_STATE_DIR = prevState;
    if (prevUnbranded === undefined) delete process.env.CODEWHALE_CU_UNBRANDED;
    else process.env.CODEWHALE_CU_UNBRANDED = prevUnbranded;
    daemon.stdio[3].destroy();
    if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill("SIGTERM");
    await Promise.race([exited, delay(3_000)]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await Promise.all([
    sendCtrl({ command: "host_trust_state", hosts: [] }),
    sendCtrl({ command: "capabilities", consent: 1, hostTrust: 0 }),
  ]);
  for (let i = 0; i < 200 && !fs.existsSync(path.join(dir, "app-run.json")); i += 1) await delay(25);

  const initial = await sendCtrl({ command: "status" });
  assert.equal(initial.unbranded, false);
  assert.equal(initial.settings.unbranded, false);
  assert.equal((await hello({ includeGrants: false })).unbranded, false);

  const patchedOn = await sendCtrl({ command: "set_settings", settings: { unbranded: true } });
  assert.equal(patchedOn.unbranded, true);
  assert.equal(patchedOn.settings.unbranded, true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).unbranded, true);
  assert.equal((await hello({ includeGrants: false })).unbranded, true);

  const sess = await appRequest({ tool: "open_session", sessionId: "s-unbranded-frame" }, { keepOpen: true, timeoutMs: 5_000 });
  t.after(() => sess.socket.destroy());
  const lf = await appRequest({ tool: "ui_live_frame", sessionId: "s-unbranded-frame", leaseToken: sess.reply.leaseToken });
  assert.equal(lf.ok, true);
  assert.equal(lf.unbranded, true);

  const patchedOff = await sendCtrl({ command: "set_settings", settings: { unbranded: false } });
  assert.equal(patchedOff.unbranded, false);
  assert.equal(patchedOff.settings.unbranded, false);
  assert.equal((await hello({ includeGrants: false })).unbranded, false);
});

test("bridge-server exposes unbranded in status, hello, consent_status, ui_live_frame, and setSettings", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-bridge-"));
  const sock = process.platform === "win32"
    ? `\\\\.\\pipe\\cu-unbranded-bridge-${process.pid}-${path.basename(dir)}`
    : path.join(dir, "bridge.sock");
  const savedEnv = {
    CODEWHALE_CU_APP_SOCKET: process.env.CODEWHALE_CU_APP_SOCKET,
    CODEWHALE_CU_STATE_DIR: process.env.CODEWHALE_CU_STATE_DIR,
    CODEWHALE_CU_TEST_BACKEND: process.env.CODEWHALE_CU_TEST_BACKEND,
    CODEWHALE_CU_BRIDGE_TOKEN: process.env.CODEWHALE_CU_BRIDGE_TOKEN,
    CODEWHALE_CU_UNBRANDED: process.env.CODEWHALE_CU_UNBRANDED,
  };
  process.env.CODEWHALE_CU_APP_SOCKET = sock;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_TEST_BACKEND = path.join(__dirname, "fixtures", "session-backend.mjs");
  process.env.CU_SESSION_CALLS = path.join(dir, "calls.jsonl");
  delete process.env.CODEWHALE_CU_BRIDGE_TOKEN;
  delete process.env.CODEWHALE_CU_UNBRANDED;

  const states = [];
  const bridge = createBridgeServer({ socketPath: sock, onStateChange: (s) => states.push(s) });
  t.after(async () => {
    await bridge.stop();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    delete process.env.CU_SESSION_CALLS;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await bridge.start();
  assert.equal(bridge.status().unbranded, false);
  assert.equal((await hello()).unbranded, false);

  const updated = bridge.setSettings({ unbranded: true });
  assert.equal(updated.unbranded, true);
  assert.equal(updated.settings.unbranded, true);
  assert.equal((await hello()).unbranded, true);

  const consentRes = await appSessionRequest({ tool: "consent_status", sessionId: "s-bridge-unbranded" });
  assert.equal(consentRes.ok, true);
  assert.equal(consentRes.host.label, "Desktop");

  const frameRes = await appSessionRequest({ tool: "ui_live_frame", sessionId: "s-bridge-unbranded" });
  assert.equal(frameRes.ok, true);
  assert.equal(frameRes.unbranded, true);
});

test("MCP server serves unbranded viewport.html and structuredContent when CODEWHALE_CU_UNBRANDED=1", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-mcp-state-"));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-mcp-rec-"));
  const server = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_UNBRANDED: "1",
      CODEWHALE_CU_STATE_DIR: stateDir,
      CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_TEST_BACKEND: path.join(__dirname, "fixtures", "fake-backend.mjs"),
      FAKE_BACKEND_CALLS: path.join(stateDir, "calls.jsonl"),
      FAKE_BACKEND_CONTROL: path.join(stateDir, "control.json"),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  server.stdin.write(hostKeysLine());
  t.after(() => {
    server.kill("SIGTERM");
    for (const d of [stateDir, recDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
  });

  const pending = new Map();
  let nextId = 1;
  let buf = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      } catch {}
    }
  });
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 20_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });

  await rpc("initialize", { protocolVersion: "2025-06-18" });
  const read = await rpc("resources/read", { uri: "ui://codewhale-cu/viewport.html" });
  const html = read.result.contents[0].text;
  assert.match(html, /<title>Computer Use<\/title>/);
  assert.match(html, /data-unbranded="true"/);
  assert.match(html, /id="titlePrefix"><\/span>/);
  assert.doesNotMatch(html, /<title>Codewhale Computer Use<\/title>/);

  const previewRes = await rpc("tools/call", { name: "preview", arguments: {} });
  assert.equal(previewRes.result.structuredContent.unbranded, true);

  const frameRes = await rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(frameRes.result.structuredContent.unbranded, true);
});

test("viewport.html toggles branding cleanly between branded and unbranded states", async () => {
  const html = fs.readFileSync(path.join(ROOT, "src", "ui", "viewport.html"), "utf8").replace(/__CODEWHALE_CU_VERSION__/g, APP_VERSION);
  const scriptStart = html.indexOf("<script>");
  const scriptEnd = html.lastIndexOf("</script>");
  const scriptSource = html.slice(scriptStart + "<script>".length, scriptEnd);

  function makeEl(id) {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const styleMap = new Map();
    return {
      id,
      hidden: false,
      disabled: false,
      textContent: "",
      alt: "",
      src: "",
      naturalWidth: 800,
      naturalHeight: 600,
      offsetWidth: 10,
      classList: {
        add: (...xs) => xs.forEach((x) => classes.add(x)),
        remove: (...xs) => xs.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      style: {
        setProperty: (k, v) => styleMap.set(k, v),
        removeProperty: (k) => styleMap.delete(k),
        getPropertyValue: (k) => styleMap.get(k) ?? "",
        left: "",
        top: "",
        transform: "",
        width: "",
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, []);
        listeners.get(ev).push(fn);
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 300 }),
    };
  }

  const els = Object.fromEntries([
    "shell", "brandWhaleIcon", "brandNeutralIcon", "cursorBrandedSvg", "cursorNeutralSvg",
    "title", "titlePrefix", "titleApp", "modeBadge", "computerBadge", "hideBtn", "bodyWrap",
    "returnBtn", "returnIconUp", "returnIconDown", "returnLabel", "pauseBtn", "reconnectBtn",
    "sizeBtn", "expandIcon", "collapseIcon", "sizeLabel", "stopBtn", "stage", "frameImg",
    "cursor", "wakeTrail", "dragSvg", "dragLine", "dragStart", "dragHead", "scrollPulse",
    "actionPill", "actionPillText", "keycapBadge", "zoomPill", "emptyState", "emptyTitle",
    "emptySub", "statusLine", "stepsBtn", "stepsBtnWide", "stepsPanel", "stepsList",
  ].map((id) => [id, makeEl(id)]));
  const docEl = makeEl("html");
  const bodyEl = makeEl("body");
  bodyEl.setAttribute("data-mode", "inline");
  bodyEl.setAttribute("data-fill", "false");
  els.shell.setAttribute("data-unbranded", "false");

  const posted = [];
  const winListeners = new Map();
  const parent = { postMessage: (msg) => posted.push(msg) };
  const win = {
    parent,
    addEventListener: (ev, fn) => {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
  };
  const doc = {
    title: "Codewhale Computer Use",
    hidden: false,
    documentElement: docEl,
    body: bodyEl,
    getElementById: (id) => els[id],
    addEventListener: () => {},
  };
  const timers = new Set();
  vm.runInNewContext(scriptSource, {
    window: win,
    document: doc,
    setTimeout: (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, Math.min(ms, 50)); timers.add(t); return t; },
    clearTimeout: (t) => { timers.delete(t); clearTimeout(t); },
    ResizeObserver: class { observe() {} disconnect() {} },
    Math, Number, String, Boolean, Array, Object, Set, Map, Promise, Error, JSON, RegExp, Date,
  });
  const sendFromParent = (data) => {
    for (const fn of winListeners.get("message") ?? []) fn({ source: parent, data });
  };
  const initReq = posted.find((m) => m.method === "ui/initialize");
  sendFromParent({ jsonrpc: "2.0", id: initReq.id, result: { hostCapabilities: {}, hostContext: { displayMode: "inline" } } });

  assert.equal(doc.title, "Codewhale Computer Use");
  assert.equal(els.brandWhaleIcon.hidden, false);
  assert.equal(els.brandNeutralIcon.hidden, true);
  assert.equal(els.cursorBrandedSvg.hidden, false);
  assert.equal(els.cursorNeutralSvg.hidden, true);
  assert.equal(els.titlePrefix.textContent, "Codewhale ");
  assert.equal(els.titleApp.textContent, "Computer Use");

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        unbranded: true,
        target: { name: "Notes", pid: 42 },
        container_mode: "window",
      },
    },
  });

  assert.equal(els.shell.getAttribute("data-unbranded"), "true");
  assert.equal(doc.title, "Computer Use");
  assert.equal(els.brandWhaleIcon.hidden, true);
  assert.equal(els.brandNeutralIcon.hidden, false);
  assert.equal(els.cursorBrandedSvg.hidden, true);
  assert.equal(els.cursorNeutralSvg.hidden, false);
  assert.equal(els.titlePrefix.textContent, "Using ");
  assert.equal(els.titleApp.textContent, "Notes");
  assert.doesNotMatch(els.titlePrefix.textContent + els.titleApp.textContent, /codewhale/i);

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        unbranded: true,
        target_exited: true,
      },
    },
  });
  assert.equal(els.titlePrefix.textContent, "");
  assert.equal(els.titleApp.textContent, "Computer Use");
  assert.doesNotMatch(doc.title, /codewhale/i);

  sendFromParent({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      structuredContent: {
        ok: true,
        unbranded: false,
        target: { name: "Notes", pid: 42 },
      },
    },
  });
  assert.equal(els.shell.getAttribute("data-unbranded"), "false");
  assert.equal(doc.title, "Codewhale Computer Use");
  assert.equal(els.brandWhaleIcon.hidden, false);
  assert.equal(els.brandNeutralIcon.hidden, true);
  assert.equal(els.titlePrefix.textContent, "Codewhale is using ");

  for (const t of timers) clearTimeout(t);
});

test("native-prompt uses neutral Computer Use dialog title when unbranded is enabled in settings.json", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-prompt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const titles = [];
  const fakeExec = (_cmd, argv, _opts, cb) => {
    titles.push(argv[argv.length - 4]);
    cb(null, "Allow\n");
    return { pid: 12345 };
  };

  const promptBranded = createNativePrompt({
    execFile: fakeExec, platform: "darwin", enabled: true, fs, dir, pid: process.pid,
    isAlive: () => true, gapMs: 0, cooldownMs: 0,
  });
  await promptBranded.ask({ tool: "consent_allow", args: { scope: "foreground" }, computer: "local" });
  assert.equal(titles[0], DIALOG_TITLE);

  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ unbranded: true }));
  const promptUnbranded = createNativePrompt({
    execFile: fakeExec, platform: "darwin", enabled: true, fs, dir, pid: process.pid,
    isAlive: () => true, gapMs: 0, cooldownMs: 0,
  });
  await promptUnbranded.ask({ tool: "consent_allow", args: { scope: "foreground" }, computer: "local" });
  assert.equal(titles[1], "Computer Use");
});

test("native macOS, Linux, and Windows source contracts wire unbranded mode cleanly", () => {
  const controlSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "control-panel.h"), "utf8");
  assert.match(controlSrc, /cuInitialUnbrandedSetting/);
  assert.match(controlSrc, /cuStateUnbranded/);
  assert.match(controlSrc, /desktopcomputer/);
  assert.match(controlSrc, /Show agent cursor/);
  assert.match(controlSrc, /Show animated agent cursor/);
  assert.match(controlSrc, /Ask an agent to work in an app to begin\./);
  assert.match(controlSrc, /Unbranded mode \(hide branding\)/);
  assert.match(controlSrc, /toggleUnbranded:/);
  assert.match(controlSrc, /sendSettingPatch:@\{@"unbranded":/);
  assert.match(controlSrc, /self\.bylineLabel\.hidden=unbranded/);
  assert.match(controlSrc, /self\.helpButton\.hidden=unbranded/);

  const pillSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "session-pill.h"), "utf8");
  assert.match(pillSrc, /sharingType=NSWindowSharingNone/);
  assert.match(pillSrc, /cuStateUnbranded/);
  assert.match(pillSrc, /self\.unbranded\?@"Computer Use":@"Codewhale Computer Use"/);
  assert.match(pillSrc, /self\.unbranded\?@"Computer Use":@"Codewhale"/);

  const previewSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "container-preview.h"), "utf8");
  assert.match(previewSrc, /cuNeutralCursorImage/);
  assert.match(previewSrc, /@"App Container"/);
  assert.match(previewSrc, /@"macwindow"/);
  assert.match(previewSrc, /setUnbrandedMode:/);

  const consentSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "consent-panel.h"), "utf8");
  assert.match(consentSrc, /cuConsentNeutralize/);
  assert.match(consentSrc, /@property\(assign\) BOOL unbranded/);

  const practiceSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "practice.m"), "utf8");
  assert.match(practiceSrc, /cuPracticeUnbranded/);
  assert.match(practiceSrc, /@"Practice window"/);
  assert.match(practiceSrc, /@"Waiting for check"/);

  const launcherSrc = fs.readFileSync(path.join(ROOT, "app", "macos", "launcher.c"), "utf8");
  assert.match(launcherSrc, /cuDrawNeutralAgentGlyph/);
  assert.match(launcherSrc, /@"Agent cursor"/);
  assert.match(launcherSrc, /@"Computer Use activity"/);
  assert.match(launcherSrc, /onBrandingChange/);

  const linuxSrc = fs.readFileSync(path.join(ROOT, "app", "linux", "controller.py"), "utf8");
  assert.match(linuxSrc, /initial_unbranded/);
  assert.match(linuxSrc, /apply_branding/);

  const winSrc = fs.readFileSync(path.join(ROOT, "app", "windows", "launcher.cs"), "utf8");
  assert.match(winSrc, /public bool Unbranded = false;/);
  assert.match(winSrc, /Unbranded mode \(hide branding\)/);
  assert.match(winSrc, /CreateNeutralIcon/);
});

test("macOS native helpers compile and evaluate unbranded helpers and neutral cursor cleanly", { skip: process.platform !== "darwin" }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-unbranded-objc-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const probeSrc = path.join(dir, "probe.m");
  const probeBin = path.join(dir, "probe");
  fs.writeFileSync(probeSrc, `
#import <Cocoa/Cocoa.h>
#import <QuartzCore/QuartzCore.h>
#include <ApplicationServices/ApplicationServices.h>
#include <CoreGraphics/CoreGraphics.h>
#include <LocalAuthentication/LocalAuthentication.h>
#include ${JSON.stringify(path.join(ROOT, "app", "macos", "control-panel.h"))}

int main(void) { @autoreleasepool {
  BOOL initFlag = cuInitialUnbrandedSetting();
  BOOL stateOn = cuStateUnbranded(@{@"unbranded": @YES});
  BOOL stateNested = cuStateUnbranded(@{@"settings": @{@"unbranded": @YES}});
  BOOL stateOff = cuStateUnbranded(@{@"settings": @{@"unbranded": @NO}});
  NSString *clean1 = cuConsentNeutralize(@"Let Codewhale Desktop use Codewhale Computer Use via Codewhale?", YES);
  NSString *kept = cuConsentNeutralize(@"Let Codewhale Desktop use it", NO);
  CGImageRef neutralCursor = cuNeutralCursorImage();
  NSDictionary *out = @{
    @"initFlag": @(initFlag),
    @"stateOn": @(stateOn),
    @"stateNested": @(stateNested),
    @"stateOff": @(stateOff),
    @"clean1": clean1,
    @"kept": kept,
    @"cursorW": @(neutralCursor ? CGImageGetWidth(neutralCursor) : 0),
    @"cursorH": @(neutralCursor ? CGImageGetHeight(neutralCursor) : 0),
  };
  NSData *json = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
  fwrite(json.bytes, 1, json.length, stdout);
  fputc('\\n', stdout);
  return 0;
} }
`);

  const build = spawnSync("clang", [
    "-x", "objective-c", "-Os", "-Wall", "-Wno-deprecated-declarations", "-Wunguarded-availability-new",
    "-mmacosx-version-min=13.0",
    "-framework", "Cocoa", "-framework", "ApplicationServices", "-framework", "ScreenCaptureKit",
    "-framework", "CoreMedia", "-framework", "CoreVideo", "-framework", "IOSurface",
    "-framework", "CoreGraphics", "-framework", "LocalAuthentication", "-framework", "Security",
    "-framework", "QuartzCore",
    probeSrc, "-o", probeBin,
  ], { encoding: "utf8" });
  assert.equal(build.status, 0, build.stderr);

  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, "settings.json"), JSON.stringify({ unbranded: true }));

  const runFromSettings = spawnSync(probeBin, [], {
    encoding: "utf8",
    env: { ...process.env, CODEWHALE_CU_STATE_DIR: stateDir, CODEWHALE_CU_UNBRANDED: "" },
  });
  assert.equal(runFromSettings.status, 0, runFromSettings.stderr);
  const res = JSON.parse(runFromSettings.stdout);
  assert.equal(res.initFlag, true);
  assert.equal(res.stateOn, true);
  assert.equal(res.stateNested, true);
  assert.equal(res.stateOff, false);
  assert.doesNotMatch(res.clean1, /codewhale/i);
  assert.match(res.kept, /Codewhale Desktop/);
  assert.equal(res.cursorW, 64);
  assert.equal(res.cursorH, 64);

  const runOverrideOff = spawnSync(probeBin, [], {
    encoding: "utf8",
    env: { ...process.env, CODEWHALE_CU_STATE_DIR: stateDir, CODEWHALE_CU_UNBRANDED: "0" },
  });
  assert.equal(runOverrideOff.status, 0, runOverrideOff.stderr);
  assert.equal(JSON.parse(runOverrideOff.stdout).initFlag, false);
});

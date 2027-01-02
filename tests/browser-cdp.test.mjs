// Browser control over CDP, driven by a scripted fake WebSocket: the command
// sequence, receipts, refusals and file output are all verified without a real
// browser. The live path gets its own smoke on a real Chrome.
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { createBrowser, checkBrowserUrl, findBrowserApp, defaultLaunch } from "../src/browser-cdp.mjs";

class FakeWs {
  constructor(script) { this.listeners = {}; this.sent = []; this.script = script; this.closed = false; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  emit(type, event = {}) { for (const fn of this.listeners[type] ?? []) fn(event); }
  close() { if (!this.closed) { this.closed = true; queueMicrotask(() => this.emit("close", {})); } }
  send(raw) {
    const msg = JSON.parse(raw);
    this.sent.push(msg);
    queueMicrotask(() => {
      const respond = this.script[msg.method];
      const result = typeof respond === "function" ? respond(msg.params) : respond;
      if (result === undefined) return; // fire-and-forget (Input domain)
      this.emit("message", { data: JSON.stringify({ id: msg.id, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}), result }) });
    });
  }
  event(method, params, sessionId) { this.emit("message", { data: JSON.stringify({ method, params, sessionId }) }); }
  sentOf(method) { return this.sent.filter((m) => m.method === method); }
}

const pageState = () => ({ url: "about:blank", tabs: ["T1"] });
function defaultScript(page) {
  return {
    "Target.createTarget": () => { const id = `T${page.tabs.length + 1}`; page.tabs.push(id); return { targetId: id }; },
    "Target.attachToTarget": { sessionId: "S1" },
    "Page.enable": {},
    "Page.navigate": (p) => { page.url = p.url; return { frameId: "F1" }; },
    "Target.getTargetInfo": () => ({ targetInfo: { url: page.url, title: `t:${page.url}` } }),
    "Target.getTargets": () => ({ targetInfos: page.tabs.map((id) => ({ type: "page", targetId: id, url: page.url, title: `t:${page.url}` })) }),
    "Target.closeTarget": (p) => { page.tabs = page.tabs.filter((id) => id !== p.targetId); return {}; },
    "Browser.close": (p, m) => (m === undefined ? {} : {}),
    "Page.getLayoutMetrics": { cssLayoutViewport: { clientWidth: 800, clientHeight: 600 }, cssVisualViewport: { scale: 2 } },
    "Page.captureScreenshot": { data: Buffer.from("abc").toString("base64") },
    "DOM.enable": {},
    "DOM.getDocument": { root: { nodeId: 1 } },
    "DOM.querySelector": { nodeId: 7 },
    "DOM.scrollIntoViewIfNeeded": {},
    "DOM.getBoxModel": { model: { content: [10, 20, 30, 20, 30, 40, 10, 40] } },
    "DOM.focus": {},
    "Input.insertText": {},
    "Input.dispatchKeyEvent": {},
    "Input.dispatchMouseEvent": {},
  };
}

function harness(t, { script, connectFailures = 0, stateDir, platform = process.platform } = {}) {
  const dir = stateDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "cu-browser-"));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-browser-rec-"));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(recDir, { recursive: true, force: true }); });
  const prior = process.env.CODEWHALE_CU_STATE_DIR;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  t.after(() => { if (prior === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prior; });
  const page = pageState();
  const sockets = [];
  const launches = [];
  let connects = 0;
  const browser = createBrowser({
    platform,
    findApp: () => "/Applications/Google Chrome.app",
    launch: async ({ profileDir }) => {
      launches.push(profileDir);
      fs.mkdirSync(profileDir, { recursive: true });
      fs.writeFileSync(path.join(profileDir, "DevToolsActivePort"), "4242\n/devtools/browser/test\n");
    },
    connect: async (url) => {
      connects += 1;
      if (connects <= connectFailures) throw Object.assign(new Error("connection refused"), { code: "browser_unavailable" });
      const ws = new FakeWs(script ?? defaultScript(page));
      sockets.push({ url, ws });
      return ws;
    },
    recordingsDir: () => recDir,
  });
  return { browser, sockets, launches, recDir, dir, page };
}

test("browser start launches the self-owned profile and binds one tab per session", async (t) => {
  const { browser, sockets, launches, page } = harness(t);
  const start = await browser.start({});
  assert.equal(start.running, true);
  assert.equal(start.launched, true);
  assert.equal(start.reused, false);
  assert.equal(start.browser, "/Applications/Google Chrome.app");
  assert.equal(start.tab.id, "T1");
  assert.match(start.note, /self-owned profile/);
  assert.equal(launches.length, 1);
  assert.match(sockets[0].url, /^ws:\/\/127\.0\.0\.1:4242\/devtools\/browser\/test$/);
  const ws = sockets[0].ws;
  assert.equal(ws.sentOf("Target.createTarget").length, 0, "adopts the launch's blank tab");
  assert.equal(ws.sentOf("Target.attachToTarget")[0].params.targetId, "T1");
  assert.equal(ws.sentOf("Target.attachToTarget")[0].params.flatten, true);
  page.url = "about:blank";

  const status = await browser.status();
  assert.equal(status.running, true);
  assert.equal(status.tabs.length, 1);
  assert.equal(status.activeTab.id, "T1");
});

test("browser start gives a busy instance a new tab instead of stealing one", async (t) => {
  const h = harness(t);
  h.page.tabs = ["T1", "T2"];
  const start = await h.browser.start({});
  assert.equal(start.tab.id, "T3");
  assert.deepEqual(h.page.tabs, ["T1", "T2", "T3"]);
  assert.equal(h.sockets[0].ws.sentOf("Target.createTarget").length, 1);
});

test("browser navigate waits for load and reports url+title from the target, not from us", async (t) => {
  const { browser, sockets } = harness(t);
  await browser.start({});
  const ws = sockets[0].ws;
  const nav = browser.navigate({ url: "https://example.com" });
  await new Promise((r) => setTimeout(r, 5));
  ws.event("Page.loadEventFired", {}, "S1");
  const receipt = await nav;
  assert.equal(receipt.verified, true);
  assert.equal(receipt.url, "https://example.com/");
  assert.equal(receipt.title, "t:https://example.com/");
  assert.equal(ws.sentOf("Page.navigate")[0].params.url, "https://example.com/");
  assert.equal(ws.sentOf("Page.navigate")[0].sessionId, "S1");
});

test("browser navigate reports a load timeout honestly instead of claiming success", async (t) => {
  const priorTimeout = process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS;
  process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS = "120";
  t.after(() => { if (priorTimeout === undefined) delete process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS; else process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS = priorTimeout; });
  const { browser } = harness(t);
  await browser.start({});
  const receipt = await browser.navigate({ url: "https://slow.test" });
  assert.equal(receipt.action_sent, true);
  assert.equal(receipt.verified, false);
  assert.match(receipt.note, /did not report load completion/);
});

test("browser click resolves a selector through the DOM domain and clicks its box center", async (t) => {
  const { browser, sockets } = harness(t);
  await browser.start({});
  const ws = sockets[0].ws;
  const receipt = await browser.click({ selector: "#go" });
  assert.deepEqual(receipt.point, { x: 20, y: 30 });
  assert.equal(receipt.selector, "#go");
  assert.equal(receipt.pointer_moved, false);
  assert.ok(ws.sentOf("DOM.querySelector").some((m) => m.params.selector === "#go" && m.params.nodeId === 1));
  const clicks = ws.sentOf("Input.dispatchMouseEvent").map((m) => m.params);
  assert.deepEqual(clicks.map((c) => c.type), ["mouseMoved", "mousePressed", "mouseReleased"]);
  assert.ok(clicks.every((c) => c.x === 20 && c.y === 30));
});

test("browser click reports selector_not_found and bad_target for an out-of-viewport point", async (t) => {
  const script = { ...defaultScript(pageState()), "DOM.querySelector": { nodeId: 0 } };
  const { browser } = harness(t, { script });
  await browser.start({});
  await assert.rejects(browser.click({ selector: "#missing" }), (e) => e.code === "selector_not_found" && /#missing/.test(e.message));
  await assert.rejects(browser.click({ point: { x: 900, y: 5 } }), (e) => e.code === "bad_target" && /800x600/.test(e.message));
  await assert.rejects(browser.click({}), (e) => e.code === "bad_args");
});

test("browser type focuses an optional selector, inserts text, and can press Enter", async (t) => {
  const { browser, sockets } = harness(t);
  await browser.start({});
  const ws = sockets[0].ws;
  const receipt = await browser.type({ text: "hi", selector: "#q", enter: true });
  assert.equal(receipt.chars, 2);
  assert.equal(receipt.selector, "#q");
  assert.equal(receipt.entered, true);
  assert.equal(ws.sentOf("DOM.focus")[0].params.nodeId, 7);
  assert.equal(ws.sentOf("Input.insertText")[0].params.text, "hi");
  const keys = ws.sentOf("Input.dispatchKeyEvent").map((m) => m.params);
  assert.deepEqual(keys.map((k) => k.type), ["keyDown", "keyUp"]);
  assert.ok(keys.every((k) => k.key === "Enter" && k.windowsVirtualKeyCode === 13));
  await assert.rejects(browser.type({}), (e) => e.code === "bad_args");
});

test("browser screenshot writes a real file and names the viewport space", async (t) => {
  const { browser, recDir } = harness(t);
  await browser.start({});
  const receipt = await browser.screenshot({});
  assert.ok(fs.existsSync(receipt.file), receipt.file);
  assert.equal(fs.readFileSync(receipt.file, "utf8"), "abc");
  assert.equal(receipt.bytes, 3);
  assert.deepEqual(receipt.viewport, { w: 800, h: 600 });
  assert.equal(receipt.scale, 2);
  assert.equal(receipt.space, "page-viewport");
  assert.match(receipt.file, new RegExp(recDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("browser stop closes this session's tab and the browser only when no tabs remain", async (t) => {
  const { browser, sockets } = harness(t);
  await browser.start({});
  const ws = sockets[0].ws;
  const stop = await browser.stop();
  assert.equal(stop.closed, true);
  assert.equal(stop.browser_closed, true);
  assert.equal(ws.sentOf("Target.closeTarget")[0].params.targetId, "T1");
  assert.equal(ws.sentOf("Browser.close").length, 1);
  assert.equal((await browser.status()).running, false);
});

test("browser stop leaves the shared browser up while other sessions' tabs remain", async (t) => {
  const script = { ...defaultScript(pageState()), "Target.getTargets": { targetInfos: [{ type: "page", targetId: "T2", url: "https://other.test/", title: "other" }] } };
  const { browser, sockets } = harness(t, { script });
  await browser.start({});
  const stop = await browser.stop();
  assert.equal(stop.browser_closed, false);
  assert.match(stop.note, /other sessions remain open/);
  assert.equal(sockets[0].ws.sentOf("Browser.close").length, 0);
});

test("browser reuses a live instance and replaces a stale port file", async (t) => {
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "cu-browser-shared-"));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true }));
  // A stale file must not shadow a fresh launch: the first connect attempt fails.
  const first = harness(t, { stateDir: shared, connectFailures: 1 });
  const profile = path.join(shared, "browser", "profile");
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, "DevToolsActivePort"), "9999\n/devtools/browser/stale\n");
  const start = await first.browser.start({});
  assert.equal(start.launched, true);
  assert.equal(first.launches.length, 1);
  // A second session (fresh bridge) sees the live file and reuses the instance.
  const second = harness(t, { stateDir: shared });
  const reused = await second.browser.start({});
  assert.equal(reused.reused, true);
  assert.equal(reused.launched, false);
  assert.equal(second.launches.length, 0);
});

test("browser refuses before start, on bad urls, and on old runtimes", async (t) => {
  const { browser } = harness(t);
  await assert.rejects(browser.navigate({ url: "https://x.test" }), (e) => e.code === "browser_not_running");
  assert.equal((await browser.status()).running, false);
  await assert.rejects(browser.start({ url: "ftp://x.test" }), (e) => e.code === "bad_args");
  await assert.rejects(browser.start({ url: "javascript:alert(1)" }), (e) => e.code === "bad_args");
  const prior = globalThis.WebSocket;
  globalThis.WebSocket = undefined;
  t.after(() => { globalThis.WebSocket = prior; });
  await assert.rejects(browser.start({}), (e) => e.code === "unsupported_runtime");
});

test("checkBrowserUrl allows http(s) and about:blank only; findBrowserApp honors overrides", () => {
  assert.equal(checkBrowserUrl("https://a.test/x"), "https://a.test/x");
  assert.equal(checkBrowserUrl("http://127.0.0.1:8080/"), "http://127.0.0.1:8080/");
  assert.equal(checkBrowserUrl("about:blank"), "about:blank");
  assert.throws(() => checkBrowserUrl("file:///etc/passwd"), /only http/);
  assert.throws(() => checkBrowserUrl("file:///w/field-guide.html"), /use open_in_app/);
  assert.throws(() => checkBrowserUrl("ftp://a.test/x"), (error) => !/open_in_app/.test(error.message));
  assert.throws(() => checkBrowserUrl("example.com"), /not a URL/);
  assert.throws(() => checkBrowserUrl(""), /need a url/);
  assert.equal(findBrowserApp("darwin", {}, (p) => p === "/Applications/Google Chrome.app"), "/Applications/Google Chrome.app");
  assert.equal(findBrowserApp("darwin", {}, () => false), null);
  assert.equal(findBrowserApp("darwin", { CODEWHALE_CU_BROWSER_APP: "/custom/Chromium.app" }, () => false), "/custom/Chromium.app");
});

test('findBrowserApp uses actual Windows vendor folders and executable names', () => {
  for (const [root, relative] of [
    ['ProgramFiles', 'Google\\Chrome\\Application\\chrome.exe'],
    ['ProgramFiles(x86)', 'Microsoft\\Edge\\Application\\msedge.exe'],
    ['LOCALAPPDATA', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
    ['LOCALAPPDATA', 'Chromium\\Application\\chrome.exe'],
  ]) {
    const expected = `C:\\fixture\\${relative}`;
    assert.equal(findBrowserApp('win32', { [root]: 'C:\\fixture' }, candidate => candidate === expected), expected);
  }
});

test("an unanswered CDP command times out as outcome-unknown and stop still finishes", async (t) => {
  const prior = process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS;
  process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS = "60";
  t.after(() => { if (prior === undefined) delete process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS; else process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS = prior; });
  // An open peer that never answers these commands (a wedged renderer).
  const script = { ...defaultScript(pageState()), "Input.insertText": undefined, "Target.closeTarget": undefined, "Browser.close": undefined };
  const { browser, sockets } = harness(t, { script });
  await browser.start({});
  await assert.rejects(browser.type({ text: "hello" }), (error) => error.code === "timeout" && error.requestDispatched === true && /Input\.insertText/.test(error.message));
  const stopped = await Promise.race([browser.stop(), new Promise((resolve) => setTimeout(() => resolve("hung"), 2_000))]);
  assert.notEqual(stopped, "hung", "stop must not wait forever on an unanswered peer");
  assert.equal(stopped.closed, true);
  assert.equal(sockets[0].ws.sentOf("Target.closeTarget").length, 1);
  assert.equal((await browser.status()).running, false);
});

test("snapshot matches full eligible fields before clipping previews and counting rows", async (t) => {
  const element = (tagName, id, attrs, value = "", type = "") => ({
    tagName, id, type, value,
    getAttribute: (name) => attrs[name] ?? null,
    getBoundingClientRect: () => ({ width: 20, height: 20 }),
  });
  const nodes = [
    element("INPUT", "field", {}, "a".repeat(119) + "🐋suffix", "text"),
    element("A", "docs", { href: "/" + "b".repeat(199) + "suffix" }),
    element("BUTTON", "go", { "aria-label": "c".repeat(80) + "suffix" }),
    element("INPUT", "pw", {}, "private-suffix", "password"),
    element("TEXTAREA", "short", {}, "prefix" + "d".repeat(114)),
  ];
  // Evaluate the actual CDP expression against a small synthetic DOM.
  const script = {
    ...defaultScript(pageState()),
    "Runtime.evaluate": ({ expression }) => {
      const value = runInNewContext(expression, {
        document: {
          querySelectorAll: (s) => s.startsWith("#") ? nodes.filter(n => "#" + n.id === s) : nodes,
          querySelector: () => null,
        },
        CSS: { escape: (id) => id }, getComputedStyle: () => ({}),
        location: { href: "https://example.com" }, window: { innerWidth: 800, innerHeight: 600 },
      });
      return { result: { value } };
    },
  };
  const { browser } = harness(t, { script });
  await browser.start({});
  const hits = await browser.snapshot({ query: "SUFFIX" });
  assert.equal(hits.matched, 3);
  assert.equal(hits.truncated, false);
  assert.deepEqual(hits.elements.map(e => e.truncated_fields), [["value"], ["href"], ["label"]]);
  assert.equal(hits.elements[0].value, "a".repeat(119));
  assert.equal(hits.elements[1].href.length, 200);
  assert.equal(hits.elements[2].label.length, 80);
  const capped = await browser.snapshot({ query: "suffix", limit: 1 });
  assert.equal(capped.matched, 3);
  assert.equal(capped.returned, 1);
  assert.equal(capped.truncated, true);
  assert.equal((await browser.snapshot({ query: "private" })).matched, 0);
  assert.equal((await browser.snapshot({ query: "password" })).elements[0].value, "[redacted]");
  const exact = await browser.snapshot({ query: "prefix" });
  assert.equal(exact.elements[0].value.length, 120);
  assert.equal(exact.elements[0].truncated_fields, undefined);
});

test("browser snapshot reads elements, redacts passwords, honors query/limit/include_text", async (t) => {
  const evals = [];
  const page = pageState();
  page.url = "https://example.com/";
  const fakeElements = [
    { selector: "#email", tag: "input", role: "email", label: "Email", value: "a@b.com" },
    { selector: "#pw", tag: "input", role: "password", label: "Password", value: "[redacted]" },
    { selector: "a.docs", tag: "a", label: "Docs", href: "https://example.com/docs" },
    { selector: "#go", tag: "button", label: "Submit", focused: true },
  ];
  const script = {
    ...defaultScript(page),
    "Runtime.evaluate": (p) => {
      evals.push(p);
      const tail = p.expression.slice(p.expression.lastIndexOf("})(") + 3, -1);
      const [q, cap, wantText] = JSON.parse(`[${tail}]`);
      const needle = q ? q.toLowerCase() : "";
      const filtered = needle ? fakeElements.filter((e) => [e.label, e.value, e.href, e.role, e.tag, e.selector].some((v) => String(v ?? "").toLowerCase().includes(needle))) : fakeElements;
      const elements = filtered.slice(0, cap);
      return {
        result: {
          value: {
            url: "https://example.com/",
            title: "Example",
            viewport: { w: 800, h: 600, scrollX: 0, scrollY: 0, scrollW: 800, scrollH: 1200 },
            elements,
            matched: filtered.length,
            returned: elements.length,
            truncated: filtered.length > elements.length,
            ...(wantText ? { text: "Welcome to Example" } : {}),
          },
        },
      };
    },
  };
  const { browser } = harness(t, { script });
  await browser.start({});
  const full = await browser.snapshot({});
  assert.equal(full.url, "https://example.com/");
  assert.equal(full.elements.length, 4);
  assert.equal(full.elements[1].value, "[redacted]");
  assert.equal(full.elements[2].href, "https://example.com/docs");
  assert.equal(full.text, "Welcome to Example");
  assert.equal(evals[0].returnByValue, true);
  assert.equal(evals[0].awaitPromise, false);

  const narrowed = await browser.snapshot({ query: "submit", limit: 1 });
  assert.equal(narrowed.matched, 1);
  assert.equal(narrowed.elements[0].selector, "#go");
  assert.equal(narrowed.text, undefined);

  const noText = await browser.snapshot({ limit: 2, include_text: false });
  assert.equal(noText.returned, 2);
  assert.equal(noText.truncated, true);
  assert.equal(noText.text, undefined);

  await assert.rejects(browser.snapshot({ limit: 0 }), (e) => e.code === "bad_args");
});

test("browser scroll, key, wait, and type clear work through CDP with validation", async (t) => {
  let pollCount = 0;
  const page = pageState();
  const script = {
    ...defaultScript(page),
    "Page.getLayoutMetrics": () => ({
      cssLayoutViewport: { clientWidth: 800, clientHeight: 600 },
      cssVisualViewport: { scale: 1, pageX: 0, pageY: 360 },
      contentSize: { width: 800, height: 2400 },
    }),
    "Runtime.evaluate": () => {
      pollCount++;
      return {
        result: {
          value: { hasSelector: pollCount >= 2, hasQuery: pollCount >= 2, url: "https://example.com/", title: "Ready" },
        },
      };
    },
  };
  const { browser, sockets } = harness(t, { script });
  await browser.start({});
  const ws = sockets[0].ws;

  const scrolled = await browser.scroll({ direction: "down", amount: 3 });
  assert.equal(scrolled.action_sent, true);
  assert.equal(scrolled.scroll.y, 360);
  const wheel = ws.sentOf("Input.dispatchMouseEvent").find((m) => m.params.type === "mouseWheel");
  assert.deepEqual({ x: wheel.params.x, y: wheel.params.y, deltaX: wheel.params.deltaX, deltaY: wheel.params.deltaY }, { x: 400, y: 300, deltaX: 0, deltaY: 360 });

  await browser.scroll({ direction: "up", amount: 1, selector: "#box" });
  const selWheel = ws.sentOf("Input.dispatchMouseEvent").filter((m) => m.params.type === "mouseWheel").at(-1);
  assert.deepEqual({ x: selWheel.params.x, y: selWheel.params.y, deltaY: selWheel.params.deltaY }, { x: 20, y: 30, deltaY: -120 });
  await assert.rejects(browser.scroll({ direction: "sideways" }), (e) => e.code === "bad_args");

  const keyed = await browser.key({ key: "cmd+a" });
  assert.equal(keyed.action_sent, true);
  const keyEvents = ws.sentOf("Input.dispatchKeyEvent").slice(-2).map((m) => m.params);
  assert.deepEqual(keyEvents.map((k) => k.type), ["keyDown", "keyUp"]);
  assert.equal(keyEvents[0].modifiers, 4);
  assert.equal(keyEvents[0].key, "a");
  await assert.rejects(browser.key({ key: "cmd" }), (e) => e.code === "bad_args");

  const cleared = await browser.type({ text: "new", selector: "#input", clear: true });
  assert.equal(cleared.cleared, true);
  const clearKeys = ws.sentOf("Input.dispatchKeyEvent").slice(-4).map((m) => m.params);
  assert.equal(clearKeys[0].key, "a");
  assert.deepEqual(clearKeys[0].commands, ["selectAll"]);
  assert.equal(clearKeys[2].key, "Backspace");

  const waited = await browser.wait({ selector: "#done", query: "ready", timeout: 2 });
  assert.equal(waited.matched, true);
  assert.equal(waited.polls, 2);

  const absent = await browser.wait({ selector: "#done", state: "absent", timeout: 0.5 });
  assert.equal(absent.matched, false);
  assert.equal(absent.timed_out, true);
});

test("browser type clear and key modifiers adapt cleanly to Windows and Linux", async (t) => {
  for (const platform of ["win32", "linux"]) {
    const page = pageState();
    const { browser, sockets } = harness(t, { platform, script: defaultScript(page) });
    await browser.start({});
    const ws = sockets[0].ws;

    const cleared = await browser.type({ text: "hello", selector: "#input", clear: true });
    assert.equal(cleared.cleared, true);
    const clearKeys = ws.sentOf("Input.dispatchKeyEvent").slice(-4).map((m) => m.params);
    assert.equal(clearKeys[0].modifiers, 2);
    assert.equal(clearKeys[0].key, "a");
    assert.equal(clearKeys[2].key, "Backspace");

    await browser.key({ key: "ctrl+shift+p" });
    const chord = ws.sentOf("Input.dispatchKeyEvent").at(-2).params;
    assert.equal(chord.modifiers, 10);
    assert.equal(chord.key, "p");

    await browser.key({ key: "win+k" });
    const winKey = ws.sentOf("Input.dispatchKeyEvent").at(-2).params;
    assert.equal(winKey.modifiers, 4);
    assert.equal(winKey.key, "k");
  }
});

test("darwin open handoff clean exit waits for DevToolsActivePort while real failures still fail fast", async (t) => {
  const mkChild = () => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.unref = () => {};
    return child;
  };
  let spawned = null;
  const darwinChild = mkChild();
  const darwinHandle = defaultLaunch({
    app: "/Applications/Google Chrome.app",
    profileDir: "/tmp/cu-profile",
    url: "about:blank",
    platform: "darwin",
    spawnProcess: (cmd, args) => { spawned = { cmd, args }; return darwinChild; },
  });
  assert.equal(spawned.cmd, "open");
  assert.equal(darwinHandle.handoff, true);
  darwinChild.emit("exit", 0, null);
  assert.equal(darwinHandle.exit, null);

  const darwinFailChild = mkChild();
  const darwinFailHandle = defaultLaunch({
    app: "/Applications/Missing.app",
    profileDir: "/tmp/cu-profile",
    url: "about:blank",
    platform: "darwin",
    spawnProcess: () => darwinFailChild,
  });
  darwinFailChild.stderr.emit("data", "Unable to find application");
  darwinFailChild.emit("exit", 1, null);
  assert.deepEqual(darwinFailHandle.exit, { code: 1, signal: null });

  const darwinSigChild = mkChild();
  const darwinSigHandle = defaultLaunch({
    app: "/Applications/Google Chrome.app",
    profileDir: "/tmp/cu-profile",
    url: "about:blank",
    platform: "darwin",
    spawnProcess: () => darwinSigChild,
  });
  darwinSigChild.emit("exit", null, "SIGKILL");
  assert.deepEqual(darwinSigHandle.exit, { code: null, signal: "SIGKILL" });

  const darwinErrChild = mkChild();
  const darwinErrHandle = defaultLaunch({
    app: "/Applications/Google Chrome.app",
    profileDir: "/tmp/cu-profile",
    url: "about:blank",
    platform: "darwin",
    spawnProcess: () => darwinErrChild,
  });
  darwinErrChild.emit("error", new Error("spawn open ENOENT"));
  assert.deepEqual(darwinErrHandle.exit, { code: null, signal: null, error: "spawn open ENOENT" });

  const linuxChild = mkChild();
  const linuxHandle = defaultLaunch({
    app: "/usr/bin/chromium",
    profileDir: "/tmp/cu-profile",
    url: "about:blank",
    platform: "linux",
    spawnProcess: () => linuxChild,
  });
  assert.equal(linuxHandle.handoff, false);
  linuxChild.emit("exit", 0, null);
  assert.deepEqual(linuxHandle.exit, { code: 0, signal: null });

  const mkState = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "cu-browser-handoff-"));
    t.after(() => fs.rmSync(d, { recursive: true, force: true }));
    process.env.CODEWHALE_CU_STATE_DIR = d;
    return d;
  };
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-browser-handoff-rec-"));
  t.after(() => fs.rmSync(recDir, { recursive: true, force: true }));
  const prior = process.env.CODEWHALE_CU_STATE_DIR;
  t.after(() => { if (prior === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prior; });

  mkState();
  const page = pageState();
  let launches = 0;
  const darwinBrowser = createBrowser({
    platform: "darwin",
    findApp: () => "/Applications/Google Chrome.app",
    launch: async ({ profileDir }) => {
      launches += 1;
      const handle = { stderr: "", exit: { code: 0, signal: null }, handoff: true };
      setTimeout(() => {
        fs.mkdirSync(profileDir, { recursive: true });
        fs.writeFileSync(path.join(profileDir, "DevToolsActivePort"), "4343\n/devtools/browser/handoff\n");
      }, 350);
      return handle;
    },
    connect: async () => new FakeWs(defaultScript(page)),
    recordingsDir: () => recDir,
  });
  const started = await darwinBrowser.start({});
  assert.equal(started.running, true);
  assert.equal(started.launched, true);
  assert.equal(started.reused, false);
  assert.equal(launches, 1);
  await darwinBrowser.stop();

  mkState();
  const failingDarwin = createBrowser({
    platform: "darwin",
    findApp: () => "/Applications/Missing.app",
    launch: async () => ({ stderr: "Unable to find application", exit: { code: 1, signal: null }, handoff: true }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    failingDarwin.start({}),
    (e) => e.code === "browser_unavailable" && /code 1/.test(e.message) && /Unable to find application/.test(e.message),
  );

  mkState();
  const failingLinux = createBrowser({
    platform: "linux",
    findApp: () => "/usr/bin/chromium",
    launch: async () => ({ stderr: "", exit: { code: 0, signal: null }, handoff: false }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    failingLinux.start({}),
    (e) => e.code === "browser_unavailable" && /code 0/.test(e.message),
  );

  mkState();
  const failingWin = createBrowser({
    platform: "win32",
    findApp: () => "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    launch: async () => ({ stderr: "", exit: { code: 0, signal: null }, handoff: false }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    failingWin.start({}),
    (e) => e.code === "browser_unavailable" && /code 0/.test(e.message),
  );

  mkState();
  const explicitDirectDarwin = createBrowser({
    platform: "darwin",
    findApp: () => "/Applications/Google Chrome.app",
    launch: async () => ({ stderr: "", exit: { code: 0, signal: null }, handoff: false }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    explicitDirectDarwin.start({}),
    (e) => e.code === "browser_unavailable" && /code 0/.test(e.message),
  );

  mkState();
  const signalDarwin = createBrowser({
    platform: "darwin",
    findApp: () => "/Applications/Google Chrome.app",
    launch: async () => ({ stderr: "", exit: { code: null, signal: "SIGKILL" }, handoff: true }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    signalDarwin.start({}),
    (e) => e.code === "browser_unavailable" && /SIGKILL/.test(e.message),
  );

  mkState();
  const spawnErrDarwin = createBrowser({
    platform: "darwin",
    findApp: () => "/Applications/Google Chrome.app",
    launch: async () => ({ stderr: "", exit: { code: null, signal: null, error: "spawn open ENOENT" }, handoff: true }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    spawnErrDarwin.start({}),
    (e) => e.code === "browser_unavailable" && /spawn open ENOENT/.test(e.message),
  );

  mkState();
  const timedOutDarwin = createBrowser({
    platform: "darwin",
    startTimeoutMs: 50,
    findApp: () => "/Applications/Google Chrome.app",
    launch: async () => ({ stderr: "", exit: { code: 0, signal: null }, handoff: true }),
    connect: async () => new FakeWs(defaultScript(pageState())),
    recordingsDir: () => recDir,
  });
  await assert.rejects(
    timedOutDarwin.start({}),
    (e) => e.code === "browser_unavailable" && /debugging endpoint never came up/.test(e.message) && !/code 0/.test(e.message),
  );
});

for (const when of ["start", "navigate"]) {
  test(`a page load that fails before the browser answers ${when} does not crash the process`, async (t) => {
    const unhandled = [];
    const note = (error) => unhandled.push(error);
    process.on("unhandledRejection", note);
    t.after(() => process.off("unhandledRejection", note));
    const { browser, sockets } = harness(t);
    if (when === "navigate") await browser.start({});
    const prior = process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS;
    process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS = "20";
    t.after(() => { if (prior === undefined) delete process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS; else process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS = prior; });
    const send = FakeWs.prototype.send;
    t.after(() => { FakeWs.prototype.send = send; });
    FakeWs.prototype.send = function (raw) {
      if (JSON.parse(raw).method !== "Page.navigate") return send.call(this, raw);
      setTimeout(() => send.call(this, raw), 120);
    };
    const result = await (when === "start" ? browser.start({ url: "https://example.com/" }) : browser.navigate({ url: "https://example.com/" }));
    assert.equal(result.verified, false);
    assert.deepEqual(unhandled, []);
    assert.equal(sockets.length, 1);
  });
}

test("a browser start that fails half way can be started again", async (t) => {
  const prior = process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS;
  process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS = "60";
  t.after(() => { if (prior === undefined) delete process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS; else process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS = prior; });
  const script = defaultScript(pageState());
  const attach = script["Target.attachToTarget"];
  delete script["Target.attachToTarget"];
  const { browser, sockets } = harness(t, { script });
  await assert.rejects(browser.start({}), { code: "timeout" });
  assert.equal((await browser.status()).running, false);
  assert.equal(sockets[0].ws.closed, true);
  script["Target.attachToTarget"] = attach;
  assert.ok((await browser.start({})).tab.id);
  assert.equal((await browser.navigate({ url: "about:blank" })).verified, true);
});

test("start reconnects after the browser quit, and errors name the command that failed", async (t) => {
  const { browser, sockets, page } = harness(t);
  process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS = "50";
  t.after(() => { delete process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS; });
  await browser.start({});
  sockets[0].ws.emit("close", {});
  const again = await browser.start({ url: "https://example.com/" });
  assert.equal(again.running, true);
  assert.equal(sockets.length, 2);
  assert.equal(page.url, "https://example.com/");
  const { ws } = sockets[1];
  const send = ws.send.bind(ws);
  ws.send = (raw) => {
    const msg = JSON.parse(raw);
    if (msg.method !== "DOM.getDocument") return send(raw);
    queueMicrotask(() => ws.emit("message", { data: JSON.stringify({ id: msg.id, error: { code: -32000, message: "broken" } }) }));
  };
  await assert.rejects(browser.click({ selector: "#a" }), { code: "cdp_error", message: "CDP DOM.getDocument failed: broken" });
});

for (const answered of [true, false]) {
  test(`start opens a new tab when its tab closes while loading (navigation ${answered ? "answered" : "unanswered"})`, { timeout: 10_000 }, async (t) => {
    const page = pageState();
    let ws, session = 0, closing = true;
    const { browser, sockets } = harness(t, { script: {
      ...defaultScript(page),
      "Target.attachToTarget": () => ({ sessionId: `S${++session}` }),
      "Page.navigate": (p) => {
        page.url = p.url;
        const first = closing;
        closing = false;
        setTimeout(() => {
          if (!first) return ws.event("Page.loadEventFired", {}, "S2");
          page.tabs = ["OTHER"];
          ws.event("Target.detachedFromTarget", { sessionId: "S1", targetId: "T1" });
        }, 5);
        return first && !answered ? undefined : { frameId: "F1" };
      },
    } });
    await browser.start({});
    ws = sockets[0].ws;
    const started = await browser.start({ url: "https://example.com/" });
    assert.equal(started.reopened_tab, true);
    assert.equal(started.verified, true);
    assert.equal(started.activeTab.id, "T2");
    assert.equal(ws.sentOf("Page.navigate").length, 2);
  });
}

test("start listens for the page load before it navigates, and reopens a tab that closes before that", { timeout: 10_000 }, async (t) => {
  const page = pageState();
  let ws, session = 0, armed = false;
  const { browser, sockets } = harness(t, { script: {
    ...defaultScript(page),
    "Target.attachToTarget": () => ({ sessionId: `S${++session}` }),
    "Page.enable": () => {
      if (!armed) return {};
      armed = false;
      setTimeout(() => {
        page.tabs = ["OTHER"];
        ws.event("Target.detachedFromTarget", { sessionId: "S1", targetId: "T1" });
      }, 5);
      return undefined;
    },
    "Page.navigate": (p) => {
      page.url = p.url;
      if (page.tabs.includes("OTHER")) ws.event("Page.loadEventFired", {}, "S2");
      return { frameId: "F1" };
    },
  } });
  await browser.start({});
  ws = sockets[0].ws;
  armed = true;
  const started = await browser.start({ url: "https://example.com/" });
  assert.equal(started.reopened_tab, true);
  assert.equal(started.verified, true);
  assert.equal(started.activeTab.id, "T2");
});

test("navigate leaves a page that no longer answers without waiting for it", { timeout: 10_000 }, async (t) => {
  const page = pageState();
  let ws, enabled = 0;
  const { browser, sockets } = harness(t, { script: {
    ...defaultScript(page),
    "Page.enable": () => (enabled++ ? undefined : {}),
    "Page.navigate": (p) => {
      page.url = p.url;
      setTimeout(() => ws.event("Page.loadEventFired", {}, "S1"), 5);
      return { frameId: "F1" };
    },
  } });
  await browser.start({});
  ws = sockets[0].ws;
  assert.equal((await browser.navigate({ url: "https://example.com/frozen" })).verified, true);
  assert.equal((await browser.navigate({ url: "https://example.com/next" })).verified, true);
  assert.equal(ws.sentOf("Page.navigate").length, 2);
});

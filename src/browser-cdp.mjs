// Browser control over the Chrome DevTools Protocol (CDP).
//
// A self-owned Chromium-family browser: launch (or reuse) an instance with its
// own --user-data-dir under the state dir and a loopback-only debugging port,
// then speak CDP over the browser WebSocket. The person's own browser profile
// is never attached to, never typed into, and never closed. No screen
// coordinates and no accessibility are involved: page elements are addressed
// by CSS selector through the DOM domain, and coordinate clicks are page
// viewport pixels — a different space from screen points, named differently so
// the two can never be confused.
//
// One tab per computer session; the last session out closes the shared
// browser.
//
// Attach mode (CODEWHALE_CU_BROWSER_ATTACH=/run/cw/cdp.sock, a Codewhale
// Computer): nothing is launched. The plugin connects to the CDP bridge of the
// one Chromium a person also sees on the shared display — NUL-delimited JSON
// over a Unix socket, the --remote-debugging-pipe framing — so the agent's
// navigations appear in that person's window and the tabs they open appear in
// the agent's targets. That browser is never closed and no tab is closed:
// stop only detaches. Node needs a global WebSocket (22+, or 21 with the default-on
// flag); older runtimes refuse with `unsupported_runtime` instead of
// half-working.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import net from "node:net";
import { spawn } from "node:child_process";
import { ExecError, currentSignal } from "./exec.mjs";
import { stateDir } from "./registry.mjs";
import { recordingsDir as defaultRecordingsDir } from "./recordings.mjs";

const APPLICATIONS = ["Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"];
const LINUX_BINARIES = ["google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const badArgs = (message) => Object.assign(new ExecError(message), { code: "bad_args" });

/** Only http(s) and about:blank can be navigated to; everything else is refused. */
export function checkBrowserUrl(url) {
  if (typeof url !== "string" || !url.trim()) throw badArgs("browser navigate/start need a url (http:// or https:// or about:blank)");
  const trimmed = url.trim();
  if (/^about:blank$/i.test(trimmed)) return trimmed;
  let parsed;
  try { parsed = new URL(trimmed); } catch { throw badArgs(`"${trimmed}" is not a URL`); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    // A person asking to "open" a local file wants to see it, not to have
    // this self-owned browser read the disk: point at the route that shows it.
    const hint = parsed.protocol === "file:"
      ? "; to show a workspace file to the person use open_in_app when the Codewhale app offers it, or serve it over http://127.0.0.1"
      : "";
    throw badArgs(`only http(s):// and about:blank URLs can be opened (got "${parsed.protocol}//")${hint}`);
  }
  return parsed.href;
}

/** Locate a Chromium-family browser app or binary; CODEWHALE_CU_BROWSER_APP overrides. */
export function findBrowserApp(platform = process.platform, env = process.env, exists = fs.existsSync) {
  if (env.CODEWHALE_CU_BROWSER_APP) return env.CODEWHALE_CU_BROWSER_APP;
  if (platform === "darwin") {
    for (const name of APPLICATIONS) {
      for (const root of ["/Applications", path.join(os.homedir(), "Applications")]) {
        const candidate = path.posix.join(root, `${name}.app`);
        if (exists(candidate)) return candidate;
      }
    }
    return null;
  }
  if (platform === "win32") {
    const installs = [
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["Chromium", "Application", "chrome.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
      ["Microsoft", "Edge", "Application", "msedge.exe"],
    ];
    for (const relative of installs) {
      for (const root of [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]) {
        if (!root) continue;
        const candidate = path.win32.join(root, ...relative);
        if (exists(candidate)) return candidate;
      }
    }
    return null;
  }
  for (const bin of LINUX_BINARIES) {
    for (const dir of (env.PATH ?? "").split(":")) {
      if (dir && exists(path.join(dir, bin))) return path.join(dir, bin);
    }
  }
  return null;
}

/**
 * Launch detached so the browser is its own process, never a child we must
 * reap. Returns a handle that keeps the tail of its stderr and its exit, so a
 * browser that dies at start can say why instead of timing out silently.
 */
export function defaultLaunch({ app, profileDir, url, platform = process.platform, spawnProcess = spawn }) {
  const flags = ["--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check"];
  const target = url || "about:blank";
  const handoff = platform === "darwin";
  let cmd, args;
  // -n (new instance) matters: without it, `open --args` is ignored whenever
  // the person already has Chrome running — the args never reach a new process.
  if (handoff) { cmd = "open"; args = ["-g", "-n", "-a", app, "--args", ...flags, target]; }
  else { cmd = app; args = [...flags, target]; }
  const child = spawnProcess(cmd, args, { detached: true, stdio: ["ignore", "ignore", "pipe"] });
  const handle = { stderr: "", exit: null, handoff };
  child.stderr.on("data", (chunk) => { handle.stderr = (handle.stderr + chunk).slice(-4000); });
  child.on("error", (error) => { handle.exit = { code: null, signal: null, error: error.message }; });
  child.on("exit", (code, signal) => {
    if (handoff && code === 0 && !signal) return;
    handle.exit = { code, signal };
  });
  child.unref();
  return handle;
}

/**
 * The error for a browser that did not produce a debugging endpoint. Chromium
 * refuses to run as root without --no-sandbox; Codewhale does not add that
 * flag, so that case names the two supported ways forward instead.
 */
export function browserStartFailure(handle, profileDir) {
  const tail = handle?.stderr ?? "";
  if (/Running as root without --no-sandbox/.test(tail)) {
    return Object.assign(new ExecError("Chromium refused to start because it runs as root without its sandbox. Codewhale does not disable the sandbox. Run the Computer Use server as a non-root user, or set CODEWHALE_CU_BROWSER_APP to a launcher you control that supplies the flags you accept."), { code: "browser_unavailable" });
  }
  const exit = handle?.exit
    ? `the browser exited before it opened its debugging endpoint (${handle.exit.error ?? `code ${handle.exit.code ?? "none"}${handle.exit.signal ? `, signal ${handle.exit.signal}` : ""}`})`
    : "the browser started but its debugging endpoint never came up";
  const detail = tail.trim().split("\n").slice(-2).join(" | ").slice(-300);
  return Object.assign(new ExecError(`${exit} (profile ${profileDir})${detail ? `: ${detail}` : ""}`), { code: "browser_unavailable" });
}

/** The CDP bridge socket to attach to, or null for launch mode. */
export function attachSocket(env = process.env) {
  const value = env.CODEWHALE_CU_BROWSER_ATTACH;
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Connect to a NUL-framed CDP Unix socket and expose the small WebSocket-like
 * surface makeChannel uses (addEventListener message/close/error, send, close).
 * The bridge admits one client; a second gets `{"error":"cdp_busy"}` and EOF,
 * surfaced as `closeReason`.
 */
export function connectPipeSocket(socketPath, { timeoutMs = 8_000, createConnection = net.createConnection } = {}) {
  return new Promise((resolve, reject) => {
    const listeners = { message: [], close: [], error: [] };
    const emit = (type, event) => { for (const entry of [...listeners[type]]) { if (entry.once) listeners[type] = listeners[type].filter((e) => e !== entry); entry.fn(event); } };
    let inbuf = Buffer.alloc(0);
    let opened = false;
    let closed = false;
    const ws = {
      closeReason: null,
      addEventListener(type, fn, opts) { listeners[type]?.push({ fn, once: !!opts?.once }); },
      send(text) { if (!closed) sock.write(`${text}\0`); },
      close() { if (closed) return; closed = true; sock.destroy(); emit("close", {}); },
    };
    const sock = createConnection(socketPath);
    const timer = setTimeout(() => {
      sock.destroy();
      reject(Object.assign(new ExecError(`the CDP bridge at ${socketPath} did not accept within ${timeoutMs}ms`), { code: "browser_unavailable" }));
    }, timeoutMs);
    sock.on("connect", () => { opened = true; clearTimeout(timer); resolve(ws); });
    sock.on("data", (chunk) => {
      inbuf = Buffer.concat([inbuf, chunk]);
      let i;
      while ((i = inbuf.indexOf(0)) >= 0) {
        const text = inbuf.subarray(0, i).toString("utf8");
        inbuf = inbuf.subarray(i + 1);
        if (text.startsWith("{\"error\"")) {
          try { ws.closeReason = JSON.parse(text).error ?? ws.closeReason; } catch {}
          continue;
        }
        emit("message", { data: text });
      }
    });
    sock.on("error", (error) => {
      if (!opened) {
        clearTimeout(timer);
        const denied = error?.code === "EACCES";
        reject(Object.assign(new ExecError(denied
          ? `permission denied on the CDP bridge ${socketPath} — only the Engine's user may attach to the shared browser`
          : `cannot reach the CDP bridge at ${socketPath} (${error?.code ?? error?.message}) — is the chrome service running?`), { code: "browser_unavailable" }));
        return;
      }
      emit("error", error);
    });
    sock.on("close", () => { if (!closed) { closed = true; emit("close", {}); } });
  });
}

/**
 * Open the CDP WebSocket. Injectable: tests supply a fake ws-like object so
 * the command sequence is verifiable without a browser.
 */
export function defaultConnect(url, { timeoutMs = 8_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket === "undefined") {
      reject(Object.assign(new ExecError("browser actions need a Node runtime with a global WebSocket (22+); this runtime does not have one"), { code: "unsupported_runtime" }));
      return;
    }
    let ws;
    try { ws = new WebSocket(url); } catch (error) {
      reject(Object.assign(new ExecError(`cannot open a CDP socket at ${url}: ${error.message}`), { code: "browser_unavailable" }));
      return;
    }
    const timer = setTimeout(() => {
      try { ws.close(); } catch {}
      reject(Object.assign(new ExecError(`the CDP socket at ${url} did not open within ${timeoutMs}ms`), { code: "browser_unavailable" }));
    }, timeoutMs);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(ws); }, { once: true });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(Object.assign(new ExecError(`the CDP socket at ${url} refused the connection`), { code: "browser_unavailable" }));
    }, { once: true });
  });
}

/** Per-command CDP reply deadline; teardown uses its own shorter bound. */
const commandTimeoutMs = () => Number(process.env.CODEWHALE_CU_BROWSER_COMMAND_TIMEOUT_MS) || 30_000;
// Teardown ignores the (possibly already cancelled) request signal and gives
// an unanswered peer at most three seconds per command.
const teardown = () => ({ timeoutMs: Math.min(3_000, commandTimeoutMs()), signal: null });

const FOCUSED_IN = "(root) => { let el = root.activeElement; while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement; return el ?? null; }";

const CONTROL_NAMES = `function (mode, chord) {
  const BUTTON = 'button, summary, input, [role="button"]';
  const PRESSABLE = BUTTON + ', a[href], area[href], option, label, select, textarea, [role="link"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="treeitem"], [onclick]';
  const OUTER = 'button, a[href], label, [role="button"], [role="link"]';
  const clean = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
  const tagOf = (el) => String(el.tagName ?? "").toLowerCase();
  const typeOf = (el) => tagOf(el) === "input" ? String(el.type ?? "text").toLowerCase() : "";
  const takesText = (el) => el.isContentEditable === true || tagOf(el) === "textarea" || tagOf(el) === "select"
    || (tagOf(el) === "input" && !["button", "submit", "reset", "image", "checkbox", "radio", "file", "color"].includes(typeOf(el)));
  const ownText = (el) => el.nodeType === 3 ? el.data : el.nodeType !== 1 ? "" : typeof el.innerText === "string" ? el.innerText : el.textContent;
  const textOf = (el) => clean([ownText(el), ...[...(el.querySelectorAll?.("slot") ?? [])].slice(0, 20).flatMap((slot) => slot.assignedNodes({ flatten: true })).map(ownText)].join(" "));
  const parentOf = (el) => el.assignedSlot ?? el.parentElement ?? el.getRootNode().host ?? null;
  const namesOf = (el, limit = el.matches(BUTTON) ? 240 : 80) => {
    const root = el.getRootNode();
    const refs = String(el.getAttribute("aria-labelledby") ?? "").split(/\\s+/).filter(Boolean).map((id) => root.getElementById?.(id)).filter(Boolean);
    const type = typeOf(el);
    return [
      refs.map(textOf).join(" "), el.getAttribute("aria-label"),
      ["button", "submit", "reset"].includes(type) ? el.value || (type === "submit" ? "Submit" : "") : "",
      ...[...(el.labels ?? [])].map(textOf), textOf(el), el.getAttribute("alt"),
      ...[...el.querySelectorAll("img[alt], svg title")].slice(0, 5).map((img) => img.getAttribute("alt") ?? img.textContent),
      el.getAttribute("title"),
    ].map(clean).filter((name) => name && name.length <= limit);
  };
  const plain = (start) => {
    const names = [];
    for (let el = start; el && !["html", "body"].includes(tagOf(el)); el = parentOf(el)) {
      const text = textOf(el);
      if (text.length > 60 || /\\.$/.test(text)) break;
      names.push(...namesOf(el, 60));
      const outer = parentOf(el);
      if (!outer) break;
      if (textOf(outer) !== text && getComputedStyle(outer).cursor !== "pointer") break;
    }
    return names;
  };
  const pressed = (start) => {
    let nearest = start;
    while (nearest && !nearest.matches(PRESSABLE)) nearest = parentOf(nearest);
    if (!nearest) return plain(start);
    const control = tagOf(nearest) === "label" ? nearest.control ?? null : nearest;
    if (control && takesText(control)) return [];
    const names = [...namesOf(nearest), ...(control && control !== nearest ? namesOf(control) : [])];
    if (!nearest.matches(BUTTON)) names.push(...plain(start));
    const root = nearest.getRootNode();
    if (root.host && root.querySelectorAll('button, a[href], [role="button"]').length === 1) names.push(...namesOf(root.host, 80));
    for (let el = parentOf(nearest); el; el = parentOf(el)) if (el.matches(OUTER)) names.push(...namesOf(el, 80));
    return names;
  };
  const submits = (el) => {
    const form = el.form ?? el.closest("form");
    if (!form) return [];
    const images = [...form.getRootNode().querySelectorAll('input[type="image"]')].filter((image) => image.form === form);
    const [button] = [...form.elements, ...images].filter((item) => ["submit", "image"].includes(String(item.type ?? "").toLowerCase()))
      .sort((one, other) => one.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    return button ? namesOf(button) : [];
  };
  const el = this.nodeType === 1 ? this : this.parentElement ?? this.getRootNode().host ?? null;
  let names = [];
  if (el && mode === "point") names = pressed(el);
  else if (el && !["html", "body", "iframe", "frame"].includes(tagOf(el))) {
    if (mode === "space") names = takesText(el) ? [] : pressed(el);
    else if (tagOf(el) === "textarea" || el.isContentEditable === true) names = chord ? submits(el) : [];
    else if (takesText(el) || ["checkbox", "radio"].includes(typeOf(el))) names = submits(el);
    else names = pressed(el);
  }
  return [...new Set(names)].slice(0, 40);
}`;

/** id-matched JSON-RPC over the WebSocket, plus CDP event fan-out. */
export function makeChannel(ws) {
  let nextId = 0;
  const pending = new Map();
  const listeners = new Map();
  let closed = false;
  const tabClosed = (extra) => Object.assign(new ExecError("the tab this session was using was closed — run browser {action:\"start\"} to open a new one"), { code: "browser_tab_closed", ...extra });
  const failAll = (reason) => {
    closed = true;
    for (const entry of [...pending.values()]) entry.reject(Object.assign(new ExecError(reason), { code: "browser_not_running" }));
    pending.clear();
  };
  ws.addEventListener("message", (event) => {
    let msg;
    try { msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data)); } catch { return; }
    if (msg.id != null && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error && entry.inPage && /Session with given id not found/i.test(String(msg.error.message))) entry.reject(tabClosed({ cdp: msg.error }));
      else if (msg.error) entry.reject(Object.assign(new ExecError(`CDP ${entry.method} failed: ${msg.error.message}`), { code: "cdp_error", cdp: msg.error }));
      else entry.resolve(msg.result ?? {});
      return;
    }
    if (msg.method === "Target.detachedFromTarget" && msg.params?.sessionId) {
      for (const entry of [...pending.values()]) if (entry.sessionId === msg.params.sessionId) entry.reject(tabClosed({ requestDispatched: true }));
    }
    if (msg.method) for (const fn of listeners.get(msg.method) ?? []) fn(msg);
  });
  ws.addEventListener("close", () => failAll("the browser closed the CDP connection"));
  ws.addEventListener("error", () => {});
  return {
    get alive() { return !closed; },
    on(method, handler) {
      listeners.set(method, [...(listeners.get(method) ?? []), handler]);
      return () => listeners.set(method, (listeners.get(method) ?? []).filter(fn => fn !== handler));
    },
    /**
     * One CDP command. Bounded: a peer that keeps the socket open but never
     * answers must not hang the request (or a stop/teardown awaiting it)
     * forever. After the command is written its effect is unknown, so a
     * timeout or cancel carries requestDispatched; a late reply is dropped.
     */
    send(method, params = {}, sessionId, { timeoutMs = commandTimeoutMs(), signal = currentSignal() } = {}) {
      if (closed) return Promise.reject(Object.assign(new ExecError("the browser is no longer reachable (CDP connection closed)"), { code: "browser_not_running" }));
      if (signal?.aborted) return Promise.reject(Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" }));
      return new Promise((resolve, reject) => {
        const id = ++nextId;
        let timer = null;
        const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); pending.delete(id); };
        const onAbort = () => { finish(); reject(Object.assign(new ExecError("computer request cancelled"), { code: "cancelled", requestDispatched: true })); };
        pending.set(id, {
          method, sessionId, inPage: Boolean(sessionId),
          resolve: (value) => { finish(); resolve(value); },
          reject: (error) => { finish(); reject(error); },
        });
        timer = setTimeout(() => {
          finish();
          reject(Object.assign(new ExecError(`CDP ${method} got no reply within ${timeoutMs}ms`), { code: "timeout", requestDispatched: true }));
        }, timeoutMs);
        signal?.addEventListener("abort", onAbort, { once: true });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    },
    waitFor(method, { sessionId, timeoutMs = 15_000 } = {}) {
      return new Promise((resolve, reject) => {
        const signal = currentSignal();
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const list = listeners.get(method) ?? [];
          listeners.set(method, list.filter((fn) => fn !== handler));
          stopWatching();
        };
        const onAbort = () => { done(); reject(Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" })); };
        const handler = (msg) => {
          if (sessionId && msg.sessionId !== sessionId) return;
          done();
          resolve(msg.params ?? {});
        };
        const stopWatching = sessionId ? this.on("Target.detachedFromTarget", (msg) => {
          if (msg.params?.sessionId !== sessionId) return;
          done();
          reject(tabClosed());
        }) : () => {};
        const timer = setTimeout(() => {
          done();
          reject(Object.assign(new ExecError(`timed out waiting for ${method}`), { code: "timeout" }));
        }, timeoutMs);
        if (signal?.aborted) { onAbort(); return; }
        signal?.addEventListener("abort", onAbort, { once: true });
        listeners.set(method, [...(listeners.get(method) ?? []), handler]);
      });
    },
    close() { closed = true; try { ws.close(); } catch {} },
  };
}

// Desktop backends share this mapping. Only their session teardown calls close().
export function browserMethods(browser) {
  return {
    browser_start: browser.start,
    browser_status: browser.status,
    browser_navigate: browser.navigate,
    browser_snapshot: browser.snapshot,
    browser_click: browser.click,
    browser_control: browser.control,
    browser_type: browser.type,
    browser_key: browser.key,
    browser_scroll: browser.scroll,
    browser_wait: browser.wait,
    browser_screenshot: browser.screenshot,
    browser_stop: browser.stop,
  };
}

/**
 * The browser bridge. One instance per backend (per computer session).
 * Exposes browser_start / browser_status / browser_navigate / browser_click /
 * browser_type / browser_screenshot / browser_stop plus close() for the
 * session teardown hook.
 */
export function createBrowser({
  connect = defaultConnect,
  launch = defaultLaunch,
  findApp = findBrowserApp,
  recordingsDir = defaultRecordingsDir,
  platform = process.platform,
  attach = attachSocket(),
  connectAttach = connectPipeSocket,
  startTimeoutMs = 20_000,
} = {}) {
  const state = { channel: null, port: null, profileDir: null, app: null, targetId: null, sessionId: null, pageEnabled: false, domEnabled: false, attached: false, product: null, closeReason: null };

  const profileDir = () => path.join(stateDir(), "browser", "profile");
  const loadTimeout = () => Number(process.env.CODEWHALE_CU_BROWSER_LOAD_TIMEOUT_MS) || 15_000;
  const requireRunning = () => {
    if (!state.channel) throw Object.assign(new ExecError("no browser for this session yet — run browser {action:\"start\"} first"), { code: "browser_not_running" });
  };
  async function targetInfo(targetId) {
    const { targetInfo: info } = await state.channel.send("Target.getTargetInfo", { targetId });
    return { url: info?.url ?? "", title: info?.title ?? "" };
  }
  async function activeTab(tabs) {
    if (!tabs.some((t) => t.targetId === state.targetId)) return null;
    try { return { id: state.targetId, ...(await targetInfo(state.targetId)) }; } catch (error) {
      if (error?.code === "cdp_error") return null;
      throw error;
    }
  }
  async function listTabs(options) {
    const { targetInfos } = await state.channel.send("Target.getTargets", {}, undefined, options);
    return (targetInfos ?? []).filter((t) => t.type === "page");
  }
  async function ensureDom() {
    if (!state.domEnabled) { await state.channel.send("DOM.enable", {}, state.sessionId); state.domEnabled = true; }
  }
  async function resolveNode(selector) {
    if (typeof selector !== "string" || !selector.trim()) throw badArgs("selector must be a non-empty CSS selector");
    await ensureDom();
    const { root } = await state.channel.send("DOM.getDocument", { depth: 0 }, state.sessionId);
    const { nodeId } = await state.channel.send("DOM.querySelector", { nodeId: root.nodeId, selector }, state.sessionId);
    if (!nodeId) throw Object.assign(new ExecError(`no element on this page matches ${JSON.stringify(selector)}`), { code: "selector_not_found" });
    return nodeId;
  }
  async function viewport(options) {
    const metrics = await state.channel.send("Page.getLayoutMetrics", {}, state.sessionId, options);
    const vp = metrics.cssLayoutViewport ?? {};
    return { w: vp.clientWidth ?? 0, h: vp.clientHeight ?? 0, scale: metrics.cssVisualViewport?.scale ?? 1, metrics };
  }
  async function mousePoint(x, y) {
    for (const [type, extra] of [["mouseMoved", {}], ["mousePressed", { button: "left", clickCount: 1, buttons: 1 }], ["mouseReleased", { button: "left", clickCount: 1, buttons: 0 }]]) {
      await state.channel.send("Input.dispatchMouseEvent", { type, x, y, ...extra }, state.sessionId);
    }
  }
  async function waitLoad(timeoutMs) {
    if (!state.pageEnabled) {
      try { await state.channel.send("Page.enable", {}, state.sessionId); state.pageEnabled = true; }
      catch (error) { if (error?.code === "browser_tab_closed") throw error; }
    }
    const promise = state.channel.waitFor("Page.loadEventFired", { sessionId: state.sessionId, timeoutMs });
    promise.catch(() => {});
    return { promise };
  }
  async function bindTab(url, reused, { adopt = true } = {}) {
    // A fresh launch already came with one about:blank tab — adopt it instead
    // of stacking a second tab that nothing will ever close. A single
    // leftover blank tab (a dead session's) is adopted too; visible tabs are
    // never stolen (an instance with real tabs gets a new tab of this
    // session's own).
    const tabs = await listTabs();
    let targetId = null;
    if (adopt && tabs.length === 1 && (!reused || tabs[0].url === "about:blank")) targetId = tabs[0].targetId;
    if (!targetId) ({ targetId } = await state.channel.send("Target.createTarget", { url: "about:blank", ...(tabs.length ? {} : { newWindow: true }) }));
    const { sessionId } = await state.channel.send("Target.attachToTarget", { targetId, flatten: true });
    state.targetId = targetId;
    state.sessionId = sessionId;
    state.pageEnabled = false;
    state.domEnabled = false;
    let verified = true;
    if (url && url !== "about:blank") {
      const { promise: load } = await waitLoad(loadTimeout());
      await state.channel.send("Page.navigate", { url }, sessionId);
      verified = await load.then(() => true).catch(() => false);
    }
    return { verified };
  }

  /**
   * Attach mode: bind to a requested tab, or adopt a lone blank tab, or open
   * a new foreground tab in the person's window — and bring it to the front so
   * what the agent does is visible. A person's open tab is only taken when
   * named explicitly with `tab`.
   */
  async function bindSharedTab(url, tab, { adopt = true } = {}) {
    const tabs = await listTabs();
    let targetId = null;
    if (tab != null) {
      if (!tabs.some((t) => t.targetId === tab)) throw Object.assign(new ExecError(`no tab ${JSON.stringify(tab)} in the shared browser — browser {action:"status"} lists them`), { code: "bad_target" });
      targetId = tab;
    } else if (adopt && tabs.length === 1 && /^(about:blank|chrome:\/\/newtab\/?|chrome:\/\/new-tab-page\/?)$/.test(tabs[0].url ?? "")) {
      targetId = tabs[0].targetId;
    } else {
      ({ targetId } = await state.channel.send("Target.createTarget", { url: "about:blank", background: false }));
    }
    const { sessionId } = await state.channel.send("Target.attachToTarget", { targetId, flatten: true });
    await state.channel.send("Target.activateTarget", { targetId }).catch(() => {});
    state.targetId = targetId;
    state.sessionId = sessionId;
    state.pageEnabled = false;
    state.domEnabled = false;
    let verified = true;
    if (url && url !== "about:blank") {
      const { promise: load } = await waitLoad(loadTimeout());
      await state.channel.send("Page.navigate", { url }, sessionId);
      verified = await load.then(() => true).catch(() => false);
    }
    return { verified, adopted: tab != null || targetId !== null && tabs.some((t) => t.targetId === targetId) };
  }

  async function startAttached(target, tab) {
    const ws = await connectAttach(attach);
    state.channel = makeChannel(ws);
    state.attached = true;
    state.app = `attached:${attach}`;
    try {
      const version = await state.channel.send("Browser.getVersion", {});
      state.product = version.product ?? null;
      const { verified, adopted } = await bindSharedTab(target, tab);
      const info = await targetInfo(state.targetId);
      return {
        running: true, attached: true, launched: false, shared: true, browser: state.product, socket: attach,
        tab: { id: state.targetId, url: info.url, title: info.title }, adopted_tab: adopted, verified,
        note: "attached to the computer's shared browser: the person watching sees this tab, and tabs they open appear in browser status. Stop only detaches.",
      };
    } catch (error) {
      const reason = ws.closeReason;
      state.channel?.close();
      state.channel = null; state.attached = false; state.targetId = null; state.sessionId = null;
      if (reason === "cdp_busy") throw Object.assign(new ExecError(`the shared browser's CDP bridge (${attach}) already has a client — only one controller may attach at a time`), { code: "browser_busy" });
      throw error;
    }
  }

  async function locate({ selector, point }) {
    let where;
    if (typeof selector === "string" && selector.trim()) {
      const nodeId = await resolveNode(selector);
      await state.channel.send("DOM.scrollIntoViewIfNeeded", { nodeId }, state.sessionId);
      const { model } = await state.channel.send("DOM.getBoxModel", { nodeId }, state.sessionId);
      const quad = model.content;
      where = { x: Math.round((quad[0] + quad[2] + quad[4] + quad[6]) / 4), y: Math.round((quad[1] + quad[3] + quad[5] + quad[7]) / 4), selector };
      const hitTestOpts = { timeoutMs: Math.min(500, commandTimeoutMs()) };
      let vp = null;
      try { vp = await viewport(hitTestOpts); } catch (err) {
        if (err?.code === "cancelled") throw err;
      }
      if (vp && (where.x < 0 || where.y < 0 || (vp.w > 0 && where.x >= vp.w) || (vp.h > 0 && where.y >= vp.h))) {
        throw Object.assign(
          new ExecError(`element ${JSON.stringify(selector)} resolved to (${where.x}, ${where.y}), outside the page viewport (${vp.w}x${vp.h} CSS px)`),
          { code: "outside_viewport", extra: { point: { x: where.x, y: where.y }, viewport: { w: vp.w, h: vp.h }, selector } },
        );
      }
      let objectId = null;
      try {
        const resolved = await state.channel.send("DOM.resolveNode", { nodeId }, state.sessionId, hitTestOpts);
        objectId = resolved?.object?.objectId ?? null;
      } catch (err) {
        if (err?.code === "cancelled") throw err;
      }
      if (objectId) {
        let hitCheck = null;
        try {
          const evalRes = await state.channel.send("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: `function(x, y) {
              const hit = document.elementFromPoint(x, y);
              if (!hit) return { covered: false };
              if (hit === this || (typeof this.contains === "function" && this.contains(hit)) || (typeof hit.contains === "function" && hit.contains(this))) return { covered: false };
              let host = typeof this.getRootNode === "function" ? this.getRootNode().host : null;
              while (host) {
                if (host === hit || (typeof host.contains === "function" && host.contains(hit)) || (typeof hit.contains === "function" && hit.contains(host))) return { covered: false };
                host = typeof host.getRootNode === "function" ? host.getRootNode().host : null;
              }
              const tag = (hit.tagName || "").toLowerCase();
              const id = hit.id ? "#" + hit.id : "";
              const cls = typeof hit.className === "string" && hit.className.trim()
                ? "." + hit.className.trim().split(/\\s+/).slice(0, 2).join(".")
                : "";
              const role = hit.getAttribute ? hit.getAttribute("role") : null;
              const label = (hit.getAttribute && hit.getAttribute("aria-label")) || (hit.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 60);
              const desc = (tag || "element") + id + cls + (role ? '[role="' + role + '"]' : "") + (label ? ' "' + label + '"' : "");
              return { covered: true, covered_by: desc };
            }`,
            arguments: [{ value: where.x }, { value: where.y }],
            returnByValue: true,
            awaitPromise: false,
          }, state.sessionId, hitTestOpts);
          if (!evalRes?.exceptionDetails) hitCheck = evalRes?.result?.value ?? null;
        } catch (err) {
          if (err?.code === "cancelled") throw err;
        }
        if (hitCheck?.covered === true) {
          const desc = (typeof hitCheck.covered_by === "string" && hitCheck.covered_by)
            || (typeof hitCheck.desc === "string" && hitCheck.desc)
            || "another element";
          throw Object.assign(
            new ExecError(`element ${JSON.stringify(selector)} at (${where.x}, ${where.y}) is covered by ${desc}`),
            { code: "covered", extra: { covered_by: desc, point: { x: where.x, y: where.y }, selector } },
          );
        }
      }
    } else if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) {
      const vp = await viewport();
      if (point.x < 0 || point.y < 0 || (vp.w && point.x >= vp.w) || (vp.h && point.y >= vp.h)) {
        throw Object.assign(new ExecError(`(${point.x}, ${point.y}) is outside the page viewport (${vp.w}x${vp.h} CSS px) — browser {action:\"screenshot\"} shows this space`), { code: "bad_target" });
      }
      where = { x: point.x, y: point.y };
    } else {
      throw badArgs("browser click needs selector (CSS) or point {x,y} (page viewport pixels)");
    }
    return where;
  }

  async function pseudoOwner(send, backendNodeId) {
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
    const open = [[root, root.backendNodeId]];
    while (open.length) {
      const [node, owner] = open.pop();
      if (node.backendNodeId === backendNodeId) return owner;
      for (const pseudo of node.pseudoElements ?? []) open.push([pseudo, owner]);
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) open.push([child, node.pseudoType ? owner : child.backendNodeId]);
    }
    return null;
  }

  async function pressedOnPage({ mode, point, selector, chord }) {
    const attachedFrames = [];
    let sessionId = state.sessionId, contextId;
    const send = (method, params = {}) => state.channel.send(method, params, sessionId);
    const read = (res) => {
      if (res.exceptionDetails || !res.result) throw Object.assign(new ExecError("the control this would press could not be read, so nothing was sent — take a browser snapshot and try again"), { code: "focused_control_unknown" });
      return res.result;
    };
    const evaluate = async (expression, returnByValue = true) => read(await send("Runtime.evaluate", { expression, returnByValue, ...(contextId ? { contextId } : {}) }));
    const callOn = async (objectId, functionDeclaration, args = [], returnByValue = true) => read(await send("Runtime.callFunctionOn", { objectId, functionDeclaration, arguments: args.map((value) => ({ value })), returnByValue }));
    try {
      const enter = async (frameId) => { ({ executionContextId: contextId } = await send("Page.createIsolatedWorld", { frameId })); };
      const { frameTree } = await send("Page.getFrameTree");
      let rootFrame = frameTree.frame.id;
      await enter(rootFrame);
      const { value: url } = await evaluate("location.href");
      let objectId;
      for (let depth = 0; depth < 10; depth++) {
        if (mode === "point") {
          await send("DOM.enable");
          const { value: scrolled } = await evaluate("[scrollX, scrollY]");
          let backendNodeId, frameId;
          try { ({ backendNodeId, frameId } = await send("DOM.getNodeForLocation", { x: Math.floor(point.x + scrolled[0]), y: Math.floor(point.y + scrolled[1]) })); }
          catch (error) {
            if (error?.code === "cdp_error" && /No node found/i.test(error.message)) return { names: [], url };
            throw error;
          }
          const { node: hit } = await send("DOM.describeNode", { backendNodeId });
          if (hit.pseudoType) backendNodeId = await pseudoOwner(send, backendNodeId);
          if (!backendNodeId) return { names: [], url };
          if (frameId && frameId !== rootFrame) await enter(frameId);
          ({ object: { objectId } } = await send("DOM.resolveNode", { backendNodeId, executionContextId: contextId }));
        } else if (!objectId) {
          ({ objectId } = await evaluate(depth === 0 && selector ? `document.querySelector(${JSON.stringify(selector)})` : `(${FOCUSED_IN})(document)`, false));
        }
        if (!objectId) return { names: [], url };
        const { node } = await send("DOM.describeNode", { objectId, depth: 1, pierce: true });
        const closed = mode === "point" ? null : node.shadowRoots?.find((root) => root.shadowRootType === "closed");
        if (closed) {
          const { object } = await send("DOM.resolveNode", { backendNodeId: closed.backendNodeId, executionContextId: contextId });
          const { objectId: inner } = await callOn(object.objectId, `function () { return (${FOCUSED_IN})(this); }`, [], false);
          if (inner) { objectId = inner; continue; }
        }
        if (node.frameId && /^I?FRAME$/i.test(node.nodeName)) {
          const { targetInfos } = await state.channel.send("Target.getTargets", { filter: [{ type: "iframe", exclude: false }] });
          if ((targetInfos ?? []).some((target) => target.targetId === node.frameId)) {
            if (mode === "point") {
              const { model: { content: [ax, ay, bx, by, , , dx, dy] } } = await send("DOM.getBoxModel", { objectId });
              const { value: [width, height] } = await callOn(objectId, "function () { const css = getComputedStyle(this), px = (name) => parseFloat(css[name]) || 0; return [this.clientWidth - px('paddingLeft') - px('paddingRight'), this.clientHeight - px('paddingTop') - px('paddingBottom')]; }");
              const [ux, uy, vx, vy, px, py] = [bx - ax, by - ay, dx - ax, dy - ay, point.x - ax, point.y - ay];
              const area = ux * vy - uy * vx;
              if (!area) return { names: [], url };
              point = { x: ((px * vy - py * vx) / area) * width, y: ((ux * py - uy * px) / area) * height };
              if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) return { names: [], url };
            }
            ({ sessionId } = await state.channel.send("Target.attachToTarget", { targetId: node.frameId, flatten: true }));
            attachedFrames.push(sessionId);
            rootFrame = node.frameId;
            await enter(rootFrame);
          } else if (mode === "point") return { names: [], url };
          else await enter(node.frameId);
          objectId = undefined;
          continue;
        }
        const { value: names } = await callOn(objectId, CONTROL_NAMES, [mode, chord === true]);
        if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) read({});
        return { names, url };
      }
      return { names: [], url };
    } finally {
      for (const id of attachedFrames) await state.channel?.send("Target.detachFromTarget", { sessionId: id }).catch(() => {});
    }
  }

  async function tabIsOpen() {
    if (!state.channel?.alive) return false;
    return (await listTabs()).some((t) => t.targetId === state.targetId);
  }

  const api = {
    async start({ url, tab } = {}) {
      const target = url ? checkBrowserUrl(url) : "about:blank";
      if (state.channel && !state.channel.alive) {
        state.channel.close();
        state.channel = null; state.targetId = null; state.sessionId = null; state.pageEnabled = false; state.domEnabled = false; state.attached = false;
      }
      if (state.channel) {
        const reopen = async () => {
          const { verified } = state.attached ? await bindSharedTab(target, null, { adopt: false }) : await bindTab(target, true, { adopt: false });
          return { ...(await this.status()), already_running: true, reopened_tab: true, verified, note: "the tab this session was using had been closed, so a new one was opened" };
        };
        if (!(state.attached && tab != null) && !(await tabIsOpen())) return reopen();
        if (state.attached && tab != null && (tab !== state.targetId || !(await tabIsOpen()))) {
          const previous = state.sessionId;
          let verified;
          try { ({ verified } = await bindSharedTab(target, tab)); }
          finally {
            if (state.sessionId !== previous) await state.channel?.send("Target.detachFromTarget", { sessionId: previous }).catch(() => {});
          }
          return { ...(await this.status()), switched_tab: true, verified };
        }
        if (url) {
          try { await this.navigate({ url: target }); } catch (error) {
            if (error?.code !== "browser_tab_closed" && await tabIsOpen()) throw error;
            return reopen();
          }
        }
        return { ...(await this.status()), already_running: true };
      }
      if (tab != null && !attach) throw badArgs("tab selects a tab of the shared browser and needs attach mode (CODEWHALE_CU_BROWSER_ATTACH)");
      if (attach) return startAttached(target, tab);
      if (typeof WebSocket === "undefined") throw Object.assign(new ExecError("browser actions need a Node runtime with a global WebSocket (22+); this runtime does not have one"), { code: "unsupported_runtime" });
      const app = findApp();
      if (!app) throw Object.assign(new ExecError(`no Chromium-family browser found (looked for ${APPLICATIONS.join(", ")}); set CODEWHALE_CU_BROWSER_APP to the app path`), { code: "browser_not_installed" });
      const dir = profileDir();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

      // Reuse a live instance for this profile (a previous session may not have
      // stopped it); a stale port file must never shadow a fresh launch. The
      // port file carries the browser WebSocket path, so no HTTP probe is
      // needed — a socket that opens is an instance that is alive.
      const portFile = path.join(dir, "DevToolsActivePort");
      const readPortFile = () => {
        try {
          const [port, wsPath] = fs.readFileSync(portFile, "utf8").split("\n");
          return /^\d+$/.test((port ?? "").trim()) && (wsPath ?? "").trim()
            ? { port: Number(port.trim()), wsPath: wsPath.trim() }
            : null;
        } catch { return null; }
      };
      const attempt = async (file) => {
        if (!file) return null;
        try { return await connect(`ws://127.0.0.1:${file.port}${file.wsPath}`); } catch { return null; }
      };
      let ws = null, reused = false;
      const existing = readPortFile();
      if (existing) {
        ws = await attempt(existing);
        if (ws) { reused = true; state.port = existing.port; }
        else { try { fs.rmSync(portFile, { force: true }); } catch {} }
      }
      if (!ws) {
        const launched = await launch({ app, profileDir: dir, url: "about:blank", platform });
        const deadline = Date.now() + startTimeoutMs;
        for (;;) {
          if (currentSignal()?.aborted) throw Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" });
          const file = readPortFile();
          if (file) {
            ws = await attempt(file);
            if (ws) { state.port = file.port; break; }
          }
          // A browser that already exited will not open the endpoint: report
          // now, with its stderr, rather than after the full timeout.
          const exit = launched?.exit;
          const cleanHandoff = Boolean(
            exit && !exit.error && exit.code === 0 && !exit.signal && (launched?.handoff ?? platform === "darwin")
          );
          if ((exit && !cleanHandoff) || Date.now() > deadline) {
            throw browserStartFailure(cleanHandoff ? { ...launched, exit: null } : launched, dir);
          }
          await sleep(300);
        }
      }
      state.channel = makeChannel(ws);
      state.profileDir = dir;
      state.app = app;
      let verified, info;
      try {
        ({ verified } = await bindTab(target, reused));
        info = await targetInfo(state.targetId);
      } catch (error) {
        state.channel?.close();
        state.channel = null; state.targetId = null; state.sessionId = null;
        throw error;
      }
      return {
        running: true, launched: !reused, reused, browser: app, profile: dir,
        tab: { id: state.targetId, url: info.url, title: info.title }, verified,
        note: "self-owned profile under the state dir; the user's own browser was not touched",
      };
    },

    async status() {
      if (!state.channel) {
        if (attach) return { running: false, attached: false, socket: attach, note: "not attached yet — browser {action:\"start\"} attaches to the computer's shared browser" };
        return { running: false, browser: state.app, profile: state.profileDir ?? profileDir(), note: "no browser session for this computer session yet — browser {action:\"start\"} launches a self-owned instance" };
      }
      try {
        const tabs = await listTabs();
        if (state.attached) {
          return {
            running: true, attached: true, shared: true, browser: state.product, socket: attach,
            tabs: tabs.map((t) => ({ id: t.targetId, title: t.title, url: t.url, agent: t.targetId === state.targetId })),
            activeTab: await activeTab(tabs),
            note: "every page tab in the shared browser, including the person's; start {tab} moves the agent to one of them",
          };
        }
        return {
          running: true, browser: state.app, port: state.port, profile: state.profileDir,
          tabs: tabs.map((t) => ({ id: t.targetId, title: t.title, url: t.url })),
          activeTab: await activeTab(tabs),
        };
      } catch (error) {
        state.channel?.close();
        state.channel = null; state.targetId = null; state.sessionId = null;
        return { running: false, note: `the browser went away: ${error.message}` };
      }
    },

    async navigate({ url } = {}) {
      requireRunning();
      const target = checkBrowserUrl(url);
      const loadPromise = target === "about:blank" ? null : (await waitLoad(loadTimeout())).promise;
      await state.channel.send("Page.navigate", { url: target }, state.sessionId);
      let verified = true;
      if (loadPromise) {
        try { await loadPromise; } catch (error) {
          if (error?.code === "browser_tab_closed") throw Object.assign(error, { requestDispatched: true });
          verified = false;
        }
      }
      const info = await targetInfo(state.targetId).catch(() => ({ url: target, title: "" }));
      return {
        action_sent: true, url: info.url || target, title: info.title, verified,
        ...(verified ? {} : { note: "the page did not report load completion (slow page or same-document navigation) — observe before relying on it" }),
      };
    },

    async click({ selector, point } = {}) {
      requireRunning();
      const where = await locate({ selector, point });
      await mousePoint(where.x, where.y);
      return {
        action_sent: true, ...(where.selector ? { selector: where.selector } : {}), point: { x: where.x, y: where.y },
        pointer_moved: false, verified: false, verification_required: "screenshot or status",
        note: "clicked in the page viewport; the user's pointer never moved",
      };
    },

    async control({ tool, selector, point, key } = {}) {
      requireRunning();
      let call;
      if (tool === "browser_click") {
        call = { mode: "point", point: await locate({ selector, point }) };
      } else {
        if (selector != null) await resolveNode(selector);
        const parts = tool === "browser_key" ? String(key ?? "").toLowerCase().split("+").map((part) => part.trim()) : ["enter"];
        const chord = parts.some((part) => ["ctrl", "control", "cmd", "command", "meta", "win", "super"].includes(part));
        call = { mode: parts.includes("space") ? "space" : "enter", selector, chord };
      }
      const pressed = await pressedOnPage(call);
      const { frameTree } = await state.channel.send("Page.getFrameTree", {}, state.sessionId);
      return { names: pressed.names, url: pressed.url, document: frameTree?.frame?.loaderId ?? null, tab: state.targetId };
    },

    async type({ text, selector, enter, clear } = {}) {
      requireRunning();
      if (typeof text !== "string" || !text.length) throw badArgs("browser type needs text");
      if (clear !== undefined && typeof clear !== "boolean") throw badArgs("browser type clear must be a boolean");
      let focused = null;
      if (selector != null) {
        const nodeId = await resolveNode(selector);
        await state.channel.send("DOM.focus", { nodeId }, state.sessionId);
        focused = selector;
      }
      if (clear === true) {
        const mod = platform === "darwin" ? 4 : 2;
        await state.channel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: mod, commands: ["selectAll"] }, state.sessionId);
        await state.channel.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: mod }, state.sessionId);
        await state.channel.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 }, state.sessionId);
        await state.channel.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 }, state.sessionId);
      }
      await state.channel.send("Input.insertText", { text }, state.sessionId);
      if (enter) {
        for (const type of ["keyDown", "keyUp"]) {
          await state.channel.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }, state.sessionId);
        }
      }
      return {
        action_sent: true, chars: text.length, ...(focused ? { selector: focused } : {}), ...(clear === true ? { cleared: true } : {}), ...(enter ? { entered: true } : {}),
        verified: false, verification_required: "screenshot or status",
        note: focused ? "text was inserted into the selector's element" : "text was inserted at the page's current focus",
      };
    },

    async snapshot({ query, limit, include_text } = {}) {
      requireRunning();
      if (query !== undefined && typeof query !== "string") throw badArgs("browser snapshot query must be a string");
      if (include_text !== undefined && typeof include_text !== "boolean") throw badArgs("browser snapshot include_text must be a boolean");
      const cap = limit === undefined ? 40 : limit;
      if (!Number.isInteger(cap) || cap < 1 || cap > 100) throw badArgs("browser snapshot limit must be an integer 1..100");
      const wantText = include_text !== false && !query;
      const expr = `((q, cap, wantText) => {
        const clean = (s) => String(s ?? "").replace(/\\s+/g, " ").trim();
        const preview = (item, field, text, limit) => {
          if (!text) return;
          if (text.length > limit) {
            (item.truncated_fields ??= []).push(field);
            const last = text.charCodeAt(limit - 1);
            if (last >= 0xd800 && last <= 0xdbff) limit--;
          }
          item[field] = text.slice(0, limit);
        };
        const attrEsc = (v) => String(v).replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
        const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
        const cssFor = (el) => {
          if (el.id) {
            const s = "#" + CSS.escape(el.id);
            if (unique(s)) return s;
          }
          const testid = el.getAttribute("data-testid");
          if (testid) {
            const s = '[data-testid="' + attrEsc(testid) + '"]';
            if (unique(s)) return s;
          }
          const tag = el.tagName.toLowerCase();
          const name = el.getAttribute("name");
          if (name) {
            const s = tag + '[name="' + attrEsc(name) + '"]';
            if (unique(s)) return s;
          }
          const aria = el.getAttribute("aria-label");
          if (aria) {
            const s = tag + '[aria-label="' + attrEsc(aria) + '"]';
            if (unique(s)) return s;
          }
          const parts = [];
          let cur = el;
          while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
            if (cur.id) {
              const idSel = "#" + CSS.escape(cur.id);
              if (unique(idSel)) { parts.unshift(idSel); break; }
            }
            const t = cur.tagName.toLowerCase();
            let idx = 1, sib = cur.previousElementSibling;
            while (sib) { if (sib.tagName === cur.tagName) idx++; sib = sib.previousElementSibling; }
            parts.unshift(t + ":nth-of-type(" + idx + ")");
            const candidate = parts.join(" > ");
            if (unique(candidate)) return candidate;
            cur = cur.parentElement;
          }
          return parts.join(" > ") || tag;
        };
        const isVisible = (el) => {
          const st = getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const labelFor = (el) => {
          let lbl = el.getAttribute("aria-label");
          if (!lbl && el.labels && el.labels.length) lbl = el.labels[0].innerText;
          if (!lbl && el.id) {
            const assoc = document.querySelector('label[for="' + attrEsc(el.id) + '"]');
            if (assoc) lbl = assoc.innerText;
          }
          if (!lbl) lbl = el.getAttribute("placeholder") || el.getAttribute("title") || el.innerText || el.getAttribute("alt") || "";
          return clean(lbl);
        };
        const selectorList = 'a[href], button, input, textarea, select, summary, [role="button"], [role="link"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="checkbox"], [role="radio"], [role="tab"], [role="menuitem"], [role="switch"], [contenteditable="true"]';
        const seen = new Set();
        const needle = q ? q.toLowerCase() : "";
        const elements = [];
        let matched = 0;
        for (const el of document.querySelectorAll(selectorList)) {
          if (seen.has(el) || !isVisible(el)) continue;
          seen.add(el);
          const tag = el.tagName.toLowerCase();
          const role = el.getAttribute("role") || (tag === "input" && el.type ? el.type : "");
          const label = labelFor(el);
          let value = "";
          if (tag === "input" || tag === "textarea" || tag === "select") {
            value = (tag === "input" && el.type === "password") ? "[redacted]" : String(el.value ?? "");
          }
          const href = tag === "a" ? String(el.getAttribute("href") || el.href || "") : "";
          const selector = cssFor(el);
          // Match after redaction, before shortening the returned previews.
          if (needle && ![label, value, href, role, tag, selector].some(v => v.toLowerCase().includes(needle))) continue;
          matched++;
          if (elements.length >= cap) continue;
          const item = { selector, tag };
          if (role) item.role = role;
          preview(item, "label", label, 80);
          preview(item, "value", value, 120);
          preview(item, "href", href, 200);
          if (el.disabled === true || el.getAttribute("aria-disabled") === "true") item.disabled = true;
          if (el.checked === true || el.getAttribute("aria-checked") === "true") item.checked = true;
          if (el === document.activeElement) item.focused = true;
          elements.push(item);
        }
        const out = {
          url: location.href,
          title: document.title || "",
          viewport: {
            w: window.innerWidth, h: window.innerHeight,
            scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY),
            scrollW: document.documentElement?.scrollWidth ?? window.innerWidth,
            scrollH: document.documentElement?.scrollHeight ?? window.innerHeight,
          },
          elements,
          matched,
          returned: elements.length,
          truncated: matched > elements.length,
        };
        if (wantText) {
          const rawText = clean(document.body?.innerText ?? "");
          if (rawText) {
            out.text = rawText.slice(0, 2500);
            if (rawText.length > 2500) out.text_truncated = true;
          }
        }
        return out;
      })(${JSON.stringify(query ?? null)}, ${cap}, ${wantText})`;
      const res = await state.channel.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: false }, state.sessionId);
      if (res.exceptionDetails) {
        throw Object.assign(new ExecError(`browser snapshot failed: ${res.exceptionDetails.text ?? "evaluation error"}`), { code: "cdp_error" });
      }
      const snap = res.result?.value ?? {};
      const info = await targetInfo(state.targetId).catch(() => null);
      return {
        url: info?.url || snap.url || "",
        title: info?.title || snap.title || "",
        viewport: snap.viewport ?? { w: 0, h: 0 },
        elements: snap.elements ?? [],
        matched: snap.matched ?? 0,
        returned: snap.returned ?? 0,
        truncated: snap.truncated === true,
        ...(snap.text ? { text: snap.text, ...(snap.text_truncated ? { text_truncated: true } : {}) } : {}),
      };
    },

    async scroll({ direction = "down", amount = 3, selector } = {}) {
      requireRunning();
      if (!["up", "down", "left", "right"].includes(direction)) throw badArgs('browser scroll direction must be "up", "down", "left" or "right"');
      if (!Number.isInteger(amount) || amount < 1 || amount > 50) throw badArgs("browser scroll amount must be an integer 1..50");
      const vp = await viewport();
      let where;
      if (selector != null) {
        const nodeId = await resolveNode(selector);
        await state.channel.send("DOM.scrollIntoViewIfNeeded", { nodeId }, state.sessionId);
        const { model } = await state.channel.send("DOM.getBoxModel", { nodeId }, state.sessionId);
        const quad = model.content;
        where = { x: Math.round((quad[0] + quad[2] + quad[4] + quad[6]) / 4), y: Math.round((quad[1] + quad[3] + quad[5] + quad[7]) / 4) };
      } else {
        where = { x: Math.round((vp.w || 800) / 2), y: Math.round((vp.h || 600) / 2) };
      }
      const px = amount * 120;
      const deltaX = direction === "left" ? -px : direction === "right" ? px : 0;
      const deltaY = direction === "up" ? -px : direction === "down" ? px : 0;
      await state.channel.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: where.x, y: where.y, deltaX, deltaY }, state.sessionId);
      const after = await viewport();
      return {
        action_sent: true, direction, amount, ...(selector != null ? { selector } : {}),
        viewport: { w: after.w, h: after.h },
        scroll: {
          x: Math.round(after.metrics?.cssVisualViewport?.pageX ?? 0),
          y: Math.round(after.metrics?.cssVisualViewport?.pageY ?? 0),
          w: Math.round(after.metrics?.contentSize?.width ?? after.w),
          h: Math.round(after.metrics?.contentSize?.height ?? after.h),
        },
        pointer_moved: false,
      };
    },

    async key({ key } = {}) {
      requireRunning();
      if (typeof key !== "string" || !key.trim()) throw badArgs("browser key requires key");
      const raw = key.trim();
      const parts = raw === "+" ? ["+"] : raw.split("+").map((p) => p.trim()).filter(Boolean);
      const MOD = { alt: 1, opt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, win: 4, super: 4, shift: 8 };
      const NAMED = {
        escape: { key: "Escape", code: "Escape", vk: 27 },
        esc: { key: "Escape", code: "Escape", vk: 27 },
        enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
        return: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
        tab: { key: "Tab", code: "Tab", vk: 9 },
        backspace: { key: "Backspace", code: "Backspace", vk: 8 },
        delete: { key: "Delete", code: "Delete", vk: 46 },
        space: { key: " ", code: "Space", vk: 32, text: " " },
        arrowup: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
        up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
        arrowdown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
        down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
        arrowleft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
        left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
        arrowright: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
        right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
        home: { key: "Home", code: "Home", vk: 36 },
        end: { key: "End", code: "End", vk: 35 },
        pageup: { key: "PageUp", code: "PageUp", vk: 33 },
        pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
      };
      for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };
      let modifiers = 0;
      let spec = null;
      for (const p of parts) {
        const lower = p.toLowerCase();
        if (MOD[lower] != null && parts.length > 1) { modifiers |= MOD[lower]; continue; }
        if (spec) throw badArgs(`browser key accepts one key per call (got ${JSON.stringify(key)})`);
        if (NAMED[lower]) spec = NAMED[lower];
        else if (p.length === 1 && p.charCodeAt(0) >= 32) {
          const code = /^[a-z]$/i.test(p) ? `Key${p.toUpperCase()}` : /^[0-9]$/.test(p) ? `Digit${p}` : "";
          const vk = /^[a-z0-9]$/i.test(p) ? p.toUpperCase().charCodeAt(0) : 0;
          spec = { key: p, ...(code ? { code } : {}), vk, text: p };
        } else {
          throw badArgs(`unknown browser key ${JSON.stringify(p)}`);
        }
      }
      if (!spec) throw badArgs(`browser key needs a non-modifier key (got ${JSON.stringify(key)})`);
      const base = {
        key: spec.key,
        ...(spec.code ? { code: spec.code } : {}),
        windowsVirtualKeyCode: spec.vk,
        nativeVirtualKeyCode: spec.vk,
        ...(modifiers ? { modifiers } : {}),
      };
      await state.channel.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        ...base,
        ...(spec.text && (!modifiers || spec.key === "Enter") ? { text: spec.text } : {}),
      }, state.sessionId);
      await state.channel.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, state.sessionId);
      return { action_sent: true, key: raw, pointer_moved: false, verified: false, verification_required: "snapshot or screenshot" };
    },

    async wait({ selector, query, state: want = "present", timeout = 10 } = {}) {
      requireRunning();
      if (selector != null && (typeof selector !== "string" || !selector.trim())) throw badArgs("browser wait selector must be a non-empty string");
      if (query != null && (typeof query !== "string" || !query.trim())) throw badArgs("browser wait query must be a non-empty string");
      if (!selector && !query) throw badArgs("browser wait needs selector and/or query");
      if (want !== "present" && want !== "absent") throw badArgs('browser wait state must be "present" or "absent"');
      if (!Number.isFinite(timeout) || timeout < 0.5 || timeout > 30) throw badArgs("browser wait timeout must be 0.5..30 seconds");
      const started = Date.now();
      const deadline = started + timeout * 1000;
      const expr = `((sel, q) => ({
        hasSelector: !sel || Boolean(document.querySelector(sel)),
        hasQuery: !q || (document.body?.innerText || "").toLowerCase().includes(q.toLowerCase()),
        url: location.href,
        title: document.title || "",
      }))(${JSON.stringify(selector ?? null)}, ${JSON.stringify(query ?? null)})`;
      let polls = 0;
      let last = { url: "", title: "" };
      for (;;) {
        if (currentSignal()?.aborted) throw Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" });
        const res = await state.channel.send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: false }, state.sessionId);
        polls++;
        if (res.exceptionDetails) {
          throw Object.assign(new ExecError(`browser wait failed: ${res.exceptionDetails.text ?? "evaluation error"}`), { code: "cdp_error" });
        }
        const v = res.result?.value ?? {};
        last = { url: v.url ?? "", title: v.title ?? "" };
        const found = Boolean(v.hasSelector) && Boolean(v.hasQuery);
        if (want === "present" ? found : !found) {
          return { matched: true, state: want, polls, elapsed_ms: Date.now() - started, url: last.url, title: last.title };
        }
        if (Date.now() >= deadline) break;
        await sleep(Math.min(250, Math.max(1, deadline - Date.now())));
      }
      return { matched: false, timed_out: true, state: want, polls, elapsed_ms: Date.now() - started, url: last.url, title: last.title };
    },

    async screenshot({ full } = {}) {
      requireRunning();
      const vp = await viewport();
      const shot = await state.channel.send("Page.captureScreenshot", { format: "png", ...(full ? { captureBeyondViewport: true } : {}) }, state.sessionId);
      const dir = path.join(recordingsDir(), "captures");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `browser-${crypto.randomBytes(4).toString("hex")}.png`);
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return {
        file, bytes: fs.statSync(file).size, format: "png", space: "page-viewport",
        viewport: { w: vp.w, h: vp.h }, scale: vp.scale,
        note: "page pixels, not screen pixels — the same space browser click point targets use",
      };
    },

    async stop() {
      if (!state.channel) return { running: false, note: "no browser session for this computer session" };
      if (state.attached) {
        // The person's browser: never close a tab or the browser, only detach.
        if (state.sessionId) await state.channel.send("Target.detachFromTarget", { sessionId: state.sessionId }, undefined, teardown()).catch(() => {});
        state.channel.close();
        state.channel = null; state.targetId = null; state.sessionId = null; state.pageEnabled = false; state.domEnabled = false; state.attached = false;
        return { running: false, detached: true, browser_closed: false, note: "detached from the shared browser; its window and tabs stay as they are" };
      }
      try { await state.channel.send("Target.closeTarget", { targetId: state.targetId }, undefined, teardown()); } catch { /* the tab may already be gone */ }
      let remaining = null;
      try { remaining = (await listTabs(teardown())).length; } catch { remaining = null; }
      let browserClosed = false;
      if (remaining === 0) {
        try { await state.channel.send("Browser.close", {}, undefined, teardown()); browserClosed = true; } catch {}
        await sleep(200);
      }
      state.channel.close();
      state.channel = null; state.targetId = null; state.sessionId = null; state.pageEnabled = false; state.domEnabled = false;
      return { running: false, closed: true, browser_closed: browserClosed,
        ...(remaining ? { note: `${remaining} tab(s) from other sessions remain open; the shared browser stays up` } : {}) };
    },

    /** Session teardown: close this session's tab; last one out closes the browser. */
    async close() {
      if (!state.channel) return;
      try { await this.stop(); } catch { state.channel?.close(); state.channel = null; }
    },
  };
  // Bound once so backends can hand the methods out individually without
  // losing `this` (start/close re-enter the api by name).
  for (const key of Object.keys(api)) api[key] = api[key].bind(api);
  return api;
}

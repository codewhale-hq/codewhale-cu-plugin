import { defaultConnect, makeChannel } from "../browser-cdp.mjs";
import { ExecError, currentSignal, throwIfAborted, wait } from "../exec.mjs";
import crypto from "node:crypto";

const refused = (message) => Object.assign(new ExecError(`chromium_pointer_unavailable: ${message}. No pointer input was sent; use an accessible control or a browser connection.`), { code: "chromium_pointer_unavailable" });
const probe = "JSON.stringify({x:screenX,y:screenY,w:outerWidth,h:outerHeight,iw:innerWidth,ih:innerHeight,title:document.title,url:location.href,hidden:document.hidden})";
const closeOptions = { signal: null, timeoutMs: 1000 };
const ENDPOINT_TTL_MS = 30_000;
const CHANNEL_IDLE_TTL_MS = 60_000;

async function discoverEndpoints(pid, run) {
  const proc = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], { timeoutMs: 3000 });
  const flag = proc.code === 0 && proc.stdout.match(/(?:^|\s)--remote-debugging-port(?:=|\s+)(\d+)(?:\s|$)/);
  if (!flag) throw refused("this app was not started with a renderer debugging port; Computer Use does not enable debugging or open a Node inspector");
  const ports = await run("/usr/sbin/lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { timeoutMs: 3000 });
  if (ports.aborted) throwIfAborted();
  const result = new Set();
  for (const line of (ports.stdout ?? "").split("\n")) {
    const match = line.match(/^n(127\.0\.0\.1|\[::1\]):(\d+)$/);
    if (match && (+flag[1] === 0 || +flag[1] === +match[2])) result.add(`http://${match[1]}:${match[2]}`);
  }
  if (!result.size) throw refused("the bound process has no matching loopback renderer listener");
  if (result.size > 8) throw refused("too many renderer listener candidates");
  return [...result];
}

async function pages(endpoint) {
  const signal = currentSignal();
  const response = await fetch(`${endpoint}/json/list`, { redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2000)]) : AbortSignal.timeout(2000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1_000_000) throw refused("the renderer target list exceeds the reply limit");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const list = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return Array.isArray(list) ? list.filter(p => p.type === "page" || p.type === "webview").slice(0, 48) : [];
}

class CdpTargetPool {
  constructor() {
    this.endpointsByPid = new Map();
    this.channels = new Map();
  }

  async getEndpoints(pid, run, { bypassCache = false } = {}) {
    if (!bypassCache) {
      const cached = this.endpointsByPid.get(pid);
      if (cached && Date.now() < cached.expiresAt) {
        return { urls: cached.urls, fromCache: true };
      }
    }
    const urls = await discoverEndpoints(pid, run);
    this.endpointsByPid.set(pid, { urls, expiresAt: Date.now() + ENDPOINT_TTL_MS });
    return { urls, fromCache: false };
  }

  invalidateEndpoints(pid) {
    this.endpointsByPid.delete(pid);
  }

  touchChannel(entry) {
    if (entry.closed) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.evictChannel(entry.wsUrl, entry), CHANNEL_IDLE_TTL_MS);
    entry.timer.unref?.();
  }

  evictChannel(wsUrl, expectedEntry = null) {
    const current = this.channels.get(wsUrl);
    if (!current || (expectedEntry && current !== expectedEntry)) return;
    this.channels.delete(wsUrl);
    if (current.timer) {
      clearTimeout(current.timer);
      current.timer = null;
    }
    current.closed = true;
    current.invalidations += 1;
    for (const remove of current.unsubs) {
      try { remove(); } catch {}
    }
    current.unsubs = [];
    try { current.channel.close(); } catch {}
  }

  async openChannel(wsUrl) {
    const ws = await defaultConnect(wsUrl, { timeoutMs: 2000 });
    const channel = makeChannel(ws);
    const entry = { wsUrl, channel, world: null, invalidations: 0, closed: false, timer: null, unsubs: [] };
    ws.addEventListener("close", () => {
      entry.closed = true;
      entry.invalidations += 1;
      this.evictChannel(wsUrl, entry);
    });
    ws.addEventListener("error", () => {
      entry.invalidations += 1;
    });
    entry.unsubs.push(
      channel.on("Page.frameNavigated", ({ params }) => {
        if (!entry.world || (params?.frame?.id === entry.world.frameId && params.frame.loaderId !== entry.world.loader)) {
          entry.invalidations += 1;
          entry.world = null;
        }
      }),
      channel.on("Page.frameDetached", ({ params }) => {
        if (!entry.world || params?.frameId === entry.world.frameId) {
          entry.invalidations += 1;
          entry.world = null;
        }
      }),
      channel.on("Page.frameResized", () => { entry.invalidations += 1; }),
      channel.on("Page.javascriptDialogOpening", () => { entry.invalidations += 1; }),
      channel.on("Runtime.executionContextsCleared", () => { entry.invalidations += 1; entry.world = null; }),
      channel.on("Runtime.executionContextDestroyed", ({ params }) => {
        if (!entry.world || params?.executionContextId === entry.world.contextId) {
          entry.invalidations += 1;
          entry.world = null;
        }
      }),
    );
    try {
      await Promise.all([
        channel.send("Page.enable", {}, undefined, { timeoutMs: 2000 }),
        channel.send("Runtime.enable", {}, undefined, { timeoutMs: 2000 }),
      ]);
    } catch (error) {
      for (const remove of entry.unsubs) { try { remove(); } catch {} }
      entry.unsubs = [];
      entry.closed = true;
      try { channel.close(); } catch {}
      throw error;
    }
    this.channels.set(wsUrl, entry);
    this.touchChannel(entry);
    return entry;
  }

  async acquireChannel(wsUrl) {
    const existing = this.channels.get(wsUrl);
    if (existing && !existing.closed && existing.channel.alive) {
      this.touchChannel(existing);
      return { entry: existing, reused: true };
    }
    if (existing) this.evictChannel(wsUrl, existing);
    const entry = await this.openChannel(wsUrl);
    return { entry, reused: false };
  }

  async probeEntry(entry) {
    if (!entry.world) {
      const { frameTree } = await entry.channel.send("Page.getFrameTree", {}, undefined, { timeoutMs: 2000 });
      const frame = frameTree?.frame;
      if (!frame?.id || !frame.loaderId) return null;
      const { executionContextId } = await entry.channel.send("Page.createIsolatedWorld", {
        frameId: frame.id,
        worldName: `CodewhaleInput-${crypto.randomUUID()}`,
        grantUniveralAccess: false,
      }, undefined, { timeoutMs: 2000 });
      entry.world = { contextId: executionContextId, loader: frame.loaderId, frameId: frame.id };
    }
    const startGen = entry.invalidations;
    const reply = await entry.channel.send("Runtime.evaluate", {
      expression: probe,
      contextId: entry.world.contextId,
      returnByValue: true,
      silent: true,
    }, undefined, { timeoutMs: 2000 });
    if (reply.exceptionDetails || typeof reply.result?.value !== "string") return null;
    return {
      value: { ...JSON.parse(reply.result.value), loader: entry.world.loader, frameId: entry.world.frameId },
      startGen,
    };
  }

  async acquireAndProbe(wsUrl) {
    let { entry, reused } = await this.acquireChannel(wsUrl);
    try {
      let res = await this.probeEntry(entry);
      if (!res && reused && !entry.closed && entry.channel.alive) {
        entry.world = null;
        res = await this.probeEntry(entry);
      }
      return res ? { entry, ...res } : null;
    } catch (error) {
      this.evictChannel(wsUrl, entry);
      if (!reused) throw error;
      throwIfAborted();
      entry = await this.openChannel(wsUrl);
      try {
        const res = await this.probeEntry(entry);
        return res ? { entry, ...res } : null;
      } catch (retryError) {
        this.evictChannel(wsUrl, entry);
        throw retryError;
      }
    }
  }

  clear() {
    for (const wsUrl of [...this.channels.keys()]) this.evictChannel(wsUrl);
    this.endpointsByPid.clear();
  }
}

let runPools = new WeakMap();
const activePools = new Set();
let defaultPool = null;

function poolFor(run) {
  if (typeof run !== "function") {
    if (!defaultPool) {
      defaultPool = new CdpTargetPool();
      activePools.add(defaultPool);
    }
    return defaultPool;
  }
  let pool = runPools.get(run);
  if (!pool) {
    pool = new CdpTargetPool();
    runPools.set(run, pool);
    activePools.add(pool);
  }
  return pool;
}

export function clearCdpPool(run) {
  if (typeof run === "function") {
    const pool = runPools.get(run);
    if (pool) {
      pool.clear();
      runPools.delete(run);
      activePools.delete(pool);
    }
    return;
  }
  for (const pool of activePools) pool.clear();
  activePools.clear();
  runPools = new WeakMap();
  defaultPool = null;
}

function urlsMatch(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

export function matchesRenderer(context, value, targetType = "page") {
  const w = context.window, web = context.web;
  if (!value || !web || value.hidden || !(value.iw > 0) || !(value.ih > 0)) return false;
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || !Number.isFinite(value.w) || !Number.isFinite(value.h)) return false;
  if (!(web.title || web.url)) return false;
  if (web.title && web.title !== value.title) return false;
  if (web.url && !urlsMatch(web.url, value.url)) return false;
  const exactWindow = ["x", "y", "w", "h"].every(k => Math.abs(value[k] - w[k]) <= 2);
  if (exactWindow) return true;
  const isWebview = targetType === "webview";
  const embedded = isWebview || web.w < w.w - 4 || web.h < w.h - 4;
  if (!embedded) return false;
  const sx = web.w / value.iw;
  const sy = web.h / value.ih;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || sx < 0.25 || sx > 4 || Math.abs(sx - sy) > 0.08) return false;
  const zeroSizeGuest = isWebview && value.w === 0 && value.h === 0;
  if (!zeroSizeGuest) {
    if (!(value.w > 0 && value.h > 0)) return false;
    const sizeMatches = (Math.abs(value.w - w.w) <= 4 && Math.abs(value.h - w.h) <= 4)
      || (Math.abs(value.w - web.w) <= 4 && Math.abs(value.h - web.h) <= 4)
      || (isWebview && Math.abs(value.w - value.iw) <= 4 && Math.abs(value.h - value.ih) <= 4);
    if (!sizeMatches) return false;
  }
  const zeroOriginGuest = isWebview && value.x === 0 && value.y === 0;
  const originMatches = zeroOriginGuest
    || (Math.abs(value.x - w.x) <= 4 && Math.abs(value.y - w.y) <= 4)
    || (Math.abs(value.x - web.x) <= 4 && Math.abs(value.y - web.y) <= 4);
  if (!originMatches) return false;
  return true;
}

async function resolveTarget(context, run) {
  const webChain = Array.isArray(context.web_chain) && context.web_chain.length
    ? context.web_chain
    : (context.web ? [context.web] : []);
  if (!webChain.length) throw refused("this point is outside an accessible web surface in the bound window");
  const pool = poolFor(run);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { urls, fromCache } = await pool.getEndpoints(context.pid, run, { bypassCache: attempt > 0 });
    const probed = [];
    let anyFetchFailed = false;
    for (const endpoint of urls) {
      let targets;
      try { targets = await pages(endpoint); }
      catch (error) {
        if (error?.code === "chromium_pointer_unavailable") throw error;
        throwIfAborted();
        anyFetchFailed = true;
        continue;
      }
      const origin = new URL(endpoint);
      for (const target of targets) {
        throwIfAborted();
        let url;
        try { url = new URL(target.webSocketDebuggerUrl); } catch { continue; }
        if (url.protocol !== "ws:" || url.hostname !== origin.hostname || url.port !== origin.port || !/^\/devtools\/page\//.test(url.pathname) || url.username || url.password) continue;
        try {
          const hit = await pool.acquireAndProbe(url.href);
          if (hit) probed.push({ ...hit, targetType: target.type });
        } catch (error) {
          if (error?.code === "chromium_pointer_unavailable") throw error;
          throwIfAborted();
        }
      }
    }
    for (const candidateWeb of webChain) {
      const candidateCtx = { ...context, web: candidateWeb };
      const hits = probed.filter(p => matchesRenderer(candidateCtx, p.value, p.targetType));
      if (hits.length > 1) throw refused("more than one visible renderer matches the exact window");
      if (hits.length === 1) {
        return { ...hits[0], web: candidateWeb, pool };
      }
    }
    if (fromCache) {
      pool.invalidateEndpoints(context.pid);
      continue;
    }
    if (anyFetchFailed) pool.invalidateEndpoints(context.pid);
    throw refused("no visible renderer matches the bound window geometry, title and URL");
  }
  throw refused("no visible renderer matches the bound window geometry, title and URL");
}

export async function chromiumPointer(context, steps, { run, validate, demoMode = false, onReady = null } = {}) {
  let chosen, removeListener, held = false, intercepted = false, dropped = false, completed = false, inputSent = false, last, drag = false;
  try {
    chosen = await resolveTarget(context, run);
    const { entry, value, startGen, pool } = chosen;
    const { channel } = entry;
    const activeContext = { ...context, web: chosen.web };
    const scale = activeContext.web.w / value.iw;
    if (!Number.isFinite(scale) || scale < 0.1 || scale > 8) throw refused("the renderer scale could not be confirmed");
    const points = steps.map(step => ({ x: (step.x - activeContext.web.x) / scale, y: (step.y - activeContext.web.y) / scale }));
    if (points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x >= value.iw || p.y >= value.ih)) throw refused("the gesture leaves this renderer viewport");
    if (onReady) await onReady();
    throwIfAborted();
    if (validate) await validate();
    if (entry.closed || !channel.alive || entry.invalidations !== startGen) {
      if (entry.closed || !channel.alive) pool.evictChannel(entry.wsUrl, entry);
      throw refused("the renderer changed before input");
    }
    drag = steps.some(s => [6, 7, 27].includes(s.type));
    let dragData = null;
    if (drag) {
      removeListener = channel.on("Input.dragIntercepted", message => { dragData = message.params.data; });
      await channel.send("Input.setInterceptDrags", { enabled: true });
    }
    for (let i = 0; i < steps.length; i++) {
      throwIfAborted();
      if (entry.closed || !channel.alive || entry.invalidations !== startGen) {
        throw new ExecError("The renderer navigated, resized, became hidden, opened a dialog or lost its isolated context; observe before retrying");
      }
      const step = steps[i], point = points[i];
      const down = [1, 3, 25].includes(step.type), up = [2, 4, 26].includes(step.type);
      const button = step.button === 1 ? "right" : step.button === 2 ? "middle" : "left";
      const mask = step.button === 1 ? 2 : step.button === 2 ? 4 : 1;
      if (down) held = true;
      last = { ...point, button };
      inputSent = true;
      if (dragData && !down) {
        if (!intercepted) {
          await channel.send("Input.dispatchDragEvent", { type: "dragEnter", ...point, data: dragData });
          intercepted = true;
        }
        await channel.send("Input.dispatchDragEvent", { type: "dragOver", ...point, data: dragData });
        if (up) {
          await channel.send("Input.dispatchDragEvent", { type: "drop", ...point, data: dragData });
          dropped = true;
        }
      }
      const clickCount = down || up ? (Number(step.clickState) || 1) : 0;
      await channel.send("Input.dispatchMouseEvent", {
        type: down ? "mousePressed" : up ? "mouseReleased" : "mouseMoved",
        ...point,
        button: down || up || held ? button : "none",
        buttons: up ? 0 : held ? mask : 0,
        clickCount,
        pointerType: "mouse",
      });
      if (up) held = false;
      if (demoMode && down) await wait(55 + Math.floor(Math.random() * 35));
      else if (i < steps.length - 1 || step.delayMs != null) await wait(Math.max(1, Math.min(250, step.delayMs ?? (demoMode ? 20 : 2))));
    }
    completed = true;
    return {
      action_sent: true,
      strategy: "chromium-cdp",
      input_scope: "application-window",
      pointer_moved: false,
      front_lease: false,
      window: { id: context.window.id },
      drag_intercepted: intercepted,
      html5_drop: dropped,
      verified: false,
      verification_required: "observation",
    };
  } catch (error) {
    if (inputSent) {
      error.inputMayHaveBeenSent = true;
      error.message += "; input may have been sent — observe before retrying";
    }
    throw error;
  } finally {
    removeListener?.();
    if (chosen) {
      const { entry, pool } = chosen;
      const { channel } = entry;
      if (!entry.closed && channel.alive) {
        if (held && last) await channel.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...last, buttons: 0, clickCount: 1 }, undefined, closeOptions).catch(() => {});
        if (!completed && (drag || intercepted)) await channel.send("Input.cancelDragging", {}, undefined, closeOptions).catch(() => {});
        if (drag) await channel.send("Input.setInterceptDrags", { enabled: false }, undefined, closeOptions).catch(() => {});
      }
      if (entry.closed || !channel.alive) pool.evictChannel(entry.wsUrl, entry);
      else pool.touchChannel(entry);
    }
  }
}

export async function chromiumInsertText(context, text, { run, demoMode = false, paced = false } = {}) {
  let chosen, inputSent = false;
  try {
    chosen = await resolveTarget(context, run);
    const { entry, startGen, pool } = chosen;
    const { channel } = entry;
    throwIfAborted();
    if (entry.closed || !channel.alive || entry.invalidations !== startGen) {
      if (entry.closed || !channel.alive) pool.evictChannel(entry.wsUrl, entry);
      throw refused("the renderer changed before input");
    }
    const str = String(text ?? "");
    if (!paced) {
      inputSent = true;
      await channel.send("Input.insertText", { text: str });
    } else {
      for (const ch of str) {
        throwIfAborted();
        if (entry.closed || !channel.alive || entry.invalidations !== startGen) {
          throw new ExecError("The renderer navigated, resized, became hidden, opened a dialog or lost its isolated context; observe before retrying");
        }
        inputSent = true;
        if (ch === "\n" || ch === "\r") {
          await channel.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: "\r" });
          await channel.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        } else {
          await channel.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
          await channel.send("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
        }
        await wait(demoMode ? 25 + Math.floor(Math.random() * 35) : 10);
      }
    }
    return {
      action_sent: true,
      strategy: "chromium-cdp",
      input_scope: "application-window",
      paced: Boolean(paced),
      window: { id: context.window.id },
      verified: false,
      verification_required: "observation",
    };
  } catch (error) {
    if (inputSent) {
      error.inputMayHaveBeenSent = true;
      error.message += "; input may have been sent — observe before retrying";
    }
    throw error;
  } finally {
    if (chosen) {
      const { entry, pool } = chosen;
      if (entry.closed || !entry.channel.alive) pool.evictChannel(entry.wsUrl, entry);
      else pool.touchChannel(entry);
    }
  }
}

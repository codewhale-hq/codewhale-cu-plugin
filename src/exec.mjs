// Process execution helper: spawn, timeout, text capture. Zero dependencies.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";

const requests = new AsyncLocalStorage();
export const currentSignal = () => requests.getStore()?.signal;
// A null signal is reserved for bounded cleanup, such as releasing a held key.
export const withSignal = (signal, fn) => requests.run({ signal }, fn);
export function throwIfAborted(signal = currentSignal()) {
  if (signal?.aborted) throw Object.assign(new Error("computer request cancelled"), { code: "cancelled" });
}
// The helper and MCP boundary must agree about already delivered input.
// Never merge arbitrary error fields from a remote computer into a receipt.
export function inputReceipt(extra) {
  const out = {};
  if (extra?.action_sent === true) out.action_sent = true;
  if (extra?.verified === false) out.verified = false;
  if (Number.isSafeInteger(extra?.completed_repeats) && extra.completed_repeats >= 0) out.completed_repeats = extra.completed_repeats;
  if (["deadline", "node_limit", "missing_child", "native_error", "no_reply"].includes(extra?.probe_reason)) {
    out.probe_reason = extra.probe_reason;
    if (Number.isInteger(extra.probe_visited) && extra.probe_visited >= 0 && extra.probe_visited <= 4096) out.probe_visited = extra.probe_visited;
    if (Number.isInteger(extra.probe_ms) && extra.probe_ms >= 0 && extra.probe_ms <= 60_000) out.probe_ms = extra.probe_ms;
  }
  return out;
}

export async function wait(ms) {
  try { await delay(ms, undefined, { signal: currentSignal() ?? undefined }); }
  catch (err) { throwIfAborted(); throw err; }
}

/**
 * Run a command. Never uses a shell: cmd + args array only, so tool arguments
 * can never become command injection.
 * @returns {Promise<{code:number|null, stdout:string, stderr:string, timedOut:boolean, signal:string|null}>}
 */
export function run(cmd, args = [], opts = {}) {
  const signal = opts.signal === undefined ? currentSignal() : opts.signal;
  if (signal?.aborted) return Promise.resolve({ code: -1, stdout: "", stderr: "computer request cancelled", timedOut: false, signal: null, aborted: true, spawned: false });
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxBuffer = opts.maxBuffer ?? 32 * 1024 * 1024;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, {
        env: opts.env ? { ...process.env, ...opts.env } : process.env,
        cwd: opts.cwd,
        stdio: [opts.ownerPipe ? "pipe" : "ignore", "pipe", "pipe"],
        // Windows: node handles .cmd/.exe resolution for known tools via shell:false + full name
        windowsHide: true,
      });
    } catch (err) {
      resolve({ code: -1, stdout: "", stderr: String(err?.message ?? err), timedOut: false, signal: null, spawned: false });
      return;
    }
    if (opts.ownerPipe) child.stdin.on("error", () => {});
    opts.onSpawn?.(child);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let hardKill;
    const terminate = () => {
      try { child.kill("SIGTERM"); } catch {}
      hardKill ??= setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 1500);
    };
    const abort = () => terminate();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = timeoutMs === 0 ? null : setTimeout(() => {
      timedOut = true;
      terminate();
    }, timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      if (stdout.length < maxBuffer) stdout += d;
      opts.onStdout?.(d);
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < maxBuffer) stderr += d;
    });
    const finish = (code, exitSignal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hardKill);
      signal?.removeEventListener("abort", abort);
      resolve({ code, stdout, stderr, timedOut, signal: exitSignal, spawned: !!child.pid, ...(signal?.aborted ? { aborted: true } : {}) });
    };
    child.on("error", (err) => {
      stderr += String(err?.message ?? err);
      finish(-1, null);
    });
    child.on("close", (code, signal) => finish(code, signal));
  });
}

export function startAgent(cmd, args = []) {
  let child;
  try { child = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); }
  catch { return null; }
  const pending = new Map();
  let next = 0, buffer = "", closed = false;
  const fail = () => {
    closed = true;
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.resolve(null); }
    pending.clear();
  };
  child.on("error", fail);
  child.on("close", fail);
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      const waiter = pending.get(message?.id);
      if (!waiter) continue;
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    }
  });
  child.unref();
  child.stdin.unref?.();
  child.stdout.unref?.();
  return {
    get alive() { return !closed && child.exitCode === null && child.signalCode === null; },
    request(cmd, body = {}, timeoutMs = 1500, { signal } = {}) {
      if (closed) return Promise.resolve(null);
      if (signal?.aborted) return Promise.resolve({ ok: false, aborted: true, error: "computer request cancelled", request_dispatched: false });
      const id = ++next;
      return new Promise((resolve) => {
        const finish = (value) => { signal?.removeEventListener("abort", abort); resolve(value); };
        const cancel = (value) => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          if (cmd === "execute" && !closed) child.stdin.write(JSON.stringify({ cmd: "cancel", cancel_id: id }) + "\n");
          finish(value);
        };
        const abort = () => cancel({ ok: false, aborted: true, error: "computer request cancelled", request_dispatched: true });
        const timer = setTimeout(() => cancel(cmd === "execute" ? { ok: false, timed_out: true, error: "native command timed out", request_dispatched: true } : null), timeoutMs);
        pending.set(id, { resolve: finish, timer });
        signal?.addEventListener("abort", abort, { once: true });
        child.stdin.write(JSON.stringify({ ...body, id, cmd }) + "\n");
      });
    },
    close() {
      closed = true;
      try { child.stdin.end(); } catch {}
    },
  };
}

/** A native input owner acknowledges its press, then releases on stdin EOF. */
export async function runInputLease(cmd, args = [], opts = {}) {
  throwIfAborted();
  let child, buffer = "", stopped = false, closed = false, killTimer;
  const pending = [];
  const reply = () => new Promise((resolve, reject) => pending.push({ resolve, reject }));
  const ready = reply();
  const completion = run(cmd, args, {
    ...opts, ownerPipe: true, timeoutMs: 0,
    onSpawn: (process) => { child = process; },
    onStdout: (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
        const waiter = pending.shift();
        if (!waiter) continue;
        try { waiter.resolve(JSON.parse(line)); }
        catch { waiter.reject(new ExecError("Native input owner returned an invalid receipt")); }
      }
    },
  });
  completion.then((result) => {
    closed = true;
    clearTimeout(killTimer);
    const error = Object.assign(new ExecError(result.stderr || "Native input owner closed", result), { code: result.aborted ? "cancelled" : "input_owner_closed" });
    for (const waiter of pending.splice(0)) waiter.reject(error);
  });
  const release = async (message = {}) => {
    if (!stopped) {
      stopped = true;
      if (!closed) {
        child?.stdin.end(JSON.stringify({ ...message, release: true }) + "\n");
        killTimer = setTimeout(() => {
          child?.kill("SIGTERM");
          killTimer = setTimeout(() => child?.kill("SIGKILL"), 750);
        }, 750);
      }
    }
    const result = await completion;
    clearTimeout(killTimer);
    if (result.code !== 0) throw Object.assign(new ExecError(result.stderr || "Native input cleanup failed", result), { code: result.aborted ? "cancelled" : "input_release_failed" });
  };
  let timer;
  try {
    const receipt = await Promise.race([ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new ExecError("Native input owner did not acknowledge input")), opts.timeoutMs ?? 20_000); })]);
    if ((receipt?.action_sent !== true && receipt?.input_prepared !== true) || receipt?.input_lease !== true) throw new ExecError("Native input owner did not confirm a live input lease");
    return { receipt, release, async send(message) {
      const signal = currentSignal();
      let commandTimer, abort;
      try {
        throwIfAborted(signal);
        if (closed || stopped || child?.exitCode !== null || child?.signalCode) throw Object.assign(new ExecError("Native input owner is closed"), { code: "input_owner_closed" });
        const next = reply();
        const cancelled = new Promise((_, reject) => {
          abort = () => reject(Object.assign(new ExecError("computer request cancelled"), { code: "cancelled" }));
          signal?.addEventListener("abort", abort, { once: true });
        });
        child.stdin.write(JSON.stringify(message) + "\n");
        return await Promise.race([next, cancelled, new Promise((_, reject) => { commandTimer = setTimeout(() => reject(new ExecError("Native input owner did not acknowledge pointer motion")), opts.timeoutMs ?? 20_000); })]);
      }
      catch (error) { await release().catch(() => {}); throw error; }
      finally { clearTimeout(commandTimer); signal?.removeEventListener("abort", abort); }
    } };
  } catch (error) {
    await release().catch(() => {});
    throw error;
  } finally { clearTimeout(timer); }
}

/** run() and throw a typed error on non-zero exit / timeout. */
export async function runOk(cmd, args = [], opts = {}) {
  const r = await run(cmd, args, opts);
  if (r.aborted) throw Object.assign(new ExecError("computer request cancelled", r), { code: "cancelled" });
  if (r.timedOut) throw new ExecError(`timeout after ${opts.timeoutMs ?? 20_000}ms: ${cmd}`, r);
  if (r.code !== 0) throw new ExecError(`${cmd} exited ${r.code}: ${trim(r.stderr || r.stdout)}`, r);
  return r;
}

export class ExecError extends Error {
  constructor(message, result) {
    super(message);
    this.name = "ExecError";
    this.result = result;
  }
}

/**
 * True when the executable exists on PATH. Resolved in-process against PATH
 * (and PATHEXT on Windows) instead of spawning `which`/`where`: a cold
 * `where.exe` on a loaded Windows runner exceeded the old 5s probe budget and
 * reported a present tool as missing (tag CI for v0.11.2/v0.11.3).
 */
export async function have(cmd) {
  if (typeof cmd !== "string" || !cmd) return false;
  const win = process.platform === "win32";
  const exts = win ? ["", ...String(process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const executable = (file) => {
    try {
      if (!fs.statSync(file).isFile()) return false;
      if (!win) fs.accessSync(file, fs.constants.X_OK);
      return true;
    } catch { return false; }
  };
  if (cmd.includes("/") || (win && cmd.includes("\\"))) return exts.some((ext) => executable(cmd + ext));
  const dirs = String(process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter(Boolean);
  return dirs.some((dir) => exts.some((ext) => executable(path.join(dir, cmd + ext))));
}

export function trim(s, n = 400) {
  s = String(s ?? "").trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/** Parse JSON safely, returning fallback on failure. */
export function tryJson(s, fallback = null) {
  try { return JSON.parse(s); } catch { return fallback; }
}

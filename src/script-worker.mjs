import vm from "node:vm";
import { workerData } from "node:worker_threads";

const { code, port, maxLogUnits } = workerData;

const context = vm.createContext(Object.create(null), {
  codeGeneration: { strings: false, wasm: false },
});

const rejectDynamicImport = () => {
  throw new Error("dynamic import is disabled in run_script");
};

let receiveFromHost = null;
port.on("message", (raw) => {
  if (!receiveFromHost) return;
  try {
    receiveFromHost(typeof raw === "string" ? raw : JSON.stringify(raw));
  } catch {}
});

function sendToHost(raw) {
  if (typeof raw !== "string") return;
  try {
    port.postMessage(raw);
  } catch {}
}

function registerReceiver(fn) {
  receiveFromHost = typeof fn === "function" ? fn : null;
}

const bootstrapSource = `(function(sendHost, onHost) {
  "use strict";
  try { delete globalThis.WebAssembly; } catch {}
  try { delete globalThis.process; } catch {}
  try { delete globalThis.require; } catch {}
  try { delete globalThis.fetch; } catch {}
  try { delete globalThis.Buffer; } catch {}
  try { delete globalThis.setTimeout; } catch {}
  try { delete globalThis.setInterval; } catch {}
  try { delete globalThis.setImmediate; } catch {}
  try { delete globalThis.clearTimeout; } catch {}
  try { delete globalThis.clearInterval; } catch {}
  try { delete globalThis.clearImmediate; } catch {}
  try { delete globalThis.queueMicrotask; } catch {}

  const jsonStringify = JSON.stringify;
  const jsonParse = JSON.parse;
  const str = String;
  const hasOwn = Object.prototype.hasOwnProperty;
  const regexTest = RegExp.prototype.test;
  const pending = new Map();
  let nextId = 0;

  onHost((raw) => {
    const msg = jsonParse(raw);
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    if (msg.ok) {
      entry.resolve(msg.value);
    } else {
      const err = new Error(str((msg.error && msg.error.message) || "tool_error"));
      if (msg.error && msg.error.code) err.code = str(msg.error.code);
      entry.reject(err);
    }
  });

  const rpc = (op, payload) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    sendHost(jsonStringify({ id, op, payload }));
  });

  const REF_RE = /^s-[0-9a-f]{16}-[1-9][0-9]*:(0|[1-9][0-9]*)$/;
  const isRef = (v) => typeof v === "string" && regexTest.call(REF_RE, v);

  async function resolveTargetArg(target, scopeAppRef, toolName) {
    if (target == null) return undefined;
    if (typeof target === "string") {
      if (isRef(target)) return target;
      const found = await rpc("find", {
        query: target,
        ...(scopeAppRef ? { app_ref: scopeAppRef } : {}),
        ...(toolName ? { toolName } : {}),
      });
      return found.ref;
    }
    if (typeof target === "object" && !Array.isArray(target)) {
      if (isRef(target.ref)) return target.ref;
      if (target.type === "coordinate" || target.type === "element") return target;
      if (typeof target.x === "number" && typeof target.y === "number") {
        const out = { type: "coordinate", x: Math.round(target.x), y: Math.round(target.y) };
        if (typeof target.raster_id === "string") out.raster_id = target.raster_id;
        if (typeof target.space === "string") out.space = target.space;
        return out;
      }
      if (typeof target.query === "string" || typeof target.name === "string" || typeof target.role === "string") {
        const found = await rpc("find", {
          ...(scopeAppRef && target.app_ref === undefined ? { app_ref: scopeAppRef } : {}),
          ...target,
          ...(toolName ? { toolName } : {}),
        });
        return found.ref;
      }
    }
    return target;
  }

  function extractAppRef(opened, nameOrOpts) {
    const src = opened && opened.resolved && typeof opened.resolved === "object"
      ? opened.resolved
      : (typeof nameOrOpts === "string" ? { name: nameOrOpts } : (nameOrOpts && typeof nameOrOpts === "object" ? nameOrOpts : {}));
    const out = {};
    if (Number.isInteger(src.pid) && src.pid > 0) out.pid = src.pid;
    if (typeof src.bundle_id === "string" && src.bundle_id) out.bundle_id = src.bundle_id;
    if (typeof src.name === "string" && src.name) out.name = src.name;
    return Object.freeze(out);
  }

  function makeClickArgs(target, opts, extra) {
    if (target && typeof target === "object" && !Array.isArray(target) && hasOwn.call(target, "target")) {
      return { rawTarget: target.target, baseArgs: { ...target, ...(extra || {}) } };
    }
    return { rawTarget: target, baseArgs: { ...(opts || {}), ...(extra || {}) } };
  }

  function safeJson(val) {
    if (val === undefined) return "null";
    try {
      const s = jsonStringify(val);
      return s === undefined ? "null" : s;
    } catch {
      return jsonStringify(str(val));
    }
  }

  const cu = Object.freeze({
    async open(nameOrOpts, opts) {
      const args = typeof nameOrOpts === "string"
        ? { ...(opts || {}), name: nameOrOpts }
        : { ...(nameOrOpts || {}) };
      return rpc("call", { tool: "open_application", args });
    },
    async app(nameOrOpts, opts) {
      const opened = await cu.open(nameOrOpts, opts);
      const ref = extractAppRef(opened, nameOrOpts);
      const hasRef = Object.keys(ref).length > 0;
      const scopeRef = hasRef ? ref : null;
      return Object.freeze({
        ref,
        opened,
        async state(sOpts) {
          const args = sOpts && typeof sOpts === "object" ? { ...sOpts } : {};
          if (scopeRef && args.app_ref === undefined) args.app_ref = scopeRef;
          return rpc("call", { tool: "get_app_state", args });
        },
        async find(selector) {
          const args = typeof selector === "string" ? { query: selector } : { ...(selector || {}) };
          if (scopeRef && args.app_ref === undefined) args.app_ref = scopeRef;
          return rpc("find", args);
        },
        async waitFor(selector) {
          const args = typeof selector === "string" ? { query: selector } : { ...(selector || {}) };
          if (scopeRef && args.app_ref === undefined) args.app_ref = scopeRef;
          return rpc("waitFor", args);
        },
        async click(target, cOpts) {
          const { rawTarget, baseArgs } = makeClickArgs(target, cOpts);
          const resolved = await resolveTargetArg(rawTarget, scopeRef, "click");
          return rpc("call", { tool: "click", args: { ...baseArgs, target: resolved }, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async doubleClick(target, cOpts) {
          const { rawTarget, baseArgs } = makeClickArgs(target, cOpts, { button: "left", clicks: 2 });
          const resolved = await resolveTargetArg(rawTarget, scopeRef, "double_click");
          return rpc("call", { tool: "click", args: { ...baseArgs, target: resolved }, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async rightClick(target, cOpts) {
          const { rawTarget, baseArgs } = makeClickArgs(target, cOpts, { button: "right", clicks: 1 });
          const resolved = await resolveTargetArg(rawTarget, scopeRef, "right_click");
          return rpc("call", { tool: "click", args: { ...baseArgs, target: resolved }, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async hover(target, hOpts) {
          const { rawTarget, baseArgs } = makeClickArgs(target, hOpts, { action: "move" });
          const resolved = await resolveTargetArg(rawTarget, scopeRef, "pointer");
          return rpc("call", { tool: "pointer", args: { ...baseArgs, target: resolved }, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async type(textOrOpts, tOpts) {
          const args = typeof textOrOpts === "string"
            ? { ...(tOpts || {}), text: textOrOpts }
            : { ...(textOrOpts || {}) };
          if (args.target !== undefined) args.target = await resolveTargetArg(args.target, scopeRef, "type");
          return rpc("call", { tool: "type", args, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async key(keyOrOpts, kOpts) {
          const args = typeof keyOrOpts === "string"
            ? { ...(kOpts || {}), text: keyOrOpts }
            : { ...(keyOrOpts || {}) };
          if (args.target !== undefined) args.target = await resolveTargetArg(args.target, scopeRef, "key");
          return rpc("call", { tool: "key", args, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async scroll(targetOrOpts, direction, amount) {
          let args;
          if (targetOrOpts && typeof targetOrOpts === "object" && !Array.isArray(targetOrOpts) && hasOwn.call(targetOrOpts, "target")) {
            args = { ...targetOrOpts };
          } else {
            args = { ...(direction && typeof direction === "object" ? direction : {}), target: targetOrOpts };
            if (direction !== undefined && typeof direction !== "object") args.direction = direction;
            if (amount !== undefined) args.amount = amount;
          }
          if (args.target !== undefined) args.target = await resolveTargetArg(args.target, scopeRef, "scroll");
          return rpc("call", { tool: "scroll", args, ...(scopeRef ? { app: scopeRef } : {}) });
        },
        async setValue(target, value, vOpts) {
          const resolved = await resolveTargetArg(target, scopeRef, "set_value");
          return rpc("call", { tool: "set_value", args: { ...(vOpts || {}), target: resolved, value } });
        },
        async getValue(target, vOpts) {
          const resolved = await resolveTargetArg(target, scopeRef, "get_value");
          return rpc("call", { tool: "get_value", args: { ...(vOpts || {}), target: resolved } });
        },
        async screenshot(sOpts) {
          const args = sOpts && typeof sOpts === "object" ? { ...sOpts } : {};
          if (scopeRef && args.app_ref === undefined) args.app_ref = scopeRef;
          return rpc("call", { tool: "screenshot", args });
        },
        async menu(menuPath, mOpts) {
          const args = mOpts && typeof mOpts === "object" ? { ...mOpts } : {};
          if (scopeRef && args.app_ref === undefined) args.app_ref = scopeRef;
          args.path = Array.isArray(menuPath) ? menuPath.map((p) => str(p)) : [str(menuPath)];
          return rpc("call", { tool: "invoke_menu", args });
        },
      });
    },
    async state(opts) {
      return rpc("call", { tool: "get_app_state", args: opts || {} });
    },
    async screenshot(opts) {
      return rpc("call", { tool: "screenshot", args: opts || {} });
    },
    async find(selector) {
      const args = typeof selector === "string" ? { query: selector } : { ...(selector || {}) };
      return rpc("find", args);
    },
    async waitFor(selector) {
      const args = typeof selector === "string" ? { query: selector } : { ...(selector || {}) };
      return rpc("waitFor", args);
    },
    async click(target, opts) {
      const { rawTarget, baseArgs } = makeClickArgs(target, opts);
      const resolved = await resolveTargetArg(rawTarget, null, "click");
      return rpc("call", { tool: "click", args: { ...baseArgs, target: resolved } });
    },
    async hover(target, opts) {
      const { rawTarget, baseArgs } = makeClickArgs(target, opts, { action: "move" });
      const resolved = await resolveTargetArg(rawTarget, null, "pointer");
      return rpc("call", { tool: "pointer", args: { ...baseArgs, target: resolved } });
    },
    async type(textOrOpts, opts) {
      const args = typeof textOrOpts === "string"
        ? { ...(opts || {}), text: textOrOpts }
        : { ...(textOrOpts || {}) };
      if (args.target !== undefined) args.target = await resolveTargetArg(args.target, null, "type");
      return rpc("call", { tool: "type", args });
    },
    async key(keyOrOpts, opts) {
      const args = typeof keyOrOpts === "string"
        ? { ...(opts || {}), text: keyOrOpts }
        : { ...(keyOrOpts || {}) };
      if (args.target !== undefined) args.target = await resolveTargetArg(args.target, null, "key");
      return rpc("call", { tool: "key", args });
    },
    async scroll(targetOrOpts, direction, amount) {
      let args;
      if (targetOrOpts && typeof targetOrOpts === "object" && !Array.isArray(targetOrOpts) && hasOwn.call(targetOrOpts, "target")) {
        args = { ...targetOrOpts };
      } else {
        args = { ...(direction && typeof direction === "object" ? direction : {}), target: targetOrOpts };
        if (direction !== undefined && typeof direction !== "object") args.direction = direction;
        if (amount !== undefined) args.amount = amount;
      }
      if (args.target !== undefined) args.target = await resolveTargetArg(args.target, null, "scroll");
      return rpc("call", { tool: "scroll", args });
    },
    async setValue(target, value, opts) {
      const resolved = await resolveTargetArg(target, null, "set_value");
      return rpc("call", { tool: "set_value", args: { ...(opts || {}), target: resolved, value } });
    },
    async getValue(target, opts) {
      const resolved = await resolveTargetArg(target, null, "get_value");
      return rpc("call", { tool: "get_value", args: { ...(opts || {}), target: resolved } });
    },
    async sleep(ms) {
      return rpc("sleep", { ms: Number(ms) || 0 });
    },
    async call(tool, args) {
      return rpc("call", { tool: str(tool || ""), args: args || {} });
    },
    log(...items) {
      const parts = items.map((item) => typeof item === "string" ? item : safeJson(item));
      // One extra unit lets the runner distinguish an exact fit from a clipped line.
      sendHost(jsonStringify({ op: "log", text: parts.join(" ").slice(0, ${maxLogUnits + 1}) }));
    },
    async record(fn, opts) {
      if (typeof fn !== "function") throw new TypeError("cu.record requires a function");
      const started = await rpc("call", { tool: "recording", args: { ...(opts || {}), action: "start" } });
      const recId = started && started.id;
      if (!recId) throw new Error("recording start did not return an id");
      let value;
      let caught;
      let failed = false;
      let stopped = null;
      try {
        value = await fn(started);
      } catch (err) {
        failed = true;
        caught = err;
      } finally {
        try {
          stopped = await rpc("call", { tool: "recording", args: { action: "stop", id: recId } });
        } catch (stopErr) {
          if (!failed) throw stopErr;
        }
      }
      if (failed) throw caught;
      return { recording: stopped, result: value };
    },
  });

  Object.defineProperty(globalThis, "cu", {
    value: cu,
    writable: false,
    enumerable: true,
    configurable: false,
  });

  return function runUserFn(fn) {
    Promise.resolve().then(() => fn(cu)).then(
      (value) => {
        sendHost(jsonStringify({ op: "done", ok: true, valueJson: safeJson(value) }));
      },
      (err) => {
        const message = err && typeof err === "object" && err.message ? str(err.message) : str(err);
        const code = err && typeof err === "object" && err.code ? str(err.code) : "script_error";
        const name = err && typeof err === "object" && err.name ? str(err.name) : "Error";
        sendHost(jsonStringify({ op: "done", ok: false, error: { code, message, name } }));
      },
    );
  };
})`;

try {
  const bootstrapScript = new vm.Script(bootstrapSource, {
    filename: "cu-bootstrap.js",
    importModuleDynamically: rejectDynamicImport,
  });
  const init = bootstrapScript.runInContext(context);
  const runUserFn = init(sendToHost, registerReceiver);

  const userScript = new vm.Script(`(async function(cu) {\n${code}\n})`, {
    filename: "cu-script.js",
    importModuleDynamically: rejectDynamicImport,
  });
  const userFn = userScript.runInContext(context);
  runUserFn(userFn);
} catch (err) {
  sendToHost(JSON.stringify({
    op: "done",
    ok: false,
    error: {
      code: "script_syntax_error",
      name: String(err?.name || "SyntaxError"),
      message: String(err?.message || err),
    },
  }));
}

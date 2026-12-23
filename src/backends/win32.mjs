import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { run, ExecError, tryJson, withSignal, currentSignal, throwIfAborted } from "../exec.mjs";
import { createBrowser } from "../browser-cdp.mjs";
import { pngSize } from "../png-size.mjs";
import { recordingsDir, recordingsOutputPath, defaultMaxDimension } from "../recordings.mjs";
import { stateDir } from "../registry.mjs";
import { effectiveContainerMode, effectiveAgentCursor, effectiveReduceMotion, effectiveUnbranded, effectiveDemoMode } from "../settings.mjs";
import { isStrict } from "../approval-mode.mjs";
import { findWinCsc } from "../win32-compile.mjs";

const USER32 = `
using System;
using System.Runtime.InteropServices;
public static class User32 {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, uint dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public INPUTUNION u; }
  public const uint MOVED = 0x0001, LEFTDOWN = 0x0002, LEFTUP = 0x0004, RIGHTDOWN = 0x0008, RIGHTUP = 0x0010,
    MIDDLEDOWN = 0x0020, MIDDLEUP = 0x0040, WHEEL = 0x0800, HWHEEL = 0x1000, ABSOLUTE = 0x8000, VIRTUALKEY = 0x4000, KEYUP = 0x0002, UNICODE = 0x0004;
  public static INPUT MouseInput(uint flags, int x, int y, uint data) {
    return new INPUT { type = 0, u = new INPUTUNION { mi = new MOUSEINPUT { dx = x, dy = y, mouseData = data, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero } } };
  }
  public static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    return new INPUT { type = 1, u = new INPUTUNION { ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags, time = 0, dwExtraInfo = IntPtr.Zero } } };
  }
  public sealed class InputDeliveryException : InvalidOperationException {
    public readonly uint Inserted;
    public InputDeliveryException(uint inserted, int expected, int error)
      : base(String.Format("SendInput inserted {0} of {1} events (Win32 error {2})", inserted, expected, error)) { Inserted = inserted; }
  }
  public static void SendChecked(INPUT[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent != (uint)inputs.Length) {
      int error = Marshal.GetLastWin32Error();
      throw new InputDeliveryException(sent, inputs.Length, error);
    }
  }
  public static void SendKey(ushort vk, uint flags) {
    SendChecked(new INPUT[] { KeyInput(vk, 0, flags) });
  }
  public static void SendString(string text) {
    foreach (char c in text) {
      INPUT up = KeyInput(0, c, UNICODE | KEYUP);
      try { SendChecked(new INPUT[] { KeyInput(0, c, UNICODE), up }); }
      catch (InputDeliveryException failure) {
        if (failure.Inserted == 1) {
          try { SendChecked(new INPUT[] { up }); }
          catch (Exception cleanup) {
            throw new AggregateException("Unicode input failed: " + failure.Message + "; key-up recovery failed: " + cleanup.Message, failure, cleanup);
          }
        }
        throw;
      }
    }
  }
}`;

const VK = {
  return: 0x0d, enter: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, space: 0x20,
  backspace: 0x08, delete: 0x2e, home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, capslock: 0x14, insert: 0x2d,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77,
  f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
};
const MODVK = { ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10, win: 0x5b, meta: 0x5b, cmd: 0x5b };

const USER32_PRELUDE = `$ErrorActionPreference = 'Stop';\nAdd-Type -TypeDefinition @'\n${USER32}\n'@ -ErrorAction Stop;`;

const UIA_PRELUDE = `Add-Type -AssemblyName UIAutomationClient;
Add-Type -AssemblyName UIAutomationTypes;
Add-Type -ReferencedAssemblies ([System.Windows.Automation.AutomationElement].Assembly.Location) -TypeDefinition @'
using System.Windows.Automation;
public static class CUAutomationProviders {
  public static void Register() {
    var assembly = typeof(AutomationElement).Assembly.GetName();
    assembly.Name = "UIAutomationClientsideProviders";
    try { ClientSettings.RegisterClientSideProviderAssembly(assembly); }
    catch (System.NullReferenceException) { ClientSettings.RegisterClientSideProviderAssembly(assembly); }
  }
}
'@;
[CUAutomationProviders]::Register();`;

function assertEventStrategy(strategy) {
  if (strategy != null && strategy !== "auto" && strategy !== "event") {
    throw new ExecError(`strategy "${strategy}" is macOS-only; this backend dispatches coordinate clicks as raw pointer events — use an element target for a semantic action`);
  }
}

function unsupportedSelector(message) {
  return Object.assign(new ExecError(message), { code: "unsupported_selector" });
}

function elementScript(target) {
  const ids = [target?.runtime_id, target?.window_runtime_id];
  if (ids.some(id => !Array.isArray(id) || !id.length || !id.every(Number.isInteger))
      || !Array.isArray(target?.path) || target.path[0] !== 0 || !target.path.every(i => Number.isInteger(i) && i >= 0)
      || (target.windowIndex != null && target.windowIndex !== 0) || Object.hasOwn(target, "window_id")) {
    throw unsupportedSelector("Windows semantic actions require a fresh observed element with window and element runtime identities");
  }
  const encoded = Buffer.from(JSON.stringify(target), "utf16le").toString("base64");
  return `${UIA_PRELUDE}
$target = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')) | ConvertFrom-Json;
$root = [System.Windows.Automation.AutomationElement]::RootElement;
$windows = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition));
$matches = @($windows | Where-Object { ($_.GetRuntimeId() -join ',') -ceq ($target.window_runtime_id -join ',') });
if ($matches.Count -ne 1) { throw 'element_stale: observed window no longer exists' }
$cur = $matches[0];
if ($target.app_ref.name -and $cur.Current.Name -cne $target.app_ref.name) { throw 'element_stale: window identity changed' }
if ($target.app_ref.pid -and $cur.Current.ProcessId -ne $target.app_ref.pid) { throw 'element_stale: window process changed' }
for ($step = 1; $step -lt $target.path.Count; $step++) {
  $kids = $cur.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition);
  $i = $target.path[$step];
  if ($i -ge $kids.Count) { throw 'element_stale: observed path changed' }
  $cur = $kids[$i];
}
if (($cur.GetRuntimeId() -join ',') -cne ($target.runtime_id -join ',')) { throw 'element_stale: observed element was replaced' }
if ($target.role -and ($cur.Current.ControlType.ProgrammaticName -replace '^ControlType\\.', '') -cne $target.role) { throw 'element_stale: role changed' }
if ($null -ne $target.label -and $cur.Current.Name -cne $target.label) { throw 'element_stale: label changed' }
if (-not $cur.Current.IsEnabled) { throw 'element_disabled: observed element is disabled' }
`;
}

const OWNER_TYPE = `Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class CUOwner {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
  static string Describe(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero) return "";
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var title = new StringBuilder(512); GetWindowText(hwnd, title, title.Capacity);
    var cls = new StringBuilder(256); GetClassName(hwnd, cls, cls.Capacity);
    return pid + "|" + hwnd.ToInt64() + "|" + cls + "|" + title;
  }
  public static string Foreground() { return Describe(GetForegroundWindow()); }
  public static string At(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    IntPtr h = WindowFromPoint(p);
    if (h == IntPtr.Zero) return "";
    IntPtr root = GetAncestor(h, 2);
    return Describe(root == IntPtr.Zero ? h : root);
  }
}
'@;
$ErrorActionPreference = 'Stop';
`;

function inputCode(message) {
  return /\b(element_stale|element_disabled|element_read_only|focused_control_unknown|cursor_move_failed)\b/.exec(message)?.[1];
}

function resolveWin32AgentSource() {
  return fileURLToPath(new URL("../../app/windows/win32-agent.cs", import.meta.url));
}

function hasNativeAgentAsset() {
  if (process.env.CODEWHALE_CU_WIN32_AGENT_BIN && fs.existsSync(process.env.CODEWHALE_CU_WIN32_AGENT_BIN)) return true;
  return fs.existsSync(resolveWin32AgentSource());
}

function buildAgentHostScript(sourcePath) {
  const compiler = findWinCsc();
  const frameworkDir = compiler ? compiler.frameworkDir : path.join(process.env.SystemRoot || "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319");
  const wpfDir = path.join(frameworkDir, "WPF");
  const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  return `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$src = Get-Content -Raw -Encoding UTF8 -LiteralPath ${lit(sourcePath)}
Add-Type -TypeDefinition $src -ReferencedAssemblies @(
  'System.Windows.Forms',
  'System.Drawing',
  'System.Web.Extensions',
  ${lit(path.join(wpfDir, "UIAutomationClient.dll"))},
  ${lit(path.join(wpfDir, "UIAutomationTypes.dll"))},
  ${lit(path.join(wpfDir, "WindowsBase.dll"))}
)
[void][CodewhaleComputerUse.Program]::Main(@())
`;
}

function protectedPidsEnv() {
  const existing = String(process.env.CODEWHALE_CU_PROTECTED_PIDS || "").split(",").map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  if (!existing.includes(String(process.pid))) existing.push(String(process.pid));
  return existing.join(",");
}

function spawnNativeAgent() {
  const explicitBin = process.env.CODEWHALE_CU_WIN32_AGENT_BIN && fs.existsSync(process.env.CODEWHALE_CU_WIN32_AGENT_BIN)
    ? process.env.CODEWHALE_CU_WIN32_AGENT_BIN
    : null;
  const agentEnv = { ...process.env, CODEWHALE_CU_PROTECTED_PIDS: protectedPidsEnv() };
  let child;
  if (explicitBin) {
    child = spawn(explicitBin, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: agentEnv });
  } else {
    const encoded = Buffer.from(buildAgentHostScript(resolveWin32AgentSource()), "utf16le").toString("base64");
    child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass", "-STA", "-EncodedCommand", encoded], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: agentEnv,
    });
  }
  let seq = 0;
  let buf = "";
  let stderr = "";
  let closed = false;
  let warmed = false;
  const pending = new Map();
  child.stdin.on("error", () => {});

  const setStreamsRef = (active) => {
    const fn = active ? "ref" : "unref";
    try { child[fn]?.(); } catch {}
    try { child.stdin?.[fn]?.(); } catch {}
    try { child.stdout?.[fn]?.(); } catch {}
    try { child.stderr?.[fn]?.(); } catch {}
  };
  const killOnExit = () => { try { child.kill(); } catch {} };
  process.once("exit", killOnExit);

  const failAll = (reason) => {
    closed = true;
    process.removeListener("exit", killOnExit);
    setStreamsRef(false);
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.signal?.removeEventListener("abort", entry.onAbort);
      entry.reject(reason);
    }
    pending.clear();
  };

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const entry = pending.get(msg.id);
      if (!entry) continue;
      pending.delete(msg.id);
      warmed = true;
      clearTimeout(entry.timer);
      entry.signal?.removeEventListener("abort", entry.onAbort);
      if (pending.size === 0) setStreamsRef(false);
      if (entry.stopped) {
        entry.reject(entry.stopped(entry.input === true && (msg.ok === true || msg.input_started !== false)));
      } else if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        const err = Object.assign(new ExecError(msg.error || "win32-agent error"), {
          code: msg.code || inputCode(String(msg.error || "")),
          ...(entry.input === true && msg.input_started !== false ? { inputMayHaveBeenSent: true } : {}),
        });
        entry.reject(err);
      }
    }
  });
  child.on("error", (err) => failAll(Object.assign(new ExecError(`win32-agent failed: ${err.message}`), { code: "agent_unavailable" })));
  child.on("exit", (code) => failAll(Object.assign(new ExecError(`win32-agent exited (${code})${stderr ? `: ${stderr.trim()}` : ""}`), { code: "agent_exited" })));
  setStreamsRef(false);

  return {
    get alive() { return !closed && child.exitCode === null && child.signalCode === null; },
    request(tool, args = {}, { timeoutMs = 30_000, input = false } = {}) {
      const signal = currentSignal();
      throwIfAborted(signal);
      if (closed) return Promise.reject(Object.assign(new ExecError("win32-agent is closed"), { code: "agent_exited" }));
      const id = ++seq;
      const effectiveTimeoutMs = warmed ? timeoutMs : Math.max(timeoutMs, 15_000);
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, signal, input };
        const stop = (failure) => {
          signal?.removeEventListener("abort", onAbort);
          clearTimeout(entry.timer);
          entry.stopped = failure;
          try { child.stdin.write(JSON.stringify({ id: ++seq, tool: "cancel", args: { id: String(id) } }) + "\n"); } catch {}
          entry.timer = setTimeout(() => {
            pending.delete(id);
            if (pending.size === 0) setStreamsRef(false);
            reject(failure(input === true));
          }, 700);
        };
        const onAbort = () => stop((sent) => Object.assign(new ExecError("computer request cancelled"), { code: "cancelled", ...(sent ? { inputMayHaveBeenSent: true } : {}) }));
        entry.onAbort = onAbort;
        entry.timer = setTimeout(() => stop((sent) => Object.assign(new ExecError(`win32-agent "${tool}" timed out after ${effectiveTimeoutMs}ms`), { code: "agent_timeout", ...(sent ? { inputMayHaveBeenSent: true } : {}) })), effectiveTimeoutMs);
        signal?.addEventListener("abort", onAbort, { once: true });
        pending.set(id, entry);
        setStreamsRef(true);
        try {
          child.stdin.write(JSON.stringify({ id, tool, args, timeout_ms: Math.max(1_000, timeoutMs - 500) }) + "\n");
        } catch (err) {
          pending.delete(id);
          clearTimeout(entry.timer);
          signal?.removeEventListener("abort", onAbort);
          if (pending.size === 0) setStreamsRef(false);
          reject(Object.assign(new ExecError(`win32-agent write failed: ${err.message}`), { code: "agent_exited" }));
        }
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      process.removeListener("exit", killOnExit);
      try { child.stdin.write(JSON.stringify({ id: ++seq, tool: "shutdown", args: {} }) + "\n"); } catch {}
      try { child.stdin.end(); } catch {}
      await new Promise((resolve) => {
        const done = () => { clearTimeout(t); setStreamsRef(false); resolve(); };
        const t = setTimeout(() => { try { child.kill(); } catch {} done(); }, 1_000);
        if (child.exitCode !== null || child.signalCode !== null) { done(); return; }
        child.once("exit", done);
      });
    },
  };
}

export function create(opts = {}) {
  const injectedRun = opts.exec && typeof opts.exec.run === "function" ? opts.exec.run : null;
  const hasCustomRunner = Boolean(injectedRun && injectedRun !== run);
  const injectedAgent = opts.exec && opts.exec.win32Agent ? opts.exec.win32Agent : null;
  const useNativeAgent = Boolean(injectedAgent) || (process.platform === "win32" && !hasCustomRunner && process.env.CODEWHALE_CU_WIN32_AGENT !== "off" && hasNativeAgentAsset());
  const runner = injectedRun ?? run;
  const browser = createBrowser({ platform: "win32" });
  const onCursorEvent = typeof opts.onCursorEvent === "function" ? opts.onCursorEvent : null;

  let nativeAgent = injectedAgent;
  let lastRaster = null;
  let rasters = new Map();
  let activeDisplay = null;
  let boundApp = null;
  let container = null;
  let foregroundInput = false;
  let priorHwnd = 0;
  let pointer = null;
  let pointerMeta = null;
  let pointerSeq = 0;
  const heldButtons = new Set();
  const heldKeys = new Set();

  function getAgent() {
    if (injectedAgent) return injectedAgent;
    if (!nativeAgent || !nativeAgent.alive) {
      nativeAgent = spawnNativeAgent();
    }
    return nativeAgent;
  }

  async function agentCall(tool, args = {}, options = {}) {
    return getAgent().request(tool, args, options);
  }

  function emitCursor(x, y, meta = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    pointerSeq += 1;
    pointer = { x: Math.round(x), y: Math.round(y) };
    pointerMeta = { x: pointer.x, y: pointer.y, seq: pointerSeq, ...meta };
    if (onCursorEvent && effectiveAgentCursor()) {
      const reduceMotion = effectiveReduceMotion();
      try {
        onCursorEvent({
          x: pointer.x,
          y: pointer.y,
          kind: meta.kind ?? "move",
          click: meta.click === true,
          clicks: meta.clicks ?? (meta.click ? 1 : 0),
          ...(Number.isFinite(meta.from_x) && Number.isFinite(meta.from_y) ? { from_x: Math.round(meta.from_x), from_y: Math.round(meta.from_y) } : {}),
          glide_ms: reduceMotion ? 0 : 180,
          reduce_motion: reduceMotion,
          enabled: true,
        });
      } catch {}
    }
  }

  function buildPointer(frame) {
    if (!frame || !pointer || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)
        || !(frame.w > 0) || !(frame.h > 0)
        || pointer.x < frame.x || pointer.x > frame.x + frame.w
        || pointer.y < frame.y || pointer.y > frame.y + frame.h) {
      return null;
    }
    const out = {
      nx: (pointer.x - frame.x) / frame.w,
      ny: (pointer.y - frame.y) / frame.h,
    };
    if (pointerMeta && pointerMeta.x === pointer.x && pointerMeta.y === pointer.y) {
      if (pointerMeta.kind) out.kind = pointerMeta.kind;
      if (pointerMeta.click) out.click = true;
      if (pointerMeta.clicks) out.clicks = pointerMeta.clicks;
      if (pointerMeta.seq) out.seq = pointerMeta.seq;
      if (Number.isFinite(pointerMeta.from_x) && Number.isFinite(pointerMeta.from_y)) {
        out.from_nx = Math.max(0, Math.min(1, (pointerMeta.from_x - frame.x) / frame.w));
        out.from_ny = Math.max(0, Math.min(1, (pointerMeta.from_y - frame.y) / frame.h));
      }
      if (pointerMeta.scroll_dir) out.scroll_dir = pointerMeta.scroll_dir;
    }
    return out;
  }

  function requireInputOwner() {
    if (opts.exec?.persistentInputOwner !== true) throw Object.assign(new ExecError(
      "This held-input gesture requires a connected Codewhale Computer Use desktop helper so a disconnected client cannot leave keys or buttons pressed. Start the helper and reconnect before retrying."
    ), { code: "input_owner_required" });
  }

  async function ps(script, o = {}) {
    throwIfAborted();
    const encoded = Buffer.from(`$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue';\n[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false);\n${script}`, "utf16le").toString("base64");
    return runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      timeoutMs: o.timeoutMs ?? 25_000,
      maxBuffer: 32 * 1024 * 1024,
    });
  }

  async function psOk(script, o = {}) {
    const r = await ps(script, o);
    const mayHaveSent = o.input === true ? { inputMayHaveBeenSent: true } : {};
    if (r.aborted) throw Object.assign(new ExecError("computer request cancelled", r), { code: "cancelled", ...mayHaveSent });
    if (r.timedOut) throw Object.assign(new ExecError(`powershell timed out after ${o.timeoutMs ?? 25_000}ms`, r), mayHaveSent);
    if (r.code !== 0) {
      const raw = (r.stderr || r.stdout).trim();
      const messages = [...raw.matchAll(/<S S="Error">([\s\S]*?)<\/S>/g)].map(m => m[1]
        .replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&"));
      const text = (messages.join("") || raw).slice(0, 1600);
      const beforeInput = /\b(element_stale|element_disabled|element_read_only)\b|cursor_move_failed(?!: Windows refused the pointer move after)/.test(text);
      throw Object.assign(new ExecError(`powershell.exe exited ${r.code}: ${text}`, r), { code: inputCode(text), ...(o.input === true && !beforeInput ? { inputMayHaveBeenSent: true } : {}) });
    }
    return r;
  }

  async function psJson(script, o = {}) {
    const r = await psOk(script, o);
    const out = r.stdout.trim();
    const j = tryJson(out, null);
    if (!j) throw new ExecError(`powershell did not return JSON: ${(r.stderr || out).trim().slice(0, 300)}`, r);
    return j;
  }

  async function releaseInput({ buttons = [...heldButtons], keys = [...heldKeys] } = {}) {
    buttons = buttons.filter((button) => heldButtons.has(button));
    keys = keys.filter((key) => heldKeys.has(key));
    if (!buttons.length && !keys.length) return;
    if (useNativeAgent) {
      await withSignal(null, () => agentCall("release_input", { buttons, keys }, { timeoutMs: 2_000, input: true }));
    } else {
      const releases = [
        ...buttons.map((button) => `[User32]::mouse_event([User32]::${button}UP, 0, 0, 0, [UIntPtr]::Zero);`),
        ...keys.reverse().map((vk) => `[User32]::SendKey(${vk}, 2);`),
      ];
      await withSignal(null, () => withUser32(releases.join("\n"), { timeoutMs: 2_000 }));
    }
    for (const button of buttons) heldButtons.delete(button);
    for (const key of keys) heldKeys.delete(key);
  }

  async function readCursor() {
    if (useNativeAgent) {
      const j = await agentCall("cursor_position", {}, { timeoutMs: 5_000 });
      return { x: j.x, y: j.y };
    }
    const j = await psJson(`${USER32_PRELUDE}
$p = New-Object User32+POINT;
[void][User32]::GetCursorPos([ref]$p);
Write-Output ('{"x": ' + $p.X + ', "y": ' + $p.Y + '}');`);
    return { x: j.x, y: j.y };
  }

  async function releaseAfter(failure, options) {
    if (useNativeAgent && failure && failure.inputMayHaveBeenSent !== true) {
      for (const button of options.buttons ?? []) heldButtons.delete(button);
      return;
    }
    try { await releaseInput(options); }
    catch (cleanup) {
      if (!failure) throw cleanup;
      failure.cleanupError = cleanup;
    }
  }

  async function withKeys(keys, action) {
    throwIfAborted();
    for (const code of keys) heldKeys.add(code);
    try {
      const result = await action();
      for (const code of keys) heldKeys.delete(code);
      return result;
    } catch (failure) {
      if (useNativeAgent && failure?.inputMayHaveBeenSent !== true) {
        for (const code of keys) heldKeys.delete(code);
        throw failure;
      }
      try { await releaseInput({ buttons: [], keys }); }
      catch (cleanup) {
        throw Object.assign(new ExecError(`Keyboard input failed: ${failure.message}; release failed: ${cleanup.message}`, failure.result), {
          code: failure.code, cause: failure, cleanupError: cleanup, inputMayHaveBeenSent: failure.inputMayHaveBeenSent,
        });
      }
      throw failure;
    }
  }

  function receiver(target) {
    const window = target?.window_runtime_id;
    if (Array.isArray(window) && window.length === 2 && window[0] === 42) {
      return { ...(target.app_ref ? { app_ref: target.app_ref } : {}), window_id: window[1], restore_focus: !foregroundInput };
    }
    if (!boundApp) return {};
    return { app_ref: boundApp, ...(container?.window_id > 0 ? { window_id: container.window_id } : {}), restore_focus: !foregroundInput };
  }

  function restoring() {
    return { restore_focus: !foregroundInput };
  }

  function receipt(result, extra = {}) {
    const { ok: _ok, x: _x, y: _y, ...rest } = result ?? {};
    return { action_sent: true, ...rest, ...extra };
  }

  function keyChord(text) {
    const chord = String(text);
    const literalPlus = useNativeAgent && (chord === "+" || /\+\s*\+$/.test(chord));
    const parts = (literalPlus ? chord.replace(/\+\s*$/, "") : chord).split("+").map((part) => part.trim().toLowerCase());
    const last = parts.pop();
    const key = literalPlus ? "+" : last;
    if (literalPlus && last) parts.push(last);
    const mods = parts.map((part) => MODVK[part]);
    if (useNativeAgent && VK[key] == null && MODVK[key] == null && [...key].length === 1 && (!/^[a-z0-9]$/.test(key) || (!mods.length && /[0-9]/.test(key))) && !mods.some((mod) => mod == null)) {
      return { key, vk: 0, char: key, mods: [...new Set(mods)] };
    }
    const vk = VK[key] ?? MODVK[key] ?? (/^[a-z0-9]$/.test(key) ? key.toUpperCase().charCodeAt(0) : null);
    if (vk == null || mods.some((mod) => mod == null)) throw new ExecError(`unknown key combination "${text}"`);
    return { key, vk, mods: [...new Set(mods)] };
  }

  async function withUser32(script, o) {
    return psOk(`${USER32_PRELUDE}\n${script}`, { ...o, input: true });
  }

  function clearBinding() {
    boundApp = null;
    container = null;
    foregroundInput = false;
    priorHwnd = 0;
  }

  async function focusBoundApp() {
    if (!useNativeAgent || !boundApp) {
      return { focused: false, unparked: false, stillParked: false, parked: false, mode: effectiveContainerMode() === "off" ? "off" : "window", restored: [], target: boundApp };
    }
    const res = await agentCall("focus_window", {
      app_ref: boundApp,
      ...(container?.window_id ? { window_id: container.window_id } : {}),
    }, { timeoutMs: 8_000 });
    if (Number.isInteger(res?.prior_hwnd) && res.prior_hwnd > 0) priorHwnd = res.prior_hwnd;
    if (res?.window_id > 0 && container) container = { ...container, window_id: res.window_id };
    if (res?.focused === true) foregroundInput = true;
    return {
      focused: res?.focused === true,
      unparked: false,
      stillParked: false,
      parked: false,
      mode: container?.mode ?? (effectiveContainerMode() === "off" ? "off" : "window"),
      restored: [],
      target: boundApp ? { ...boundApp, frontmost: res?.frontmost === true } : null,
    };
  }

  async function parkContainer() {
    if (!useNativeAgent || !boundApp) {
      return { parked: false, container: null, virtual_display_id: 0, window_id: 0, reason: "no_bound_app" };
    }
    foregroundInput = false;
    const res = await agentCall("park_window", {
      app_ref: boundApp,
      ...(container?.window_id ? { window_id: container.window_id } : {}),
      ...(priorHwnd > 0 ? { restore_hwnd: priorHwnd } : {}),
    }, { timeoutMs: 8_000 });
    const wid = res?.window_id || container?.window_id || 0;
    return {
      parked: false,
      backgrounded: true,
      mode: container?.mode ?? (effectiveContainerMode() === "off" ? "off" : "window"),
      returned_focus: res?.returned_focus === true,
      ...(res?.restored_app ? { restored_app: res.restored_app } : {}),
      container: container ? { ...container } : null,
      virtual_display_id: 0,
      window_id: wid,
    };
  }

  async function unparkContainer() {
    return { unparked: true, stillParked: false, restored: [] };
  }

  async function liveFrame({ max_dimension = 960, if_none_match } = {}) {
    const base = {
      ok: true,
      data_url: null,
      target: boundApp ? { ...boundApp } : null,
      container: container ? { ...container } : null,
      parked: false,
      virtual_display_id: 0,
      streaming: false,
      mode: foregroundInput ? "foreground" : "background",
      reduce_motion: effectiveReduceMotion(),
      unbranded: effectiveUnbranded(),
      demo_mode: effectiveDemoMode(),
      pointer: null,
    };
    if (!useNativeAgent || (!boundApp && !container?.window_id)) return base;
    const maxDim = Number.isInteger(max_dimension) ? Math.min(1280, Math.max(256, max_dimension)) : 960;
    const ifNoneMatch = typeof if_none_match === "string" && if_none_match.length > 0 && if_none_match.length <= 128 ? if_none_match : null;
    const res = await agentCall("live_frame", {
      ...(boundApp ? { app_ref: boundApp, pid: boundApp.pid } : {}),
      ...(container?.window_id ? { window_id: container.window_id } : {}),
      max_dimension: maxDim,
      ...(ifNoneMatch ? { if_none_match: ifNoneMatch } : {}),
    }, { timeoutMs: 5_000 });

    if (res?.target_exited === true) {
      clearBinding();
      return { ...base, target: null, container: null, streaming: false, target_exited: true };
    }
    if (res?.window_id > 0 && boundApp) {
      container = { mode: effectiveContainerMode() === "off" ? "off" : "window", pid: boundApp.pid, window_id: res.window_id, parked: false, streaming: res.streaming === true };
    }
    if (res?.unchanged === true) {
      return {
        ...base,
        container: container ? { ...container } : null,
        unchanged: true,
        frame_hash: typeof res.frame_hash === "string" ? res.frame_hash : null,
        window_id: res.window_id || container?.window_id || 0,
        frame: res.frame ?? null,
        pixels: res.pixels ?? null,
        streaming: res.streaming === true,
        source: res.source ?? "print_window",
        pointer: buildPointer(res.frame),
      };
    }
    if (!res?.data) return base;
    return {
      ...base,
      container: container ? { ...container } : null,
      data_url: `data:${res.mime || "image/jpeg"};base64,${res.data}`,
      mime: res.mime || "image/jpeg",
      frame_hash: typeof res.frame_hash === "string" ? res.frame_hash : null,
      pixels: res.pixels ?? null,
      window_id: res.window_id || container?.window_id || 0,
      frame: res.frame ?? null,
      streaming: res.streaming === true,
      source: res.source ?? "print_window",
      pointer: buildPointer(res.frame),
    };
  }

  const api = {
    platform: "win32",
    lineInput: true,
    releaseInput,
    focusBoundApp,
    parkContainer,
    unparkContainer,
    liveFrame,
    rollbackBinding: async () => { clearBinding(); },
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
    closeSession: async () => {
      clearBinding();
      await browser.close().catch(() => {});
      if (nativeAgent && !injectedAgent) {
        const current = nativeAgent;
        nativeAgent = null;
        await current.close().catch(() => {});
      }
    },
    probe: async () => {
      if (useNativeAgent) {
        const cap = await agentCall("capabilities", {}, { timeoutMs: 10_000 }).then((r) => r?.capabilities ?? null).catch(() => null);
        const ok = Boolean(cap);
        return {
          platform: "win32",
          native_agent: ok,
          powershell: ok,
          capabilities: {
            screenshot: ok,
            accessibility_tree: ok,
            clipboard: ok,
            recording: false,
            invoke_menu: ok && cap.invoke_menu === 1,
            select_text: ok && cap.select_text === 1,
            raw_input: ok,
            held_input: ok && opts.exec?.persistentInputOwner === true,
            background_capture: ok && cap.background_capture === 1,
            live_frame: ok && cap.live_frame === 1,
            container: ok && cap.container === 1,
          },
          note: "Native persistent Win32/UIA agent active with PrintWindow background capture, live viewport streaming, and DPI-aware coordinates. Recording stays unavailable until session-owned cleanup is implemented.",
        };
      }
      const ok = await ps("Write-Output 'ok'").then((r) => r.code === 0).catch(() => false);
      return {
        platform: "win32",
        powershell: ok,
        capabilities: { screenshot: ok, accessibility_tree: ok, clipboard: ok, recording: false, raw_input: ok, held_input: ok && opts.exec?.persistentInputOwner === true },
        note: "Recording is unavailable until session-owned cleanup is implemented; use screenshots. UIA accessibility works without extra installs. Held keys, held buttons and drag require a connected Computer Use desktop helper.",
      };
    },
    list_displays: async () => {
      if (useNativeAgent) {
        const d = await agentCall("list_displays", {}, { timeoutMs: 10_000 });
        return d.displays.map((x, i) => ({
          index: x.index ?? i + 1,
          name: x.name,
          points: { x: x.x, y: x.y, w: x.w, h: x.h },
          pixels: { w: x.w, h: x.h },
          scale: Number(x.scale) > 0 ? Number(x.scale) : 1,
          main: !!x.primary,
        }));
      }
      const d = await psJson(`Add-Type -AssemblyName System.Windows.Forms;
$arr = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object { [pscustomobject]@{ name = $_.DeviceName; primary = $_.Primary; x = $_.Bounds.X; y = $_.Bounds.Y; w = $_.Bounds.Width; h = $_.Bounds.Height } });
@{ displays = $arr } | ConvertTo-Json -Depth 4 -Compress;`, { timeoutMs: 15_000 });
      return d.displays.map((x, i) => ({ index: i + 1, name: x.name, points: { x: x.x, y: x.y, w: x.w, h: x.h }, pixels: { w: x.w, h: x.h }, scale: 1, main: !!x.primary }));
    },
    async switch_display({ index = 1 }) {
      const displays = await this.list_displays();
      if (!displays.some(d => d.index === index)) throw new ExecError("display index is out of range");
      activeDisplay = index;
      return { activeDisplay };
    },
    async identify_window(query) {
      if (!useNativeAgent) throw Object.assign(new ExecError("the app that owns this window could not be identified, so it cannot be checked against blocked apps"), { code: "consent_identity_ambiguous" });
      const owner = await agentCall("identify_app", query, { timeoutMs: 10_000 });
      return owner?.found === true ? owner : null;
    },
    identify_app: async (app_ref, { titled = false } = {}) => useNativeAgent ? agentCall("identify_app", { app_ref, ...(titled ? { titled } : {}) }, { timeoutMs: 10_000 }) : null,
    list_apps: async (args = {}) => {
      if (useNativeAgent) {
        const installed = args.installed === true;
        const j = await agentCall("list_apps", { all: args.all === true, ...(installed ? { installed } : {}) }, { timeoutMs: installed ? 20_000 : 10_000 });
        return { apps: Array.isArray(j.apps) ? j.apps : [], ...(installed ? { installed } : {}) };
      }
      const j = await psJson(`Add-Type -AssemblyName System.Windows.Forms;
$out = Get-Process | Where-Object { $_.MainWindowTitle } | ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; pid2 = $_.Id; title = $_.MainWindowTitle } } | ConvertTo-Json -Compress;
if (-not $out) { $out = '[]' }
Write-Output ('{"apps": ' + $out + '}');`);
      return { apps: (Array.isArray(j.apps) ? j.apps : [j.apps]).map((a) => ({ name: a.name, pid: a.pid2, title: a.title })) };
    },
    list_windows: async (args = {}) => {
      if (useNativeAgent) {
        const payload = {};
        if (args.app_ref !== undefined) payload.app_ref = args.app_ref;
        if (args.window_id !== undefined) payload.window_id = args.window_id;
        const j = await agentCall("list_windows", payload, { timeoutMs: 15_000 });
        return { windows: Array.isArray(j.windows) ? j.windows : [] };
      }
      if (Object.hasOwn(args, "app_ref") || Object.hasOwn(args, "window_id")) throw unsupportedSelector("Windows list_windows does not support app_ref or window_id; omit them to list all windows");
      const j = await psJson(`$ErrorActionPreference = 'Stop';
Add-Type -AssemblyName System.Windows.Forms;
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class WinEnum {
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static List<string> List() {
    var result = new List<string>();
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      int len = GetWindowTextLength(h);
      var sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r; GetWindowRect(h, out r);
      if (sb.Length > 0 && r.Right > r.Left)
        result.Add(pid + "|" + r.Left + "," + r.Top + "," + (r.Right - r.Left) + "," + (r.Bottom - r.Top) + "|" + sb.ToString());
      return true;
    }, IntPtr.Zero);
    return result;
  }
}
'@;
$json = [WinEnum]::List() | ForEach-Object { $p = $_.Split('|', 2); $parts = $p[1].Split('|', 2); [pscustomobject]@{ pid2 = [int]$p[0]; geom = $parts[0]; title = $parts[1] } } | ConvertTo-Json -Compress;
if (-not $json) { $json = '[]' }
Write-Output ('{"windows": ' + $json + '}');`, { timeoutMs: 25_000 });
      return {
        windows: (Array.isArray(j.windows) ? j.windows : [j.windows]).map((w) => {
          const g = String(w.geom).split(",").map(Number);
          return { pid: w.pid2, title: w.title, position: { x: g[0], y: g[1] }, size: { w: g[2], h: g[3] } };
        }),
      };
    },
    open_application: async ({ name, bundle_id: bid, pid, url: urlArg, activate } = {}) => {
      const target = name ?? bid;
      if (target != null && (typeof target !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(target))) {
        throw new ExecError("open_application needs a plain app or executable name");
      }
      if (target == null && (!useNativeAgent || !Number.isInteger(pid) || pid <= 0)) {
        throw new ExecError("open_application needs a plain app or executable name");
      }
      if (urlArg != null && (typeof urlArg !== "string" || !URL.canParse(urlArg) || /[\0\r\n]/.test(urlArg))) {
        throw new ExecError("open_application url must be an absolute URL");
      }
      if (useNativeAgent) {
        const res = await agentCall("open_application", {
          ...(name != null ? { name } : {}),
          ...(bid != null ? { bundle_id: bid } : {}),
          ...(Number.isInteger(pid) && pid > 0 ? { pid } : {}),
          ...(urlArg != null ? { url: urlArg } : {}),
          activate: activate === true,
        }, { timeoutMs: 20_000, input: true });
        if (Number.isInteger(res?.prior_hwnd) && res.prior_hwnd > 0) priorHwnd = res.prior_hwnd;
        const resolved = res?.resolved ?? null;
        const firstWindow = res?.first_window ?? null;
        const mode = effectiveContainerMode() === "off" ? "off" : "window";
        if (resolved?.pid > 0) {
          boundApp = { pid: resolved.pid, name: resolved.name, ...(resolved.title ? { title: resolved.title } : {}) };
          foregroundInput = activate === true;
          container = mode !== "off" && firstWindow?.window_id > 0
            ? { mode, pid: resolved.pid, window_id: firstWindow.window_id, parked: false, streaming: true }
            : null;
        } else {
          clearBinding();
        }
        return {
          launched: res?.launched === true,
          name: resolved?.name ?? target,
          url: urlArg ?? null,
          activate: activate === true,
          resolved,
          ...(firstWindow ? { first_window: firstWindow } : {}),
          ...(container ? { container: { ...container } } : {}),
          ...(firstWindow?.minimized ? { minimized: true, note: "This window is minimized and was left that way. Its controls can be read and pressed by ref; to see it or point at it, open it with activate: true or ask the person to restore it." } : {}),
          keyboard_delivery: activate === true ? "foreground-guarded" : "window",
          input_scope: activate === true ? "shared-desktop" : "application",
          shared_pointer: false,
          isolated_desktop: false,
        };
      }
      let argumentsScript = "";
      if (urlArg != null) {
        const quoted = '"' + urlArg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
        const encoded = Buffer.from(quoted, "utf16le").toString("base64");
        argumentsScript = `$launchArg = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')); `;
      }
      const windowStyle = activate === true ? "" : " -WindowStyle Minimized";
      const r = await psOk(`${argumentsScript}Start-Process -FilePath "${target}"${windowStyle}${urlArg != null ? " -ArgumentList $launchArg" : ""}; Write-Output '{"launched": true}'`, { timeoutMs: 20_000 });
      if (r.code !== 0) throw new ExecError(`Start-Process failed: ${r.stderr.trim().slice(0, 200)}`, r);
      return { launched: true, name: target, url: urlArg ?? null, activate: activate === true };
    },
    set_window_frame: async ({ app_ref, window_id, frame } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("set_window_frame requires the native Windows agent"), { code: "unsupported_on_platform" });
      if (!frame || !Number.isFinite(frame.x) || !Number.isFinite(frame.y) || !Number.isFinite(frame.w) || !Number.isFinite(frame.h) || frame.w <= 0 || frame.h <= 0) {
        throw Object.assign(new ExecError("set_window_frame needs frame {x,y,w,h} with positive w/h"), { code: "bad_args" });
      }
      if (!Number.isSafeInteger(window_id) || window_id < 0) {
        throw Object.assign(new ExecError("set_window_frame needs window_id (a window handle from list_windows)"), { code: "bad_args" });
      }
      const targetAppRef = app_ref === undefined ? boundApp ?? undefined : app_ref;
      const r = await agentCall("set_window_frame", {
        ...(targetAppRef ? { app_ref: targetAppRef } : {}),
        window_id,
        frame: { x: Math.round(frame.x), y: Math.round(frame.y), w: Math.round(frame.w), h: Math.round(frame.h) },
      }, { timeoutMs: 15_000 });
      return { ...r, verified: r?.verified === true };
    },
    kill_app: async ({ name, bundle_id, pid, force } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("kill_app requires the native Windows agent"), { code: "unsupported_on_platform" });
      if (!name && !bundle_id && pid == null) throw Object.assign(new ExecError("kill_app needs name, bundle_id or pid"), { code: "bad_args" });
      const res = await agentCall("kill_app", {
        ...(name != null ? { name } : {}),
        ...(bundle_id != null ? { bundle_id } : {}),
        ...(pid != null ? { pid } : {}),
        force: force === true,
      }, { timeoutMs: 10_000 });
      if (res?.killed === true && boundApp) {
        const killedPid = Number.isInteger(res.pid) ? res.pid : pid;
        const killedName = String(res.name ?? name ?? "").replace(/\.exe$/i, "").toLowerCase();
        const boundName = String(boundApp.name ?? "").replace(/\.exe$/i, "").toLowerCase();
        const killedWindowIds = Array.isArray(res.window_ids) ? res.window_ids : [];
        const windowMatched = container?.window_id > 0 && killedWindowIds.includes(container.window_id);
        const nameMatched = Boolean(killedName && boundName && killedName === boundName);
        const pidMatched = !res.uwp_host && killedPid != null && boundApp.pid === killedPid && (!killedName || !boundName || nameMatched);
        if (windowMatched || nameMatched || pidMatched) {
          clearBinding();
        }
      }
      return res;
    },
    get_app_state: async (args = {}) => {
      if (useNativeAgent) {
        const targetAppRef = args.app_ref === undefined ? boundApp ?? undefined : args.app_ref;
        const targetWindowId = args.window_id !== undefined
          ? args.window_id
          : (args.app_ref === undefined && container?.window_id > 0 ? container.window_id : undefined);
        const j = await agentCall("get_app_state", {
          ...(targetAppRef ? { app_ref: targetAppRef } : {}),
          ...(targetWindowId !== undefined ? { window_id: targetWindowId } : {}),
          ...(args.detail === "full" || args.query || args.role ? { detail: "full" } : args.detail ? { detail: args.detail } : {}),
          ...(args.interactive === true ? { interactive: true } : {}),
          ...(Array.isArray(args.root_path) && args.root_path.length ? { root_path: args.root_path, ...(Array.isArray(args.root_window_runtime_id) ? { root_window_runtime_id: args.root_window_runtime_id } : {}) } : {}),
          ...(Number.isInteger(args.max_elements) ? { max_elements: args.max_elements } : args.query || args.role ? { max_elements: 4000 } : {}),
        }, { timeoutMs: 20_000 });
        if (!j?.found) throw Object.assign(new ExecError("application window not found in UIA tree — pass app_ref from list_windows or list_apps"), { code: "app_not_found" });
        return j;
      }
      if (Object.hasOwn(args, "window_id")) throw unsupportedSelector("Windows get_app_state does not support window_id");
      const { app_ref, detail } = args;
      if (Object.hasOwn(args, "app_ref") && (!app_ref || typeof app_ref !== "object" || Array.isArray(app_ref)
        || Object.keys(app_ref).length !== 1 || !Object.hasOwn(app_ref, "name") || typeof app_ref.name !== "string" || !app_ref.name.trim())) {
        throw unsupportedSelector("Windows get_app_state supports only app_ref: { name: exact window title }; PID, bundle_id and other references are unsupported");
      }
      const filter = Buffer.from(app_ref?.name ?? "", "utf16le").toString("base64");
      const maxEls = (detail === "full" || args.query || args.role) ? 800 : 400;
      const j = await psJson(`${UIA_PRELUDE}
$max = ${maxEls};
$filter = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${filter}'));
$root = [System.Windows.Automation.AutomationElement]::RootElement;
$els = New-Object System.Collections.ArrayList;
$found = $false; $truncated = $false; $appName = $null;
$targets = @($root.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition));
if ($filter) {
  $targets = @($targets | Where-Object { [string]::Equals($_.Current.Name, $filter, [StringComparison]::OrdinalIgnoreCase) });
  if ($targets.Count -gt 1) { throw 'More than one application window has this exact name' }
}
foreach ($t in $targets) {
  $nm = $t.Current.Name;
  $found = $true; $appName = $nm;
  $stack = New-Object System.Collections.Stack;
  $windowId = @($t.GetRuntimeId());
  $stack.Push(@($t, @(0)));
  while ($stack.Count -gt 0) {
    $entry = $stack.Pop(); $cur = $entry[0]; $path = $entry[1];
    if ($els.Count -ge $max) { $truncated = $true; break }
    $rect = $cur.Current.BoundingRectangle;
    $position = $null; $size = $null;
    if (-not $rect.IsEmpty -and $rect.X -ge [int]::MinValue -and $rect.X -le [int]::MaxValue -and
        $rect.Y -ge [int]::MinValue -and $rect.Y -le [int]::MaxValue -and
        $rect.Width -gt 0 -and $rect.Width -le [int]::MaxValue -and
        $rect.Height -gt 0 -and $rect.Height -le [int]::MaxValue) {
      $position = [pscustomobject]@{ x = [int]$rect.X; y = [int]$rect.Y };
      $size = [pscustomobject]@{ w = [int]$rect.Width; h = [int]$rect.Height };
    }
    $acts = @();
    try { $acts = @($cur.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName -replace 'PatternIdentifiers\\.Pattern$','' -replace 'Pattern$','' }) } catch {}
    $value = ''; $vp = $null;
    if (-not $cur.Current.IsPassword -and $cur.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) { $value = [string]$vp.Current.Value }
    [void]$els.Add([pscustomobject]@{ index = $els.Count; path = @($path); runtime_id = @($cur.GetRuntimeId()); window_runtime_id = $windowId; role = [string]$cur.Current.ControlType.ProgrammaticName; label = [string]$cur.Current.Name; value = $value.Substring(0, [Math]::Min(120, $value.Length)); enabled = $cur.Current.IsEnabled; focused = $cur.Current.HasKeyboardFocus;
      position = $position; size = $size; actions = $acts });
    $kids = $cur.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition);
    for ($i = $kids.Count - 1; $i -ge 0; $i--) { $stack.Push(@($kids[$i], ($path + $i))) }
  }
  break;
}
$result = [pscustomobject]@{ found = $found; name = $appName; truncated = $truncated; elements = @($els | ForEach-Object { [pscustomobject]@{ index = $_.index; path = @($_.path); runtime_id = $_.runtime_id; window_runtime_id = $_.window_runtime_id; role = ($_.role -replace 'ControlType.',''); label = $_.label; value = $_.value; enabled = $_.enabled; focused = $_.focused; position = $_.position; size = $_.size; actions = $_.actions } }) };
Write-Output ($result | ConvertTo-Json -Depth 6 -Compress);`, { timeoutMs: 60_000 });
      if (!j.found) throw new ExecError("application window not found in UIA tree — pass app_ref.name as the exact window title from list_windows or list_apps.title");
      return j;
    },
    resolve_element: async ({ app_ref, windowIndex, window_id, path: pathArr, runtime_id, window_runtime_id, role, label } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("resolve_element requires the native Windows agent"), { code: "unsupported_on_platform" });
      const targetAppRef = app_ref === undefined ? boundApp ?? undefined : app_ref;
      const targetWindowId = window_id !== undefined
        ? window_id
        : (app_ref === undefined && container?.window_id > 0 ? container.window_id : undefined);
      const r = await agentCall("resolve_element", {
        ...(targetAppRef ? { app_ref: targetAppRef } : {}),
        ...(windowIndex !== undefined ? { windowIndex } : {}),
        ...(targetWindowId !== undefined ? { window_id: targetWindowId } : {}),
        ...(Array.isArray(pathArr) ? { path: pathArr } : {}),
        ...(Array.isArray(runtime_id) ? { runtime_id } : {}),
        ...(Array.isArray(window_runtime_id) ? { window_runtime_id } : {}),
        ...(role !== undefined ? { role } : {}),
        ...(label !== undefined ? { label } : {}),
      }, { timeoutMs: 15_000 });
      return { found: !!r?.found, element: r?.element ?? null, reason: r?.reason ?? null, ...(r?.message ? { message: r.message } : {}) };
    },
    screenshot: async (args = {}) => {
      if (!useNativeAgent && (Object.hasOwn(args, "app_ref") || Object.hasOwn(args, "window_id"))) {
        throw unsupportedSelector("Windows screenshot does not support app_ref or window_id; omit them for a desktop screenshot");
      }
      const { app_ref, window_id, display = activeDisplay, region, max_dimension } = args;
      if (max_dimension !== undefined && (!Number.isInteger(max_dimension) || max_dimension < 256 || max_dimension > 8192)) throw Object.assign(new ExecError("max_dimension must be an integer between 256 and 8192"), { code: "bad_args" });
      const outPath = recordingsOutputPath(args.path);
      if (display != null && (!Number.isInteger(display) || display < 1)) throw new ExecError("display index must be a positive integer");
      if (region != null && (!Array.isArray(region) || region.length !== 4 || !region.every(Number.isInteger) || region[2] <= 0 || region[3] <= 0)) throw new ExecError("region must be integer [x,y,width,height] with positive size");
      const dir = recordingsDir();
      fs.mkdirSync(dir, { recursive: true });
      const file = path.resolve(outPath ?? path.join(dir, `shot-${crypto.randomBytes(6).toString("hex")}.png`));
      const limit = max_dimension !== undefined ? max_dimension : (outPath ? 0 : (defaultMaxDimension() ?? 0));

      if (useNativeAgent) {
        const useWindowCapture = app_ref !== undefined || window_id !== undefined
          || (display == null && region == null && boundApp != null && effectiveContainerMode() !== "off");
        const meta = useWindowCapture
          ? await agentCall("capture_window", {
              ...(app_ref !== undefined ? { app_ref } : boundApp ? { app_ref: boundApp } : {}),
              ...(window_id !== undefined ? { window_id } : app_ref === undefined && container?.window_id ? { window_id: container.window_id } : {}),
              path: file,
              max_dimension: limit,
            }, { timeoutMs: 20_000 })
          : await agentCall("capture_screen", {
              ...(display != null ? { display } : {}),
              ...(region != null ? { region } : {}),
              path: file,
              max_dimension: limit,
            }, { timeoutMs: 20_000 });
        if (!fs.existsSync(file) || ![meta.x, meta.y, meta.w, meta.h].every(Number.isFinite) || meta.w <= 0 || meta.h <= 0) {
          throw new ExecError("screenshot did not return a valid raster");
        }
        const points = { x: meta.x, y: meta.y, w: meta.w, h: meta.h };
        const pixels = pngSize(file) ?? meta.pixels ?? { w: meta.w, h: meta.h };
        lastRaster = {
          file,
          bytes: fs.statSync(file).size,
          points,
          pixels,
          scale: pixels ? pixels.w / points.w : 1,
          capturedAt: new Date().toISOString(),
          ...(useWindowCapture && meta.pid ? { app_ref: { pid: meta.pid, ...(meta.name ? { name: meta.name } : {}) } } : {}),
          ...(useWindowCapture && meta.window_id ? { window_id: meta.window_id, source: meta.source ?? "print_window" } : {}),
        };
        rasters = new Map([[file, lastRaster]]);
        return { ...lastRaster };
      }

      const meta = await psJson(`Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing;
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen;
${display == null ? "" : `$screens = [System.Windows.Forms.Screen]::AllScreens; if (${display} -gt $screens.Count) { throw 'display index is out of range' }; $bounds = $screens[${display - 1}].Bounds;`}
${region == null ? "" : `$crop = New-Object System.Drawing.Rectangle(${region.join(",")}); if (-not $bounds.Contains($crop)) { throw 'region is outside capture bounds' }; $bounds = $crop;`}
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height);
try {
  $g = [System.Drawing.Graphics]::FromImage($bmp);
  try { $g.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $bounds.Size); } finally { $g.Dispose(); }
  $limit = ${limit}
  $longest = [Math]::Max($bmp.Width, $bmp.Height)
  if ($limit -gt 0 -and $longest -gt $limit) {
    $factor = $limit / $longest
    $sw = [Math]::Max(1, [int][Math]::Round($bmp.Width * $factor))
    $sh = [Math]::Max(1, [int][Math]::Round($bmp.Height * $factor))
    $scaled = New-Object System.Drawing.Bitmap($sw, $sh)
    try {
      $sg = [System.Drawing.Graphics]::FromImage($scaled)
      try {
        $sg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $sg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $sg.DrawImage($bmp, 0, 0, $sw, $sh)
      } finally { $sg.Dispose() }
      $bmp.Dispose()
      $bmp = $scaled
    } catch {
      $scaled.Dispose()
      throw
    }
  }
  $bmp.Save('${file.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
} finally { $bmp.Dispose(); }
@{ x = $bounds.X; y = $bounds.Y; w = $bounds.Width; h = $bounds.Height } | ConvertTo-Json -Compress;`, { timeoutMs: 30_000 });
      if (!fs.existsSync(file) || ![meta.x, meta.y, meta.w, meta.h].every(Number.isFinite) || meta.w <= 0 || meta.h <= 0) throw new ExecError("screenshot did not return a valid raster");
      const points = { x: meta.x, y: meta.y, w: meta.w, h: meta.h };
      const pixels = pngSize(file);
      lastRaster = { file, bytes: fs.statSync(file).size, points, pixels: pixels ?? { w: meta.w, h: meta.h }, scale: pixels ? pixels.w / points.w : 1, capturedAt: new Date().toISOString() };
      rasters = new Map([[file, lastRaster]]);
      return { ...lastRaster };
    },
    zoom: async ({ region, path: outPath, source } = {}) => {
      const explicitOut = recordingsOutputPath(outPath);
      const parent = (typeof source === "string" && rasters.has(source)) ? rasters.get(source) : lastRaster;
      const src = parent?.file;
      if (!src) throw new ExecError("no screenshot taken yet on this computer — call screenshot first");
      const out = explicitOut ?? path.join(recordingsDir(), `zoom-${crypto.randomBytes(4).toString("hex")}.png`);
      const [x, y, w, h] = region.map(Math.round);
      if (useNativeAgent) {
        await agentCall("zoom", { source: src, path: out, region: [x, y, w, h] }, { timeoutMs: 15_000 });
        if (!fs.existsSync(out)) throw new ExecError("zoom did not produce an image");
      } else {
        const script = `Add-Type -AssemblyName System.Drawing;
$img = [System.Drawing.Image]::FromFile('${src.replace(/'/g, "''")}');
$rect = New-Object System.Drawing.Rectangle(${x}, ${y}, ${w}, ${h});
$bmp = New-Object System.Drawing.Bitmap($rect.Width, $rect.Height);
$g = [System.Drawing.Graphics]::FromImage($bmp);
$g.DrawImage($img, (New-Object System.Drawing.Rectangle(0, 0, $rect.Width, $rect.Height)), $rect, [System.Drawing.GraphicsUnit]::Pixel);
$g.Dispose();
$bmp.Save('${out.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png);
$bmp.Dispose(); $img.Dispose();
Write-Output '{"ok": true}';`;
        const r = await psOk(script, { timeoutMs: 20_000 });
        if (r.code !== 0 || !fs.existsSync(out)) throw new ExecError(`zoom failed: ${(r.stderr || "").slice(0, 250)}`, r);
      }
      const child = { file: out, bytes: fs.statSync(out).size, region, source: src,
        points: { x: (parent.points?.x ?? 0) + x / parent.scale, y: (parent.points?.y ?? 0) + y / parent.scale, w: w / parent.scale, h: h / parent.scale },
        pixels: { w, h }, scale: parent.scale, capturedAt: new Date().toISOString() };
      rasters.set(out, child);
      if (rasters.size > 16) {
        for (const k of rasters.keys()) {
          if (k !== src && k !== out) {
            rasters.delete(k);
            if (rasters.size <= 16) break;
          }
        }
      }
      lastRaster = child;
      return { ...child };
    },
    left_click: ({ target, strategy }) => {
      if (useNativeAgent && target?.type === "element" && strategy !== "event") {
        return (async () => {
          try {
            const r = await agentCall("perform_action", { target, action: "Invoke", click: true, ...restoring() }, { timeoutMs: 20_000, input: true });
            if (Number.isFinite(r?.x) && Number.isFinite(r?.y)) emitCursor(r.x, r.y, { kind: "click", click: true, clicks: 1 });
            return receipt(r, { strategy: "a11y", action: r?.pattern ?? "Invoke", pointer_moved: false });
          } catch (err) {
            if (!isStrict() && (strategy == null || strategy === "auto") && Number.isFinite(target?.x) && Number.isFinite(target?.y)
                && err?.code === "unsupported_action") {
              const fb = await clickAt(0, target.x, target.y, 1, target);
              return { ...fb, fallback_from: err?.code ?? "a11y_failed" };
            }
            throw err;
          }
        })();
      }
      assertEventStrategy(strategy);
      return clickAt(0, target.x, target.y, 1, target, strategy !== "event");
    },
    double_click: ({ target }) => clickAt(0, target.x, target.y, 2, target),
    triple_click: ({ target }) => clickAt(0, target.x, target.y, 3, target),
    right_click: ({ target }) => clickAt(1, target.x, target.y, 1, target),
    middle_click: ({ target }) => clickAt(2, target.x, target.y, 1, target),
    mouse_move: async ({ target }) => {
      if (useNativeAgent) {
        emitCursor(target.x, target.y, { kind: "move", click: false });
        const moved = await agentCall("mouse_move", { x: Math.round(target.x), y: Math.round(target.y) }, { timeoutMs: 10_000, input: true });
        return receipt(moved, { at: { x: target.x, y: target.y } });
      }
      await withUser32(`if (-not [User32]::SetCursorPos(${Math.round(target.x)}, ${Math.round(target.y)})) { throw 'cursor_move_failed: Windows refused the pointer move' }; Write-Output '{"ok": true}'`);
      return { action_sent: true, at: { x: target.x, y: target.y } };
    },
    left_click_drag: async ({ from_target: from, to }) => {
      requireInputOwner();
      throwIfAborted();
      heldButtons.add("LEFT");
      let failure;
      let sent = null;
      try {
        if (useNativeAgent) {
          emitCursor(to.x, to.y, { kind: "drag", click: true, clicks: 1, from_x: from.x, from_y: from.y });
          sent = await agentCall("drag", { from_x: Math.round(from.x), from_y: Math.round(from.y), to_x: Math.round(to.x), to_y: Math.round(to.y), ...receiver(from) }, { timeoutMs: 20_000, input: true });
        } else {
          await withUser32(`if (-not [User32]::SetCursorPos(${Math.round(to.x)}, ${Math.round(to.y)})) { throw 'cursor_move_failed: Windows refused the pointer move before the button press' };
if (-not [User32]::SetCursorPos(${Math.round(from.x)}, ${Math.round(from.y)})) { throw 'cursor_move_failed: Windows refused the pointer move before the button press' };
Start-Sleep -Milliseconds 80;
[User32]::mouse_event([User32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero);
Start-Sleep -Milliseconds 80;
if (-not [User32]::SetCursorPos(${Math.round(to.x)}, ${Math.round(to.y)})) { throw 'cursor_move_failed: Windows refused the pointer move after the button press' };
Start-Sleep -Milliseconds 80;
[User32]::mouse_event([User32]::LEFTUP, 0, 0, 0, [UIntPtr]::Zero);
Write-Output '{"ok": true}';`, { timeoutMs: 20_000 });
        }
        heldButtons.delete("LEFT");
        return receipt(sent, { from, to });
      } catch (error) {
        failure = error;
        if (/after the button press/.test(error.message)) error.inputMayHaveBeenSent = true;
        throw error;
      } finally { await releaseAfter(failure, { buttons: ["LEFT"], keys: [] }); }
    },
    left_mouse_down: async ({ target }) => {
      requireInputOwner();
      throwIfAborted();
      heldButtons.add("LEFT");
      try {
        if (useNativeAgent) {
          if (target) emitCursor(target.x, target.y, { kind: "click", click: true, clicks: 1 });
          await agentCall("mouse_down", { ...(target ? { x: Math.round(target.x), y: Math.round(target.y) } : {}), ...receiver(target) }, { timeoutMs: 10_000, input: true });
        } else {
          const move = target ? `if (-not [User32]::SetCursorPos(${Math.round(target.x)}, ${Math.round(target.y)})) { throw 'cursor_move_failed: Windows refused the pointer move' };\n` : "";
          await withUser32(`${move}[User32]::mouse_event([User32]::LEFTDOWN, 0, 0, 0, [UIntPtr]::Zero); Write-Output '{"ok": true}'`);
        }
      } catch (err) { await releaseAfter(err, { buttons: ["LEFT"], keys: [] }); throw err; }
      return { action_sent: true };
    },
    left_mouse_up: async ({ target } = {}) => {
      if (!heldButtons.has("LEFT")) throw Object.assign(new ExecError("no agent pointer press to release"), { code: "input_not_held" });
      const at = target ? { x: Math.round(target.x), y: Math.round(target.y) } : null;
      try {
        if (at && useNativeAgent) {
          emitCursor(at.x, at.y, { kind: "move", click: false });
          await agentCall("mouse_move", at, { timeoutMs: 10_000, input: true });
        } else if (at) {
          await withUser32(`if (-not [User32]::SetCursorPos(${at.x}, ${at.y})) { throw 'cursor_move_failed: Windows refused the pointer move' }; Write-Output '{"ok": true}'`);
        }
      } catch (error) {
        error.inputMayHaveBeenSent = true;
        throw error;
      } finally { await releaseInput({ buttons: ["LEFT"], keys: [] }); }
      return { action_sent: true, ...(at ? { at } : {}) };
    },
    scroll: async ({ target, direction = "down", amount = 3 }) => {
      const notches = Math.max(1, Math.min(30, amount));
      const data = (direction === "down" ? -1 : direction === "up" ? 1 : 0) * notches * 120;
      const hdata = (direction === "right" ? 1 : direction === "left" ? -1 : 0) * notches * 120;
      if (useNativeAgent) {
        emitCursor(target.x, target.y, { kind: "scroll", click: false, scroll_dir: direction });
        const semantic = target.type === "element" && Array.isArray(target.runtime_id) ? { target } : {};
        const r = await agentCall("scroll", { x: Math.round(target.x), y: Math.round(target.y), direction, amount: Math.max(1, Math.min(100, Math.round(amount))), v_data: data >>> 0, h_data: hdata >>> 0, ...semantic, ...receiver(target) }, { timeoutMs: 20_000, input: true });
        return receipt(r, { direction, amount });
      }
      await withUser32(`if (-not [User32]::SetCursorPos(${Math.round(target.x)}, ${Math.round(target.y)})) { throw 'cursor_move_failed: Windows refused the pointer move' };
Start-Sleep -Milliseconds 60;
[User32]::mouse_event([User32]::WHEEL, 0, 0, ${data >>> 0}, [UIntPtr]::Zero);
[User32]::mouse_event([User32]::HWHEEL, 0, 0, ${hdata >>> 0}, [UIntPtr]::Zero);
Write-Output '{"ok": true}';`);
      return { action_sent: true, direction, amount };
    },
    type: async ({ text, target, press_enter }) => {
      if (!text && press_enter !== true) return { action_sent: false, note: "empty text" };
      if (useNativeAgent) {
        const typed = String(text ?? "");
        const r = await agentCall("type", { text: typed, ...(press_enter === true ? { press_enter: true } : {}), ...(target ? { target } : {}), ...receiver(target) }, { timeoutMs: Math.max(20_000, typed.length * 60), input: true });
        return receipt(r, { chars: typed.length, ...(press_enter === true ? { pressed_enter: true } : {}) });
      }
      const parts = String(text ?? "").split(/\r\n|\n|\r/);
      if (parts.length > 1 || press_enter === true) {
        for (const [i, part] of parts.entries()) {
          if (part) await api.type({ text: part });
          if (i < parts.length - 1 || press_enter === true) await api.key({ text: "return" });
        }
        return { action_sent: true, chars: String(text ?? "").length, strategy: "unicode-sendinput", newlines_as_return: true };
      }
      const b64 = Buffer.from(String(text), "utf16le").toString("base64");
      const script = `$text = [System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64}'));
[User32]::SendString($text);
Write-Output ('{"ok": true, "chars": ' + $text.Length + '}');`;
      await withUser32(script, { timeoutMs: Math.max(20_000, text.length * 60) });
      return { action_sent: true, chars: text.length, strategy: "unicode-sendinput" };
    },
    key: async ({ text, repeat = 1, target }) => {
      const { key, vk, mods, char } = keyChord(text);
      return withKeys(vk ? [...mods, vk] : mods, async () => {
        const n = Math.max(1, Math.min(100, repeat));
        if (useNativeAgent) {
          const r = await agentCall("key", { vk, mods, repeat: n, ...(char ? { char } : {}), ...(target ? { target } : {}), ...receiver(target) }, { timeoutMs: 15_000, input: true });
          return receipt(r, { key, repeat: n });
        } else {
          await withUser32(`$seq = @();
${mods.map((m) => `$seq += [User32]::KeyInput(${m}, 0, 0);`).join("\n")}
for ($i = 0; $i -lt ${n}; $i++) { $seq += [User32]::KeyInput(${vk}, 0, 0); $seq += [User32]::KeyInput(${vk}, 0, 2); }
${[...mods].reverse().map((m) => `$seq += [User32]::KeyInput(${m}, 0, 2);`).join("\n")}
[User32]::SendChecked([User32+INPUT[]]$seq);
Write-Output '{"ok": true}';`);
        }
        return { action_sent: true, key, repeat: n };
      });
    },
    hold_key: async ({ text, duration }) => {
      requireInputOwner();
      const { key, vk, mods } = keyChord(text);
      if (!vk) throw new ExecError(`hold_key does not support "${text}"`);
      const d = Math.max(0.05, Math.min(30, Number(duration) || 1));
      const keys = [...mods, vk];
      const event = (code, flags) => `[User32]::SendKey(${code}, ${flags});`;
      return withKeys(keys, async () => {
        if (useNativeAgent) {
          const r = await agentCall("hold_key", { keys, duration_ms: Math.round(d * 1000), ...receiver() }, { timeoutMs: Math.max(10_000, d * 1000 + 8000), input: true });
          return receipt(r, { key, heldSec: d });
        } else {
          await withUser32(`${keys.map((code) => event(code, 0)).join("\n")}
Start-Sleep -Milliseconds ${Math.round(d * 1000)};
${[...keys].reverse().map((code) => event(code, 2)).join("\n")}
Write-Output '{"ok": true}';`, { timeoutMs: Math.max(10_000, d * 1000 + 8000) });
        }
        return { action_sent: true, key, heldSec: d };
      });
    },
    set_value: async ({ target, value }) => {
      if (useNativeAgent) {
        const j = await agentCall("set_value", { target, value: String(value ?? ""), ...restoring() }, { timeoutMs: 30_000, input: true });
        if (!j?.ok) throw new ExecError("set_value failed");
        if (Number.isFinite(j.x) && Number.isFinite(j.y)) emitCursor(j.x, j.y, { kind: "move", click: false });
        return receipt(j, { strategy: j.strategy ?? "a11y", verified: j.verified === true });
      }
      const resolve = elementScript(target);
      const b64 = Buffer.from(String(value ?? ""), "utf16le").toString("base64");
      const j = await psJson(`${resolve}
$val = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64}'));
$vp = $cur.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern);
if ($vp.Current.IsReadOnly) { throw 'element_read_only' }
$vp.SetValue($val);
@{ ok = $true; verified = ($vp.Current.Value -ceq $val) } | ConvertTo-Json -Compress;`, { timeoutMs: 45_000, input: true });
      if (!j.ok) throw new ExecError("set_value failed");
      return { action_sent: true, strategy: "a11y", verified: j.verified === true };
    },
    focus: async ({ target } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("focus requires the native Windows agent"), { code: "unsupported_on_platform" });
      const r = await agentCall("focus_element", { target, ...restoring() }, { timeoutMs: 20_000, input: true });
      if (Number.isFinite(r?.x) && Number.isFinite(r?.y)) emitCursor(r.x, r.y, { kind: "move", click: false });
      return receipt(r, { strategy: "a11y", focused: r?.focused === true });
    },
    get_value: async ({ target } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("get_value requires the native Windows agent"), { code: "unsupported_on_platform" });
      return agentCall("get_value", { target }, { timeoutMs: 20_000 });
    },
    select_text: async ({ target, text_range } = {}) => {
      if (!useNativeAgent) throw new ExecError("select_text is not implemented on the win32 backend yet — fail-closed");
      const r = await agentCall("select_text", { target, text_range, ...restoring() }, { timeoutMs: 20_000, input: true });
      if (Number.isFinite(r?.x) && Number.isFinite(r?.y)) emitCursor(r.x, r.y, { kind: "move", click: false });
      return receipt(r, { strategy: "a11y" });
    },
    invoke_menu: async ({ path: titles } = {}) => {
      if (!useNativeAgent) throw Object.assign(new ExecError("invoke_menu requires the native Windows agent"), { code: "unsupported_on_platform" });
      if (!boundApp) throw new ExecError("open_application first — invoke_menu acts on the bound application");
      if (!Array.isArray(titles) || !titles.length || titles.some((title) => typeof title !== "string" || !title.trim())) throw Object.assign(new ExecError('invoke_menu needs a non-empty path of menu titles, e.g. ["File","New"]'), { code: "bad_args" });
      return receipt(await agentCall("invoke_menu", { path: titles.map((title) => title.trim()), ...receiver() }, { timeoutMs: 25_000, input: true }));
    },
    perform_action: async ({ target, action = "Invoke" }) => {
      if (useNativeAgent) {
        const j = await agentCall("perform_action", { target, action, ...restoring() }, { timeoutMs: 30_000, input: true });
        if (Number.isFinite(j?.x) && Number.isFinite(j?.y)) emitCursor(j.x, j.y, { kind: "click", click: true, clicks: 1 });
        return receipt(j, { strategy: "a11y", action });
      }
      const resolve = elementScript(target);
      const actions = { invoke: ["Invoke", "Invoke"], click: ["Invoke", "Invoke"], toggle: ["Toggle", "Toggle"], expand: ["ExpandCollapse", "Expand"], expandcollapse: ["ExpandCollapse", "Expand"], collapse: ["ExpandCollapse", "Collapse"], select: ["SelectionItem", "Select"], selectionitem: ["SelectionItem", "Select"] };
      const chosen = actions[String(action).toLowerCase()];
      if (!chosen) throw new ExecError("unsupported UIA action");
      await psOk(`${resolve}
$pattern = $cur.GetCurrentPattern([System.Windows.Automation.${chosen[0]}Pattern]::Pattern);
$pattern.${chosen[1]}();`, { timeoutMs: 45_000, input: true });
      return { action_sent: true, strategy: "a11y", action };
    },
    read_clipboard: async () => {
      if (useNativeAgent) {
        const j = await agentCall("read_clipboard", {}, { timeoutMs: 10_000 });
        return { text: j?.text ?? "", encoding: "utf8" };
      }
      const j = await psJson(`$t = Get-Clipboard -Raw -ErrorAction SilentlyContinue;
@{ text = [string]$t } | ConvertTo-Json -Compress;`, { timeoutMs: 10_000 });
      return { text: j.text ?? "", encoding: "utf8" };
    },
    write_clipboard: async ({ text }) => {
      if (useNativeAgent) {
        const j = await agentCall("write_clipboard", { text: String(text ?? "") }, { timeoutMs: 10_000 });
        return { written: j?.written ?? String(text ?? "").length };
      }
      const b64 = Buffer.from(String(text ?? ""), "utf16le").toString("base64");
      await psOk(`Set-Clipboard -Value ([System.Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${b64}')));
Write-Output '{"ok": true}';`, { timeoutMs: 10_000 });
      return { written: String(text ?? "").length };
    },
    async input_owner({ kind, point } = {}) {
      if (kind !== "keyboard" && kind !== "pointer") throw new ExecError('input_owner kind must be "keyboard" or "pointer"');
      const at = kind === "pointer" ? (point ?? await readCursor()) : null;
      if (kind === "pointer" && (!Number.isFinite(Number(at.x)) || !Number.isFinite(Number(at.y)))) throw new ExecError("input_owner needs finite pointer coordinates");
      const j = useNativeAgent
        ? await agentCall("input_owner", { kind, ...(boundApp ? { app_ref: boundApp, ...(container?.window_id > 0 ? { window_id: container.window_id } : {}) } : {}), ...(at ? { point: { x: Math.round(Number(at.x)), y: Math.round(Number(at.y)) } } : {}) }, { timeoutMs: 10_000 })
        : await psJson(`${OWNER_TYPE}
$d = ${kind === "keyboard" ? "[CUOwner]::Foreground()" : `[CUOwner]::At(${Math.round(Number(at.x))}, ${Math.round(Number(at.y))})`};
if (-not $d) { Write-Output '{"window":null}'; return }
$p = $d.Split('|', 4);
$proc = Get-Process -Id ([int]$p[0]) -ErrorAction SilentlyContinue;
$name = $null; if ($proc) { $name = $proc.ProcessName }
@{ window = @{ pid = [int]$p[0]; hwnd = [int64]$p[1]; 'class' = $p[2]; title = $p[3]; name = $name } } | ConvertTo-Json -Compress -Depth 4;`, { timeoutMs: 20_000 });
      const w = j.window;
      if (!w) {
        throw Object.assign(new ExecError(kind === "pointer"
          ? "no window exists at this point (it may be off the screen), so the application that would receive this pointer input cannot be named"
          : "no window has keyboard focus, so the application that would receive these keys cannot be named"), { code: "input_owner_unknown" });
      }
      if (!w.name || !Number.isInteger(w.pid) || w.pid <= 0) throw Object.assign(new ExecError("the process that owns this window could not be identified"), { code: "input_owner_unknown" });
      return { name: w.name, comm: w.name, pid: w.pid, title: w.title, window: `0x${Number(w.hwnd).toString(16)}`, titles: Array.isArray(w.titles) ? w.titles : [w.title].filter(Boolean), ...(w.aliases_unreadable === true ? { aliases_unreadable: true } : {}), ...(Array.isArray(w.aliases) && w.aliases.length ? { aliases: w.aliases } : w.title && /^ApplicationFrameHost$/i.test(w.name) ? { aliases: [w.title] } : {}) };
    },
    focused_control: async () => {
      const j = useNativeAgent
        ? await agentCall("focused_control", boundApp ? { app_ref: boundApp, ...(container?.window_id > 0 ? { window_id: container.window_id } : {}) } : {}, { timeoutMs: 10_000 })
        : await psJson(`${UIA_PRELUDE}
try { $el = [System.Windows.Automation.AutomationElement]::FocusedElement } catch { throw 'focused_control_unknown: ' + $_.Exception.Message }
if ($null -eq $el) { Write-Output '{"control":null}'; return }
$c = $el.Current;
@{ control = @{ role = ($c.ControlType.ProgrammaticName -replace '^ControlType\\.', ''); label = [string]$c.Name; description = [string]$c.HelpText; pid = $c.ProcessId } } | ConvertTo-Json -Compress -Depth 4;`, { timeoutMs: 20_000 });
      if (!j.control) return null;
      const { pid, ...control } = j.control;
      return { ...control, app: { pid } };
    },
    cursor_position: readCursor,
    recordingStart: async () => {
      throw Object.assign(new ExecError("Recording is unavailable on this platform until the recorder has session-owned cleanup. Use screenshots instead."), { code: "owned_recording_unavailable" });
    },
    recordingStop: async ({ id }) => { throw new ExecError(`unknown recording "${id}"`); },
    recordingStatus: ({ id }) => ({ id, running: false }),
    recordingList: async () => {
      const dir = recordingsDir();
      const out = fs.existsSync(dir)
        ? fs.readdirSync(dir).filter((f) => /\.mp4$/i.test(f)).map((f) => {
            const st = fs.statSync(path.join(dir, f));
            return { file: path.join(dir, f), bytes: st.size, modifiedAt: st.mtime.toISOString() };
          }).sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 50)
        : [];
      return { dir, recordings: out, running: [] };
    },
  };
  return api;

  async function clickAt(button, x, y, clicks, target = null, semantic = false) {
    if (!Number.isFinite(Number(x)) || !Number.isFinite(Number(y))) throw new ExecError("coordinates must be finite numbers");
    const held = button === 1 ? "RIGHT" : button === 2 ? "MIDDLE" : "LEFT";
    const kind = button === 1 ? "right_click" : clicks >= 2 ? "double_click" : "click";
    throwIfAborted();
    heldButtons.add(held);
    let failure;
    let sent = null;
    try {
      if (useNativeAgent) {
        emitCursor(Number(x), Number(y), { kind, click: true, clicks });
        sent = await agentCall("click", { button, x: Math.round(Number(x)), y: Math.round(Number(y)), clicks, ...(semantic && !isStrict() ? { semantic: true } : {}), ...receiver(target) }, { timeoutMs: 20_000, input: true });
      } else {
        const flags = button === 1 ? "RIGHTDOWN, RIGHTUP" : button === 2 ? "MIDDLEDOWN, MIDDLEUP" : "LEFTDOWN, LEFTUP";
        const seq = [];
        for (let i = 0; i < clicks; i++) seq.push(`[User32]::mouse_event([User32]::${flags.split(",")[0].trim()}, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 40; [User32]::mouse_event([User32]::${flags.split(",")[1].trim()}, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds 60;`);
        await withUser32(`if (-not [User32]::SetCursorPos(${Math.round(x)}, ${Math.round(y)})) { throw 'cursor_move_failed: Windows refused the pointer move' };
Start-Sleep -Milliseconds 60;
${seq.join("\n")}
Write-Output '{"ok": true}';`, { timeoutMs: 20_000 });
      }
      heldButtons.delete(held);
      return receipt(sent, { at: { x: Number(x), y: Number(y) }, button, clicks });
    } catch (error) { failure = error; throw error; }
    finally { await releaseAfter(failure, { buttons: [held], keys: [] }); }
  }
}

export default { create };

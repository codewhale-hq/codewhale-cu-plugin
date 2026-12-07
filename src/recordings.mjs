// Where screenshots, zoom crops and recordings are written, and the one check
// every caller-chosen output path goes through.
import fs from "node:fs";
import path from "node:path";
import { ExecError } from "./exec.mjs";
import { stateDir } from "./registry.mjs";

const DAY_MS = 86_400_000;
const PRUNE_EVERY_MS = 6 * 3_600_000;
const PRUNE_LIMIT = 5_000;
const CAPTURE_FILE = /\.(png|jpe?g)$/i;

export function captureRetentionDays(env = process.env) {
  const raw = env.CODEWHALE_CU_RETENTION_DAYS;
  if (raw === undefined || raw === "") return 14;
  const days = Number(raw);
  return Number.isFinite(days) && (days === 0 || days >= 1) ? days : 0;
}

export function defaultMaxDimension(value = process.env.CODEWHALE_CU_DEFAULT_MAX_DIMENSION) {
  if (value === undefined || value === "") return 1568;
  if (/^(0|off|false|no)$/i.test(String(value).trim())) return undefined;
  const n = Number(value);
  return Number.isInteger(n) && n >= 256 && n <= 8192 ? n : 1568;
}

const realFolder = (folder) => { try { return fs.lstatSync(folder).isDirectory(); } catch { return false; } };

export function pruneCaptures(dir, { days = captureRetentionDays(), now = Date.now() } = {}) {
  const removed = [];
  if (!(days > 0) || !Number.isFinite(days) || !Number.isFinite(now) || !realFolder(dir)) return removed;
  const marker = path.join(dir, ".pruned");
  try {
    const age = now - fs.statSync(marker).mtimeMs;
    if (age > -60_000 && age < PRUNE_EVERY_MS) return removed;
  } catch {}
  const cutoff = now - days * DAY_MS;
  for (const folder of [dir, path.join(dir, "captures")]) {
    if (!realFolder(folder)) continue;
    let names;
    try { names = fs.readdirSync(folder); } catch { continue; }
    for (const name of names) {
      if (removed.length >= PRUNE_LIMIT) break;
      if (!CAPTURE_FILE.test(name)) continue;
      const file = path.join(folder, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
        fs.unlinkSync(file);
        removed.push(file);
      } catch { continue; }
    }
  }
  try { fs.writeFileSync(marker, `${new Date(now).toISOString()}\n`, { mode: 0o600 }); } catch { return removed; }
  return removed;
}

let pruned = false;

let warnedPrivacy = false;

function makePrivate(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || !(stat.mode & 0o077)) return;
    if (stat.uid !== process.getuid()) throw new Error("the directory belongs to another user");
    const fd = fs.openSync(dir, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
    try { fs.fchmodSync(fd, stat.mode & 0o700); } finally { fs.closeSync(fd); }
  } catch (error) {
    if (warnedPrivacy) return;
    warnedPrivacy = true;
    process.stderr.write(`codewhale-cu: ${dir} was not made private (${error.message})\n`);
  }
}

/** The one recordings directory: desktop and browser captures, zoom crops,
 * recordings and trajectories all live under it. */
export function recordingsDir() {
  const chosen = process.env.CODEWHALE_CU_RECORDINGS_DIR;
  const dir = path.resolve(chosen || path.join(stateDir(), "recordings"));
  try {
    if (chosen) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(path.dirname(dir), { recursive: true });
        fs.mkdirSync(dir, { mode: 0o700 });
      }
      return dir;
    }
    if (process.platform !== "win32") makePrivate(dir);
    if (!pruned) { pruned = true; pruneCaptures(dir); }
  } catch {}
  return dir;
}

const badPath = (message) => Object.assign(new ExecError(message), { code: "bad_args" });

function inside(dir, file) {
  const rel = path.relative(dir, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Validate a caller-supplied capture output path. `undefined`/`null` means
 * "use the default name" and returns null. Anything else must be an absolute
 * .png/.jpg/.jpeg filename inside the recordings directory, must not be an
 * existing symlink, and its parent must not resolve outside that directory.
 * Creates the recordings directory (and the parent) so the checks see the
 * real filesystem. Returns the resolved absolute path.
 */
export function recordingsOutputPath(file) {
  if (file === undefined || file === null) return null;
  if (typeof file !== "string" || !path.isAbsolute(file) || file.includes("\0")) {
    throw badPath("output path must be an absolute filename inside the recordings directory");
  }
  if (!/\.(png|jpe?g)$/i.test(file)) throw badPath("output path must end in .png, .jpg or .jpeg");
  const dir = recordingsDir();
  const resolved = path.resolve(file);
  if (!inside(dir, resolved)) {
    throw badPath(`output path must be inside the recordings directory (${dir}); omit path to use a generated name there`);
  }
  fs.mkdirSync(dir, { recursive: true });
  const realDir = fs.realpathSync(dir);
  // Resolve the deepest parent that exists before creating anything, so a
  // symlinked subdirectory cannot redirect the mkdir or the capture.
  let existing = path.dirname(resolved);
  const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  while (!present(existing)) existing = path.dirname(existing);
  let realParent;
  try { realParent = fs.realpathSync(existing); } catch { throw badPath("output path's parent directory cannot be resolved"); }
  if (realParent !== realDir && !inside(realDir, realParent)) {
    throw badPath("output path must not leave the recordings directory through a symlink");
  }
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  let stat = null;
  try { stat = fs.lstatSync(resolved); } catch { /* does not exist yet */ }
  if (stat?.isSymbolicLink()) throw badPath("output path must not be a symlink");
  return resolved;
}

export class TurnTracker {
  constructor(startedAtMs = Date.now()) {
    this.startedAtMs = Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
    this.turns = [];
  }

  begin(tool, nowMs = Date.now()) {
    const startMs = Math.max(0, Math.round(nowMs - this.startedAtMs));
    return { tool: String(tool ?? ""), start_ms: startMs };
  }

  end(span, nowMs = Date.now()) {
    if (!span || typeof span !== "object") return null;
    const endMs = Math.max(span.start_ms, Math.round(nowMs - this.startedAtMs));
    const entry = { tool: span.tool, start_ms: span.start_ms, end_ms: endMs };
    this.turns.push(entry);
    return entry;
  }

  record(tool, startMs, endMs) {
    const s = Math.max(0, Math.round(Number(startMs) || 0));
    const e = Math.max(s, Math.round(Number(endMs) || s));
    const entry = { tool: String(tool ?? ""), start_ms: s, end_ms: e };
    this.turns.push(entry);
    return entry;
  }

  snapshot(nowMs = Date.now()) {
    return {
      started_at_ms: this.startedAtMs,
      duration_ms: Math.max(0, Math.round(nowMs - this.startedAtMs)),
      turns: this.turns.map((t) => ({ ...t })),
    };
  }
}

export function planFastForward(turns, durationMs, opts = {}) {
  const mode = opts.mode === "trim" ? "trim" : "speedup";
  const preTurnMs = Math.max(0, Number(opts.preTurnMs ?? 300) || 0);
  const postTurnMs = Math.max(0, Number(opts.postTurnMs ?? 1500) || 0);
  const minSkipMs = Math.max(0, Number(opts.minSkipMs ?? 1000) || 0);
  const skipOutputMs = Math.max(1, Number(opts.skipOutputMs ?? 600) || 600);
  const totalMs = Math.max(0, Math.round(Number(durationMs) || 0));

  if (totalMs <= 0) {
    return { mode, total_ms: 0, output_ms: 0, dead_air_ms: 0, saved_ms: 0, segments: [] };
  }

  const normalized = (Array.isArray(turns) ? turns : [])
    .map((t) => {
      const s = Math.max(0, Math.min(totalMs, Math.round(Number(t?.start_ms) || 0)));
      const e = Math.max(s, Math.min(totalMs, Math.round(Number(t?.end_ms) || s)));
      return { start_ms: s, end_ms: e };
    })
    .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);

  if (normalized.length === 0) {
    if (mode === "speedup" && totalMs >= minSkipMs) {
      const outMs = Math.min(totalMs, skipOutputMs);
      const speed = Number((totalMs / outMs).toFixed(3));
      return {
        mode,
        total_ms: totalMs,
        output_ms: outMs,
        dead_air_ms: totalMs,
        saved_ms: Math.max(0, totalMs - outMs),
        segments: [{ kind: "skip", start_ms: 0, end_ms: totalMs, duration_ms: totalMs, speed, output_ms: outMs }],
      };
    }
    return {
      mode,
      total_ms: totalMs,
      output_ms: totalMs,
      dead_air_ms: 0,
      saved_ms: 0,
      segments: [{ kind: "keep", start_ms: 0, end_ms: totalMs, duration_ms: totalMs, speed: 1, output_ms: totalMs }],
    };
  }

  const expanded = normalized.map((t) => ({
    start_ms: Math.max(0, t.start_ms - preTurnMs),
    end_ms: Math.min(totalMs, t.end_ms + postTurnMs),
  }));

  const keeps = [expanded[0]];
  for (let i = 1; i < expanded.length; i += 1) {
    const prev = keeps[keeps.length - 1];
    const cur = expanded[i];
    if (cur.start_ms - prev.end_ms < minSkipMs) {
      prev.end_ms = Math.max(prev.end_ms, cur.end_ms);
    } else {
      keeps.push({ ...cur });
    }
  }

  if (keeps[0].start_ms > 0 && keeps[0].start_ms < minSkipMs) {
    keeps[0].start_ms = 0;
  }
  const lastKeep = keeps[keeps.length - 1];
  if (totalMs - lastKeep.end_ms > 0 && totalMs - lastKeep.end_ms < minSkipMs) {
    lastKeep.end_ms = totalMs;
  }

  const makeSkip = (startMs, endMs) => {
    const dur = endMs - startMs;
    if (mode === "trim") {
      return { kind: "skip", start_ms: startMs, end_ms: endMs, duration_ms: dur, speed: null, output_ms: 0 };
    }
    const outMs = Math.min(dur, skipOutputMs);
    return { kind: "skip", start_ms: startMs, end_ms: endMs, duration_ms: dur, speed: Number((dur / outMs).toFixed(3)), output_ms: outMs };
  };

  const segments = [];
  let cursor = 0;
  for (const k of keeps) {
    if (k.start_ms > cursor) segments.push(makeSkip(cursor, k.start_ms));
    const dur = k.end_ms - k.start_ms;
    if (dur > 0) segments.push({ kind: "keep", start_ms: k.start_ms, end_ms: k.end_ms, duration_ms: dur, speed: 1, output_ms: dur });
    cursor = k.end_ms;
  }
  if (cursor < totalMs) segments.push(makeSkip(cursor, totalMs));

  const deadAirMs = segments.filter((s) => s.kind === "skip").reduce((acc, s) => acc + s.duration_ms, 0);
  const outputMs = segments.reduce((acc, s) => acc + s.output_ms, 0);
  return {
    mode,
    total_ms: totalMs,
    output_ms: outputMs,
    dead_air_ms: deadAirMs,
    saved_ms: Math.max(0, totalMs - outputMs),
    segments,
  };
}

export function buildFfmpegFastForwardFilter(segments) {
  const list = Array.isArray(segments) ? segments : (Array.isArray(segments?.segments) ? segments.segments : []);
  const emitted = list.filter((s) => s && s.end_ms > s.start_ms && (s.kind === "keep" || (s.kind === "skip" && s.output_ms > 0 && s.speed > 0)));
  if (!emitted.length) return "";
  const chains = [];
  const labels = [];
  for (let i = 0; i < emitted.length; i += 1) {
    const seg = emitted[i];
    const startSec = (seg.start_ms / 1000).toFixed(3);
    const endSec = (seg.end_ms / 1000).toFixed(3);
    const pts = seg.kind === "skip" && seg.speed > 1
      ? `(PTS-STARTPTS)/${Number(seg.speed).toFixed(3)}`
      : "PTS-STARTPTS";
    chains.push(`[0:v]trim=start=${startSec}:end=${endSec},setpts=${pts}[v${i}]`);
    labels.push(`[v${i}]`);
  }
  chains.push(`${labels.join("")}concat=n=${emitted.length}:v=1:a=0[vout]`);
  return chains.join(";");
}


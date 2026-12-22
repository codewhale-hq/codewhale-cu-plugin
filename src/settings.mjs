import fs from "node:fs";
import path from "node:path";
import { stateDir, whileBusy } from "./registry.mjs";

export const DEFAULT_SETTINGS = Object.freeze({
  containerMode: "window",
  showMenuBarLabel: true,
  agentCursor: true,
  reduceMotion: false,
  autoShowPreview: false,
  unbranded: false,
  demoMode: false,
});

const VALID_CONTAINER_MODES = new Set(["window", "virtual", "off"]);

let cached = { at: 0, dir: null, value: DEFAULT_SETTINGS };

export function normalizeSettings(raw, base = DEFAULT_SETTINGS) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    containerMode: VALID_CONTAINER_MODES.has(src.containerMode) ? src.containerMode : base.containerMode,
    showMenuBarLabel: typeof src.showMenuBarLabel === "boolean" ? src.showMenuBarLabel : base.showMenuBarLabel,
    agentCursor: typeof src.agentCursor === "boolean" ? src.agentCursor : base.agentCursor,
    reduceMotion: typeof src.reduceMotion === "boolean" ? src.reduceMotion : base.reduceMotion,
    autoShowPreview: typeof src.autoShowPreview === "boolean" ? src.autoShowPreview : base.autoShowPreview,
    unbranded: typeof src.unbranded === "boolean" ? src.unbranded : base.unbranded,
    demoMode: typeof src.demoMode === "boolean" ? src.demoMode : base.demoMode,
  };
}

export function settingsPath() {
  return path.join(stateDir(), "settings.json");
}

export function readSettings({ fresh = false } = {}) {
  const dir = stateDir();
  const now = Date.now();
  if (!fresh && cached.dir === dir && now - cached.at < 750) return { ...cached.value };
  let value = DEFAULT_SETTINGS;
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8"));
    value = normalizeSettings(parsed, DEFAULT_SETTINGS);
  } catch {}
  cached = { at: now, dir, value };
  return { ...value };
}

export function writeSettings(patch) {
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true });
  const current = readSettings({ fresh: true });
  const next = normalizeSettings(patch, current);
  const file = path.join(dir, "settings.json");
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
  whileBusy(() => fs.renameSync(temporary, file));
  cached = { at: Date.now(), dir, value: next };
  return { ...next };
}

export function effectiveContainerMode() {
  const raw = String(process.env.CODEWHALE_CU_CONTAINER ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "0" || raw === "false" || raw === "none") return "off";
  if (raw === "virtual" || raw === "virtual_display" || raw === "isolated") return "virtual";
  if (raw === "window" || raw === "share") return "window";
  if (effectiveDemoMode()) return "off";
  return readSettings().containerMode;
}

export function effectiveAgentCursor() {
  const raw = process.env.CODEWHALE_CU_AGENT_CURSOR;
  if (raw === "0") return false;
  if (raw === "1") return true;
  if (effectiveDemoMode()) return true;
  return readSettings().agentCursor;
}

export function effectiveReduceMotion() {
  const raw = process.env.CODEWHALE_CU_REDUCE_MOTION;
  if (raw === "1") return true;
  if (raw === "0") return false;
  return readSettings().reduceMotion;
}

export function effectiveDemoMode() {
  const raw = String(process.env.CODEWHALE_CU_DEMO_MODE ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return readSettings().demoMode;
}

export function effectiveUnbranded() {
  const raw = String(process.env.CODEWHALE_CU_UNBRANDED ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true") return true;
  if (raw === "0" || raw === "false") return false;
  return readSettings().unbranded || effectiveDemoMode();
}

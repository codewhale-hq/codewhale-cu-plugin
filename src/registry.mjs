// Computer registry: named computers (local, ssh, hdc) with a sticky active
// computer. Every codewhale-cu tool defaults to the active computer; passing
// `computer` on any tool switches to it first (switch-by-use).
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { validateSshTarget } from "./ssh-args.mjs";

export class RegistryError extends Error {
  constructor(code, message) { super(message); this.name = "RegistryError"; this.code = code; }
}

export const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const PLATFORMS = ["darwin", "linux", "win32", "harmonyos"];
const knownPlatform = (value) => value == null || PLATFORMS.includes(value);

export function stateDir() {
  return process.env.CODEWHALE_CU_STATE_DIR || path.join(os.homedir(), ".codewhale-cu");
}

const BUSY_FILE = new Set(["EPERM", "EACCES", "EBUSY"]);

export const isBusyFile = (error, platform = process.platform) => platform === "win32" && BUSY_FILE.has(error?.code);

export function whileBusy(work, { platform = process.platform, tries = 25, pauseMs = 20 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try { return work(); } catch (error) {
      if (!isBusyFile(error, platform) || attempt >= tries) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pauseMs);
    }
  }
}

function registryPath() { return path.join(stateDir(), "computers.json"); }

const PLATFORM = process.platform; // darwin | linux | win32

function localEntry() {
  return {
    id: "local",
    transport: "local",
    platform: PLATFORM,
    label: `This ${PLATFORM === "darwin" ? "Mac" : PLATFORM === "win32" ? "Windows PC" : "Linux machine"}`,
    registeredAt: new Date().toISOString(),
  };
}

/** An entry read from computers.json that could not have been registered. */
function unusableEntry(entry) {
  if (!entry || typeof entry !== "object") return true;
  if (!knownPlatform(entry.platform) || !knownPlatform(entry.platformHint)) return true;
  if (entry.transport !== "ssh") return false;
  try { validateSshTarget(entry); return false; } catch { return true; }
}

export function load() {
  try {
    const raw = JSON.parse(whileBusy(() => fs.readFileSync(registryPath(), "utf8")));
    if (!raw || typeof raw !== "object" || !raw.computers) throw new Error("bad shape");
    // The file is state, not authority: an entry that registration would
    // refuse (an ssh host or user that reads as an option) is dropped.
    for (const [id, entry] of Object.entries(raw.computers)) {
      if (unusableEntry(entry)) delete raw.computers[id];
      else if (entry.transport !== "docker") { delete entry.owned; delete entry.spawnedBy; }
    }
    return raw;
  } catch {
    const fresh = { version: 1, active: "local", computers: { local: localEntry() } };
    return fresh;
  }
}

export function save(reg) {
  fs.mkdirSync(stateDir(), { recursive: true });
  const tmp = registryPath() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 2) + "\n");
  whileBusy(() => fs.renameSync(tmp, registryPath()));
  return reg;
}

export function list() {
  const reg = load();
  // Keep the local entry truthful even if the state file is stale.
  reg.computers.local = localEntry();
  if (!reg.computers[reg.active]) reg.active = "local";
  return reg;
}

export function get(id) {
  const reg = list();
  const c = reg.computers[id];
  if (!c) throw new RegistryError("unknown_computer", `no computer registered with id "${id}". Use computer_list.`);
  return c;
}

export function active() { return get(list().active); }

/** Switch the active computer. Returns the computer entry. */
export function switchTo(id) {
  const c = get(id); // throws unknown_computer
  const reg = load();
  reg.active = c.id;
  save(reg);
  return c;
}

/** Throw the RegistryError that register would raise for this entry, saving nothing. */
export function validateEntry({ id, transport, ...rest }) {
  if (!id || !ID_RE.test(id)) throw new RegistryError("invalid_id", "computer id must match " + ID_RE);
  if (!["local", "ssh", "hdc", "docker"].includes(transport)) {
    throw new RegistryError("invalid_transport", "transport must be one of: local, ssh, hdc, docker");
  }
  if (id === "local" && transport !== "local") {
    throw new RegistryError("reserved_id", '"local" is reserved for this machine');
  }
  if (!knownPlatform(rest.platform) || !knownPlatform(rest.platformHint)) {
    throw new RegistryError("invalid_platform", `platform must be one of: ${PLATFORMS.join(", ")}`);
  }
  if (transport === "ssh") {
    try {
      validateSshTarget(rest);
    } catch (e) {
      throw new RegistryError(e.code ?? "invalid_host", e.message);
    }
  }
  if (transport === "hdc" && rest.target != null && !/^[A-Za-z0-9._-]*$/.test(rest.target)) {
    throw new RegistryError("invalid_target", "hdc target key contains invalid characters");
  }
  if (transport === "docker" && (!rest.container || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(rest.container))) {
    throw new RegistryError("invalid_container", "docker computers need a valid container name");
  }
}

/** Register or update a computer. Returns the entry. */
export function register({ id, transport, label, ...rest }) {
  validateEntry({ id, transport, ...rest });
  if (transport !== "docker") { delete rest.owned; delete rest.spawnedBy; }
  if (transport === "hdc") rest.platform = "harmonyos";
  // Spawned containers always run the Linux desktop image.
  if (transport === "docker") rest.platform = rest.platform ?? "linux";
  const reg = load();
  const prev = reg.computers[id];
  reg.computers[id] = {
    ...(prev?.transport === transport && (transport !== "ssh" || (prev.host === rest.host && (prev.user ?? null) === (rest.user ?? null) && (prev.port ?? null) === (rest.port ?? null))) ? prev : {}),
    id,
    transport,
    label: label ?? prev?.label ?? id,
    registeredAt: prev?.registeredAt ?? new Date().toISOString(),
    ...rest,
  };
  save(reg);
  return reg.computers[id];
}

export function remove(id) {
  if (id === "local") throw new RegistryError("reserved_id", '"local" cannot be removed');
  const reg = load();
  if (!reg.computers[id]) throw new RegistryError("unknown_computer", `no computer registered with id "${id}"`);
  delete reg.computers[id];
  if (reg.active === id) reg.active = "local";
  save(reg);
  return { removed: id, active: reg.active };
}

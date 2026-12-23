// Per-app consent ledger: which applications this host may drive on each
// computer, and whether it may take the shared pointer/foreground at all.
//
// In strict approval mode (src/approval-mode.mjs) the app, not the tool, is the
// unit of trust: the first call that targets an app — binding input to it,
// observing it by name, or acting through a bound or element target — refuses
// with consent_required until a decision exists. In standard mode an app with
// no recorded decision is admitted by the callers in mcp/server.mjs and
// src/app-handler.mjs; the OS grants, Pause/Stop and explicit denies are the
// controls. A deny wins in both modes.
// Decisions are "allow" or "deny"; a bare grant lives for this server session,
// remember:true persists it to consent.json.
//
// Two scopes:
//   apps        — keyed by resolved identity (bundle id, name, pid)
//   foreground  — optional computer-wide override; app approval otherwise covers activation
//
// This is a model-level ledger, not an OS sandbox: a determined agent with
// another channel could still reach an app. What it buys is a deny the host can
// actually enforce on this surface.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { isBusyFile, stateDir, whileBusy } from "./registry.mjs";
import { approvalMode } from "./approval-mode.mjs";

// Persisted allows are signed. consent.json is a file any process of this
// user can write, so an allow counts only when it carries a MAC under the
// ledger key the host keeps in its secret store (sent over the host channel,
// see server.mjs). Denies need no signature: they only narrow. Without a
// ledger key, allows live for the session only.
let ledgerKey = null;
export function setLedgerKey(key) { ledgerKey = Buffer.isBuffer(key) && key.length >= 32 ? key : null; }
export const persistsAllows = () => ledgerKey != null;
function entryMac(computerId, key, entry) {
  return crypto.createHmac("sha256", ledgerKey).update(`${computerId}\0${key}\0${entry.decision}\0${entry.at ?? ""}`).digest("hex");
}
function signed(computerId, key, entry) {
  return entry.decision === "allow" && ledgerKey ? { ...entry, mac: entryMac(computerId, key, entry) } : entry;
}
/** A persisted entry that may be honored: any deny, or an allow whose MAC verifies. */
function honored(computerId, key, entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.decision === "deny") return true;
  if (entry.decision !== "allow" || !ledgerKey || typeof entry.mac !== "string") return false;
  const expected = Buffer.from(entryMac(computerId, key, entry), "hex");
  const given = /^[0-9a-f]+$/i.test(entry.mac) ? Buffer.from(entry.mac, "hex") : Buffer.alloc(0);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const consentPath = () => path.join(stateDir(), "consent.json");

/** Computer and host session -> Map(key -> {decision, name?, at}); never persisted. */
const session = new Map();
const hostAccess = new Map();
const sessionScope = new AsyncLocalStorage();
export const currentSession = () => sessionScope.getStore();
export const withSession = (sessionId, operation) => sessionScope.run(sessionId, operation);
export function setHostAccess(sessionId, grant) {
  if (grant) hostAccess.set(sessionId, { persisted: grant.persisted === true, exclusions: new Set(grant.exclusions ?? []) });
  else hostAccess.delete(sessionId);
}
const hostGrant = (computerId) => computerId === "local" ? hostAccess.get(currentSession()) : null;
export const hostExclusions = (computerId) => [...(hostGrant(computerId)?.exclusions ?? [])];
export function sessionBlocks(computerId) {
  const blocks = new Map();
  for (const [key, entry] of session.get(sessionKey(computerId)) ?? []) {
    if (entry.decision !== "deny") continue;
    const id = JSON.stringify([key === "scope:foreground", entry.at, entry.name ?? null]);
    if (!blocks.has(id)) blocks.set(id, { computerId, keys: [], saved: true });
    const block = blocks.get(id);
    block.keys.push(key);
    block.saved &&= entry.saved === true;
  }
  return [...blocks.values()];
}
export function markBlockSaved(computerId, keys, saved) {
  const entries = session.get(sessionKey(computerId));
  for (const key of keys) if (entries?.get(key)?.decision === "deny") entries.get(key).saved = saved;
}
export function clearSessionDenials(computerId) {
  const entries = session.get(sessionKey(computerId));
  for (const [key, entry] of entries ?? []) if (entry.decision === "deny") entries.delete(key);
}
const sessionKey = (computerId) => currentSession() == null ? computerId : `${computerId}:${currentSession()}`;
function sessionMap(computerId) {
  const key = sessionKey(computerId);
  let m = session.get(key);
  if (!m) { m = new Map(); session.set(key, m); }
  return m;
}

const unreadable = (message) => Object.assign(new Error(message), { code: "consent_unreadable" });

function load() {
  let text;
  try { text = whileBusy(() => fs.readFileSync(consentPath(), "utf8")); }
  catch (error) {
    if (error?.code === "ENOENT") return { version: 1, computers: {} };
    throw unreadable("The list of blocked apps could not be read, so Computer Use stopped here. Try again; if it keeps failing, check the permissions of the Computer Use state folder.");
  }
  try {
    const raw = JSON.parse(text);
    if (!raw || typeof raw !== "object" || !raw.computers || typeof raw.computers !== "object") throw new Error("bad shape");
    return raw;
  } catch {
    throw unreadable(`The list of blocked apps is damaged, so Computer Use stopped here. Ask the person to repair ${consentPath()}, or to delete it and block those apps again.`);
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function clearStaleLock(lock) {
  try {
    if (Math.abs(Date.now() - fs.statSync(lock).mtimeMs) < LOCK_STALE_MS) return;
    const aside = `${lock}.${crypto.randomUUID()}`;
    fs.renameSync(lock, aside);
    if (Math.abs(Date.now() - fs.statSync(aside).mtimeMs) < LOCK_STALE_MS) { try { fs.linkSync(aside, lock); } catch {} }
    fs.rmSync(aside, { force: true });
  } catch {}
}

function update(change) {
  fs.mkdirSync(stateDir(), { recursive: true });
  const lock = consentPath() + ".lock";
  const token = crypto.randomUUID();
  for (const deadline = Date.now() + LOCK_WAIT_MS; ;) {
    try { fs.writeFileSync(lock, token, { flag: "wx", mode: 0o600 }); break; }
    catch (error) {
      if (error?.code !== "EEXIST" && !isBusyFile(error)) throw error;
      clearStaleLock(lock);
      if (Date.now() > deadline) throw unreadable("The list of blocked apps is being changed by another session, so this change was not saved. Try again.");
      pause(15);
    }
  }
  const tmp = `${consentPath()}.${token}.tmp`;
  try {
    const data = load();
    const result = change(data);
    if (result === false) return result;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
    whileBusy(() => fs.renameSync(tmp, consentPath()));
    return result;
  } finally {
    fs.rmSync(tmp, { force: true });
    try { if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true }); } catch {}
  }
}

export function normalizeAppName(name) {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return "";
  const withoutTrailingSlash = trimmed.replace(/\/+$/, "");
  if (/\.app$/i.test(withoutTrailingSlash)) {
    const base = path.posix.basename(withoutTrailingSlash).replace(/\.app$/i, "").trim();
    return base || trimmed;
  }
  return trimmed;
}

/**
 * Identity keys for an app reference. name/bundle match the native resolver's
 * case-insensitive compare, so keys normalize lowercase. pid entries are
 * session-only — a pid never outlives its process, so persisting one would
 * grant (or deny) whichever app inherits the number next.
 */
export function appKeys(ref) {
  const keys = [];
  if (!ref || typeof ref !== "object") return keys;
  if (typeof ref.bundle_id === "string" && ref.bundle_id.trim()) keys.push(`bundle:${ref.bundle_id.trim().toLowerCase()}`);
  // A ".app" path or suffix is a filesystem spelling, not part of the name —
  // the native resolver matches the running app name, and so must the ledger.
  if (typeof ref.name === "string" && ref.name.trim()) keys.push(`name:${normalizeAppName(ref.name).toLowerCase()}`);
  if (Number.isInteger(ref.pid) && ref.pid > 0) keys.push(`pid:${ref.pid}`);
  return keys;
}

export function identityKeys(app) {
  const others = Array.isArray(app?.aliases) ? app.aliases.flatMap((name) => appKeys({ name })) : [];
  return [...new Set([...appKeys(app), ...others])];
}

export async function blockedIdentity(computerId, ref, backend) {
  if (!anyDenied(computerId) || typeof backend?.identify_app !== "function") return null;
  const app = await backend.identify_app(ref);
  return app && (decisionFor(computerId, identityKeys(app)).state === "denied" || titleDenied(computerId, app)) ? { name: app.name ?? null, pid: app.pid ?? null, bundle_id: app.bundle_id ?? null } : null;
}

export function titleDenied(computerId, app) {
  return (Array.isArray(app?.titles) ? app.titles : []).some((title) => decisionFor(computerId, appKeys({ name: title, bundle_id: title })).state === "denied");
}

export function unreadableOwner(computerId, owner) {
  if (!owner?.aliases_unreadable || !anyDenied(computerId)) return null;
  const app = owner.name ?? (owner.pid ? `pid ${owner.pid}` : "this app");
  return owner.aliases_unreadable === "accessibility"
    ? { code: "consent_identity_ambiguous", message: `The accessibility name of ${app} could not be read, so it cannot be checked against blocked apps and nothing was sent. Try again.` }
    : { code: "start_menu_unreadable", message: `The Start menu could not be read, so ${app} cannot be checked against blocked apps and nothing was sent. Try again.` };
}

export async function programBehindTitle(ref, backend) {
  if (ref?.pid != null || typeof backend?.identify_app !== "function") return null;
  const app = await backend.identify_app(ref, { titled: true });
  return app?.only_a_title === true && typeof app.program === "string" && app.program ? app.program : null;
}

export async function windowOwner(computerId, windowId, backend, platform = process.platform) {
  if (platform !== "win32" || !backend || (approvalMode() !== "strict" && !anyDenied(computerId))) return undefined;
  if (typeof backend.identify_window !== "function") {
    throw Object.assign(new Error("the app that owns this window could not be identified, so it cannot be checked against blocked apps"), { code: "consent_identity_ambiguous" });
  }
  const owner = await backend.identify_window(windowId == null ? { front: true } : { window_id: windowId });
  return owner ? { name: owner.name ?? null, pid: owner.pid ?? null, bundle_id: owner.bundle_id ?? null, ...(owner.window_id != null ? { window_id: owner.window_id } : {}) } : null;
}

/** Split a caller-supplied app string into identity keys. */
export function parseAppArg({ app, name, bundle_id, pid } = {}) {
  const ref = {};
  if (typeof bundle_id === "string" && bundle_id.trim()) ref.bundle_id = bundle_id.trim();
  if (typeof name === "string" && name.trim()) ref.name = name.trim();
  if (Number.isInteger(pid) && pid > 0) ref.pid = pid;
  if (typeof app === "string" && app.trim() && !Object.keys(ref).length) {
    const s = app.trim();
    if (/^pid:\d+$/i.test(s)) ref.pid = Number(s.slice(4));
    else if (/^\d+$/.test(s)) ref.pid = Number(s);
    // ".app" is a filename spelling and always means a name — it must be
    // checked before the reverse-DNS shape, which it also satisfies.
    else if (/\.app\/*$/i.test(s)) ref.name = normalizeAppName(s);
    // Reverse-DNS shape (com.foo.bar, no spaces) reads as a bundle id.
    else if (/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(s) && !s.includes(" ")) ref.bundle_id = s;
    else ref.name = s;
  }
  return appKeys(ref);
}

function persistedEntries(computerId) {
  const apps = load().computers[computerId]?.apps ?? {};
  return Object.fromEntries(Object.entries(apps).filter(([key, entry]) => honored(computerId, key, entry)));
}
export function legacyExclusions(computerId) {
  const keys = Object.entries(persistedEntries(computerId)).filter(([key, entry]) => entry.decision === "deny" && /^(?:bundle:|name:)/.test(key)).map(([key]) => key);
  if (load().computers[computerId]?.foreground?.decision === "deny") keys.push("scope:foreground");
  return [...new Set(keys)];
}

export const savedBlocks = (computerId) => blockNames([
  ...Object.entries(persistedEntries(computerId)),
  ["scope:foreground", load().computers[computerId]?.foreground ?? {}],
]);
export const sessionBlockNames = (computerId) => blockNames(session.get(sessionKey(computerId)) ?? []);
function blockNames(entries) {
  const blocks = new Map();
  for (const [key, entry] of entries) {
    if (entry.decision !== "deny") continue;
    const id = key === "scope:foreground" ? key : JSON.stringify([entry.at, entry.name ?? null]);
    const keys = blocks.get(id)?.keys ?? [];
    blocks.set(id, { name: entry.name, keys: [...keys, key] });
  }
  return [...blocks.values()].map(({ name, keys }) => {
    if (keys[0] === "scope:foreground") return null;
    if (typeof name === "string" && name.trim()) return name.trim();
    const pick = ["name:", "bundle:"].map((kind) => keys.find((key) => key.startsWith(kind))).find(Boolean);
    return pick ? pick.slice(pick.indexOf(":") + 1) : keys[0].replace(/^pid:/, "process ");
  });
}
export function clearSavedBlocks(computerId) {
  let removed = 0;
  update((data) => {
    const saved = data.computers[computerId];
    for (const [key, entry] of Object.entries(saved?.apps ?? {})) if (entry?.decision === "deny") { delete saved.apps[key]; removed++; }
    if (saved?.foreground?.decision === "deny") { delete saved.foreground; removed++; }
    if (!removed) return false;
  });
  return { removed };
}

/**
 * The newest decision among matching keys wins — session entries are checked
 * alongside persisted ones, so "always deny" followed by "allow once" yields
 * allow, and "always allow" followed by a session deny yields deny. Returns
 * {state: allowed|denied|undecided, via, persisted}.
 */
const comparable = (name) => (typeof name === "string" ? normalizeAppName(name).toLowerCase() : null);

export function decisionFor(computerId, keys, { pidName } = {}) {
  const host = hostGrant(computerId);
  const excluded = keys.find((key) => host?.exclusions.has(key));
  if (excluded) return { state: "denied", via: excluded, persisted: host.persisted };
  let best = null;
  const consider = (entry, key, persisted) => {
    if (!entry || (entry.decision !== "allow" && entry.decision !== "deny")) return;
    if (pidName !== undefined && key.startsWith("pid:") && entry.decision === "allow") {
      const approved = comparable(entry.name);
      if (!approved || approved !== comparable(pidName)) return;
    }
    // A session entry may itself be backed by disk (remember:true writes
    // both layers and marks the session copy) — durability is honest, not
    // just "which map won".
    const durable = persisted || entry.persisted === true;
    if (!best || String(entry.at ?? "") > String(best.at ?? "")) best = { ...entry, via: key, persisted: durable };
  };
  const sm = session.get(sessionKey(computerId));
  for (const key of keys) {
    consider(sm?.get(key), key, false);
    if (!host) consider(persistedEntries(computerId)[key], key, true);
  }
  if (!best) return host && keys.length ? { state: "allowed", via: "scope:host", persisted: host.persisted } : { state: "undecided" };
  return { state: best.decision === "deny" ? "denied" : "allowed", via: best.via, persisted: best.persisted, name: best.name ?? null };
}

/** Record a decision under every given key. Session-only unless remember. */
export function record(computerId, keys, decision, { remember = false, name = null } = {}) {
  if (!ID_RE.test(computerId)) throw Object.assign(new Error(`bad computer id "${computerId}"`), { code: "bad_args" });
  if (decision !== "allow" && decision !== "deny") throw Object.assign(new Error(`decision must be "allow" or "deny"`), { code: "bad_args" });
  const at = new Date().toISOString();
  const entry = { decision, at, ...(name ? { name } : {}) };
  // pid keys never persist — see appKeys. An allow persists only when it
  // can be signed.
  const persistable = keys.filter((k) => !k.startsWith("pid:"));
  const persist = remember && persistable.length > 0 && (decision === "deny" || ledgerKey != null);
  if (persist && decision === "deny") {
    const now = sessionMap(computerId);
    for (const key of keys) now.set(key, { ...entry });
  }
  if (persist) {
    update((data) => {
      const apps = (data.computers[computerId] ??= { apps: {} }).apps ??= {};
      for (const key of persistable) apps[key] = signed(computerId, key, { ...entry });
    });
  }
  const sm = sessionMap(computerId);
  const backed = new Set(persist ? persistable : []);
  for (const key of keys) sm.set(key, { ...entry, ...(backed.has(key) ? { persisted: true } : {}) });
  return { keys, decision, persisted: persist };
}

/**
 * Copy an already-made decision onto a resolved identity's other keys — an
 * allow for "Safari" also covers bundle:com.apple.safari once open_application
 * resolves it, so the next request under a different spelling does not
 * re-prompt. Aliases land at the same layer (session or persisted) as the
 * decision they extend. A key that holds a deny is left alone.
 */
export function alias(computerId, resolvedKeys, { persisted = false, name = null } = {}) {
  let keys = resolvedKeys.filter((key) => !holdsDeny(computerId, [key]));
  const at = new Date().toISOString();
  const sm = sessionMap(computerId);
  const entry = { decision: "allow", at, ...(name ? { name } : {}) };
  let durableKeys = new Set();
  if (persisted && ledgerKey) {
    update((data) => {
      const apps = (data.computers[computerId] ??= { apps: {} }).apps ??= {};
      keys = keys.filter((key) => apps[key]?.decision !== "deny");
      for (const key of keys.filter((k) => !k.startsWith("pid:"))) {
        if (!honored(computerId, key, apps[key])) apps[key] = signed(computerId, key, { ...entry });
      }
      durableKeys = new Set(keys.filter((k) => apps[k]?.decision === "allow" && honored(computerId, k, apps[k])));
    });
  }
  for (const key of keys) sm.set(key, { ...entry, ...(durableKeys.has(key) ? { persisted: true } : {}) });
}

/** Remove every trace of the given keys (and foreground when asked) at both layers. */
export function revoke(computerId, keys) {
  const sm = session.get(sessionKey(computerId));
  let removed = 0;
  update((data) => {
    const apps = data.computers[computerId]?.apps;
    if (!apps) return false;
    for (const key of keys) if (delete apps[key]) removed++;
  });
  for (const key of keys) if (sm?.delete(key)) removed++;
  return { removed };
}

export function revokeAllows(computerId) {
  const sm = session.get(sessionKey(computerId));
  update((data) => {
    const saved = data.computers[computerId];
    if (!saved) return false;
    for (const [key, entry] of Object.entries(saved.apps ?? {})) if (entry?.decision !== "deny") delete saved.apps[key];
    if (saved.foreground && saved.foreground.decision !== "deny") delete saved.foreground;
  });
  for (const [key, entry] of sm ?? []) if (entry.decision !== "deny") sm.delete(key);
}

const launched = new Map();
export function noteLaunched(computerId, app) {
  if (!Number.isInteger(app?.pid) || app.pid <= 0) return;
  const key = sessionKey(computerId);
  if (!launched.has(key)) launched.set(key, new Map());
  launched.get(key).set(app.pid, { bundle_id: app.bundle_id ?? null, name: app.name ?? null });
}
export function ownsKill(computerId, apps, want) {
  const stripped = (name) => normalizeAppName(name).toLowerCase();
  const hits = (Array.isArray(apps) ? apps : []).filter((a) => (want.pid == null || a.pid === want.pid)
    && (!want.bundle_id || String(a.bundle_id ?? "").toLowerCase() === String(want.bundle_id).trim().toLowerCase())
    && (!want.name || stripped(a.name) === stripped(want.name)));
  if (hits.length !== 1) return false;
  const entry = launched.get(sessionKey(computerId))?.get(hits[0].pid);
  return !!entry && entry.bundle_id === (hits[0].bundle_id ?? null) && entry.name === (hits[0].name ?? null);
}
export const KILL_NOT_OWNED = "Computer Use quits only apps it launched in this session. Ask the user to quit this app themselves; in strict approval mode they can allow it for this app.";

export function holdsDeny(computerId, keys) {
  const sm = session.get(sessionKey(computerId));
  const saved = persistedEntries(computerId);
  return keys.some((key) => sm?.get(key)?.decision === "deny" || saved[key]?.decision === "deny");
}

export function anyDenied(computerId) {
  const host = hostGrant(computerId);
  if (host && [...host.exclusions].some((key) => key !== "scope:foreground")) return true;
  for (const [key, entry] of session.get(sessionKey(computerId)) ?? []) if (key !== "scope:foreground" && entry.decision === "deny") return true;
  return !host && Object.values(persistedEntries(computerId)).some((entry) => entry.decision === "deny");
}

export function anyAllowed(computerId) {
  if (hostGrant(computerId)) return true;
  for (const [key, entry] of session.get(sessionKey(computerId)) ?? []) if (key !== "scope:foreground" && entry.decision === "allow") return true;
  return Object.values(persistedEntries(computerId)).some((entry) => entry.decision === "allow");
}

export function foregroundDecision(computerId) {
  const host = hostGrant(computerId);
  if (host?.exclusions.has("scope:foreground")) return { state: "denied", persisted: host.persisted };
  const s = session.get(sessionKey(computerId))?.get("scope:foreground");
  const stored = load().computers[computerId]?.foreground;
  const p = !host && honored(computerId, "scope:foreground", stored) ? stored : null;
  const pick = [s && { ...s, persisted: s.persisted === true }, p && { ...p, persisted: true }]
    .filter(Boolean)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))[0];
  if (!pick || (pick.decision !== "allow" && pick.decision !== "deny")) return host ? { state: "allowed", persisted: host.persisted, via: "scope:host" } : { state: "undecided" };
  return { state: pick.decision === "deny" ? "denied" : "allowed", persisted: pick.persisted };
}

export function recordForeground(computerId, decision, { remember = false } = {}) {
  const at = new Date().toISOString();
  const persist = remember && (decision === "deny" || ledgerKey != null);
  sessionMap(computerId).set("scope:foreground", { decision, at, ...(persist ? { persisted: true } : {}) });
  if (persist) {
    update((data) => { (data.computers[computerId] ??= {}).foreground = signed(computerId, "scope:foreground", { decision, at }); });
  }
  return { scope: "foreground", decision, persisted: persist };
}

export function revokeForeground(computerId) {
  const sm = session.get(sessionKey(computerId));
  let removed = 0;
  update((data) => {
    if (!data.computers[computerId]?.foreground) return false;
    delete data.computers[computerId].foreground;
    removed++;
  });
  if (sm?.delete("scope:foreground")) removed++;
  return { removed };
}

/** Merged view for consent status: persisted entries overlaid with this session's. */
export function status(computerId) {
  const apps = {};
  if (!hostGrant(computerId)) for (const [key, entry] of Object.entries(persistedEntries(computerId))) apps[key] = { ...entry, source: "persisted" };
  for (const [key, entry] of session.get(sessionKey(computerId)) ?? []) {
    if (key === "scope:foreground") continue;
    apps[key] = { ...entry, source: entry.persisted === true ? "persisted" : "session" };
  }
  const fg = foregroundDecision(computerId);
  const host = hostGrant(computerId);
  return { computer: computerId, approval: approvalMode(), apps, foreground: fg.state === "undecided" ? null : fg, ...(host ? { host: { trusted: true, persisted: host.persisted, exclusions: [...host.exclusions] } } : {}) };
}

/** Drop this session's grants for a computer whose route went away. */
export function dropSession(computerId, { keepDenials = false } = {}) {
  const denied = keepDenials ? [...(session.get(sessionKey(computerId)) ?? [])].filter(([, entry]) => entry.decision === "deny") : [];
  session.delete(sessionKey(computerId));
  if (denied.length) session.set(sessionKey(computerId), new Map(denied));
  launched.delete(sessionKey(computerId));
  if (computerId === "local") hostAccess.delete(currentSession());
}

#!/usr/bin/env node
// Codewhale Computer Use — the desktop app process.
//
// A long-lived daemon that runs the platform backend on this machine and
// answers one-line JSON requests over a per-user local socket (see
// src/app-socket.mjs). The app bundles built by scripts/build-app.mjs launch
// exactly this file, so the OS attributes every osascript / screencapture /
// UI-automation call to the app: grant Accessibility and Screen Recording to
// "Codewhale Computer Use" once and every host that speaks to the plugin
// inherits it.
//
// Env (set by the launchers inside the bundles):
//   CODEWHALE_CU_APP_BUNDLE   absolute path of the installed bundle
//   CODEWHALE_CU_APP_LAUNCH   JSON argv that re-launches the bundle detached
//   CODEWHALE_CU_STATE_DIR    state dir (defaults to ~/.codewhale-cu)
import fs from "node:fs";
import net from "node:net";
import crypto from "node:crypto";
import path from "node:path";
import { execFile } from "node:child_process";
import { handle, closeSession, closeAllSessions, releaseSessionInput, reopenSession, unparkSession, focusSession, parkSession, liveFrameSession, ALLOWED, controlStatus, setControlMode, summarizeSessions, createConsentController, setCursorEventListener } from "../src/app-handler.mjs";
import { runBackgroundCheck } from "./background-check.mjs";
import { checkForUpdate, prepareUpdate, restartWithUpdate, readUpdateResult } from "./updates.mjs";
import { APP_ID, APP_NAME, APP_VERSION, PLUGIN_ROOT, socketPath, runInfoPath, readRegistration, writeRegistration, defaultLaunch, hello, runtimeFingerprint, hostPublicKey, managedBundleIdentity } from "../src/app-socket.mjs";
import { isBusyFile, stateDir } from "../src/registry.mjs";
import * as consent from "../src/consent.mjs";
import { isStrict, approvalMode, setApprovalMode } from "../src/approval-mode.mjs";
import { readSettings, writeSettings, effectiveUnbranded, effectiveDemoMode } from "../src/settings.mjs";

const startedAt = new Date().toISOString();
let bundle = process.env.CODEWHALE_CU_APP_BUNDLE || null;
let controlOwner = false;
let hostTrustEnabled = false;
let hostTrustError = null;
let trustedHosts = new Map();
let notifyHostExclusion = () => {};
let notifyControlState = () => {};
const consentController = createConsentController({ onStateChange: () => notifyControlState() });
const log = (msg) => process.stderr.write(`${new Date().toISOString()} ${APP_NAME}: ${msg}\n`);
if (process.platform === "win32") {
  const existing = String(process.env.CODEWHALE_CU_PROTECTED_PIDS || "").split(",").map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
  if (!existing.includes(String(process.pid))) existing.push(String(process.pid));
  process.env.CODEWHALE_CU_PROTECTED_PIDS = existing.join(",");
}
let build = null;
try { build = runtimeFingerprint(); } catch (error) { log(`could not fingerprint the runtime: ${error.message}`); }
const bootstrapOwner = process.env.CODEWHALE_CU_DESKTOP_OWNER_KEY;
const bootstrapContainer = process.env.CODEWHALE_CU_DESKTOP_CONTAINER;
delete process.env.CODEWHALE_CU_DESKTOP_OWNER_KEY;
delete process.env.CODEWHALE_CU_DESKTOP_CONTAINER;
let nested = null;
try { if (bundle) nested = managedBundleIdentity(bundle); } catch {}
const registration = readRegistration({ strict: !!(bootstrapOwner || bootstrapContainer || nested) });
let managed = registration?.managed ?? null;
let physical = nested;
const ownerContainer = bootstrapOwner ? bootstrapContainer : managed?.container;
if (bundle && ownerContainer) {
  try { physical = managedBundleIdentity(bundle, ownerContainer); } catch { physical = null; }
}
if (managed || bootstrapOwner) {
  if (!physical || fs.realpathSync(PLUGIN_ROOT) !== path.join(physical.helperBundle, "Contents", "Resources", "plugin") || process.env.CODEWHALE_CU_CONTROL_FD !== "3" || (bootstrapOwner && !hostPublicKey(bootstrapOwner)) ||
      (managed && (managed.container !== physical.container || managed.helperBundle !== physical.helperBundle || (bootstrapOwner && bootstrapOwner !== managed.publicKey)))) {
    throw new Error("Managed helper ownership does not match this containing desktop or native control owner");
  }
  bundle = physical.helperBundle;
  managed ??= { protocol: 1, ...physical, publicKey: bootstrapOwner, update: null };
}
let managedWork = false;
let retirementRequested = false;
function managedStatus() {
  return managed ? { protocol: 1, container: managed.container, helperBundle: managed.helperBundle, publicKey: managed.publicKey,
    phase: managed.update?.phase ?? "idle", ...(managed.update ? { updateId: managed.update.id, currentBuild: managed.update.currentBuild, nextBuild: managed.update.nextBuild, nextVersion: managed.update.nextVersion } : {}) } : null;
}
function saveManaged(next) {
  if (next.update) managed = next;
  writeRegistration({ id: APP_ID, path: bundle, launch: defaultLaunch(bundle), managed: next });
  managed = next;
  try { if (JSON.parse(fs.readFileSync(runInfoPath(), "utf8")).pid === process.pid) fs.writeFileSync(runInfoPath(), JSON.stringify(appInfo(), null, 2) + "\n"); } catch {}
}

const GRANTS_CACHE_MS = 1_500;
const GRANTS_GRANTED_CACHE_MS = 15_000;
const GRANTS_TIMEOUT_MS = 750;
let cachedGrants = null;
let pendingGrants = null;

function readMacGrants() {
  if (process.platform !== "darwin" || !bundle) return Promise.resolve(null);
  const ttl = cachedGrants?.value?.accessibility === true && cachedGrants?.value?.screen_recording === true ? GRANTS_GRANTED_CACHE_MS : GRANTS_CACHE_MS;
  if (cachedGrants && Date.now() - cachedGrants.at < ttl) return Promise.resolve(cachedGrants.value);
  if (pendingGrants) return pendingGrants;
  const helper = path.join(bundle, "Contents", "MacOS", "accessibility");
  if (!fs.existsSync(helper)) return Promise.resolve(null);
  pendingGrants = new Promise((resolve) => {
    let settled = false;
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cachedGrants = { at: Date.now(), value };
      pendingGrants = null;
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child?.kill("SIGKILL"); } catch {}
      finish(null);
    }, GRANTS_TIMEOUT_MS + 50);
    timer.unref?.();
    child = execFile(helper, [JSON.stringify({ tool: "permissions" })], { timeout: GRANTS_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 }, (error, stdout) => {
      let value = null;
      if (!error && stdout) {
        try {
          const parsed = JSON.parse(stdout);
          if (typeof parsed?.trusted === "boolean" && typeof parsed?.screen_recording === "boolean") {
            value = { accessibility: parsed.trusted, screen_recording: parsed.screen_recording };
          }
        } catch {}
      }
      finish(value);
    });
  });
  return pendingGrants;
}

let textPreparation = null;
function prepareTextRecognition(attempts = 3) {
  if (shuttingDown || process.platform !== "darwin" || !bundle || process.env.CODEWHALE_CU_APP_WARM === "off") return;
  const helper = path.join(bundle, "Contents", "MacOS", "accessibility");
  if (!fs.existsSync(helper)) return;
  const child = textPreparation = execFile(helper, [JSON.stringify({ tool: "prepare_text_recognition" })], { timeout: 300_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 }, (error, stdout) => {
    textPreparation = null;
    if (shuttingDown) return;
    let ready = false;
    try { ready = !error && JSON.parse(stdout).status === "ok"; } catch {}
    if (ready) return;
    if (attempts > 1) return prepareTextRecognition(attempts - 1);
    log("text recognition was not prepared; the first request may be slow");
  });
  child.unref();
  child.stdout?.unref?.();
  child.stderr?.unref?.();
}

function appInfo() {
  return { id: APP_ID, name: APP_NAME, version: APP_VERSION, build, pluginRoot: PLUGIN_ROOT, sessionProtocol: 2, backgroundProtocol: 1, controlProtocol: 2, lineInput: process.platform === "win32" ? 1 : 0, consentProtocol: consentController.helperConsent ? 1 : 0, hostTrustProtocol: hostTrustEnabled || managed ? 1 : 0, managedUpdateProtocol: managed ? 1 : 0, managed: managedStatus(), approval: approvalMode(), unbranded: effectiveUnbranded(), demoMode: effectiveDemoMode(), controlOwner, pid: process.pid, platform: process.platform, node: process.version, bundle, startedAt, socket: socketPath() };
}

if (await hello({ timeoutMs: 1_500, includeGrants: false })) {
  log(`already running on ${socketPath()}; exiting`);
  process.exit(0);
}

const sock = socketPath();
fs.mkdirSync(stateDir(), { recursive: true });
if (process.platform !== "win32") {
  try { fs.unlinkSync(sock); } catch {} // stale file from an unclean exit; nobody answered hello above
}

const leases = new Map();
const exclusionWrites = new Set();
function updateHostTrust(message) {
  const previous = trustedHosts;
  trustedHosts = new Map();
  hostTrustError = typeof message.error === "string" ? message.error : null;
  if (!hostTrustError && (!Array.isArray(message.hosts) || message.hosts.length > 32)) hostTrustError = "Saved computer trust is invalid. Open Computer Use to review it.";
  if (!hostTrustError && Array.isArray(message.hosts) && message.hosts.length <= 32) {
    for (const host of message.hosts) {
      if (!hostPublicKey(host?.publicKey) || trustedHosts.has(host.publicKey) || typeof host.label !== "string" || host.label.length > 80 || !["allow", "revoked"].includes(host.decision) || !Array.isArray(host.exclusions) || host.exclusions.length > 128 || new Set(host.exclusions).size !== host.exclusions.length || host.exclusions.some(key => typeof key !== "string" || key.length > 480 || key !== key.toLowerCase() || !/^(?:scope:foreground|name:[^\u0000-\u001f\u007f]+|bundle:[a-z0-9._-]+)$/.test(key))) {
        trustedHosts.clear(); hostTrustError = "Saved computer trust is invalid. Open Computer Use to review it."; break;
      }
      trustedHosts.set(host.publicKey, host);
    }
  }
  for (const [sessionId, lease] of leases) {
    if (!lease.host?.persistent) continue;
    const before = previous.get(lease.host.publicKey);
    const after = trustedHosts.get(lease.host.publicKey);
    if (before?.decision === "allow" && after?.decision !== "allow") {
      lease.revoked = true; lease.controller.abort(); consentController.cancel(sessionId);
      closeSession(sessionId).catch(error => log(`revoked host cleanup: ${error.message}`));
    } else if (after?.decision === "allow") {
      if (before?.exclusions.some(key => !after.exclusions.includes(key))) {
        consent.withSession(sessionId, () => consent.clearSessionDenials("local"));
        lease.lifts += 1;
        if (!lease.socket.destroyed) lease.socket.write(JSON.stringify({ lifts: lease.lifts }) + "\n");
      }
      if (!lease.approved) continue;
      consent.setHostAccess(sessionId, { persisted: true, exclusions: after.exclusions });
      if (after.exclusions.some(key => !before?.exclusions.includes(key))) {
        lease.controller.abort(); lease.controller = new AbortController(); consentController.cancel(sessionId);
        releaseSessionInput(sessionId).catch(error => log(`excluded app cleanup: ${error.message}`));
      }
    }
  }
  for (const pending of exclusionWrites) {
    const saved = trustedHosts.get(pending.publicKey);
    if (hostTrustError || saved?.decision !== "allow") pending.finish(new Error(hostTrustError || "Computer trust was revoked before the exclusion could be saved."));
    else if (pending.keys.every(key => saved.exclusions.includes(key))) pending.finish();
  }
}
const wire = (value) => JSON.stringify(value, (_key, item) => typeof item === "string" ? item.toWellFormed() : item);
function savedBlockNames() {
  try {
    const all = [...consent.savedBlocks("local"), ...[...leases].filter(([, lease]) => !hasOwnRestrictions(lease)).flatMap(([sessionId]) => consent.withSession(sessionId, () => consent.sessionBlockNames("local")))];
    const names = [...new Map(all.map((name) => [name?.toLowerCase() ?? null, name]).reverse()).values()].reverse();
    return { count: names.length, foreground: names.includes(null), names: names.filter((name) => name !== null).slice(0, 12).map((name) => [...name].slice(0, 80).join("")) };
  } catch { return null; }
}
const hasOwnRestrictions = (lease) => Boolean(lease.host?.persistent) && trustedHosts.get(lease.host.publicKey)?.decision === "allow";
function clearSavedBlocks() {
  consent.clearSavedBlocks("local");
  for (const [sessionId, lease] of leases) {
    if (hasOwnRestrictions(lease)) continue;
    consent.withSession(sessionId, () => consent.clearSessionDenials("local"));
    lease.lifts += 1;
    if (!lease.socket.destroyed) lease.socket.write(JSON.stringify({ lifts: lease.lifts }) + "\n");
    lease.exclusions = [];
    if (lease.approved) consent.setHostAccess(sessionId, { persisted: false, exclusions: [] });
  }
}
function storableExclusions(publicKey, keys) {
  const storable = keys.filter(key => [...key].length <= 240 && !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(key) && /^(?:scope:foreground$|name:.*\S|bundle:[a-z0-9._-]+$)/.test(key));
  const exclusions = [...new Set([...trustedHosts.get(publicKey).exclusions, ...storable])];
  const hosts = [...trustedHosts.values()].map(host => host.publicKey === publicKey ? { ...host, exclusions } : host);
  return exclusions.length <= 128 && Buffer.byteLength(JSON.stringify({ version: 1, hosts }).replaceAll("/", "\\/")) <= 49152 ? storable : [];
}
function persistExclusions(publicKey, keys) {
  if (!keys.length) return Promise.resolve(false);
  return new Promise((resolve, reject) => {
    const pending = { publicKey, keys, finish(error) {
      exclusionWrites.delete(pending); clearTimeout(timer);
      if (error) reject(error); else resolve(true);
    } };
    const timer = setTimeout(() => {
      updateHostTrust({ error: "Computer access is blocked because the app exclusion could not be saved. Reopen Computer Use to check Keychain access.", hosts: [] });
    }, 5_000);
    exclusionWrites.add(pending);
    notifyHostExclusion(publicKey, keys);
  });
}
async function ensureHostTrust(sessionId, signal) {
  if (!hostTrustEnabled) return null;
  const lease = leases.get(sessionId);
  if (!lease) return { code: "session_owner_required", message: "The computer session ended." };
  if (lease.host && !lease.authenticated) return { code: "host_auth_required", message: "This connection has not proved its pairing key. Restart the MCP connection." };
  if (lease.revoked) return { code: "host_revoked", message: "Computer access was revoked. Only the user can allow it again in Computer Use." };
  if (lease.denied) return { code: "consent_declined", message: "The user declined computer access for this connection. Do not ask again." };
  if ([...exclusionWrites].some(pending => pending.publicKey === lease.host?.publicKey)) return { code: "host_trust_pending", message: "A computer permission change is being saved. Wait for it to finish." };
  if (hostTrustError && lease.host?.persistent) return { code: "host_trust_unavailable", message: hostTrustError };
  let saved = lease.host?.persistent ? trustedHosts.get(lease.host.publicKey) : null;
  if (saved?.decision === "revoked") return { code: "host_revoked", message: "Computer access was revoked. Only the user can allow it again in Computer Use." };
  if (saved?.decision !== "allow" && (!lease.approved || (lease.implicit && isStrict()))) {
    if (controlStatus().mode !== "ready") return { code: `control_${controlStatus().mode}`, message: "Computer Use is paused or stopped by the user." };
    lease.exclusions = consent.legacyExclusions("local");
    if (isStrict()) {
      const approval = await consent.withSession(sessionId, () => consentController.request({ kind: "trust_host", host: { ...(lease.host ?? { label: "This connection", persistent: false }), exclusions: lease.exclusions } }, { signal }));
      if (!approval.ok) {
        if (approval.error?.code === "consent_declined") lease.denied = true;
        return approval.error;
      }
      if (signal.aborted || lease.revoked || leases.get(sessionId) !== lease) return { code: "cancelled", message: "The connection ended before computer access was granted." };
      saved = lease.host?.persistent ? trustedHosts.get(lease.host.publicKey) : null;
      if (lease.host?.persistent && saved?.decision !== "allow") return { code: "host_trust_unavailable", message: "The native helper could not save the pairing. Nothing was approved." };
      lease.implicit = false;
    } else if (!lease.approved) lease.implicit = true;
  }
  lease.approved = true;
  consent.setHostAccess(sessionId, { persisted: saved?.decision === "allow", exclusions: saved?.exclusions ?? lease.exclusions ?? [] });
  return null;
}
let shuttingDown = false;
let backgroundCheck = null;
let checking = false;
let update = readUpdateResult();
let updating = false;
let controlError = null;
function managedRefusal(code, message) { return { ok: false, error: { code, message }, managed: managedStatus() }; }
async function manageUpdate(req) {
  const owner = leases.get(req.sessionId);
  if (!managed || !owner?.authenticated || owner.host?.persistent !== true || owner.host.publicKey !== managed.publicKey) {
    return managedRefusal("managed_update_owner_required", "Only the authenticated containing desktop can manage this helper");
  }
  const result = () => ({ ok: true, managed: managedStatus(), control: { mode: controlStatus().mode, cleanupPending: controlStatus().cleanupPending }, app: appInfo() });
  if (req.action === "status") return result();
  if (retirementRequested && req.action !== "retire") return managedRefusal("managed_update_pending", "This helper has committed to retirement; recover the transaction after it exits");
  if (managedWork) return managedRefusal("managed_update_busy", "Managed helper cleanup is still running; inspect its status before continuing");
  if (!["prepare", "retire", "complete", "abort"].includes(req.action) || typeof req.updateId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(req.updateId)) {
    return managedRefusal("bad_args", "Managed updates require an action and UUID transaction identity");
  }
  const pending = managed.update;
  if (pending && pending.id !== req.updateId) return managedRefusal("managed_update_pending", "A different desktop update must be completed or recovered first");
  if (!pending && req.action !== "prepare") return managedRefusal("managed_update_missing", "There is no matching pending desktop update");
  if (req.action === "complete" && pending.phase !== "retired") return managedRefusal("managed_update_pending", "Completion requires an acknowledged retirement and a newly started helper");
  if (req.action === "prepare" && (typeof req.currentBuild !== "string" || !/^[0-9a-f]{16}$/.test(req.currentBuild) || req.currentBuild !== build || typeof req.nextBuild !== "string" || !/^[0-9a-f]{16}$/.test(req.nextBuild) || typeof req.nextVersion !== "string" || req.nextVersion.length > 32 || !/^\d+\.\d+\.\d+$/.test(req.nextVersion) ||
      (pending && (pending.currentBuild !== req.currentBuild || pending.nextBuild !== req.nextBuild || pending.nextVersion !== req.nextVersion)))) {
    return managedRefusal("managed_update_identity_mismatch", "The desktop update does not identify the exact current and next helper");
  }
  if ([...leases.values()].some(lease => !lease.authenticated || lease.host?.persistent !== true || lease.host.publicKey !== managed.publicKey) ||
      checking || updating || exclusionWrites.size || consentController.activePromptPayload() || controlStatus().cleanupPending) {
    return managedRefusal("managed_update_busy", "Another client, unproved owner or pending native operation still owns Computer Use; nothing was retired");
  }
  if (req.action === "prepare" && pending && pending.phase !== "draining") return result();
  if (req.action === "retire" && !["drained", "retired"].includes(pending.phase)) return managedRefusal("managed_update_pending", "The helper must finish draining before it can retire");
  try {
    const identity = managedBundleIdentity(bundle, managed.container);
    const diskBuild = runtimeFingerprint(path.join(bundle, "Contents", "Resources", "plugin"));
    const wanted = req.action === "complete" ? pending.nextBuild : pending?.currentBuild ?? req.currentBuild;
    if (identity.container !== managed.container || identity.helperBundle !== managed.helperBundle || build !== wanted || diskBuild !== wanted ||
        (req.action === "complete" && APP_VERSION !== pending.nextVersion)) {
      return managedRefusal("managed_update_identity_mismatch", "The running and installed helper must match the transaction before it can advance");
    }
    managedWork = true;
    if (!pending) saveManaged({ ...managed, update: { id: req.updateId, phase: "draining", currentBuild: req.currentBuild, nextBuild: req.nextBuild, nextVersion: req.nextVersion } });
    if (req.action === "retire") {
      saveManaged({ ...managed, update: { ...managed.update, phase: "retired" } });
      retirementRequested = true;
      return result();
    }
    for (const [id, lease] of leases) { lease.stopped = true; lease.controller.abort(); consentController.cancel(id); }
    const cleanup = await Promise.allSettled([...leases.keys()].map(id => closeSession(id, "local", { keepDenials: true })));
    cleanup.push(...await closeAllSessions({ keepDenials: true }));
    if (cleanup.some(item => item.status === "rejected")) return managedRefusal("input_release_failed", "Computer input cleanup failed; the desktop update remains fenced");
    saveManaged({ ...managed, update: req.action === "prepare" ? { ...managed.update, phase: "drained" } : null });
    notifyControlState();
    return result();
  } catch (error) {
    log(`managed update failed: ${error.code ?? "storage_or_identity_error"}`);
    return managedRefusal("managed_update_recovery_required", "The desktop update could not advance safely; recover its pending transaction before using Computer Use");
  } finally { managedWork = false; }
}
const controlFile = path.join(stateDir(), "control.json");
let controlSaves = 0;
async function saveControlMode(mode, turn) {
  if (turn !== controlSaves) return;
  const temporary = `${controlFile}.${process.pid}.${turn}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ mode }), { mode: 0o600 });
  for (let attempt = 1; turn === controlSaves; attempt += 1) {
    try { fs.renameSync(temporary, controlFile); return; } catch (error) {
      if (!isBusyFile(error) || attempt >= 25) { fs.rmSync(temporary, { force: true }); throw error; }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  fs.rmSync(temporary, { force: true });
}
async function userControl(mode) {
  if (mode !== "ready") consentController.cancel();
  const work = setControlMode(mode);
  const turn = controlStatus().mode === mode ? ++controlSaves : controlSaves;
  if (mode === "ready") await work;
  let storageError;
  try { await saveControlMode(mode, turn); } catch (error) { storageError = error; }
  const result = await work;
  if (storageError) throw new Error("Control changed, but its restart preference could not be saved. Check disk space before reopening the app.");
  return result;
}
try {
  const saved = JSON.parse(fs.readFileSync(controlFile, "utf8"));
  if (saved.mode !== "ready") await setControlMode(["paused", "stopped"].includes(saved.mode) ? saved.mode : "stopped");
} catch (error) { if (error.code !== "ENOENT") await setControlMode("stopped"); }

let controlReady = Promise.resolve();
// An inherited socketpair (fd 3) or parent-child stdio pipe joins the native
// control owner and its daemon child. Losing it fails closed before new work.
const controlChannelMode = process.env.CODEWHALE_CU_CONTROL_FD;
if (controlChannelMode === "3" || controlChannelMode === "stdio") {
  const isStdio = controlChannelMode === "stdio";
  const controlIn = isStdio ? process.stdin : new net.Socket({ fd: 3, readable: true, writable: true });
  const controlOut = isStdio ? process.stdout : controlIn;
  controlOwner = true;
  delete process.env.CODEWHALE_CU_CONTROL_FD;
  let sawCapabilities = false;
  let sawHostTrust = false;
  let resolveControlReady = null;
  let controlReadyTimer = null;
  const markControlReady = () => {
    if (!resolveControlReady) return;
    clearTimeout(controlReadyTimer);
    const done = resolveControlReady;
    resolveControlReady = null;
    done();
  };
  controlReady = new Promise((resolve) => {
    resolveControlReady = resolve;
    controlReadyTimer = setTimeout(markControlReady, 500);
  });
  let input = "";
  controlIn.setEncoding("utf8");
  if (isStdio) controlIn.resume();
  const canWrite = () => !controlOut.destroyed && !controlOut.writableEnded;
  const status = () => {
    const demoMode = effectiveDemoMode();
    const unbranded = effectiveUnbranded();
    return { ...controlStatus(), approval: approvalMode(), settings: { ...readSettings(), unbranded, demoMode }, unbranded, demoMode, version: APP_VERSION, checking, backgroundCheck, error: controlError,
      consent: consentController.activePromptPayload(), savedBlocks: savedBlockNames(),
      update: update ? { available: update.available, version: update.version, message: update.message, busy: updating } : null };
  };
  let lastPushedStatus = null;
  const send = (id, error) => {
    if (error) controlError = String(error.message ?? error).slice(0, 400);
    if (!canWrite()) return;
    const payload = status();
    const serialized = wire(payload);
    if (id === undefined) {
      if (serialized === lastPushedStatus) return;
      lastPushedStatus = serialized;
      controlOut.write(serialized + "\n");
      return;
    }
    lastPushedStatus = serialized;
    controlOut.write(wire({ id, ...payload }) + "\n");
  };
  notifyControlState = () => send(undefined);
  notifyHostExclusion = (publicKey, keys) => {
    if (canWrite()) controlOut.write(JSON.stringify({ host_exclusion: { publicKey, keys } }) + "\n");
  };
  setCursorEventListener((cursor) => {
    if (canWrite()) controlOut.write(JSON.stringify({ cursor }) + "\n");
  });
  controlIn.on("data", chunk => {
    input += chunk;
    if (input.length > 65536) { controlIn.destroy(); return; }
    let newline;
    while ((newline = input.indexOf("\n")) >= 0) {
      const line = input.slice(0, newline); input = input.slice(newline + 1);
      let request;
      try { request = JSON.parse(line); } catch { continue; }
      const { id, command } = request;
      if (command === "host_trust_state") {
        sawHostTrust = true;
        updateHostTrust(request);
        send(id);
        if (sawCapabilities) markControlReady();
        continue;
      }
      if (command === "revoke_host" && hostPublicKey(request.publicKey)) {
        updateHostTrust({ hosts: [...trustedHosts.values()].map(host => host.publicKey === request.publicKey ? { ...host, decision: "revoked" } : host) });
        send(id); continue;
      }
      if (command === "capabilities") {
        sawCapabilities = true;
        hostTrustEnabled = request.hostTrust === 1;
        if (!hostTrustEnabled || sawHostTrust) markControlReady();
      }
      const c = consentController.handleControlMessage(request);
      if (c.handled) {
        if (command === "capabilities") {
          try { if (fs.existsSync(runInfoPath())) fs.writeFileSync(runInfoPath(), JSON.stringify(appInfo(), null, 2) + "\n"); } catch {}
        }
        if (c.sendStatus) send(id);
        continue;
      }
      if (command === "status") send(id);
      else if (command === "set_settings") {
        try {
          writeSettings(request.settings);
          controlError = null;
          try { if (fs.existsSync(runInfoPath())) fs.writeFileSync(runInfoPath(), JSON.stringify(appInfo(), null, 2) + "\n"); } catch {}
          send(id);
        } catch (error) {
          send(id, error);
        }
      }
      else if (command === "clear_saved_blocks") {
        try { clearSavedBlocks(); controlError = null; send(id); } catch (error) { send(id, error); }
      }
      else if (command === "set_approval_mode") {
        try {
          setApprovalMode(request.mode);
          controlError = null;
          try { if (fs.existsSync(runInfoPath())) fs.writeFileSync(runInfoPath(), JSON.stringify(appInfo(), null, 2) + "\n"); } catch {}
          send(id);
        } catch (error) {
          send(id, error);
        }
      }
      else if (command === "stop_session") {
        const lease = leases.get(request.sessionId);
        if (!lease) { send(id); continue; }
        const reason = typeof request.reason === "string" && request.reason.length ? request.reason.slice(0, 80) : null;
        if (reason) log(`session ${request.sessionId} stopped (${reason})`);
        lease.stopped = true;
        lease.stopReason = reason;
        lease.resetGen = (lease.resetGen ?? 0) + 1;
        lease.controller.abort();
        consentController.cancel(request.sessionId);
        closeSession(request.sessionId, "local", { keepDenials: true }).then(() => { notifyControlState(); send(id); }).catch(error => { notifyControlState(); send(id, error); });
      }
      else if (command === "unpark_session") {
        if (!leases.has(request.sessionId)) { send(id); continue; }
        unparkSession(request.sessionId).then(() => { notifyControlState(); send(id); }).catch(error => { notifyControlState(); send(id, error); });
      }
      else if (command === "focus_session") {
        if (!leases.has(request.sessionId)) { send(id); continue; }
        focusSession(request.sessionId).then(() => { notifyControlState(); send(id); }).catch(error => { notifyControlState(); send(id, error); });
      }
      else if (command === "park_session") {
        if (!leases.has(request.sessionId)) { send(id); continue; }
        parkSession(request.sessionId).then(() => { notifyControlState(); send(id); }).catch(error => { notifyControlState(); send(id, error); });
      }
      else if (command === "quit") {
        disconnected = true;
        setCursorEventListener(null);
        markControlReady();
        controlOwner = false;
        send(id);
        shutdown("user quit");
      }
      else if (["pause", "resume", "stop"].includes(command)) {
        const mode = { pause: "paused", resume: "ready", stop: "stopped" }[command];
        if (mode === "stopped") {
          for (const [sid, lease] of leases) {
            lease.stopped = true;
            lease.stopReason = null;
            lease.resetGen = (lease.resetGen ?? 0) + 1;
            lease.controller.abort();
            consentController.cancel(sid);
          }
        }
        const stoppedBefore = new Map([...leases.values()].filter((lease) => lease.stopped).map((lease) => [lease, lease.resetGen ?? 0]));
        userControl(mode).then(() => {
          controlError = null;
          if (mode === "ready") {
            for (const [sid, lease] of leases) {
              if (lease.stopped && stoppedBefore.get(lease) === (lease.resetGen ?? 0)) {
                lease.stopped = false;
                lease.stopReason = null;
                lease.resetGen = (lease.resetGen ?? 0) + 1;
                lease.controller = new AbortController();
                reopenSession(sid);
              }
            }
          }
          send(id);
        }).catch(error => send(id, error));
      } else if (command === "check") {
        if (managed?.update || checking || controlStatus().sessions.some(s => s.action)) { send(id, new Error("Wait for the current action or desktop update to finish before running the check.")); continue; }
        checking = true; backgroundCheck = null; send(id);
        runBackgroundCheck({ bundle, onStateChange: notifyControlState }).then(result => { backgroundCheck = result; }).catch(error => {
          backgroundCheck = { ok: false, message: error.message };
        }).finally(() => { checking = false; send(id); });
      } else if (command === "updates" && !updating) {
        updating = true; update = { available: false, message: "Checking for updates…" }; send(id);
        checkForUpdate().then(result => { update = result; }).catch(error => { update = { available: false, message: error.message }; }).finally(() => { updating = false; send(id); });
      } else if (command === "install_update" && update?.available && !updating && bundle) {
        updating = true; update.message = "Downloading and verifying the update…"; send(id);
        prepareUpdate(update).then(async prepared => {
          consentController.cancel();
          for (const [sid, lease] of leases) {
            lease.stopped = true;
            lease.stopReason = null;
            lease.controller.abort();
            consentController.cancel(sid);
          }
          await setControlMode("stopped");
          await restartWithUpdate(prepared, bundle);
          update.message = "Restarting Computer Use…"; send(id);
        }).catch(error => { updating = false; update.message = error.message; send(id); });
      } else send(id, new Error("Unknown or unavailable control command"));
    }
  });
  let disconnected = false;
  const onControlDisconnect = () => {
    if (disconnected) return;
    disconnected = true;
    setCursorEventListener(null);
    markControlReady();
    controlOwner = false;
    if (!shuttingDown) {
      for (const [sid, lease] of leases) {
        lease.stopped = true;
        lease.stopReason = null;
        lease.controller.abort();
        consentController.cancel(sid);
      }
      userControl("stopped").catch(error => log(`control owner cleanup: ${error.message}`));
    }
    shutdown("control owner disconnected");
  };
  controlIn.on("error", () => {});
  if (isStdio) {
    controlOut.on("error", onControlDisconnect);
    controlOut.on("close", onControlDisconnect);
  }
  controlIn.on("end", onControlDisconnect);
  controlIn.on("close", onControlDisconnect);
}
async function serve(conn) {
  let buf = "";
  let chain = Promise.resolve();
  const controller = new AbortController();
  let ownedSession = null;
  conn.on("close", () => {
    controller.abort();
    if (ownedSession && leases.get(ownedSession)?.socket === conn) {
      leases.get(ownedSession).controller.abort();
      leases.delete(ownedSession);
      consentController.cancel(ownedSession);
      closeSession(ownedSession)
        .catch((err) => log(`disconnected session input cleanup failed: ${err.message}`))
        .finally(() => notifyControlState());
    }
  });
  conn.setEncoding("utf8");
  conn.on("error", () => {});
  conn.on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      chain = chain.then(async () => {
        if (controller.signal.aborted) return;
        let req;
        try { req = JSON.parse(line); } catch { return conn.write(JSON.stringify({ ok: false, error: { code: "bad_payload", message: "request is not JSON" } }) + "\n"); }
        let reply;
        if (shuttingDown) reply = { ok: false, error: { code: "app_shutting_down", message: "Computer Use helper is shutting down" } };
        else if (req?.tool === "hello") {
          const grants = req.include_grants === false ? null : await readMacGrants();
          reply = { ok: true, app: grants ? { ...appInfo(), grants } : appInfo() };
        }
        else if (req?.tool === "platform") reply = await handle(req);
        else if (managed?.update && !["managed_update", "open_session", "authenticate_session", "close_session", "release_session_input", "unpark_container", "consent_deny", "consent_revoke", "consent_status"].includes(req?.tool)) reply = managedRefusal("managed_update_pending", "The containing desktop must finish or recover its Computer Use update before admitting work");
        else if (!ALLOWED.has(req?.tool) && !["managed_update", "open_session", "authenticate_session", "close_session", "release_session_input", "ui_live_frame", "unpark_container", "focus_container", "park_container", "consent_request", "consent_deny", "consent_revoke", "consent_status"].includes(req?.tool)) reply = await handle(req);
        else if (typeof req?.sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(req.sessionId)) {
          reply = { ok: false, error: { code: "session_required", message: "Update the MCP server: every computer request must carry its session identity." } };
        } else if (req.tool === "open_session") {
          if (ownedSession || leases.has(req.sessionId)) reply = { ok: false, error: { code: "session_owned", message: "Computer session already has an owner" } };
          else if (leases.size >= 256) reply = { ok: false, error: { code: "session_limit", message: "Too many active computer sessions" } };
          else if ((hostTrustEnabled || managed) && req.host != null && !hostPublicKey(req.host.publicKey)) reply = { ok: false, error: { code: "host_auth_failed", message: "The pairing public key is invalid." } };
          else if (managed?.update && (req.host?.publicKey !== managed.publicKey || req.host?.persistent !== true)) reply = managedRefusal("managed_update_pending", "Only the containing desktop can reconnect while its helper update is pending");
          else {
            ownedSession = req.sessionId;
            const leaseToken = crypto.randomUUID();
            // A capability grant (set by the MCP server from CODEWHALE_CU_GRANT)
            // narrows this lease for its whole life: the daemon refuses tools
            // the grant does not name, so narrowing survives the socket.
            const grant = Array.isArray(req.grant) && req.grant.length ? new Set(req.grant.map((t) => String(t))) : null;
            const pid = (value) => Number.isInteger(value) && value > 0 ? value : null;
            const owner = { pid: pid(req.owner?.pid), host_pid: pid(req.owner?.host_pid) };
            const host = (hostTrustEnabled || managed) && req.host ? { publicKey: req.host.publicKey, label: String(req.host.label || "This connection").slice(0, 80), persistent: req.host.persistent === true } : null;
            const challenge = host ? crypto.randomBytes(32).toString("hex") : null;
            leases.set(ownedSession, { socket: conn, token: leaseToken, controller: new AbortController(), grant, owner: owner.pid || owner.host_pid ? owner : null, host, lifts: 0, challenge, challengeExpiresAt: Date.now() + 30_000 });
            reopenSession(ownedSession);
            reply = { ok: true, leaseToken, ...(grant ? { grant: [...grant] } : {}), ...(hostTrustEnabled || managed ? { hostTrustProtocol: 1, ...(challenge ? { challenge } : {}) } : {}) };
          }
        } else if (!leases.has(req.sessionId) || leases.get(req.sessionId).token !== req.leaseToken) {
          reply = { ok: false, error: { code: "session_owner_required", message: "Computer request needs its live session owner lease; update or restart the MCP server" } };
        } else if (req.tool === "authenticate_session") {
          const lease = leases.get(req.sessionId);
          const challenge = lease.challenge;
          lease.challenge = null;
          let valid = false;
          try {
            const signature = typeof req.proof === "string" ? Buffer.from(req.proof, "base64") : Buffer.alloc(0);
            const message = `net.codewhale.computer-use.host.v1\0${req.sessionId}\0${lease.token}\0${challenge}\0${req.publicKey}`;
            valid = !!challenge && Date.now() < lease.challengeExpiresAt && req.publicKey === lease.host?.publicKey && signature.length === 64 && signature.toString("base64") === req.proof && crypto.verify(null, Buffer.from(message), hostPublicKey(req.publicKey), signature);
          } catch {}
          lease.authenticated = valid;
          reply = valid ? { ok: true, authenticated: true, host_saved: trustedHosts.has(lease.host.publicKey) } : { ok: false, error: { code: "host_auth_failed", message: "The connection could not prove its pairing key. Restart the MCP connection." } };
        } else if (req.tool === "managed_update") {
          reply = await manageUpdate(req);
        } else if (leases.get(req.sessionId).grant && !leases.get(req.sessionId).grant.has(req.tool === "consent_request" ? (req.kind === "app_script" ? "app_script" : "consent_allow") : req.tool) && !["close_session", "release_session_input", "consent_deny", "consent_revoke", "consent_status"].includes(req.tool) && !(req.tool === "ui_live_frame" && ["screenshot", "zoom", "open_application", "preview"].some((t) => leases.get(req.sessionId).grant.has(t))) && !(["unpark_container", "focus_container", "park_container"].includes(req.tool) && ["open_application", "set_window_frame", "ui_control"].some((t) => leases.get(req.sessionId).grant.has(t)))) {
          // Cleanup must never be blocked by a grant; everything else is.
          reply = { ok: false, error: { code: "not_granted", message: `this session's capability grant does not include "${req.tool}"` } };
        } else if (req.tool === "consent_status") {
          const lease = leases.get(req.sessionId);
          const saved = lease.host?.persistent && lease.authenticated ? trustedHosts.get(lease.host.publicKey) : null;
          const trusted = !lease.revoked && !lease.stopped && !hostTrustError && saved?.decision !== "revoked" && (saved?.decision === "allow" || (lease.approved === true && !lease.implicit && !lease.host?.persistent) || (!isStrict() && lease.implicit !== false));
          reply = consent.withSession(req.sessionId, () => ({ ok: true, ...consent.status("local"), host: { trusted, persisted: saved?.decision === "allow", label: saved?.label ?? lease.host?.label ?? null, revoked: lease.revoked === true || saved?.decision === "revoked", exclusions: saved?.exclusions ?? lease.exclusions ?? [] } }));
        } else if (req.tool === "list_sessions") {
          // Content-free registry view over the live sessions. Available even
          // when the user has paused or stopped other sessions: seeing who is
          // driving is exactly what a model needs to explain machine state.
          // Same envelope as every backend reply so the server reads `data`.
          reply = { ok: true, platform: process.platform, tool: req.tool, data: summarizeSessions({ ownerOf: (id) => leases.get(id)?.owner, self: req.sessionId }) };
        } else if (leases.get(req.sessionId).stopped && !["close_session", "release_session_input", "unpark_container", "ui_live_frame"].includes(req.tool)) {
          const stopReason = leases.get(req.sessionId).stopReason;
          reply = stopReason === "user_stopped_sharing"
            ? { ok: false, error: { code: "sharing_stopped", message: "Screen sharing was stopped by the user; parked windows were returned and no input was sent." } }
            : { ok: false, error: { code: "control_stopped", message: `The user stopped this computer session. Start a new task after they allow control in the ${process.platform === "win32" ? "notification area" : "menu bar"}.` } };
        } else if (req.tool === "unpark_container") {
          const res = await unparkSession(req.sessionId, { force: false });
          notifyControlState();
          reply = { ok: true, ...res };
        } else if (req.tool === "ui_live_frame") {
          const lease = leases.get(req.sessionId);
          reply = await consent.withSession(req.sessionId, () => liveFrameSession(req.sessionId, { max_dimension: req.max_dimension, if_none_match: req.if_none_match, signal: AbortSignal.any([controller.signal, lease.controller.signal]), onStateChange: notifyControlState }));
          if (reply?.ok) {
            reply = { ...reply, session_gen: lease.resetGen ?? 0 };
            if (lease.stopped && lease.stopReason === "user_stopped_sharing" && reply.stopped) {
              reply = { ...reply, error_code: "sharing_stopped" };
            }
          }
        } else if (["close_session", "release_session_input"].includes(req.tool)) {
          try {
            if (req.tool === "close_session") {
              leases.get(req.sessionId).stopped = true;
              leases.get(req.sessionId).controller.abort();
              consentController.cancel(req.sessionId);
              try { await closeSession(req.sessionId); }
              finally { notifyControlState(); }
            }
            else {
              const stopWork = req.stop_work === true;
              await releaseSessionInput(req.sessionId, "local", { stopWork });
              if (stopWork) {
                leases.get(req.sessionId).resetGen = (leases.get(req.sessionId).resetGen ?? 0) + 1;
                notifyControlState();
              }
            }
            reply = { ok: true, closed: req.tool === "close_session", inputReleased: true };
          } catch (err) {
            reply = { ok: false, error: { code: "input_release_failed", message: String(err?.message ?? err) } };
          }
        } else if (hostTrustEnabled && !["probe", "consent_deny", "consent_revoke"].includes(req.tool) && (reply = await ensureHostTrust(req.sessionId, AbortSignal.any([controller.signal, leases.get(req.sessionId).controller.signal])))) {
          reply = { ok: false, error: reply };
        } else if (req.tool === "consent_request" && req.kind === "trust_host") {
          reply = { ok: false, error: { code: "bad_args", message: "Host trust is requested automatically by the helper." } };
        } else if (req.tool === "consent_deny" && req.lifts < leases.get(req.sessionId).lifts) {
          reply = { ok: true, recorded: false, lifts: leases.get(req.sessionId).lifts };
        } else if (["consent_request", "consent_deny", "consent_revoke"].includes(req.tool)) {
          const lease = leases.get(req.sessionId);
          const mode = controlStatus().mode;
          if (req.tool === "consent_request" && mode !== "ready") reply = { ok: false, error: { code: `control_${mode}`, message: `Computer Use is ${mode} by the user.` } };
          else reply = await consent.withSession(req.sessionId, () => req.tool === "consent_request"
            ? consentController.request(req, { signal: AbortSignal.any([controller.signal, lease.controller.signal]) })
            : req.tool === "consent_deny" || hostTrustEnabled ? consentController.deny(req) : consentController.revoke(req));
          const host = lease.host;
          if (req.tool === "consent_revoke" && hostTrustEnabled && reply.ok) reply.note = "This stays blocked. Only the person can lift a block, in the Computer Use app under Trusted hosts & diagnostics.";
          if (leases.get(req.sessionId) !== lease || controller.signal.aborted) reply = { ok: false, error: { code: "cancelled", message: "The connection ended before the permission change completed." } };
          if (["consent_deny", "consent_revoke"].includes(req.tool) && reply.ok && host?.persistent && lease.authenticated && trustedHosts.get(host.publicKey)?.decision === "allow") {
            const keys = req.scope === "foreground" ? ["scope:foreground"] : (reply.keys ?? []).filter(key => !key.startsWith("pid:"));
            const storable = storableExclusions(host.publicKey, keys);
            try { reply.persisted = await persistExclusions(host.publicKey, storable) && storable.length === keys.length; }
            catch (error) { reply = { ok: false, error: { code: "host_trust_unavailable", message: error.message } }; }
          }
          if (lease.lifts) reply.lifts = lease.lifts;
        } else if (req.tool === "focus_container" || req.tool === "park_container") {
          const mode = controlStatus().mode;
          if (mode !== "ready") {
            reply = { ok: false, error: { code: `control_${mode}`, message: `Computer Use is ${mode} by the user.` } };
          } else if (consentController.pending) {
            reply = { ok: false, error: { code: "consent_pending", message: "A Computer Use approval dialog is open on this computer; wait for the person to answer it." } };
          } else {
            try {
              const res = await consent.withSession(req.sessionId, () => req.tool === "focus_container" ? focusSession(req.sessionId) : parkSession(req.sessionId));
              notifyControlState();
              reply = { ok: true, ...res };
            } catch (err) {
              reply = { ok: false, error: { code: err?.code ?? "container_error", message: String(err?.message ?? err) } };
            }
          }
        } else reply = await consent.withSession(req.sessionId, () => handle(req, {
          computerId: "local", sessionId: req.sessionId, signal: AbortSignal.any([controller.signal, leases.get(req.sessionId).controller.signal]), persistentInputOwner: true,
          requestConsent: consentController.helperConsent ? (request, signal) => consentController.request(request, { signal }) : undefined,
          onStateChange: notifyControlState,
        }));
        if (req.tool === "managed_update" && req.action === "retire" && reply.ok) await shutdown("managed desktop update", conn, reply);
        else if (!conn.destroyed) conn.write(JSON.stringify(reply) + "\n");
      }).catch(error => {
        log(`request failed: ${error?.code ?? "internal_error"}`);
        if (!conn.destroyed) conn.write(JSON.stringify({ ok: false, error: { code: "outcome_unknown", message: "The helper could not complete this request. Observe the current state before retrying.", request_dispatched: true } }) + "\n");
      });
    }
  });
}

const connections = new Set();
const server = net.createServer(conn => {
  connections.add(conn);
  conn.once("close", () => connections.delete(conn));
  serve(conn);
});
server.on("error", (err) => { log(`socket error: ${err.message}`); process.exit(1); });
await controlReady;
if (!shuttingDown) server.listen(sock, () => {
  if (process.platform !== "win32") { try { fs.chmodSync(sock, 0o600); } catch {} }
  fs.writeFileSync(runInfoPath(), JSON.stringify(appInfo(), null, 2) + "\n");
  if (bundle) {
    // Launching the bundle once is what registers it: the MCP server reads this
    // record to bring the app up on demand.
    try {
      const launch = process.env.CODEWHALE_CU_APP_LAUNCH ? JSON.parse(process.env.CODEWHALE_CU_APP_LAUNCH) : defaultLaunch(bundle);
      if (managed) saveManaged(managed);
      else writeRegistration({ id: APP_ID, path: bundle, launch });
    } catch (err) { log(`could not record launch command: ${err.message}`); if (managed) shutdown("managed registration unavailable"); }
  }
  prepareTextRecognition();
  log(`v${APP_VERSION} listening on ${sock}${bundle ? ` (bundle ${bundle})` : " (bare, no bundle identity)"}`);
});

async function shutdown(signal, replyTo, reply) {
  if (shuttingDown) return;
  shuttingDown = true;
  textPreparation?.kill("SIGKILL");
  log(`${signal}; shutting down`);
  server.close();
  // Windows keeps a named-pipe instance bound while accepted connections
  // remain open. Retire those owners before allowing a replacement listener.
  // Their close handlers abort work; closeAllSessions still awaits cleanup.
  if (!replyTo) for (const conn of connections) conn.destroy();
  const timer = setTimeout(() => process.exit(1), 3_000);
  const results = await closeAllSessions();
  for (const result of results) {
    if (result.status === "rejected") log(`input cleanup failed: ${result.reason?.message ?? result.reason}`);
  }
  try {
    if (JSON.parse(fs.readFileSync(runInfoPath(), "utf8")).pid === process.pid) fs.unlinkSync(runInfoPath());
  } catch {}
  if (replyTo) {
    const failure = results.some(result => result.status === "rejected");
    if (!replyTo.destroyed) await new Promise(resolve => replyTo.end(JSON.stringify(failure ? managedRefusal("input_release_failed", "Retirement cleanup could not be verified; the managed update remains fenced") : reply) + "\n", resolve));
    for (const conn of connections) conn.destroy();
    clearTimeout(timer);
    process.exit(failure ? 1 : 0);
  }
  clearTimeout(timer);
  // net.Server owns its Unix socket and removes it on close. Cleanup may
  // finish after a replacement has bound the path; never unlink its socket.
  process.exit(0);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => shutdown(s));

import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  ALLOWED,
  closeAllSessions,
  closeSession,
  controlStatus,
  createConsentController,
  focusSession,
  handle,
  liveFrameSession,
  parkSession,
  releaseSessionInput,
  reopenSession,
  setControlMode,
  summarizeSessions,
  unparkSession,
} from "./app-handler.mjs";
import { APP_ID, APP_NAME, APP_VERSION, PLUGIN_ROOT, runtimeFingerprint, socketPath as defaultSocketPath } from "./app-socket.mjs";
import { approvalMode, isStrict } from "./approval-mode.mjs";
import * as consent from "./consent.mjs";
import { effectiveDemoMode, effectiveUnbranded, readSettings, writeSettings } from "./settings.mjs";

function verifyBridgeToken(presented, expectedBuffer) {
  if (!expectedBuffer) return true;
  if (typeof presented !== "string") return false;
  const given = Buffer.from(presented, "utf8");
  return given.length === expectedBuffer.length && crypto.timingSafeEqual(given, expectedBuffer);
}

export function createBridgeServer({
  socketPath = defaultSocketPath(),
  bridgeToken = null,
  helperBin = null,
  onStateChange = () => {},
  readPermissions = null,
} = {}) {
  const tokenBuffer = typeof bridgeToken === "string" && bridgeToken.length > 0 ? Buffer.from(bridgeToken, "utf8") : null;
  let build = null;
  try {
    build = runtimeFingerprint();
  } catch {}
  if (helperBin) process.env.CODEWHALE_CU_HELPER_BIN = helperBin;

  const leases = new Map();
  const connections = new Set();
  let server = null;
  let running = false;
  let shuttingDown = false;
  let startedAt = null;
  let notifyTimer = null;

  const snapshot = () => {
    const demoMode = effectiveDemoMode();
    const unbranded = effectiveUnbranded();
    return {
      running,
      ...controlStatus(),
      settings: { ...readSettings(), unbranded, demoMode },
      unbranded,
      demoMode,
      pendingConsent: consentController.activePromptPayload(),
    };
  };

  const emitStateChange = () => {
    if (notifyTimer) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      onStateChange(snapshot());
    }, 0);
    notifyTimer.unref?.();
  };

  const consentController = createConsentController({ onStateChange: emitStateChange });
  consentController.handleControlMessage({ command: "capabilities", consent: 1 });

  const appInfo = () => ({
    id: APP_ID,
    name: APP_NAME,
    version: APP_VERSION,
    build,
    pluginRoot: PLUGIN_ROOT,
    embedded: true,
    sessionProtocol: 2,
    backgroundProtocol: 1,
    controlProtocol: 2,
    consentProtocol: consentController.helperConsent ? 1 : 0,
    hostTrustProtocol: 0,
    managedUpdateProtocol: 0,
    approval: approvalMode(),
    unbranded: effectiveUnbranded(),
    demoMode: effectiveDemoMode(),
    controlOwner: true,
    pid: process.pid,
    platform: process.platform,
    node: process.version,
    startedAt,
    socket: socketPath,
  });

  function serve(conn) {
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
        closeSession(ownedSession).catch(() => {});
        emitStateChange();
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
          try {
            req = JSON.parse(line);
          } catch {
            if (!conn.destroyed) conn.write(JSON.stringify({ ok: false, error: { code: "bad_payload", message: "request is not JSON" } }) + "\n");
            return;
          }
          let reply;
          if (shuttingDown) {
            reply = { ok: false, error: { code: "app_shutting_down", message: "Computer Use bridge is shutting down" } };
          } else if (req?.tool === "hello") {
            const grants = readPermissions ? await Promise.resolve(readPermissions()).catch(() => null) : null;
            reply = { ok: true, app: grants ? { ...appInfo(), grants } : appInfo() };
          } else if (req?.tool === "platform") {
            reply = await handle(req);
          } else if (!ALLOWED.has(req?.tool) && !["open_session", "close_session", "release_session_input", "ui_live_frame", "unpark_container", "focus_container", "park_container", "consent_request", "consent_deny", "consent_revoke", "consent_status"].includes(req?.tool)) {
            reply = await handle(req);
          } else if (typeof req?.sessionId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(req.sessionId)) {
            reply = { ok: false, error: { code: "session_required", message: "Every computer request must carry its session identity." } };
          } else if (req.tool === "open_session") {
            if (!verifyBridgeToken(req.bridgeToken, tokenBuffer)) {
              reply = { ok: false, error: { code: "bridge_auth_failed", message: "Bridge authentication failed." } };
            } else if (ownedSession || leases.has(req.sessionId)) {
              reply = { ok: false, error: { code: "session_owned", message: "Computer session already has an owner" } };
            } else if (leases.size >= 256) {
              reply = { ok: false, error: { code: "session_limit", message: "Too many active computer sessions" } };
            } else {
              ownedSession = req.sessionId;
              const leaseToken = crypto.randomUUID();
              const grant = Array.isArray(req.grant) && req.grant.length ? new Set(req.grant.map((t) => String(t))) : null;
              const pid = (value) => (Number.isInteger(value) && value > 0 ? value : null);
              const owner = { pid: pid(req.owner?.pid), host_pid: pid(req.owner?.host_pid) };
              leases.set(ownedSession, {
                socket: conn,
                token: leaseToken,
                controller: new AbortController(),
                grant,
                owner: owner.pid || owner.host_pid ? owner : null,
              });
              reopenSession(ownedSession);
              emitStateChange();
              reply = { ok: true, leaseToken, ...(grant ? { grant: [...grant] } : {}) };
            }
          } else if (!leases.has(req.sessionId) || leases.get(req.sessionId).token !== req.leaseToken) {
            reply = { ok: false, error: { code: "session_owner_required", message: "Computer request needs its live session owner lease." } };
          } else if (leases.get(req.sessionId).grant && !leases.get(req.sessionId).grant.has(req.tool === "consent_request" ? (req.kind === "app_script" ? "app_script" : "consent_allow") : req.tool) && !["close_session", "release_session_input", "consent_deny", "consent_revoke", "consent_status"].includes(req.tool) && !(req.tool === "ui_live_frame" && ["screenshot", "zoom", "open_application", "preview"].some((t) => leases.get(req.sessionId).grant.has(t))) && !(["unpark_container", "focus_container", "park_container"].includes(req.tool) && ["open_application", "set_window_frame", "ui_control"].some((t) => leases.get(req.sessionId).grant.has(t)))) {
            reply = { ok: false, error: { code: "not_granted", message: `this session's capability grant does not include "${req.tool}"` } };
          } else if (req.tool === "consent_status") {
            const lease = leases.get(req.sessionId);
            const trusted = !lease.stopped && !isStrict();
            reply = consent.withSession(req.sessionId, () => ({
              ok: true,
              ...consent.status("local"),
              host: { trusted, persisted: false, label: effectiveUnbranded() ? "Desktop" : "Codewhale Desktop", revoked: false, exclusions: [] },
            }));
          } else if (req.tool === "list_sessions") {
            reply = { ok: true, platform: process.platform, tool: req.tool, data: summarizeSessions({ ownerOf: (id) => leases.get(id)?.owner, self: req.sessionId }) };
          } else if (leases.get(req.sessionId).stopped && !["close_session", "release_session_input", "unpark_container", "ui_live_frame"].includes(req.tool)) {
            const stopReason = leases.get(req.sessionId).stopReason;
            reply = stopReason === "user_stopped_sharing"
              ? { ok: false, error: { code: "sharing_stopped", message: "Screen sharing was stopped by the user; parked windows were returned and no input was sent." } }
              : { ok: false, error: { code: "control_stopped", message: "The user stopped this computer session. Start a new task after allowing control." } };
          } else if (req.tool === "unpark_container") {
            const res = await unparkSession(req.sessionId, { force: false });
            emitStateChange();
            reply = { ok: true, ...res };
          } else if (req.tool === "ui_live_frame") {
            const lease = leases.get(req.sessionId);
            reply = await consent.withSession(req.sessionId, () => liveFrameSession(req.sessionId, { max_dimension: req.max_dimension, if_none_match: req.if_none_match, signal: AbortSignal.any([controller.signal, lease.controller.signal]), onStateChange: emitStateChange }));
            if (reply?.ok) {
              reply = { ...reply, session_gen: lease.resetGen ?? 0, unbranded: effectiveUnbranded(), demo_mode: effectiveDemoMode() };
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
                await closeSession(req.sessionId);
                emitStateChange();
              } else {
                const stopWork = req.stop_work === true;
                await releaseSessionInput(req.sessionId, "local", { stopWork });
                if (stopWork) {
                  const activeLease = leases.get(req.sessionId);
                  if (activeLease) activeLease.resetGen = (activeLease.resetGen ?? 0) + 1;
                  emitStateChange();
                }
              }
              reply = { ok: true, closed: req.tool === "close_session", inputReleased: true };
            } catch (err) {
              reply = { ok: false, error: { code: "input_release_failed", message: String(err?.message ?? err) } };
            }
          } else if (req.tool === "focus_container" || req.tool === "park_container") {
            const mode = controlStatus().mode;
            if (mode !== "ready") {
              reply = { ok: false, error: { code: `control_${mode}`, message: `Computer Use is ${mode} by the user.` } };
            } else if (consentController.pending) {
              reply = { ok: false, error: { code: "consent_pending", message: "A Computer Use approval dialog is open on this computer; wait for the person to answer it." } };
            } else {
              try {
                const res = await consent.withSession(req.sessionId, () => (req.tool === "focus_container" ? focusSession(req.sessionId) : parkSession(req.sessionId)));
                emitStateChange();
                reply = { ok: true, ...res };
              } catch (err) {
                reply = { ok: false, error: { code: err?.code ?? "container_error", message: String(err?.message ?? err) } };
              }
            }
          } else if (req.tool === "consent_request" && req.kind === "trust_host") {
            reply = { ok: false, error: { code: "bad_args", message: "Embedded desktop sessions grant access per application." } };
          } else if (["consent_request", "consent_deny", "consent_revoke"].includes(req.tool)) {
            const lease = leases.get(req.sessionId);
            const mode = controlStatus().mode;
            if (req.tool === "consent_request" && mode !== "ready") {
              reply = { ok: false, error: { code: `control_${mode}`, message: `Computer Use is ${mode} by the user.` } };
            } else {
              reply = await consent.withSession(req.sessionId, () => (req.tool === "consent_request"
                ? consentController.request(req, { signal: AbortSignal.any([controller.signal, lease.controller.signal]) })
                : req.tool === "consent_deny"
                  ? consentController.deny(req)
                  : consentController.revoke(req)));
            }
            if (leases.get(req.sessionId) !== lease || controller.signal.aborted) {
              reply = { ok: false, error: { code: "cancelled", message: "The connection ended before the permission change completed." } };
            }
          } else {
            reply = await consent.withSession(req.sessionId, () => handle(req, {
              computerId: "local",
              sessionId: req.sessionId,
              signal: AbortSignal.any([controller.signal, leases.get(req.sessionId).controller.signal]),
              persistentInputOwner: true,
              requestConsent: consentController.helperConsent ? (request, signal) => consentController.request(request, { signal }) : undefined,
              onStateChange: emitStateChange,
            }));
          }
          if (!conn.destroyed) conn.write(JSON.stringify(reply) + "\n");
        }).catch((error) => {
          if (!conn.destroyed) {
            conn.write(JSON.stringify({ ok: false, error: { code: error?.code ?? "outcome_unknown", message: "The bridge could not complete this request.", request_dispatched: true } }) + "\n");
          }
        });
      }
    });
  }

  async function start() {
    if (running) return snapshot();
    if (helperBin) process.env.CODEWHALE_CU_HELPER_BIN = helperBin;
    shuttingDown = false;
    startedAt = new Date().toISOString();
    await setControlMode("ready").catch(() => {});
    if (process.platform !== "win32") {
      fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
    const created = net.createServer((conn) => {
      connections.add(conn);
      conn.once("close", () => connections.delete(conn));
      serve(conn);
    });
    server = created;
    await new Promise((resolve, reject) => {
      created.once("error", reject);
      created.listen(socketPath, () => {
        created.off("error", reject);
        if (process.platform !== "win32") {
          try {
            fs.chmodSync(socketPath, 0o600);
          } catch {}
        }
        resolve();
      });
    });
    created.unref?.();
    running = true;
    emitStateChange();
    return snapshot();
  }

  async function stop() {
    if (!server && !running) return snapshot();
    shuttingDown = true;
    running = false;
    consentController.cancel();
    for (const lease of leases.values()) {
      lease.stopped = true;
      lease.controller.abort();
    }
    for (const conn of connections) conn.destroy();
    connections.clear();
    const activeServer = server;
    server = null;
    if (activeServer) {
      await new Promise((resolve) => activeServer.close(() => resolve()));
    }
    await closeAllSessions().catch(() => {});
    leases.clear();
    if (process.platform !== "win32") {
      try {
        fs.unlinkSync(socketPath);
      } catch {}
    }
    onStateChange(snapshot());
    return snapshot();
  }

  async function pause() {
    consentController.cancel();
    await setControlMode("paused");
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  async function resume() {
    await setControlMode("ready");
    for (const [sid, lease] of leases) {
      if (lease.stopped) {
        lease.stopped = false;
        lease.stopReason = null;
        lease.controller = new AbortController();
        reopenSession(sid);
      }
    }
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  async function stopSession(sessionId, reason = null) {
    const lease = leases.get(sessionId);
    if (!lease) return snapshot();
    lease.stopped = true;
    lease.stopReason = typeof reason === "string" && reason.length ? reason.slice(0, 80) : null;
    lease.controller.abort();
    consentController.cancel(sessionId);
    await closeSession(sessionId, "local", { keepDenials: true }).catch(() => {});
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  async function stopControl() {
    consentController.cancel();
    for (const lease of leases.values()) {
      lease.stopped = true;
      lease.controller.abort();
    }
    await setControlMode("stopped");
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  async function revokeAll() {
    consentController.cancel();
    for (const lease of leases.values()) {
      lease.stopped = true;
      lease.controller.abort();
    }
    await closeAllSessions().catch(() => {});
    const current = consent.status("local");
    const appKeys = Object.keys(current.apps ?? {});
    if (appKeys.length) consent.revoke("local", appKeys);
    consent.revokeForeground("local");
    await setControlMode("ready").catch(() => {});
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  function respondConsent(id, allow) {
    const res = consentController.handleControlMessage({
      command: "consent_decision",
      consent: id,
      decision: allow ? "allow" : "deny",
      auth: allow ? "local" : "none",
    });
    const next = snapshot();
    onStateChange(next);
    return { handled: res.handled, state: next };
  }

  async function focusActiveSession(sessionId) {
    const res = await focusSession(sessionId);
    const next = snapshot();
    onStateChange(next);
    return { ...res, state: next };
  }

  async function parkActiveSession(sessionId) {
    const res = await parkSession(sessionId);
    const next = snapshot();
    onStateChange(next);
    return { ...res, state: next };
  }

  function setSettings(patch) {
    writeSettings(patch);
    const next = snapshot();
    onStateChange(next);
    return next;
  }

  return {
    socketPath,
    start,
    stop,
    status: snapshot,
    setSettings,
    pause,
    resume,
    focusSession: focusActiveSession,
    parkSession: parkActiveSession,
    stopSession,
    stopControl,
    revokeAll,
    respondConsent,
  };
}

import { AsyncLocalStorage } from "node:async_hooks";

const pacingStore = new AsyncLocalStorage();
const activeRecordings = new Set();

export function noteRecordingActive(id, active) {
  if (id == null) return;
  const key = String(id);
  if (active) activeRecordings.add(key);
  else activeRecordings.delete(key);
}

export function isRecordingActive() {
  return activeRecordings.size > 0;
}

export function clearActiveRecordings() {
  activeRecordings.clear();
}

export function currentStepPacing() {
  return pacingStore.getStore() ?? { batched: false, postActionWait: "default" };
}

export function withStepPacing(opts, fn) {
  const prev = pacingStore.getStore();
  const batched = opts?.batched !== undefined ? Boolean(opts.batched) : (prev?.batched ?? false);
  const postActionWait = opts?.postActionWait === "none"
    ? "none"
    : opts?.postActionWait === "default"
      ? "default"
      : (prev?.postActionWait ?? "default");
  return pacingStore.run({ batched, postActionWait }, fn);
}

export function pacingFromArgs(args) {
  if (!args || typeof args !== "object") return { pacing: null, cleanArgs: args };
  const hasPacing = Object.hasOwn(args, "_step_pacing");
  const hasWait = Object.hasOwn(args, "post_action_wait");
  if (!hasPacing && !hasWait) return { pacing: null, cleanArgs: args };
  const { _step_pacing: stepPacing, post_action_wait: postWait, ...rest } = args;
  const pacing = {};
  if (stepPacing === "batched") pacing.batched = true;
  else if (stepPacing === "single") pacing.batched = false;
  if (postWait === "none" || postWait === "default") pacing.postActionWait = postWait;
  return { pacing: Object.keys(pacing).length ? pacing : null, cleanArgs: rest };
}

export function resolveReportMs(defaultMs) {
  const p = currentStepPacing();
  if (p.batched || p.postActionWait === "none") return 0;
  return Math.max(0, Number(defaultMs) || 0);
}

export function shouldPaceDemo() {
  const p = currentStepPacing();
  if (!p.batched) return true;
  if (isRecordingActive()) return true;
  return process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE === "1";
}

export function resolveGlideCapMs(glideMs) {
  const ms = Math.max(0, Number(glideMs) || 0);
  const p = currentStepPacing();
  if (!p.batched) return ms;
  if (isRecordingActive() || process.env.CODEWHALE_CU_DEMO_ALWAYS_PACE === "1") return ms;
  return Math.min(ms, 90);
}

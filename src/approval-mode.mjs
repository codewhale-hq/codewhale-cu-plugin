import fs from "node:fs";
import path from "node:path";
import { stateDir, whileBusy } from "./registry.mjs";

let cached = { at: 0, dir: null, mode: "standard" };

export function approvalMode() {
  if (String(process.env.CODEWHALE_CU_APPROVAL ?? "").trim().toLowerCase() === "strict") return "strict";
  const dir = stateDir();
  const now = Date.now();
  if (cached.dir === dir && now - cached.at < 1_000) return cached.mode;
  let mode = "standard";
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dir, "approval.json"), "utf8"));
    if (saved?.mode !== "standard") mode = "strict";
  } catch (error) {
    if (error?.code !== "ENOENT") mode = "strict";
  }
  cached = { at: now, dir, mode };
  return mode;
}

export const isStrict = () => approvalMode() === "strict";
export const strictFor = () => isStrict();

export function setApprovalMode(mode) {
  if (mode !== "standard" && mode !== "strict") throw new Error("approval mode must be standard or strict");
  const dir = stateDir();
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "approval.json");
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ mode }) + "\n", { mode: 0o600 });
  whileBusy(() => fs.renameSync(temporary, file));
  cached = { at: Date.now(), dir, mode };
  return approvalMode();
}

export const unnamedAppCode = () => (isStrict() ? "consent_required" : "app_not_identified");

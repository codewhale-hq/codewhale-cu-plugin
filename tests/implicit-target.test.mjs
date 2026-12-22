import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("an unnamed observation reads the app that was checked, not whichever app is frontmost later", { skip: process.platform !== "darwin" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-implicit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.env.CODEWHALE_CU_APPROVAL = "standard";
  process.env.CODEWHALE_CU_TEST_BACKEND = path.join(dir, "backend.mjs");
  fs.writeFileSync(process.env.CODEWHALE_CU_TEST_BACKEND, `export function create() { return {
    async list_apps() { return [{ name: "Allowed", pid: 101, frontmost: true }, { name: "Denied", pid: 202, frontmost: false }]; },
    async list_windows(args) { return { pid: args.app_ref?.pid ?? 202 }; },
    async get_app_state(args) { return { found: true, pid: args.app_ref?.pid ?? 202, elements: [] }; },
  }; }`);
  const consent = await import("../src/consent.mjs");
  const { handle, controlStatus } = await import("../src/app-handler.mjs");
  consent.record("local", consent.appKeys({ name: "Denied" }), "deny", { remember: false, name: "Denied" });
  for (const tool of ["list_windows", "get_app_state"]) {
    const denied = await handle({ tool, args: { app_ref: { pid: 202 } }, sessionId: "implicit" });
    assert.equal(denied.error?.code, "app_denied", JSON.stringify(denied));
    const reply = await handle({ tool, args: {}, sessionId: "implicit" });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.data.pid, 101);
    assert.doesNotMatch(JSON.stringify(controlStatus()), /PID 101/);
  }
});

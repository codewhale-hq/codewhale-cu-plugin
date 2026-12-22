import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.CODEWHALE_CU_STATE_DIR) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-test-state-"));
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  process.once("exit", () => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
}

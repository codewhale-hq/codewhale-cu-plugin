import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { spawn } from "node:child_process";
import { hostKeysLine, attestParams } from "./fixtures/host-decision.mjs";
import { LEASE_GATED_TOOLS, OBSERVATION_TOOLS, TOOLS } from "../src/tools.mjs";
import { createNativePrompt } from "../src/native-prompt.mjs";

const __dirname = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

async function startServer(t, extraEnv = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-mcp-app-state-"));
  const recDir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-mcp-app-rec-"));
  const server = spawn(process.execPath, [path.join(ROOT, "mcp", "server.mjs")], {
    env: {
      ...process.env,
      CODEWHALE_CU_APP: "off",
      CODEWHALE_CU_APP_WARM: "off",
      CODEWHALE_CU_STATE_DIR: stateDir,
      CODEWHALE_CU_RECORDINGS_DIR: recDir,
      CODEWHALE_CU_TEST_BACKEND: path.join(__dirname, "fixtures", "fake-backend.mjs"),
      FAKE_BACKEND_CALLS: path.join(stateDir, "calls.jsonl"),
      FAKE_BACKEND_CONTROL: path.join(stateDir, "control.json"),
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  server.stdin.write(hostKeysLine());
  t.after(() => {
    server.kill("SIGTERM");
    for (const dir of [stateDir, recDir]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  });

  const pending = new Map();
  let nextId = 1;
  let buf = "";
  server.stdout.setEncoding("utf8");
  server.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      } catch {}
    }
  });

  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 20_000);
    pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params: attestParams(method, params) }) + "\n");
  });

  await rpc("initialize", { protocolVersion: "2025-06-18" });
  return { rpc, stateDir, recDir };
}

test("MCP server advertises SEP-1865 ui:// viewport resource, tool _meta, aux_pane entrypoint, and app-only tools", async (t) => {
  const s = await startServer(t);
  const resList = await s.rpc("resources/list", {});
  const uiRes = resList.result.resources.find((r) => r.uri === "ui://codewhale-cu/viewport.html");
  assert.ok(uiRes);
  assert.equal(uiRes.mimeType, "text/html;profile=mcp-app");
  assert.equal(uiRes._meta?.ui?.prefersBorder, false);

  const read = await s.rpc("resources/read", { uri: "ui://codewhale-cu/viewport.html" });
  assert.equal(read.result.contents.length, 1);
  assert.equal(read.result.contents[0].mimeType, "text/html;profile=mcp-app");
  const html = read.result.contents[0].text;
  assert.match(html, /ui\/initialize/);
  assert.match(html, /ui\/notifications\/initialized/);
  assert.match(html, /ui_live_frame/);
  assert.match(html, /ui_control/);
  assert.match(html, /ui\/resource-teardown/);
  assert.equal(/https?:\/\//i.test(html), false);
  assert.equal(/\.innerHTML\b/i.test(html), false);
  assert.equal(/backdrop-filter/i.test(html), false);

  const tools = (await s.rpc("tools/list", {})).result.tools;
  const modelTools = tools.filter((t) => !(t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === "app"));
  assert.ok(JSON.stringify(modelTools).length <= 32_000, `modelTools schema too large: ${JSON.stringify(modelTools).length}`);
  const byName = new Map(tools.map((x) => [x.name, x]));
  assert.deepEqual(byName.get("ui_control")?.inputSchema?.properties?.action?.enum, ["unpark", "focus", "park", "pause", "resume", "stop"]);
  assert.equal(byName.get("ui_live_frame")?.inputSchema?.properties?.if_none_match?.type, "string");
  assert.equal(byName.get("preview")?._meta?.ui?.resourceUri, "ui://codewhale-cu/viewport.html");
  assert.equal(byName.get("preview")?._meta?.["com.google.antigravity/ui"]?.entrypoints?.[0]?.type, "aux_pane");
  assert.equal(byName.get("open_application")?._meta?.ui?.resourceUri, "ui://codewhale-cu/viewport.html");
  assert.equal(byName.get("screenshot")?._meta?.ui, undefined, "screenshot must not spawn duplicate inline viewports");
  assert.equal(byName.get("zoom")?._meta?.ui, undefined, "zoom must not spawn duplicate inline viewports");
  assert.deepEqual(byName.get("ui_live_frame")?._meta?.ui?.visibility, ["app"]);
  assert.deepEqual(byName.get("ui_control")?._meta?.ui?.visibility, ["app"]);
  assert.equal(byName.get("ui_live_frame")?.annotations?.readOnlyHint, true);
  assert.equal(byName.get("ui_control")?.annotations?.destructiveHint, false);
  assert.equal(OBSERVATION_TOOLS.has("ui_live_frame"), true);
  assert.equal(LEASE_GATED_TOOLS.has("ui_live_frame"), false);
  assert.equal(LEASE_GATED_TOOLS.has("ui_control"), false);
  const runStepsEnum = TOOLS.find((x) => x.name === "run_actions").inputSchema.properties.steps.items.properties.tool.enum;
  assert.equal(runStepsEnum.includes("ui_live_frame"), false);
  assert.equal(runStepsEnum.includes("ui_control"), false);
});

test("preview empty-args launch, structuredContent, non-blocking ui_live_frame, and ui_control unpark/stop work over MCP", async (t) => {
  const s = await startServer(t);
  const openEmpty = await s.rpc("tools/call", { name: "preview", arguments: {} });
  assert.equal(openEmpty.result.isError, undefined);
  assert.equal(openEmpty.result.structuredContent?.viewport, true);
  assert.equal(openEmpty.result.structuredContent?.waiting, true);

  const shot = await s.rpc("tools/call", { name: "screenshot", arguments: {} });
  assert.equal(shot.result.isError, undefined);
  assert.equal(shot.result.structuredContent?.tool, "screenshot");
  assert.equal(shot.result.structuredContent?.pixels?.w, 1600);
  assert.equal(Object.hasOwn(shot.result.structuredContent, "data_url"), false);

  let waitResolved = false;
  const t0 = Date.now();
  const waitPromise = s.rpc("tools/call", { name: "wait", arguments: { seconds: 0.8 } }).then((res) => {
    waitResolved = true;
    return { res, waitMs: Date.now() - t0 };
  });
  const frameRes = await s.rpc("tools/call", { name: "ui_live_frame", arguments: { max_dimension: 640 } });
  const frameMs = Date.now() - t0;
  assert.equal(waitResolved, false, `ui_live_frame should finish before queued wait resolves (${frameMs}ms)`);
  assert.equal(frameRes.result.isError, undefined);
  assert.match(frameRes.result.structuredContent?.data_url ?? "", /^data:image\/(png|jpeg);base64,/);
  assert.equal(frameRes.result.structuredContent?.source, "last-raster");
  const { waitMs } = await waitPromise;
  assert.ok(frameMs < waitMs, `ui_live_frame (${frameMs}ms) should bypass queued wait (${waitMs}ms)`);

  const unknownFrame = await s.rpc("tools/call", { name: "ui_live_frame", arguments: { computer: "ghost" } });
  assert.equal(unknownFrame.error, undefined);
  assert.equal(unknownFrame.result.isError, true);
  assert.equal(unknownFrame.result.structuredContent?.error?.code, "unknown_computer");

  const unknownCtrl = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "unpark", computer: "ghost" } });
  assert.equal(unknownCtrl.error, undefined);
  assert.equal(unknownCtrl.result.isError, true);
  assert.equal(unknownCtrl.result.structuredContent?.error?.code, "unknown_computer");

  const batchUi = await s.rpc("tools/call", { name: "run_actions", arguments: { steps: [{ tool: "ui_control", arguments: { action: "stop" } }] } });
  assert.equal(batchUi.result.isError, true);
  assert.match(batchUi.result.content[0].text, /bad_args/);

  const badCtrl = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "invalid_action" } });
  assert.equal(badCtrl.result.isError, true);
  assert.equal(badCtrl.result.structuredContent?.error?.code, "bad_args");

  const pausedCtrl = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "pause" } });
  assert.equal(pausedCtrl.result.isError, undefined);
  assert.equal(pausedCtrl.result.structuredContent?.session_paused, true);
  const blockedWhilePaused = await s.rpc("tools/call", { name: "type", arguments: { text: "blocked" } });
  assert.equal(blockedWhilePaused.result.isError, true);
  assert.equal(JSON.parse(blockedWhilePaused.result.content[0].text).error.code, "session_paused");
  const resumedCtrl = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "resume" } });
  assert.equal(resumedCtrl.result.isError, undefined);
  assert.equal(resumedCtrl.result.structuredContent?.session_paused, false);

  const unparkRes = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "unpark" } });
  assert.equal(unparkRes.result.isError, undefined);
  assert.equal(unparkRes.result.structuredContent?.parked, false);

  const stopRes = await s.rpc("tools/call", { name: "ui_control", arguments: { action: "stop" } });
  assert.equal(stopRes.result.isError, undefined);
  assert.equal(stopRes.result.structuredContent?.stopped, true);

  const afterStopFrame = await s.rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(afterStopFrame.result.structuredContent?.stopped, true);
  assert.equal(afterStopFrame.result.structuredContent?.data_url ?? null, null);
});

test("ui_control stop stays allowed while a native approval dialog is open", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-ui-stop-prompt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "native-prompt.lock"), JSON.stringify({ pid: process.pid + 1, child_pid: null, token: "foreign", opened_at: Date.now(), closed_at: null }), { mode: 0o600 });
  const prompt = createNativePrompt({ fs, dir, pid: process.pid, enabled: true, platform: "darwin", execFile: () => {}, isAlive: () => true });
  assert.equal(prompt.refusal("ui_control", { action: "stop" }), null);
  assert.equal(prompt.refusal("ui_control", { action: "unpark" })?.code, "consent_pending");
  assert.equal(prompt.refusal("ui_control", { action: "focus" })?.code, "consent_pending");
  assert.equal(prompt.refusal("ui_control", { action: "park" })?.code, "consent_pending");
  assert.equal(prompt.refusal("ui_control", { action: "pause" })?.code, "consent_pending");
  assert.equal(prompt.refusal("ui_control", { action: "resume" })?.code, "consent_pending");
});

test("capability grants enforce viewport permission for ui_live_frame and movement permission for ui_control unpark", async (t) => {
  const listOnly = await startServer(t, { CODEWHALE_CU_GRANT: "list_apps" });
  const deniedFrame = await listOnly.rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(deniedFrame.result.isError, true);
  assert.match(deniedFrame.result.content[0].text, /not_granted/);

  const launchOnly = await startServer(t, { CODEWHALE_CU_GRANT: "open_application" });
  const openFrame = await launchOnly.rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(openFrame.result.isError, undefined);

  const previewOnly = await startServer(t, { CODEWHALE_CU_GRANT: "preview" });
  const previewFrame = await previewOnly.rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(previewFrame.result.isError, undefined);

  const readOnly = await startServer(t, { CODEWHALE_CU_GRANT: "screenshot" });
  const allowedFrame = await readOnly.rpc("tools/call", { name: "ui_live_frame", arguments: {} });
  assert.equal(allowedFrame.result.isError, undefined);
  const deniedUnpark = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "unpark" } });
  assert.equal(deniedUnpark.result.isError, true);
  assert.match(deniedUnpark.result.content[0].text, /not_granted/);
  const deniedFocus = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "focus" } });
  assert.equal(deniedFocus.result.isError, true);
  assert.match(deniedFocus.result.content[0].text, /not_granted/);
  const deniedPark = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "park" } });
  assert.equal(deniedPark.result.isError, true);
  assert.match(deniedPark.result.content[0].text, /not_granted/);
  const allowedPause = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "pause" } });
  assert.equal(allowedPause.result.isError, undefined);
  assert.equal(allowedPause.result.structuredContent?.session_paused, true);
  const allowedResume = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "resume" } });
  assert.equal(allowedResume.result.isError, undefined);
  assert.equal(allowedResume.result.structuredContent?.session_paused, false);
  const allowedStop = await readOnly.rpc("tools/call", { name: "ui_control", arguments: { action: "stop" } });
  assert.equal(allowedStop.result.isError, undefined);
  assert.equal(allowedStop.result.structuredContent?.stopped, true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import win32 from "../src/backends/win32.mjs";
import * as exec from "../src/exec.mjs";

const DESKTOP = { skip: process.platform !== "win32" || process.env.CU_WINDOWS_DESKTOP_TESTS !== "1", timeout: 120_000 };
const SOURCE = fileURLToPath(new URL("./fixtures/windows-controls.cs", import.meta.url));
const aim = (element, app) => ({ ...element, type: "element", app_ref: app.app_ref, windowIndex: 0,
  x: element.position.x + element.size.w / 2, y: element.position.y + element.size.h / 2 });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(t, dir, { left = 60, topmost = false } = {}) {
  const title = `CU actions ${crypto.randomUUID()}`;
  const log = path.join(dir, `${crypto.randomUUID()}.log`);
  fs.writeFileSync(log, "");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command",
    "$ErrorActionPreference='Stop'; Add-Type -Path $env:CU_FIXTURE_SOURCE -ReferencedAssemblies System.Windows.Forms,System.Drawing; [WindowsControlsFixture]::Run($env:CU_FIXTURE_TITLE, $env:CU_FIXTURE_LOG, [int]$env:CU_FIXTURE_LEFT, $env:CU_FIXTURE_TOP -eq '1')"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, CU_FIXTURE_SOURCE: SOURCE, CU_FIXTURE_TITLE: title, CU_FIXTURE_LOG: log, CU_FIXTURE_LEFT: String(left), CU_FIXTURE_TOP: topmost ? "1" : "0" } });
  let errors = "";
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => { if (child.exitCode === null) child.kill(); await exited; });
  const lines = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
  const saw = async (line, ms = 5_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (lines().includes(line)) return true;
      assert.equal(child.exitCode, null, errors);
      await wait(50);
    }
    assert.fail(`expected "${line}"; saw ${JSON.stringify(lines().slice(-6))} ${errors}`);
  };
  await saw("ready", 40_000);
  return { title, pid: child.pid, lines, saw, app_ref: { name: title } };
}

test("Windows desktop actions: text, menus, lists, pointer, minimized, covered and frozen windows report what really happened", DESKTOP, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-win-actions-"));
  const before = process.env.CODEWHALE_CU_RECORDINGS_DIR;
  process.env.CODEWHALE_CU_RECORDINGS_DIR = dir;
  const backend = win32.create({ exec: { ...exec, persistentInputOwner: true } });
  t.after(async () => {
    await backend.closeSession();
    if (before === undefined) delete process.env.CODEWHALE_CU_RECORDINGS_DIR; else process.env.CODEWHALE_CU_RECORDINGS_DIR = before;
  });
  const [app, other] = await Promise.all([fixture(t, dir), fixture(t, dir, { left: 700 })]);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  const look = async (label, role, from = app) => {
    const state = await backend.get_app_state({ app_ref: from.app_ref, detail: "full" });
    const element = state.elements.find((e) => e.label === label && (!role || e.role === role));
    assert.ok(element, `${label} is missing from ${JSON.stringify(state.elements.map((e) => `${e.role} ${e.label}`))}`);
    return aim(element, from);
  };
  const opened = await backend.open_application({ name: app.title });
  assert.equal(opened.launched, false);

  await t.test("a click presses the control and says how", async () => {
    const pressed = await backend.left_click({ target: await look("Press me") });
    assert.equal(pressed.action_sent, true);
    assert.equal(pressed.pointer_moved, false);
    await app.saw("pressed");
  });

  await t.test("typed text and menu paths never press a button, and a window belongs to its own app", async () => {
    const count = () => app.lines().filter((line) => line === "pressed").length;
    const presses = count();
    await backend.focus({ target: await look("Press me") });
    await assert.rejects(backend.type({ text: " " }), (error) => error.code === "not_a_text_field" && error.inputMayHaveBeenSent !== true);
    await assert.rejects(backend.type({ text: "two words", target: await look("Press me") }), { code: "not_a_text_field" });
    await assert.rejects(backend.invoke_menu({ path: ["Press me", "anything"] }), { code: "menu_item_not_found" });
    for (const input of [{ text: "\n" }, { text: "", press_enter: true }]) await assert.rejects(backend.type({ ...input, target: await look("Press me") }), { code: "not_a_text_field" });
    for (const text of ["p", "x\t\t\tp", "x\t\t\t \n"]) {
      const target = text === "p" ? await look("Press me") : await look("Entry");
      await assert.rejects(backend.type({ text, target }), (error) => /not_a_text_field|input_interrupted/.test(error.code), text);
    }
    await wait(300);
    assert.equal(count(), presses);
    const theirs = (await backend.list_windows({})).windows.find((w) => w.title === other.title);
    assert.equal((await backend.identify_window({ window_id: theirs.window_id })).pid, other.pid);
    const shot = await backend.get_app_state({ app_ref: app.app_ref, window_id: theirs.window_id });
    assert.notEqual(shot.pid, other.pid);
  });

  await t.test("a letter does not press a WPF button that has it as its shortcut", async (t) => {
    const title = `CU shop ${crypto.randomUUID()}`;
    const log = path.join(dir, "shop.log");
    fs.writeFileSync(log, "");
    const script = `Add-Type -AssemblyName PresentationFramework
$w = New-Object Windows.Window; $w.Title = $env:CU_SHOP_TITLE; $w.Width = 320; $w.Height = 160
$b = New-Object Windows.Controls.Button; $b.Content = '_Buy now'; $w.Content = $b
$b.Add_Click({ [IO.File]::AppendAllText($env:CU_SHOP_LOG, 'bought;') })
$w.Add_ContentRendered({ [IO.File]::AppendAllText($env:CU_SHOP_LOG, 'ready;') })
[void]$w.ShowDialog()`;
    const shop = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", script], { stdio: "ignore", env: { ...process.env, CU_SHOP_TITLE: title, CU_SHOP_LOG: log } });
    const gone = new Promise((resolve) => shop.once("exit", resolve));
    t.after(async () => { shop.kill(); await gone; });
    for (let i = 0; i < 200 && !fs.readFileSync(log, "utf8").includes("ready;"); i += 1) await wait(50);
    const target = await look("Buy now", null, { app_ref: { name: title } });
    await assert.rejects(backend.type({ text: "b", target }), { code: "not_a_text_field" });
    await wait(300);
    assert.equal(fs.readFileSync(log, "utf8"), "ready;");
  });

  await t.test("an app that is not running is known by its program name and its Start menu name", async () => {
    const names = async (name) => (await backend.identify_app({ name })).aliases.map((alias) => alias.toLowerCase());
    assert.ok((await names("Character Map")).includes("charmap"));
    assert.ok((await names("charmap")).includes("character map"));
    const running = spawn("cmd.exe", ["/d", "/k"], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    t.after(() => running.kill());
    const known = (await backend.identify_app({ pid: running.pid })).aliases.map((alias) => alias.toLowerCase());
    assert.ok(known.includes("command prompt"), `a running program answers to its Start menu name: ${known}`);
    running.kill();
  });

  await t.test("text reaches the field with accents, emoji and new lines, and replacing keeps nothing behind", async () => {
    const text = "Dear Zoë,\nnaïve “quotes” 😀\nEnd";
    assert.equal((await backend.type({ target: await look("Body"), text })).verified, true);
    await app.saw(`body ${text.replaceAll("\n", "\\n")}`);
    assert.equal((await backend.key({ target: await look("Body"), text: "ctrl+a" })).verified, true);
    assert.equal((await backend.type({ target: await look("Body"), text: "new" })).verified, true);
    await app.saw("body new");
    assert.equal((await backend.get_value({ target: await look("Body") })).value, "new");
    assert.equal((await backend.select_text({ target: await look("Body"), text_range: [1, 2] })).text, "ew");
    await backend.type({ target: await look("Body"), text: "o" });
    await app.saw("body no");
  });

  await t.test("set_value on a file dialog is the name that gets saved", async () => {
    await backend.left_click({ target: await look("Save dialog") });
    let name;
    for (let i = 0; i < 40 && !name; i++) {
      await wait(150);
      const state = await backend.get_app_state({ app_ref: app.app_ref, detail: "full" });
      const field = state.elements.find((e) => e.role === "Edit" && /^File name/.test(e.label));
      const save = state.elements.find((e) => e.role === "Button" && e.label === "Save");
      if (field && save) name = { field: aim(field, app), save: aim(save, app) };
    }
    assert.ok(name, "the save dialog never became readable");
    assert.equal((await backend.set_value({ target: name.field, value: "chosen name" })).verified, true);
    await backend.left_click({ target: name.save });
    await app.saw("save chosen name.txt");
  });

  await t.test("menus work by title, ignore capitals and the final dots, and explain what is missing", async () => {
    await backend.invoke_menu({ path: ["file", "save as"] });
    await app.saw("menu save as");
    await backend.invoke_menu({ path: ["Tools", "OPTIONS"] });
    await app.saw("strip options");
    await assert.rejects(backend.invoke_menu({ path: ["File", "Locked"] }), (error) => error.code === "menu_item_disabled");
    await assert.rejects(backend.invoke_menu({ path: ["File", "Nope"] }), (error) => error.code === "menu_item_not_found" && /Save As/.test(error.message));
    assert.equal(app.lines().includes("menu locked"), false);
  });

  await t.test("a drop-down takes a listed choice and refuses an unknown one", async () => {
    const combo = async () => aim((await backend.get_app_state({ app_ref: app.app_ref, detail: "full" })).elements.find((e) => e.role === "ComboBox"), app);
    assert.equal((await backend.set_value({ target: await combo(), value: "Green" })).verified, true);
    await app.saw("combo Green");
    await assert.rejects(backend.set_value({ target: await combo(), value: "Purple" }), (error) => error.code === "option_not_found");
  });

  await t.test("scrolling says whether anything moved", async () => {
    const down = await backend.scroll({ target: await look("Rows", "List"), direction: "down", amount: 3 });
    assert.equal(down.moved, true);
    await backend.scroll({ target: await look("Rows", "List"), direction: "up", amount: 50 });
    const top = await backend.scroll({ target: await look("Rows", "List"), direction: "up", amount: 1 });
    assert.equal(top.moved, false);
    assert.match(top.note, /top/);
    const glow = await look("Glow");
    const lit = await backend.scroll({ target: { type: "coordinate", x: glow.x, y: glow.y, app_ref: app.app_ref }, direction: "up", amount: 1 });
    assert.equal(lit.moved, false, "a control that lights up under the pointer has not scrolled");
  });

  await t.test("clicks and drags land on the exact point", async () => {
    const canvas = await look("Canvas");
    const at = (x, y) => ({ type: "coordinate", x: canvas.position.x + x, y: canvas.position.y + y, app_ref: app.app_ref });
    await backend.right_click({ target: at(33, 21) });
    await app.saw("down Right 33,21");
    await backend.double_click({ target: at(60, 40) });
    await app.saw("double");
    await backend.left_click_drag({ from_target: at(100, 30), to: at(240, 110) });
    await app.saw("down Left 100,30");
    await app.saw("up 240,110");
  });

  await t.test("a window that stays on top is never clicked by mistake", async () => {
    const cover = await fixture(t, dir, { topmost: true });
    const canvas = await look("Canvas");
    await assert.rejects(backend.left_click({ target: { type: "coordinate", x: canvas.position.x + 50, y: canvas.position.y + 50, app_ref: app.app_ref } }), (error) => error.code === "point_covered");
    assert.equal(cover.lines().some((line) => line.startsWith("down")), false);
    await backend.kill_app({ pid: cover.pid, force: true }).catch(() => {});
  });

  await t.test("a window that moves is reported where it ended up", async () => {
    const { window_id } = (await backend.list_windows({})).windows.find((w) => w.title === other.title);
    for (const frame of [{ x: 720, y: 120, w: 600, h: 520 }, { x: 700, y: 80, w: 640, h: 560 }]) {
      const moved = await backend.set_window_frame({ app_ref: other.app_ref, window_id, frame });
      assert.equal(moved.verified, true, JSON.stringify(moved));
      assert.equal(moved.after.x, frame.x);
    }
  });

  await t.test("an open pop-up can be looked at on its own, and says so when it has closed", async () => {
    await backend.open_application({ name: app.title });
    await backend.right_click({ target: await look("Body") });
    let option;
    let main;
    for (let i = 0; i < 6 && !option; i += 1) {
      await wait(100);
      const { elements } = await backend.get_app_state({ app_ref: app.app_ref, detail: "full" });
      main = elements[0];
      option = elements.find((e) => /^Copy/.test(e.label) && String(e.window_runtime_id) !== String(main.window_runtime_id));
    }
    assert.ok(option, "the right-click menu never opened in its own window");
    const root = { app_ref: app.app_ref, root_path: [0], root_window_runtime_id: option.window_runtime_id };
    const popup = await backend.get_app_state(root);
    assert.ok(popup.elements.some((e) => e.label === option.label));
    assert.equal(popup.elements.some((e) => e.label === "Press me"), false);
    await backend.key({ text: "escape" });
    await backend.key({ text: "escape" });
    await wait(400);
    await assert.rejects(backend.get_app_state(root), { code: "element_stale" });
  });

  await t.test("a second window is looked into by its own parts, a tool window counts by its title, and a button that goes away keeps its receipt", async () => {
    await backend.invoke_menu({ path: ["File", "Open extras"], app_ref: app.app_ref });
    await app.saw("extras open");
    const { windows } = await backend.list_windows({});
    const second = windows.find((w) => w.title === `${app.title} second`);
    const state = await backend.get_app_state({ app_ref: { pid: app.pid }, window_id: second.window_id, detail: "full" });
    const vanish = state.elements.find((e) => e.label === "Vanish");
    const root = { app_ref: { pid: app.pid }, root_path: vanish.path, root_window_runtime_id: vanish.window_runtime_id };
    const part = await backend.get_app_state(root);
    assert.deepEqual(part.elements.map((e) => e.label), ["Vanish"]);
    assert.equal(part.window_id, second.window_id);
    const palette = await backend.identify_app({ name: `${app.title} palette` }, { titled: true });
    assert.equal(palette.only_a_title, true);
    assert.equal(palette.program, "powershell");
    assert.ok((await backend.identify_app({ pid: app.pid })).titles.includes(`${app.title} palette`));
    const pressed = await backend.left_click({ target: { type: "coordinate", x: vanish.position.x + 20, y: vanish.position.y + 10 } });
    assert.equal(pressed.action_sent, true);
    await app.saw("vanished");
    assert.equal(pressed.pressed?.label, "Vanish", JSON.stringify(pressed));
    await backend.invoke_menu({ path: ["File", "Close extras"], app_ref: app.app_ref });
    await app.saw("extras closed");
    await assert.rejects(backend.get_app_state(root), { code: "element_stale" });
  });

  await t.test("cancelling an action stuck in one app frees the others within a second or so", async () => {
    const target = await look("Slow", "Edit");
    const stop = new AbortController();
    const stuck = exec.withSignal(stop.signal, () => backend.type({ target, text: "z", press_enter: true }));
    const refused = assert.rejects(stuck, { code: "cancelled" });
    await app.saw("slow entered");
    stop.abort();
    const since = Date.now();
    await refused;
    await backend.type({ target: await look("Entry", null, other), text: "free", press_enter: true });
    assert.ok(Date.now() - since < 4_000, `the next action waited ${Date.now() - since} ms`);
    await other.saw("entry free");
    await app.saw("slow ready", 10_000);
    await wait(500);
    assert.equal(app.lines().some((line) => line === "slow z"), false, "a cancelled action typed after all");
  });

  await t.test("one name for an app leads to all of its names", async () => {
    const identity = await backend.identify_app({ name: app.title });
    assert.equal(identity.pid, app.pid);
    const titled = await backend.identify_app({ name: app.title }, { titled: true });
    assert.equal(titled.only_a_title, true);
    assert.equal(titled.program, "powershell");
    assert.ok((await backend.identify_app({ pid: app.pid })).titles.includes(app.title));
    assert.equal((await backend.identify_app({ name: "powershell" }, { titled: true })).only_a_title, false);
    assert.ok(identity.aliases.includes("powershell") && identity.aliases.some((alias) => /^Windows PowerShell/.test(alias)), JSON.stringify(identity));
  });

  await t.test("a minimized window stays minimized and is never shown as a picture", async () => {
    await backend.open_application({ name: other.title });
    await backend.left_click({ target: await look("Minimize", "Button", other) });
    let listed;
    for (let i = 0; i < 20 && !listed?.minimized; i++) {
      await wait(100);
      listed = (await backend.list_windows()).windows.find((w) => w.title === other.title);
    }
    assert.equal(listed?.minimized, true);
    assert.ok((await backend.get_app_state({ app_ref: other.app_ref, detail: "full" })).elements.length > 5);
    await assert.rejects(backend.screenshot({ app_ref: other.app_ref }), (error) => error.code === "window_minimized");
    assert.equal((await backend.list_windows()).windows.find((w) => w.title === other.title)?.minimized, true);
  });

  await t.test("a frozen app fails quickly and holds up nothing else", async () => {
    await backend.open_application({ name: app.title });
    const press = await look("Press me");
    const freeze = await look("Freeze");
    await backend.left_click({ target: freeze }).catch(() => {});
    await app.saw("frozen");
    const started = Date.now();
    await assert.rejects(backend.left_click({ target: press }), (error) => error.code === "app_not_responding");
    assert.ok(Date.now() - started < 5_000, "the frozen app held the call too long");
    const again = Date.now();
    assert.equal((await backend.get_app_state({ app_ref: other.app_ref, detail: "full" })).found, true);
    assert.ok(Date.now() - again < 3_000, "a frozen app slowed another app down");
    await app.saw("thawed", 12_000);
    assert.equal(app.lines().filter((line) => line === "pressed").length, 1);
  });
});

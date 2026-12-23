import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createBrowser, defaultConnect, findBrowserApp } from "../src/browser-cdp.mjs";

const app = findBrowserApp();
const binary = app && process.platform === "darwin" ? path.join(app, "Contents", "MacOS", path.basename(app, ".app")) : app;
const skip = !binary || !fs.existsSync(binary) || typeof WebSocket === "undefined" ? "needs an installed Chromium browser and Node 22" : false;

const PAGE = `<!doctype html><title>Shop</title><style>*{box-sizing:border-box}.cover{position:relative;height:60px}.cover a::after{content:"";position:absolute;inset:0}#glyph::before,#glyphpay::before{content:"";display:block;height:30px;background:red}section>*{display:block;margin:4px;min-height:24px;width:300px}</style>
<section>
<button id=buy>Place your order</button>
<button id=nested><span id=inner>Buy</span> <b>now</b></button>
<button id=aria aria-label="Pay $10">→</button>
<button id=refs aria-labelledby=words>→</button><p id=words>Confirm purchase</p>
<a id=link href="#x">Checkout</a>
<div id=role role=button tabindex=0>Order now</div>
<div id=plain onclick="0">Buy it</div>
<div id=listener tabindex=0>Pay now</div>
<button id=image><img alt="Buy now" width=20 height=20></button>
<label id=label for=agree>Confirm payment</label><input type=checkbox id=agree>
<div id=host></div>
<iframe id=other title="Wallet" style="height:160px" src="OTHER"></iframe>
<iframe id=frame title="Order" srcdoc="<body style='margin:0'><button id=in style='width:300px;height:150px'>Purchase</button>"></iframe>
<button id=safe>Continue shopping</button>
<p id=prose>When you buy from us you can return it.</p>
<form id=pay onsubmit="return false"><input id=card><textarea id=note></textarea><input type=submit id=submit value="Submit order"></form>
<form id=find onsubmit="return false"><input id=query><button id=search>Search</button></form>
<form id=picture onsubmit="return false"><input id=coupon><input type=image alt="Buy now" width=20 height=20><button>Apply coupon</button></form>
<div id=row><span id=cancel>Cancel</span> <span id=paynow>Pay now</span></div>
<div id=pointer style="cursor:pointer"><span id=place>Place</span> <span>order</span></div>
<a id=news href="#n"><b>Council budget</b><p>Residents will pay less next year, the council said on Tuesday after a long and lively meeting.</p></a>
<div id=card2 onclick="0"><p id=para>You can buy a season ticket at the desk until the end of March, or by post.</p><span id=inpara>Buy now</span></div>
<div id=sealed></div>
<iframe id=padded src="OTHER" style="height:180px;padding-top:40px"></iframe>
<iframe id=scaled src="OTHER" style="height:160px;transform:scale(.5) rotate(10deg)"></iframe>
<iframe id=cardframe title="Secure card payment input frame" src="CARD"></iframe>
<div class=cover id=stretched><a href="#story">Read the story</a></div>
<div class=cover id=stretchedbuy><a href="#cart">Buy now</a></div>
<button id=glyph aria-label="Menu"></button>
<button id=glyphpay aria-label="Pay now"></button>
<x-button id=slotted><span>Buy now</span></x-button>
<x-button id=slottedtext>Place order</x-button>
<x-link id=slottedlink><span>Checkout</span></x-link>
<x-button id=slottedsafe><span>Cancel</span></x-button>
<x-button id=hostlabel aria-label="Pay invoice">→</x-button>
<div id=long style="cursor:pointer">Confirm order and pay $1,299.00 incl. shipping</div>
<label id=fieldlabel>Payment note <input id=field></label>
</section>
<script>
const root = host.attachShadow({ mode: "open" });
root.innerHTML = '<button id=shadowed style="width:280px;height:30px">Buy ticket</button>';
for (const [name, html] of [["x-button", "<button style='width:280px;height:40px;padding:0 60px'><slot></slot></button>"], ["x-link", "<a href='#c' style='display:block;height:30px'><slot></slot></a>"]])
  customElements.define(name, class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open", delegatesFocus: true }).innerHTML = html; } });
const secret = sealed.attachShadow({ mode: "closed" });
secret.innerHTML = '<button style="width:280px;height:30px">Pay in full</button>';
listener.addEventListener("click", () => {});
</script>`;

const cdp = (ws, method, params) => new Promise((resolve, reject) => {
  ws.addEventListener("message", ({ data }) => { const reply = JSON.parse(data); if (reply.id === 1) reply.error ? reject(new Error(reply.error.message)) : resolve(reply.result); }, { once: true });
  ws.send(JSON.stringify({ id: 1, method, params }));
});

async function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cu-purchase-"));
  const prior = process.env.CODEWHALE_CU_STATE_DIR;
  process.env.CODEWHALE_CU_STATE_DIR = dir;
  const server = http.createServer((req, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(req.url === "/card" ? "<body style='margin:0'><input style='width:300px;height:150px'>" : req.url === "/wallet" ? "<body style='margin:0'><button style='width:300px;height:150px'>Pay with Wallet</button>" : (req.url === "/altered" ? PAGE.replace("<script>", "<script>for (const proto of [Array.prototype, String.prototype]) proto.toJSON = () => ({}); Array.prototype.map = () => []; Element.prototype.matches = () => false; String.prototype.replace = () => '';") : PAGE).replaceAll("OTHER", `http://localhost:${server.address().port}/wallet`).replace("CARD", `http://localhost:${server.address().port}/card`)); });
  await new Promise((resolve) => server.listen(0, resolve));
  let child;
  let socketUrl;
  const browser = createBrowser({
    connect: (address) => { socketUrl = address; return defaultConnect(address); },
    launch: ({ profileDir }) => {
      child = spawn(binary, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "--window-size=900,900", "about:blank"], { stdio: "ignore" });
      return { stderr: "", exit: null, handoff: false };
    },
  });
  t.after(async () => {
    await browser.stop().catch(() => {});
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (prior === undefined) delete process.env.CODEWHALE_CU_STATE_DIR; else process.env.CODEWHALE_CU_STATE_DIR = prior;
    for (let attempt = 1; ; attempt++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (error) {
        if (attempt === 50) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  });
  const url = `http://127.0.0.1:${server.address().port}/`;
  await browser.start({ url });
  const closeTab = async (targetId, { wait = true } = {}) => {
    const ws = await defaultConnect(socketUrl);
    const extra = await cdp(ws, "Target.createTarget", { url: "about:blank" });
    await cdp(ws, "Target.closeTarget", { targetId });
    while (wait && (await cdp(ws, "Target.getTargets")).targetInfos.some((target) => target.targetId === targetId)) await new Promise((resolve) => setTimeout(resolve, 20));
    ws.close();
    return extra;
  };
  return { browser, url, closeTab };
}

test("the browser names the control a click, Enter or space would press", { skip, timeout: 60_000 }, async (t) => {
  const { browser, url } = await open(t);
  const names = async (args) => (await browser.control(args)).names;
  const click = (selector) => names({ tool: "browser_click", selector });
  for (const [selector, label] of [
    ["#buy", "Place your order"], ["#nested", "Buy now"], ["#inner", "Buy now"], ["#aria", "Pay $10"], ["#refs", "Confirm purchase"],
    ["#link", "Checkout"], ["#role", "Order now"], ["#plain", "Buy it"], ["#listener", "Pay now"], ["#image", "Buy now"],
    ["#label", "Confirm payment"], ["#agree", "Confirm payment"], ["#host", "Buy ticket"], ["#submit", "Submit order"], ["#safe", "Continue shopping"],
    ["#paynow", "Pay now"], ["#place", "Place order"], ["#inpara", "Buy now"], ["#sealed", "Pay in full"],
    ["#stretched", "Read the story"], ["#stretchedbuy", "Buy now"], ["#glyph", "Menu"], ["#glyphpay", "Pay now"], ["#long", "Confirm order and pay $1,299.00 incl. shipping"],
    ["#slotted", "Buy now"], ["#slotted span", "Buy now"], ["#slottedtext", "Place order"], ["#slottedlink", "Checkout"], ["#slottedsafe", "Cancel"], ["#hostlabel", "Pay invoice"],
  ]) assert.ok((await click(selector)).includes(label), `${selector}: ${JSON.stringify(await click(selector))}`);
  assert.deepEqual(await click("#card"), []);
  assert.deepEqual(await click("#field"), []);
  for (const selector of ["#slotted", "#slottedtext"]) {
    await browser.click({ selector });
    assert.match((await names({ tool: "browser_key", key: "Enter" })).join("|"), /Buy now|Place order/, selector);
  }
  for (const selector of ["#stretched", "#glyph", "#slottedsafe", "#cancel", "#news", "#para", "#prose", "#cardframe"]) assert.doesNotMatch((await click(selector)).join("|"), /\b(pay|buy)/i, selector);

  const at = async (selector) => (await browser.click({ selector })).point;
  const frame = await at("#safe");
  assert.ok((await names({ tool: "browser_click", point: frame })).includes("Continue shopping"));

  const enter = (selector) => names({ tool: "browser_type", selector });
  assert.ok((await enter("#card")).includes("Submit order"));
  assert.ok((await enter("#query")).includes("Search"));
  assert.ok((await enter("#coupon")).includes("Buy now"));
  await browser.click({ selector: "#sealed" });
  assert.ok((await names({ tool: "browser_key", key: "Enter" })).includes("Pay in full"));
  assert.deepEqual(await enter("#note"), []);
  await browser.type({ selector: "#card", text: "4" });
  assert.ok((await names({ tool: "browser_key", key: "Enter" })).includes("Submit order"));
  assert.deepEqual(await names({ tool: "browser_key", key: "space" }), []);
  await browser.type({ selector: "#note", text: "hi" });
  assert.deepEqual(await names({ tool: "browser_key", key: "Enter" }), []);
  assert.ok((await names({ tool: "browser_key", key: "ctrl+enter" })).includes("Submit order"));

  const pressed = await browser.control({ tool: "browser_click", selector: "#buy" });
  assert.equal(new URL(pressed.url).origin + "/", url);
  await browser.navigate({ url });
  assert.notEqual((await browser.control({ tool: "browser_click", selector: "#buy" })).document, pressed.document);
  await assert.rejects(browser.control({ tool: "browser_type", selector: "#nothing" }), { code: "selector_not_found" });
});

test("a button inside a frame is named, also when the frame belongs to another site", { skip, timeout: 60_000 }, async (t) => {
  const { browser } = await open(t);
  for (const [selector, label] of [["#frame", "Purchase"], ["#other", "Pay with Wallet"], ["#padded", "Pay with Wallet"], ["#scaled", "Pay with Wallet"]]) {
    const { names } = await browser.control({ tool: "browser_click", selector });
    assert.ok(names.includes(label), `${selector}: ${JSON.stringify(names)}`);
    let focused;
    for (let attempt = 0; attempt < 20 && !focused?.names.includes(label); attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
      await browser.click({ selector });
      focused = await browser.control({ tool: "browser_key", key: "Enter" });
    }
    assert.ok(focused.names.includes(label), `${selector} focused: ${JSON.stringify(focused.names)}`);
  }
});

test("start opens a new tab after the only tab was closed", { skip, timeout: 60_000 }, async (t) => {
  const { browser, url, closeTab } = await open(t);
  const { activeTab } = await browser.status();
  await closeTab(activeTab.id);
  assert.equal((await browser.status()).activeTab, null);
  await assert.rejects(browser.click({ selector: "#buy" }), { code: "browser_tab_closed" });
  const started = await browser.start({ url });
  assert.equal(started.reopened_tab, true);
  assert.equal(started.activeTab.url, url);
  assert.equal((await browser.click({ selector: "#buy" })).action_sent, true);
});

test("a new tab is opened even when another session's blank tab is the only one left", { skip, timeout: 60_000 }, async (t) => {
  const { browser, url, closeTab } = await open(t);
  const { activeTab } = await browser.status();
  const other = await closeTab(activeTab.id, { wait: false });
  const started = await browser.start({ url });
  assert.notEqual(started.activeTab.id, other.targetId);
  assert.equal(started.tabs.find((tab) => tab.id === other.targetId).url, "about:blank");
});

test("a page that changes built-in functions cannot hide a purchase", { skip, timeout: 60_000 }, async (t) => {
  const { browser, url } = await open(t);
  await browser.navigate({ url: `${url}altered` });
  for (const [selector, label] of [["#buy", "Place your order"], ["#frame", "Purchase"], ["#other", "Pay with Wallet"], ["#slotted", "Buy now"]]) {
    const { names } = await browser.control({ tool: "browser_click", selector });
    assert.ok(names.includes(label), `${selector}: ${JSON.stringify(names)}`);
  }
  assert.ok((await browser.control({ tool: "browser_type", selector: "#card" })).names.includes("Submit order"));
});

// Story BX12, test only: the worker of the copy of the extension that chrome.mjs loads into a real Chrome. It runs the
// shipped background.js, gate.js, read.js and act.js on Chrome's own API with a fake native port, and adds two commands,
// raw_click and raw_space, that send the same input as an act with the page check (act.js) left out: what stops the
// request is then the gate alone. Nothing here ships (bin/pack leaves test/ out).
import "./no-host.js";
import { ACT_COMMANDS } from "./act.js";
import { createBackground } from "./background.js";
import { READ_COMMANDS } from "./read.js";

const HUB = "0123456789ab";
const FOLDER = "projects/a";
const listeners = () => { const fns = []; return { fns, addListener: (f) => fns.push(f), fire: (...a) => fns.forEach((f) => f(...a)) }; };
const idle = listeners(), hostMessage = listeners(), hostGone = listeners(), popup = listeners();
const posted = [];
let idleState = "active";  // story BX16: what the fake chrome.idle says
const urls = new Map();   // the address each tab was opened at: activeTab gives it on a real click on the button
const real = globalThis.chrome;
const api = {
  runtime: { id: real.runtime.id, getURL: (p) => real.runtime.getURL(p), onMessage: popup },
  debugger: real.debugger, action: real.action, storage: real.storage, declarativeNetRequest: real.declarativeNetRequest,
  idle: { setDetectionInterval() {}, onStateChanged: idle, queryState: (seconds, answer) => answer(idleState) },
  tabs: {
    onCreated: real.tabs.onCreated, onRemoved: real.tabs.onRemoved, onUpdated: real.tabs.onUpdated,
    query: (q) => real.tabs.query(q), remove: (id) => real.tabs.remove(id), create: (props) => real.tabs.create(props),
    get: async (id) => ({ ...(await real.tabs.get(id)), url: urls.get(id) }),
    group: (props) => real.tabs.group(props), ungroup: (ids) => real.tabs.ungroup(ids),   // story BX23
  },
  tabGroups: real.tabGroups,
};
const port = { postMessage: (m) => posted.push(m), onMessage: hostMessage, onDisconnect: hostGone };

async function point(send, sel) {
  const expression = `(()=>{const b=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2]})()`;
  return (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
}
async function clickWith(send, [x, y]) {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0, clickCount: 0 });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
}
async function spaceWith(send) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32 });
}
const direct = (tabId) => (method, params) => real.debugger.sendCommand({ tabId }, method, params);
const focus = (tabId, sel) => direct(tabId)("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(sel)}).focus()` });

const commands = {
  ...READ_COMMANDS, ...ACT_COMMANDS,
  raw_click: async (ctx, args) => { await clickWith(ctx.cdp, args.at); return "clicked"; },
  raw_space: async (ctx) => { await spaceWith(ctx.cdp); return "pressed"; },
};
const background = createBackground(api, port, { commands, acts: { ...ACT_COMMANDS, raw_click: commands.raw_click, raw_space: commands.raw_space }, navigator: globalThis.navigator, show: true });
const ask = (msg) => new Promise((resolve) => popup.fns[0](msg, { id: api.runtime.id, url: api.runtime.getURL("popup.html") }, resolve));
let lastId = 0;

const t = {
  posted,
  popup: (type, origin) => ask({ type, hub: HUB, folder: FOLDER, origin }),
  // story BX17: the popup's "any site" switch; the folder must be waiting or shared
  anySite: (on) => ask({ type: "any_site", hub: HUB, folder: FOLDER, on }),
  open: async (url) => {
    const tab = await real.tabs.create({ url, active: true });
    urls.set(tab.id, url);
    for (let i = 0; i < 300 && (await real.tabs.get(tab.id)).status !== "complete"; i++) await new Promise((r) => setTimeout(r, 20));
    return tab.id;
  },
  share: async (tabId, origins) => {
    hostMessage.fire({ type: "waiting", entries: [{ folder: FOLDER, hub: HUB, hubName: "hub", code: "K7Q2" }] });
    for (const o of (await ask({ type: "state" })).waiting[0].sites) if (!origins.includes(o)) await t.popup("remove", o);
    for (const o of origins) await t.popup("allow", o);
    return ask({ type: "share", tabId, hub: HUB, folder: FOLDER, code: "K7Q2" });
  },
  // one command, as the native host sends it; its answer
  command: async (cmd, args) => {
    const id = ++lastId;
    hostMessage.fire({ id, folder: FOLDER, hub: HUB, cmd, args });
    for (;;) {
      const i = posted.findIndex((m) => m.id === id);
      if (i >= 0) return posted.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 5));
    }
  },
  act: async (tabId, sel, space) => {
    if (space) { await focus(tabId, sel); return t.command("raw_space", {}); }
    return t.command("raw_click", { at: await point(direct(tabId), sel) });
  },
  // the same input with no share and so no gate: what the page does when nothing stops it
  ungated: async (tabId, sel, space) => {
    await real.debugger.attach({ tabId }, "1.3");
    await direct(tabId)("Page.enable");
    if (space) { await focus(tabId, sel); return spaceWith(direct(tabId)); }
    return clickWith(direct(tabId), await point(direct(tabId), sel));
  },
  stop: () => background.stop("person"),
  idle: () => { idleState = "idle"; idle.fire("idle"); },
  // story BX16: the computer is in use again; and the popup's "Always allow" for the waiting folder, with its sites
  back: () => { idleState = "active"; idle.fire("active"); },
  trust: async (origins) => {
    hostMessage.fire({ type: "waiting", entries: [{ folder: FOLDER, hub: HUB, hubName: "hub", code: "K7Q2" }] });
    for (const o of origins) await t.popup("allow", o);
    return ask({ type: "trust", hub: HUB, folder: FOLDER, on: true });
  },
  hostGone: () => hostGone.fire(),
  automation: (on) => ask({ type: "automation", hub: HUB, folder: FOLDER, on }),   // story BX19's switch, for the waiting folder
  at: async (tabId) => {
    const h = await direct(tabId)("Page.getNavigationHistory");
    return { history: h.entries[h.currentIndex].url, frame: (await direct(tabId)("Page.getFrameTree")).frameTree.frame.url };
  },
  value: async (tabId, expression) => (await direct(tabId)("Runtime.evaluate", { expression, returnByValue: true })).result.value,
  rules: () => real.declarativeNetRequest.getSessionRules(),
  tabs: async () => (await real.tabs.query({})).map((x) => x.id),
  chrome: real,
};
globalThis.t = t;

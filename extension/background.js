// ADE Browser's service worker (story BX1): the person shares one tab from the popup; Stop, a closed tab, Chrome's own
// bar, the agent's session ending, or the computer going idle ends the share. The wire contract with the native host is
// in .ade/context/browser-extension.md.
import { checkCdp } from "./cdp-policy.js";

export const HOST = "dev.ade.browser";
export const IDLE_SECONDS = 300;
const NO_COMMANDS = Object.freeze({});   // BX5 and BX6 add the commands the agent may name

// "brave" for Brave, "chrome" for Chrome and Chromium
export function browserOf(nav) {
  const data = nav && nav.userAgentData;
  const brands = data && Array.isArray(data.brands) ? data.brands : [];
  if (brands.some((b) => b && b.brand === "Brave")) return "brave";
  if (nav && nav.brave) return "brave";
  return "chrome";
}

function endedText(reason) {
  if (reason === null) return "no tab is shared";
  if (reason === "person") return "stopped by the person";
  return "the share ended (" + reason + ")";
}

function text(v) { return typeof v === "string" && v.length > 0 && v.length <= 512; }

// the host's list of folders waiting for a tab, kept to plain strings
function cleanEntries(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((e) => e && typeof e === "object" && text(e.folder) && text(e.hub) && text(e.code)).slice(0, 64)
    .map((e) => ({ folder: e.folder, hub: e.hub, hubName: text(e.hubName) ? e.hubName : "", code: e.code }));
}

export function createBackground(chrome, port, opts = {}) {
  const commands = opts.commands || NO_COMMANDS;
  let shared = null;          // { tabId, folder, hub, hubName, code, ready } or null
  let ended = null;           // why the last share ended (null: never shared)
  let waiting = [];           // [{ folder, hub, hubName, code }] from the host
  const pending = new Map();  // command id -> the share it runs in

  function post(msg) { try { port.postMessage(msg); } catch (e) { /* the host is gone */ } }
  function badge(value) {
    try { Promise.resolve(chrome.action.setBadgeText({ text: value })).catch(() => {}); } catch (e) { /* no badge */ }
  }

  function state() {
    const s = shared && shared.ready ? { folder: shared.folder, hub: shared.hub, hubName: shared.hubName, code: shared.code } : null;
    return { shared: s, waiting: waiting.map((e) => ({ ...e })), ended };
  }

  // one tab at a time, and only with the code the host listed for that folder
  async function share(tabId, hub, folder, code) {
    if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "no tab to share" };
    if (shared) return { ok: false, error: "a tab is already shared with " + shared.folder };
    const entry = waiting.find((e) => e.folder === folder && e.hub === hub);
    if (!entry || typeof code !== "string" || entry.code !== code) {
      return { ok: false, error: "that code is not the one the agent's session gave" };
    }
    const mine = { tabId, folder, hub, hubName: entry.hubName, code, ready: false };
    shared = mine;
    let origin = null;
    try {
      const tab = await chrome.tabs.get(tabId);
      const u = new URL(tab.url);
      origin = u.origin === "null" ? null : u.origin;
    } catch (e) { origin = null; }
    try {
      if (shared !== mine) throw new Error(endedText(ended));
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (e) {
      if (shared === mine) shared = null;
      return { ok: false, error: "the tab was not shared: " + String((e && e.message) || e) };
    }
    if (shared !== mine) {   // the share ended while Chrome was connecting
      try { Promise.resolve(chrome.debugger.detach({ tabId })).catch(() => {}); } catch (e) { /* gone */ }
      return { ok: false, error: endedText(ended) };
    }
    mine.ready = true;
    ended = null;
    badge("ADE");
    post({ type: "shared", folder, hub, origin, code });
    return { ok: true };
  }

  // detach first, then answer what is pending, then tell the host
  async function stop(reason, how = {}) {
    const s = shared;
    if (!s) return false;
    shared = null;
    ended = reason;
    let off = Promise.resolve();
    if (!how.detached) {
      try { off = Promise.resolve(chrome.debugger.detach({ tabId: s.tabId })).catch(() => {}); } catch (e) { /* gone */ }
    }
    badge("");
    await off;
    for (const [id, owner] of pending) {
      if (owner === s) { pending.delete(id); post({ id, ok: false, error: endedText(reason) }); }
    }
    if (s.ready) post({ type: "stopped", folder: s.folder, hub: s.hub, reason });
    return true;
  }

  // the only CDP door: the policy first, and only for the share the command runs in
  async function cdp(method, params, owner) {
    if (!owner || shared !== owner) throw new Error("the share ended");
    checkCdp(method, params);
    return chrome.debugger.sendCommand({ tabId: owner.tabId }, method, params);
  }

  // a command from the host: { id, folder, hub, cmd, args }; the agent names a command, never a CDP method
  async function dispatch(msg) {
    const id = msg.id;
    const s = shared;
    if (!s) return post({ id, ok: false, error: endedText(ended) });
    if (!s.ready) return post({ id, ok: false, error: "the tab is not shared yet" });
    if (msg.folder !== s.folder || msg.hub !== s.hub) return post({ id, ok: false, error: "the shared tab is another folder's" });
    if (typeof msg.cmd !== "string" || !Object.prototype.hasOwnProperty.call(commands, msg.cmd)) {
      return post({ id, ok: false, error: "unknown command: " + JSON.stringify(String(msg.cmd).slice(0, 100)) });
    }
    if (pending.has(id)) return post({ id, ok: false, error: "a command with this id is still running" });
    pending.set(id, s);
    const ctx = Object.freeze({ cdp: (method, params) => cdp(method, params, s) });
    let reply;
    try {
      reply = { id, ok: true, result: await commands[msg.cmd](ctx, msg.args === undefined ? {} : msg.args) };
    } catch (e) {
      reply = { id, ok: false, error: String((e && e.message) || e) };
    }
    if (pending.get(id) !== s) return undefined;   // Stop has answered it already
    pending.delete(id);
    return post(reply);
  }

  function onHost(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "waiting") { waiting = cleanEntries(msg.entries); return; }
    if (msg.type === "closed") {
      if (shared && msg.folder === shared.folder && (msg.hub === undefined || msg.hub === shared.hub)) stop("the agent's session ended");
      return;
    }
    if (msg.type === undefined && (typeof msg.id === "number" || typeof msg.id === "string")) dispatch(msg);
  }

  // only the extension's own popup page may ask, never a page or another extension
  function fromPopup(sender) {
    return !!sender && sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL("popup.html");
  }
  function onPopup(msg, sender, sendResponse) {
    if (!fromPopup(sender) || !msg || typeof msg !== "object") return false;
    let work;
    if (msg.type === "state") work = Promise.resolve(state());
    else if (msg.type === "share") work = share(msg.tabId, msg.hub, msg.folder, msg.code);
    else if (msg.type === "stop") work = stop("person").then((was) => ({ ok: true, stopped: was }));
    else return false;
    work.then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  chrome.idle.setDetectionInterval(IDLE_SECONDS);
  chrome.idle.onStateChanged.addListener((s) => { if (s === "idle" || s === "locked") stop("idle"); });
  chrome.tabs.onRemoved.addListener((tabId) => { if (shared && shared.tabId === tabId) stop("tab closed"); });
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (shared && source && source.tabId === shared.tabId) stop(reason === "target_closed" ? "tab closed" : "browser", { detached: true });
  });
  chrome.runtime.onMessage.addListener(onPopup);
  port.onMessage.addListener(onHost);
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    waiting = [];
    stop("the agent's session ended");
  });
  badge("");
  post({ type: "hello", browser: browserOf(opts.navigator) });
  return { share, stop, dispatch, state };
}

// in Chrome: connect to the native host and start; under node (the tests) there is no chrome object
if (typeof chrome === "object" && chrome && chrome.runtime && typeof chrome.runtime.connectNative === "function") {
  createBackground(chrome, chrome.runtime.connectNative(HOST), { navigator: globalThis.navigator });
}

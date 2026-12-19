// A fake chrome API, a fake native port and a small DOM for the extension's node tests (story BX1). Nothing here runs
// in Chrome: the extension never imports from test/ (tests/test_browser_ext.sh checks).
export const EXT_ID = "abcdefghijklmnopabcdefghijklmnop";
export const HUB = "0123456789ab";
export const WAITING = Object.freeze({
  type: "waiting",
  entries: [
    { folder: "projects/a", hub: HUB, hubName: "hub-one", code: "K7Q2" },
    { folder: "ops/b", hub: HUB, hubName: "hub-one", code: "M3X9" },
  ],
});
export const CHROME_NAV = { userAgentData: { brands: [{ brand: "Google Chrome", version: "131" }, { brand: "Chromium", version: "131" }, { brand: "Not_A Brand", version: "24" }] } };
export const CHROMIUM_NAV = { userAgentData: { brands: [{ brand: "Chromium", version: "131" }, { brand: "Not_A Brand", version: "24" }] } };
export const BRAVE_NAV = { userAgentData: { brands: [{ brand: "Brave", version: "131" }, { brand: "Chromium", version: "131" }, { brand: "Not_A Brand", version: "24" }] } };

// let every pending promise callback run
export async function settle(rounds = 8) { for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r)); }

function event() {
  const fns = [];
  return { fns, addListener: (f) => { fns.push(f); }, removeListener: (f) => { const i = fns.indexOf(f); if (i >= 0) fns.splice(i, 1); },
    fire: (...a) => fns.map((f) => f(...a)) };
}

// world(): chrome, port, and one ordered log of what the extension asked Chrome and the host to do.
// sendCommand calls stay in flight (w.inflight) until the test answers them, unless `send` answers at once.
export function world({ attachError = null, detachError = null, send = null } = {}) {
  const log = [];
  const ev = { idle: event(), removed: event(), detach: event(), message: event(), portMessage: event(), portDisconnect: event() };
  const inflight = [];
  const w = { log, ev, inflight, badge: undefined };
  w.chrome = {
    runtime: { id: EXT_ID, getURL: (p) => `chrome-extension://${EXT_ID}/${p}`, onMessage: ev.message },
    debugger: {
      attach: async (target, version) => { log.push(["attach", target.tabId, version]); if (attachError) throw new Error(attachError); },
      detach: async (target) => { log.push(["detach", target.tabId]); if (detachError) throw new Error(detachError); },
      sendCommand: (target, method, params) => {
        log.push(["sendCommand", target.tabId, method]);
        if (send) return Promise.resolve(send(method, params));
        return new Promise((resolve, reject) => inflight.push({ method, params, resolve, reject }));
      },
      onDetach: ev.detach,
    },
    action: { setBadgeText: async ({ text }) => { log.push(["badge", text]); w.badge = text; } },
    idle: { setDetectionInterval: (s) => { log.push(["idleInterval", s]); }, onStateChanged: ev.idle },
    tabs: { onRemoved: ev.removed, query: async () => [{ id: 7 }], get: async (tabId) => ({ id: tabId, url: "https://example.test/page" }) },
  };
  w.port = {
    posted: [],
    postMessage: (m) => { const copy = JSON.parse(JSON.stringify(m)); log.push(["post", copy]); w.port.posted.push(copy); },
    onMessage: ev.portMessage,
    onDisconnect: ev.portDisconnect,
  };
  w.host = (m) => ev.portMessage.fire(m);
  w.popupSender = { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html` };
  // a runtime message as Chrome delivers it: the listener answers through sendResponse (when it returned true)
  w.message = (msg, sender) => new Promise((resolve) => {
    const kept = ev.message.fns.map((f) => f(msg, sender, resolve));
    if (!kept.some((k) => k === true)) resolve(undefined);
  });
  w.fromPopup = (msg) => w.message(msg, w.popupSender);
  w.sent = (type) => w.port.posted.filter((m) => m.type === type);
  w.replies = () => w.port.posted.filter((m) => Object.prototype.hasOwnProperty.call(m, "id"));
  w.calls = (name) => log.filter((e) => e[0] === name);
  return w;
}

// fakeDocument(): createElement gives elements whose text is set with textContent; setting markup throws
export function fakeDocument() {
  const created = [];
  function createElement(tag) {
    const el = {
      tagName: String(tag).toUpperCase(), children: [], listeners: {}, text: "", attrs: {},
      get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("") : this.text; },
      set textContent(v) { this.children = []; this.text = String(v); },
      append(...c) { this.children.push(...c); },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...c) { this.children = c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener(type, f) { (this.listeners[type] ||= []).push(f); },
      click() { for (const f of this.listeners.click || []) f({ type: "click" }); },
    };
    for (const k of ["innerHTML", "outerHTML"]) Object.defineProperty(el, k, { get() { throw new Error(k + " read"); }, set() { throw new Error(k + " set"); } });
    el.insertAdjacentHTML = () => { throw new Error("insertAdjacentHTML"); };
    created.push(el);
    return el;
  }
  return { created, createElement, getElementById: () => null };
}

// every element under root (root included) with this tag
export function findAll(root, tag) {
  const out = [];
  (function walk(e) { if (e.tagName === tag.toUpperCase()) out.push(e); for (const c of e.children || []) walk(c); })(root);
  return out;
}
export function texts(root) {
  const out = [];
  (function walk(e) { if (!e.children || !e.children.length) out.push(e.textContent); else e.children.forEach(walk); })(root);
  return out;
}

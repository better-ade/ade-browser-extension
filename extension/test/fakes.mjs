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

// story BX2: BX1's tests share a tab on example.test, so the fake's storage starts with that origin allowed for both
// waiting folders. BX2's own tests start from `sites: {}` or their own lists.
export const EXAMPLE_ALLOWED = Object.freeze({
  [HUB + "|projects/a"]: ["https://example.test"],
  [HUB + "|ops/b"]: ["https://example.test"],
});

// world(): chrome, port, and one ordered log of what the extension asked Chrome and the host to do.
// sendCommand calls stay in flight (w.inflight) until the test answers them, unless `send` answers at once.
// The guard's two reads are the exceptions (story BX2), answered at once:
// - Page.getNavigationHistory from w.page, the shared tab's committed address, as the current entry (id w.entryId)
//   between an earlier one (id 1, w.earlier) and a later one (id 3, w.later). Each new w.page is a new entry with a new
//   id, as in Chrome. w.page = null is a tab that has gone (the read fails, as Chrome's does), and w.holdHistory = true
//   keeps the read in flight like any other call.
// - Page.getFrameTree from w.frame, the main frame's committed address; while w.frame is undefined it is w.page (no
//   navigation pending). w.frame = null, or w.page = null, fails the read. The main frame's id is w.frameId ("MAIN").
// tabs.get and tabs.query give w.page as the tab's url (activeTab, granted by the click); w.noTabUrls = true gives no
// url or title, as Chrome does without the tabs permission once activeTab has lapsed.
// w.holdStorage = true keeps the next storage.get in flight until the test calls w.heldStorage.shift()().
// Story BX6: the first Page.enable after each attach is the share's own (the Page domain's events); it is answered at
// once (w.enableError fails it) and logged with "share" as a fourth item, so w.commandCalls() leaves it out.
// w.atFirst = true gives a history whose current entry is the first (no earlier page). w.cdpEvent(method, params) is
// a CDP event from the shared tab (chrome.debugger.onEvent).
// Story BX6a: the first Accessibility.getFullAXTree after each share's Page.enable is the share's own check that the
// page's main thread answers; it is answered at once with no nodes and logged with "share" too (its params in
// w.probes). w.dialogAtShare = true never answers it (a dialog blocks the page), and w.probeError fails it.
// w.holdEnable = true keeps the share's Page.enable in flight until the test calls w.heldEnable().
// chrome.storage.session is w.session (a Map; pass `session` to share one between two worlds: a worker restart), logged
// as "session.get" and "session.set"; w.sessionGetError and w.sessionSetError fail them.
export function world({ attachError = null, detachError = null, send = null, sites = EXAMPLE_ALLOWED, page = "https://example.test/page",
  session = new Map() } = {}) {
  const log = [];
  const ev = { idle: event(), removed: event(), updated: event(), detach: event(), message: event(), portMessage: event(), portDisconnect: event(),
    cdpEvent: event() };
  const inflight = [];
  const store = new Map(Object.entries(JSON.parse(JSON.stringify(sites))));
  const w = { log, ev, inflight, store, badge: undefined, holdHistory: false, noTabUrls: false, entryId: 10, frame: undefined,
    earlier: "about:blank", later: "https://forward.test/", holdStorage: false, heldStorage: [], enableError: null, atFirst: false,
    frameId: "MAIN", dialogAtShare: false, probeError: null, holdEnable: false, heldEnable: null, probes: [], session, sessionGetError: null, sessionSetError: null };
  let enables = 0;   // the attaches whose share's Page.enable has been answered
  let probed = 0;    // the attaches whose share's main-thread check has been made (story BX6a)
  let current = page;
  Object.defineProperty(w, "page", { enumerable: true, get: () => current, set: (v) => { current = v; w.entryId += 1; } });
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  w.chrome = {
    runtime: { id: EXT_ID, getURL: (p) => `chrome-extension://${EXT_ID}/${p}`, onMessage: ev.message },
    debugger: {
      attach: async (target, version) => { log.push(["attach", target.tabId, version]); if (attachError) throw new Error(attachError); },
      detach: async (target) => { log.push(["detach", target.tabId]); if (detachError) throw new Error(detachError); },
      sendCommand: (target, method, params) => {
        const attaches = log.filter((e) => e[0] === "attach").length;
        if (method === "Page.enable" && attaches > enables) {
          enables = attaches;
          log.push(["sendCommand", target.tabId, method, "share"]);
          if (w.holdEnable) return new Promise((resolve) => { w.heldEnable = () => resolve({}); });
          return w.enableError ? Promise.reject(new Error(w.enableError)) : Promise.resolve({});
        }
        if (method === "Accessibility.getFullAXTree" && enables === attaches && attaches > probed) {
          probed = attaches;
          log.push(["sendCommand", target.tabId, method, "share"]);
          w.probes.push(copy(params));
          if (w.dialogAtShare) return new Promise(() => {});
          return w.probeError ? Promise.reject(new Error(w.probeError)) : Promise.resolve({ nodes: [] });
        }
        log.push(["sendCommand", target.tabId, method]);
        if (method === "Page.getNavigationHistory") {
          if (w.holdHistory) return new Promise((resolve, reject) => inflight.push({ method, params, resolve, reject }));
          if (w.page === null) return Promise.reject(new Error("No tab with given id " + target.tabId + "."));
          if (w.atFirst) return Promise.resolve({ currentIndex: 0, entries: [
            { id: w.entryId, url: w.page, title: "a page", transitionType: "typed" },
            { id: 3, url: w.later, title: "a later page", transitionType: "link" },
          ] });
          return Promise.resolve({ currentIndex: 1, entries: [
            { id: 1, url: w.earlier, title: "", transitionType: "typed" },
            { id: w.entryId, url: w.page, title: "a page", transitionType: "link" },
            { id: 3, url: w.later, title: "a later page", transitionType: "link" },
          ] });
        }
        if (method === "Page.getFrameTree") {
          const url = w.frame === undefined ? w.page : w.frame;
          if (url === null || w.page === null) return Promise.reject(new Error("No tab with given id " + target.tabId + "."));
          return Promise.resolve({ frameTree: { frame: { id: w.frameId, loaderId: "L" + w.entryId, url, mimeType: "text/html" }, childFrames: [] } });
        }
        if (send) return Promise.resolve(send(method, params));
        return new Promise((resolve, reject) => inflight.push({ method, params, resolve, reject }));
      },
      onDetach: ev.detach,
      onEvent: ev.cdpEvent,
    },
    action: { setBadgeText: async ({ text }) => { log.push(["badge", text]); w.badge = text; } },
    idle: { setDetectionInterval: (s) => { log.push(["idleInterval", s]); }, onStateChanged: ev.idle },
    tabs: {
      onRemoved: ev.removed,
      onUpdated: ev.updated,
      query: async () => [w.noTabUrls || w.page === null ? { id: 7 } : { id: 7, url: w.page, title: "a page" }],
      get: async (tabId) => {
        log.push(["tabs.get", tabId]);
        return w.noTabUrls || w.page === null ? { id: tabId, status: "complete" } : { id: tabId, url: w.page, title: "a page" };
      },
    },
    storage: {
      local: {
        get: async (key) => {
          log.push(["storage.get", key]);
          const out = {};
          for (const k of [].concat(key)) if (store.has(k)) out[k] = copy(store.get(k));
          if (w.holdStorage) { w.holdStorage = false; return new Promise((resolve) => w.heldStorage.push(() => resolve(out))); }
          return out;
        },
        set: async (items) => { log.push(["storage.set", Object.keys(items)]); for (const [k, v] of Object.entries(items)) store.set(k, copy(v)); },
        remove: async (key) => { log.push(["storage.remove", key]); for (const k of [].concat(key)) store.delete(k); },
      },
      session: {
        get: async (key) => {
          log.push(["session.get", key]);
          if (w.sessionGetError) throw new Error(w.sessionGetError);
          const out = {};
          for (const k of [].concat(key)) if (w.session.has(k)) out[k] = copy(w.session.get(k));
          return out;
        },
        set: async (items) => {
          log.push(["session.set", copy(items)]);
          if (w.sessionSetError) throw new Error(w.sessionSetError);
          for (const [k, v] of Object.entries(items)) w.session.set(k, copy(v));
        },
      },
    },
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
  // the CDP calls a command made itself, leaving out the guard's reads of the history and the main frame (story BX2)
  w.commandCalls = () => w.calls("sendCommand").filter((c) => c[2] !== "Page.getNavigationHistory" && c[2] !== "Page.getFrameTree" && c[3] !== "share");
  w.cdpEvent = (method, params, tabId = 7) => ev.cdpEvent.fire({ tabId }, method, params);
  // the shared tab lands on url, and Chrome says so the way it does without the tabs permission: a status, no url
  w.navigate = (url, tabId = 7) => { w.page = url; ev.updated.fire(tabId, { status: "loading" }, { id: tabId }); ev.updated.fire(tabId, { status: "complete" }, { id: tabId }); };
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

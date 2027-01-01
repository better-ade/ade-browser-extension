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

// story BX12: background.js's timers, with its 0.1 s wait for a move after an act over at once
export const QUICK = {
  setTimeout: (f, ms) => (ms === 100 ? setImmediate(f) : setTimeout(f, ms)),
  clearTimeout: (timer) => { clearTimeout(timer); clearImmediate(timer); },
};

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
// Story BX12: chrome.declarativeNetRequest's session rules are w.rules (id -> rule), as Chrome keeps them past a worker
// (pass `rules` for what an earlier worker left); each change is logged as "rules" with the ids then set. w.rulesError
// fails a change, and w.holdRules = true keeps the next one in flight until w.heldRules(). The share's
// Network.enable and Network.setBypassServiceWorker are answered at once, logged with "share" and kept in w.bypasses (w.bypassError fails
// them). w.tabs are the ids of the open tabs; tabs.remove is logged and takes one out (w.removeError fails it), and
// w.openTab({ id, openerTabId }) opens one, as Chrome says so (tabs.onCreated).
// Story BX16: idle.queryState answers w.idleState ("active" until the test sets another; w.goes(state) sets it and says so,
// as Chrome does), and storage.session.remove is logged as "session.remove".
export function world({ attachError = null, detachError = null, send = null, sites = EXAMPLE_ALLOWED, page = "https://example.test/page",
  session = new Map(), rules = [] } = {}) {
  const log = [];
  const ev = { idle: event(), removed: event(), updated: event(), detach: event(), message: event(), portMessage: event(), portDisconnect: event(),
    cdpEvent: event(), created: event() };
  const inflight = [];
  const store = new Map(Object.entries(JSON.parse(JSON.stringify(sites))));
  const w = { log, ev, inflight, store, badge: undefined, holdHistory: false, noTabUrls: false, entryId: 10, frame: undefined,
    earlier: "about:blank", later: "https://forward.test/", holdStorage: false, heldStorage: [], enableError: null, atFirst: false,
    frameId: "MAIN", dialogAtShare: false, probeError: null, holdEnable: false, heldEnable: null, probes: [], session, sessionGetError: null, sessionSetError: null,
    rules: new Map(rules.map((x) => [x.id, x])), rulesError: null, holdRules: false, heldRules: null, bypasses: [], bypassError: null, focuses: [], focusError: null,
    tabs: [7], removeError: null, idleState: "active" };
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
        if (method === "Emulation.setFocusEmulationEnabled") {
          log.push(["sendCommand", target.tabId, method, "share"]);
          w.focuses.push(copy(params));
          return w.focusError ? Promise.reject(new Error(w.focusError)) : Promise.resolve({});
        }
        if (method === "Network.enable" || method === "Network.setBypassServiceWorker") {
          log.push(["sendCommand", target.tabId, method, "share"]);
          w.bypasses.push([method, copy(params)]);
          return w.bypassError ? Promise.reject(new Error(w.bypassError)) : Promise.resolve({});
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
    idle: { setDetectionInterval: (s) => { log.push(["idleInterval", s]); }, onStateChanged: ev.idle,
      queryState: (seconds, answer) => { log.push(["idle.queryState", seconds]); setImmediate(() => answer(w.idleState)); } },
    tabs: {
      create: async (props) => { log.push(["tabs.create", copy(props)]); const id = Math.max(7, ...w.tabs) + 1; w.tabs.push(id); return { id }; },
      update: async (tabId, props) => { log.push(["tabs.update", tabId, copy(props)]); return { id: tabId }; },
      onRemoved: ev.removed,
      onUpdated: ev.updated,
      onCreated: ev.created,
      remove: async (tabId) => {
        log.push(["tabs.remove", tabId]);
        if (w.removeError) throw new Error(w.removeError);
        w.tabs = w.tabs.filter((id) => id !== tabId);
      },
      query: async (q) => q && !q.active ? w.tabs.map((id) => ({ id })) : [w.noTabUrls || w.page === null ? { id: 7 } : { id: 7, url: w.page, title: "a page" }],
      get: async (tabId) => {
        log.push(["tabs.get", tabId]);
        return w.noTabUrls || w.page === null ? { id: tabId, status: "complete" } : { id: tabId, url: w.page, title: "a page" };
      },
    },
    declarativeNetRequest: {
      getSessionRules: async () => copy([...w.rules.values()]),
      updateSessionRules: async ({ removeRuleIds = [], addRules = [] }) => {
        if (w.rulesError) throw new Error(w.rulesError);
        if (w.holdRules) { w.holdRules = false; await new Promise((resolve) => { w.heldRules = resolve; }); }
        for (const id of removeRuleIds) w.rules.delete(id);
        for (const x of addRules) {
          if (w.rules.has(x.id)) throw new Error("Rule with id " + x.id + " does not have a unique ID.");
          w.rules.set(x.id, copy(x));
        }
        log.push(["rules", [...w.rules.keys()]]);
      },
    },
    storage: {
      local: {
        get: async (key) => {
          log.push(["storage.get", key]);
          const out = {};
          for (const k of key === null ? [...store.keys()] : [].concat(key)) if (store.has(k)) out[k] = copy(store.get(k));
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
        remove: async (key) => { log.push(["session.remove", key]); for (const k of [].concat(key)) w.session.delete(k); },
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
  w.goes = (state) => { w.idleState = state; ev.idle.fire(state); };
  w.openTab = (tab) => { w.tabs.push(tab.id); return ev.created.fire(tab); };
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

// story BX9: a small DOM the extension's fixed functions run against, and Chrome's answers for an act's calls on it.
// dom.add(parent, name, attrs, props) appends an element (props.box = [x0, y0, x1, y1] gives it a box: the top one at a
// point, the last in tree order, is what elementFromPoint finds); dom.item(role, name, el) puts it in the
// accessibility tree, so a snapshot gives it a ref; dom.shadow(host, mode) gives it a shadow root; dom.frame() is a
// child frame's document (its window's top is this one). Runtime.callFunctionOn runs the declaration's text on the
// node (only the tests build a function from text). dom.onFocus(el) may name where focus goes instead (the page's
// script); dom.inputs holds the Input.* calls. dom.onMove() is the page's :hover style or script once the mouse has moved.
// A host's children are assigned to its shadow root's slots by name, as in Chrome: assignedSlot is null for a closed
// root, and elementFromPoint in a root gives the host for text slotted straight into it.
export function fakeDom({ url = "https://example.test/page", base = url } = {}) {
  const ids = new Map();   // node -> backendNodeId
  const nodes = new Map(); // backendNodeId -> node
  const roots = [];        // every shadow root, for focus
  const items = [];
  const dom = { inputs: [], onFocus: null, onMove: null };
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  // a node has no own properties: its data sits behind accessors one step up its prototype chain, as the DOM's does, so
  // a test can lay a page's named items over it as own properties (a form's <input name="action">)
  function make(kind, data, extra = {}) {
    const store = { ...data };
    const proto = Object.create(kind);
    for (const k of Object.keys(store)) {
      Object.defineProperty(proto, k, { configurable: true, enumerable: true, get() { return store[k]; }, set(v) { store[k] = v; } });
    }
    Object.defineProperties(proto, Object.getOwnPropertyDescriptors(extra));
    return Object.create(proto);
  }
  const rootOf = (host) => roots.find((r) => r.host === host) || null;
  const slotName = (n) => (n.nodeType === 1 && n.getAttribute("slot")) || "";
  const slotOf = (n) => {
    const root = n.parentNode && n.parentNode.nodeType === 1 ? rootOf(n.parentNode) : null;
    return root ? select(root, "slot").find((s) => (s.getAttribute("name") || "") === slotName(n)) || null : null;
  };
  const NODE = {
    get assignedSlot() { const s = slotOf(this); return s && s.getRootNode().mode === "open" ? s : null; },
    getRootNode() { let n = this; while (n.parentNode) n = n.parentNode; return n; },
    append(...kids) { for (const k of kids) { k.parentNode = this; this.childNodes.push(k); } },
    get isConnected() { const r = this.getRootNode(); return r.nodeType === 9 ? r === this.ownerDocument : !!(r.host && r.host.isConnected); },
  };
  const ELEMENT = Object.create(NODE, Object.getOwnPropertyDescriptors({
    getAttribute(k) { return has(this.attrs, k) ? this.attrs[k] : null; },
    assignedNodes() { const r = this.getRootNode(); return r.host ? r.host.childNodes.filter((n) => slotOf(n) === this) : []; },
  }));
  function* walk(n) { for (const c of n.childNodes) if (c.nodeType === 1) { yield c; yield* walk(c); } }
  function select(root, sel) {
    const parts = sel.split(",").map((x) => x.trim().match(/^([a-z]+)(?:\[([a-z]+)\])?$/));
    return [...walk(root)].filter((e) => parts.some((m) => m && m[1] === e.localName && (!m[2] || e.getAttribute(m[2]) !== null)));
  }
  function hit(root, x, y) {
    let found = null;
    for (const e of walk(root)) if (e.box && x >= e.box[0] && x <= e.box[2] && y >= e.box[1] && y <= e.box[3]) found = e;
    return found;
  }
  const ROOT = Object.create(NODE, Object.getOwnPropertyDescriptors({
    elementFromPoint(x, y) {
      const e = hit(this, x, y);
      if (e || !this.host) return e;
      const text = this.host.childNodes.find((n) => n.nodeType === 3 && n.box && slotOf(n));
      const b = text ? text.box : null;
      return b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] ? this.host : null;
    },
    createRange() {
      let of = null;
      return Object.create({
        selectNodeContents(n) { of = n; },
        getClientRects() {
          const rects = of.box ? [Object.create({ left: of.box[0], top: of.box[1], right: of.box[2], bottom: of.box[3] })] : [];
          return Object.create({ length: rects.length, item: (i) => rects[i] || null });
        },
      });
    },
    querySelector(sel) { return select(this, sel)[0] || null; },
    querySelectorAll(sel) { return select(this, sel); },
  }));
  function makeDoc(u, b, top) {
    const view = { getComputedStyle: (e) => ({ getPropertyValue: (k) => (e.style && e.style[k]) || "" }) };
    view.top = top ? top.defaultView : view;
    const doc = make(ROOT, { nodeType: 9, URL: u, baseURI: b, parentNode: null, childNodes: [], activeElement: null, defaultView: view,
      documentElement: null, body: null });
    doc.documentElement = el(doc, "html");
    doc.documentElement.parentNode = doc;
    doc.childNodes.push(doc.documentElement);
    doc.body = el(doc, "body");
    doc.documentElement.append(doc.body);
    doc.activeElement = doc.body;
    return doc;
  }
  function el(doc, localName, attrs = {}, props = {}) {
    let type;    // the type property, as the page may set it
    let owner;   // the form property, when set
    const extra = {
      get type() {
        if (type !== undefined) return type;
        const t = (this.getAttribute("type") || "").toLowerCase();
        if (localName === "input") return t || "text";
        if (localName === "button") return ["submit", "reset", "button"].includes(t) ? t : "submit";
        return undefined;
      },
      set type(v) { type = v; },
      get isContentEditable() { return has(this.attrs, "contenteditable"); },
    };
    if (["input", "button", "select", "textarea"].includes(localName)) {
      Object.defineProperties(extra, Object.getOwnPropertyDescriptors({
        get form() { if (owner !== undefined) return owner; for (let n = this.parentNode; n; n = n.parentNode) if (n.localName === "form") return n; return null; },
        set form(v) { owner = v; },
      }));
    }
    if (localName === "label") {
      Object.defineProperties(extra, Object.getOwnPropertyDescriptors({
        get control() {
          const f = this.getAttribute("for");
          const pool = f === null ? [...walk(this)] : [...walk(this.getRootNode())].filter((x) => x.getAttribute("id") === f);
          return pool.find((x) => ["input", "button", "select", "textarea"].includes(x.localName)) || null;
        },
      }));
    }
    const e = make(ELEMENT, { nodeType: 1, localName, tagName: localName.toUpperCase(), attrs: { ...attrs }, parentNode: null, childNodes: [],
      ownerDocument: doc, shadowRoot: null, style: {} }, extra);
    for (const [k, v] of Object.entries(props)) {
      if (k in e) e[k] = v; else Object.defineProperty(e, k, { configurable: true, enumerable: true, writable: true, value: v });
    }
    return e;
  }
  dom.doc = makeDoc(url, base, null);
  dom.body = dom.doc.body;
  dom.el = (name, attrs, props) => el(dom.doc, name, attrs, props);
  dom.add = (parent, name, attrs, props) => { const e = el(parent.nodeType === 9 ? parent : parent.ownerDocument, name, attrs, props); parent.append(e); return e; };
  dom.text = (parent, props = {}) => {
    const t = make(NODE, { nodeType: 3, parentNode: null, childNodes: [], ownerDocument: parent.ownerDocument, ...props });
    parent.append(t);
    return t;
  };
  dom.item = (role, name, e) => { items.push([role, name, e]); return e; };
  dom.shadow = (host, mode = "open") => {
    const root = make(ROOT, { nodeType: 11, host, mode, parentNode: null, childNodes: [], activeElement: null, ownerDocument: host.ownerDocument });
    host.shadowRoot = mode === "open" ? root : null;
    roots.push(root);
    return root;
  };
  dom.frame = (u = "https://example.test/frame") => makeDoc(u, u, dom.doc);
  dom.id = (n) => { if (!ids.has(n)) { const id = 100 + ids.size; ids.set(n, id); nodes.set(id, n); } return ids.get(n); };
  dom.focus = (target) => {
    const moved = dom.onFocus ? dom.onFocus(target) : null;
    let e = moved || target;
    for (const r of roots) r.activeElement = null;
    for (let r = e.getRootNode(); r.nodeType === 11; r = e.getRootNode()) { r.activeElement = e; e = r.host; }
    if (e.nodeType === 1) e.ownerDocument.activeElement = e;
  };
  const node = (id) => { if (!nodes.has(id)) throw new Error("No node with given id found"); return nodes.get(id); };
  const pageFunction = (src) => new Function("return (" + src + ")")();
  dom.tree = () => ({ nodes: [
    { nodeId: "1", ignored: false, role: { type: "role", value: "RootWebArea" }, name: { type: "computedString", value: "a page" },
      childIds: items.map((_, i) => String(i + 2)), backendDOMNodeId: dom.id(dom.doc), frameId: "MAIN" },
    ...items.map(([role, name, e], i) => ({ nodeId: String(i + 2), ignored: false, role: { type: "role", value: role },
      name: { type: "computedString", value: name }, parentId: "1", childIds: [], backendDOMNodeId: dom.id(e) })),
  ] });
  // DOM.describeNode, as Chrome answers it with pierce: closed roots too; children only down to the depth asked, and
  // childNodeCount says when there are more
  const described = (n, depth) => {
    const root = n.nodeType === 1 ? rootOf(n) : null;
    return { nodeId: 0, backendNodeId: dom.id(n), nodeType: n.nodeType, localName: n.localName || "", childNodeCount: n.childNodes.length,
      ...(n.nodeType === 11 ? { shadowRootType: n.mode } : {}), ...(root ? { shadowRoots: [described(root, depth)] } : {}),
      ...(depth !== 0 ? { children: n.childNodes.map((c) => described(c, depth - 1)) } : {}) };
  };
  // Chrome, as the shared tab's page: the fixed functions run on the DOM above
  dom.answer = (method, params) => {
    if (method === "Accessibility.getFullAXTree") return params && params.depth === 1 ? { nodes: [dom.tree().nodes[0]] } : dom.tree();
    if (method === "DOM.resolveNode") { node(params.backendNodeId); return { object: { type: "object", subtype: "node", objectId: "obj-" + params.backendNodeId } }; }
    if (method === "Runtime.callFunctionOn") {
      const n = node(Number(String(params.objectId).replace(/^obj-/, "")));
      const args = (params.arguments || []).map((a) => (a.objectId === undefined ? a.value : node(Number(String(a.objectId).replace(/^obj-/, "")))));
      let v;
      try { v = pageFunction(params.functionDeclaration).apply(n, args); } catch (e) { return { exceptionDetails: { text: "Uncaught " + e } }; }
      return { result: { type: typeof v, value: v === undefined ? undefined : JSON.parse(JSON.stringify(v)) } };
    }
    if (method === "DOM.getBoxModel") {
      const b = node(params.backendNodeId).box;
      if (!b) throw new Error("Could not compute box model.");
      return { model: { content: [b[0], b[1], b[2], b[1], b[2], b[3], b[0], b[3]], width: b[2] - b[0], height: b[3] - b[1] } };
    }
    if (method === "DOM.focus") { dom.focus(node(params.backendNodeId)); return {}; }
    if (method === "DOM.describeNode") return { node: described(node(params.backendNodeId), params.depth) };
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved" && dom.onMove) dom.onMove();
    if (method.startsWith("Input.")) { dom.inputs.push([method, params]); return {}; }
    if (method === "Page.navigate") return { frameId: "MAIN", loaderId: "L2" };
    return {};
  };
  return dom;
}

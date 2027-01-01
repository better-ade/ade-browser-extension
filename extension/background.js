// ADE Browser's service worker (story BX1): the person shares one tab from the popup; Stop, a closed tab, Chrome's own
// bar, the agent's session ending, or the computer going idle ends the share. Story BX2: only on the sites the person
// allowed for that folder, checked when each command runs and again when it has run, one command at a time. Story BX6:
// the acts, with the share listening for the main frame's navigations (they clear the refs) and the page's dialogs (no
// command waits on a blocked page). Story BX6a: no command runs late, a dialog open at share is seen, a same-document
// navigation clears the refs too, and refs count on across a worker restart. Story BX9: an act checks where it lands
// (act.js); once its checks pass, a main-frame navigation refuses its next call, and Chrome's own error on any of its
// calls answers fixed text. Story BX12: the browser holds the shared tab, and the tabs an act opens, to the folder's list
// (gate.js); a tab stopped there goes back one page, and the agent is told. Story BX16:
// a folder the person always allows (trust) gets a tab this worker opens itself, never one of the person's. Story BX23: the
// person sees where the agent is (show.js): a drawing in the shared tab, and the tabs opened here in a tab group. The wire contract with the native host is in .ade/context/browser-extension.md.
import { ACT_COMMANDS } from "./act.js";
import { checkCdp } from "./cdp-policy.js";
import { createGate } from "./gate.js";
import { READ_COMMANDS } from "./read.js";
import { createGroups, createShow } from "./show.js";
import { createSites, originOf } from "./sites.js";

export const HOST = "dev.ade.browser";
export const IDLE_SECONDS = 300;
// the commands the agent may name: BX5 the reads (snapshot, screenshot); BX6 the acts
const COMMANDS = Object.freeze({ ...READ_COMMANDS, ...ACT_COMMANDS });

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

// story BX2: the refusal for a page off the folder's list; the origin is JSON-quoted because the page controls it
function notAllowed(origin) {
  return "site not allowed: " + JSON.stringify(origin === null ? "this page" : origin) + "; add it from the ADE Browser button";
}

// story BX2: a command's own navigations move the page by design, so their answer is never refused for that
const NAVIGATIONS = Object.freeze(["Page.navigate", "Page.navigateToHistoryEntry"]);
const CHANGED = "the page changed while the command ran; try again";
// story BX6: the fixed answers when an act's ref no longer names what the agent saw, or a dialog blocks the page
const STALE = "that ref is stale; take a new snapshot";
const DIALOG = "the page shows a dialog; close it in the browser";
// story BX6a: the hub stops waiting after 35 s (the host after 30 s), so a command that arrived more than 30 s ago is
// never started, and an act makes no call past that; and a share whose page's main thread does not answer in 2 s is not
// made, since every call that needs it would wait until the person closes the dialog
const LATE = "the command waited too long and was not run";
const LATE_MS = 30000;
// story BX9: a main-frame navigation since an act's checks passed; Chrome's own error on a call an act sent
const RECHECK = "the page changed; take a new snapshot";
const REFUSED = "the browser refused that act; take a new snapshot";
const DIALOG_AT_SHARE = "the page shows a dialog; close it and share again";
const PROBE_MS = 2000;
// story BX12: the answer when the gate stopped a page load, and the waits: after an act, for a move to begin (Chrome can
// acknowledge the input first) and then to land; for the page gone back to; between tries of a call Chrome refused. A page
// that leaves again within AGAIN_MS is not gone back to twice
const LEFT = "that would have left the allowed sites";
const BEGIN_MS = 100;
const MOVE_MS = 500;
const BACK_MS = 2000;
const RETRY_MS = 100;
const AGAIN_MS = 5000;

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function entriesOf(h) { return h && typeof h === "object" && Array.isArray(h.entries) ? h.entries : []; }

// the current entry of the tab's own navigation history, { id, url } or null; while a back or forward is still loading,
// Chrome gives that pending entry, so the main frame is read too (frameUrl)
function currentEntry(h) {
  const entries = entriesOf(h);
  const i = h && typeof h === "object" ? h.currentIndex : undefined;
  if (!Number.isInteger(i) || i < 0 || i >= entries.length) return null;
  const e = entries[i];
  return e && typeof e === "object" && typeof e.url === "string" ? { id: e.id, url: e.url } : null;
}

// the address the main frame has committed, from Page.getFrameTree
function frameUrl(t) {
  const tree = t && typeof t === "object" ? t.frameTree : undefined;
  const frame = tree && typeof tree === "object" ? tree.frame : undefined;
  return frame && typeof frame === "object" && typeof frame.url === "string" ? frame.url : null;
}

// the main frame's id, from Page.getFrameTree (story BX6a: a same-document navigation names its frame by id alone)
function frameIdOf(t) {
  const tree = t && typeof t === "object" ? t.frameTree : undefined;
  const frame = tree && typeof tree === "object" ? tree.frame : undefined;
  return frame && typeof frame === "object" && typeof frame.id === "string" && frame.id.length > 0 ? frame.id : null;
}

// story BX2: a call's params, copied once as plain data the moment the call is made; what the caller changes later, or
// a getter gives the second time, never reaches the checks or Chrome
function plain(params) {
  if (params === undefined) return undefined;
  let json;
  try { json = JSON.stringify(params); } catch (e) { json = undefined; }
  if (typeof json !== "string") throw new Error("not allowed: params that are not plain data");
  return JSON.parse(json);
}

// a failed history read while the share still stands: the tab has gone
class TabGone extends Error {}

// the host's list of folders waiting for a tab, kept to plain strings
function cleanEntries(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((e) => e && typeof e === "object" && text(e.folder) && text(e.hub) && text(e.code)).slice(0, 64)
    .map((e) => ({ folder: e.folder, hub: e.hub, hubName: text(e.hubName) ? e.hubName : "", code: e.code }));
}

// story BX19: the fixed answers of automation mode
const AUTO_OFF = "automation mode is off for this folder; the person switches it on in the ADE Browser popup";
const NOT_YOURS = "no such tab of yours";
const LAST_TAB = "that is the only tab; it stays open";
const NOT_PAGE = "that address is not an http or https page";
const NOT_OPENED = "the tab could not be opened";
const NOT_ATTACHED = "the tab could not be attached";

// story BX16: how a share ends when the person stops driving the tab: a trusted folder is held until they press Resume
const HOLDS = Object.freeze(["person", "browser", "tab closed"]);
// and when it broke: no tab is opened again for that session until the person acts or is back
const BROKE = Object.freeze([NOT_ATTACHED, "the allowed sites could not be applied"]);
const REPLACED = "replaced";   // an own tab still opening, when the person shares one by hand
// why a tab opened for a folder was not shared, as the popup says it: never Chrome's words nor the page's
const NOT_READY = "the tab could not be made ready";
const HAS_DIALOG = "the page shows a dialog";
const NOT_READ = "the page did not load, or its address could not be read";
const OFF_LIST = "the page went to a site that is not allowed";
// an own tab that would not close is tried again this many times, this far apart
const CLOSE_TRIES = 3;
const CLOSE_AGAIN_MS = 3000;
function sameFolder(a, b) { return a.hub === b.hub && a.folder === b.folder; }
function keyOfEntry(e) { return JSON.stringify([e.hub, e.folder, e.code]); }

export function createBackground(chrome, port, opts = {}) {
  const commands = opts.commands || COMMANDS;
  const acts = opts.acts || ACT_COMMANDS;
  // story BX6a: a monotonic clock (ms) and the timer for the share's check; the tests pass their own
  const now = opts.now || (() => performance.now());
  const setTimer = opts.setTimeout || ((f, ms) => setTimeout(f, ms));
  const clearTimer = opts.clearTimeout || ((timer) => clearTimeout(timer));
  // { tabId, folder, hub, hubName, code, ready, origin, reads, turn, refs, gen, mainFrame, dialog, opened,
  // move, landed, back, backAt, left } or null
  let shared = null;
  let lastRef = 0;            // refs count on across shares for the worker's life (story BX6): none is handed out twice
  let ended = null;           // why the last share ended (null: never shared)
  let waiting = [];           // [{ folder, hub, hubName, code }] from the host
  const pending = new Map();  // command id -> the share it runs in
  const sites = createSites(chrome.storage.local);
  const gate = createGate(chrome, sites, { setTimer, clearTimer });
  // story BX23: what the person sees; the extension draws, a test only when it asks for it (opts.show)
  const show = opts.show === true ? createShow({ send: (method, params, owner) => cdp(method, params, owner), onList,
    listed: (s) => sites.allowed(s.hub, s.folder, s.origin), setTimer, clearTimer }) : null;
  const groups = createGroups(chrome);
  // story BX16. opening: the own tab being opened, { live, again, entry, tabId, taken, why }, or null; live turns false when
  // it may no longer be shared, again asks for another look once it is done with, taken is the tab the person shared by
  // hand meanwhile, and why says what failed. skip: the waiting entries not to open for, "failed" (it did not open) or
  // "broke" (its share did) until the person acts or is back at the computer, "ended" until the host's list drops them too.
  // ownTabs: the tabs opened here that are not closed yet, closing those being closed. failed: the last folder whose tab
  // was not shared, { hub, folder, hubName, error }, or null. away: the last idle event said idle or locked
  let opening = null;
  const skip = new Map();
  const ownTabs = new Set();
  const closing = new Set();
  let failed = null;
  let away = false;

  function post(msg) { try { port.postMessage(msg); } catch (e) { /* the host is gone */ } }
  function badge(value) {
    try { Promise.resolve(chrome.action.setBadgeText({ text: value })).catch(() => {}); } catch (e) { /* no badge */ }
  }

  function state() {
    const s = shared && shared.ready
      ? { folder: shared.folder, hub: shared.hub, hubName: shared.hubName, code: shared.code, origin: shared.origin } : null;
    return { shared: s, waiting: waiting.map((e) => ({ ...e })), ended };
  }

  // the popup's view (story BX2): the state, each folder's sites and "any site" switch (BX17), and whether the shared tab
  // is off what the folder allows
  async function view() {
    const v = state();
    // story BX16: the tab being opened, so the popup can stop it, and why the last one was not shared
    v.opening = !v.shared && opening && opening.live && opening.entry
      ? { folder: opening.entry.folder, hub: opening.entry.hub, hubName: opening.entry.hubName } : null;
    v.failed = failed && { ...failed };
    const of = async (e) => ({ sites: await sites.list(e.hub, e.folder), anySite: await sites.anySite(e.hub, e.folder),
      automation: await sites.automation(e.hub, e.folder), ...(await sites.trust(e.hub, e.folder)) });
    v.waiting = await Promise.all(v.waiting.map(async (e) => ({ ...e, ...(await of(e)) })));
    v.automating = await sites.automating();   // so the popup can switch one off with no session waiting
    v.trusting = await sites.trusting();
    if (v.shared) {
      Object.assign(v.shared, await of(v.shared));
      v.shared.paused = !(await sites.allowed(v.shared.hub, v.shared.folder, v.shared.origin));
    }
    return v;
  }

  // one tab at a time, only with the code the host listed for that folder, and only on a site on that folder's list.
  // Story BX16: `own` is the `opening` whose tab this worker has just opened (openOwn alone passes it); its address is
  // read once it is attached, before anything is shared. A share by hand takes the place of one still opening
  async function share(tabId, hub, folder, code, own = null) {
    if (!Number.isInteger(tabId) || tabId < 0) return { ok: false, error: "no tab to share" };
    if (shared && (own !== null || shared.own === null || shared.ready)) return { ok: false, error: "a tab is already shared with " + shared.folder };
    const entry = waiting.find((e) => e.folder === folder && e.hub === hub);
    if (!entry || typeof code !== "string" || entry.code !== code) {
      return { ok: false, error: "that code is not the one the agent's session gave" };
    }
    let before = null;   // the own tab's share this one takes the place of, when it is of the same tab
    let replaced = null;
    if (own === null) {
      // the tab is the person's from here on, also one that was opened here: it is never closed by the extension
      if (opening) opening.taken = tabId;
      if (ownTabs.delete(tabId)) keepOwnTabs().catch(() => {});
      groups.drop([tabId]);
      cancelOpening();
      if (shared && shared.tabId === tabId) before = shared;
      if (shared) replaced = stop(REPLACED);   // nothing is shared from this call on
    }
    // gen counts the main frame's navigations, and mainFrame is its id from the last frame tree read; dialog is true while
    // the page shows one, and opened resolves when it does. Story BX12: move is a main-frame load that has begun (begun
    // resolves then), landed
    // the page being gone back to, back the going back, backAt when it last began, left that the agent is to be told
    const mine = { tabId, folder, hub, hubName: entry.hubName, code, ready: false, origin: null, reads: 0,
      turn: Promise.resolve(), refs: new Map(), gen: 0, mainFrame: null, dialog: false, opened: deferred(),
      move: null, begun: deferred(), landed: null, back: null, backAt: null, left: false,
      // story BX19: the folder's automation mode, and the tabs that are the agent's (id -> last known site)
      auto: false, tabs: new Map([[tabId, null]]),
      own: own === null ? null : tabId,   // story BX16: the tab opened here, closed when the share ends
      joined: null,   // the attach, once it is asked for (join)
      // the only attach: used for the shared tab here, and for the agent's own tabs by hold()
      door: (id) => chrome.debugger.attach({ tabId: id }, "1.3") };
    shared = mine;
    if (own === null) {
      let origin = null;
      try {
        const tab = await chrome.tabs.get(tabId);   // activeTab, granted by the click, gives the url this once
        origin = originOf(tab && tab.url);
      } catch (e) { origin = null; }
      let listed = false;
      try { listed = origin !== null && await sites.allowed(hub, folder, origin); } catch (e) { listed = false; }
      if (!listed && shared === mine) {
        shared = null;
        return { ok: false, error: notAllowed(origin) };
      }
      mine.origin = origin;
    }
    try { mine.auto = await sites.automation(hub, folder); } catch (e) { mine.auto = false; }
    // story BX16: opened while the person is away, so only with automation mode on
    if (own !== null && away && !mine.auto && shared === mine) {
      shared = null;
      return { ok: false, error: endedText("idle") };
    }
    // story BX6a: the last ref number a worker before this one handed out; a share that can't read it is not made, since
    // its refs could be ones an agent kept from before the restart
    try {
      const kept = await chrome.storage.session.get("lastRef");
      const n = kept && typeof kept === "object" ? kept.lastRef : undefined;
      if (Number.isSafeInteger(n) && n > lastRef) lastRef = n;
    } catch (e) {
      if (shared !== mine) return { ok: false, error: endedText(ended) };
      shared = null;
      return { ok: false, error: "the tab was not shared: the refs could not be read" };
    }
    try {
      if (before) {   // story BX16: one session at a time on a tab: the other's is over first
        await replaced;
        try { await before.joined; } catch (e) { /* it was not attached */ }
      }
      if (shared !== mine) throw new Error(endedText(ended));
      mine.joined = join(mine);
      await mine.joined;
    } catch (e) {
      if (own !== null) own.why = NOT_ATTACHED;
      if (shared === mine) shared = null;
      return { ok: false, error: "the tab was not shared: " + String((e && e.message) || e) };
    }
    if (shared !== mine) return { ok: false, error: endedText(ended) };   // join or Stop has detached it
    // story BX6: the Page domain's events (navigations, dialogs), through the one door; a tab that won't give them is
    // not shared, since its refs could not go stale and its dialogs could not be seen. Story BX6a: then the page's main
    // thread must answer; a tab whose page doesn't within 2 s is not shared (a dialog is open)
    let answered;
    try {
      answered = await answersInTime(mine);
    } catch (e) {
      if (shared !== mine) return { ok: false, error: endedText(ended) };   // Stop has detached it; it may be shared anew
      try { Promise.resolve(chrome.debugger.detach({ tabId })).catch(() => {}); } catch (e2) { /* gone */ }
      shared = null;
      if (own !== null) own.why = NOT_READY;
      await gate.clear(mine);
      return { ok: false, error: "the tab was not shared: " + String((e && e.message) || e) };
    }
    if (shared !== mine) return { ok: false, error: endedText(ended) };   // Stop has detached it
    if (!answered) {
      try { Promise.resolve(chrome.debugger.detach({ tabId })).catch(() => {}); } catch (e) { /* gone */ }
      shared = null;
      if (own !== null) own.why = HAS_DIALOG;
      await gate.clear(mine);
      return { ok: false, error: DIALOG_AT_SHARE };
    }
    if (own !== null) {
      let on = false;
      try { on = await Promise.race([onList(mine), mine.opened.promise.then(() => false)]); } catch (e) { on = false; }
      if (mine.dialog) on = false;   // the page would not answer the agent either
      if (shared !== mine) return { ok: false, error: endedText(ended) };
      if (!on || !own.live) {   // nothing is awaited from here to the post
        try { Promise.resolve(chrome.debugger.detach({ tabId })).catch(() => {}); } catch (e) { /* gone */ }
        shared = null;
        own.why = mine.dialog ? HAS_DIALOG : mine.origin === null ? NOT_READ : OFF_LIST;
        await gate.clear(mine);
        return { ok: false, error: on ? "the share ended" : notAllowed(mine.origin) };
      }
    }
    mine.ready = true;
    ended = null;
    badge("ADE");
    post({ type: "shared", folder, hub, origin: mine.origin, code });
    if (show) show.start(mine);
    if (own === null) sites.resume(hub, folder).catch(() => {});   // story BX16: sharing by hand ends the hold
    // the tab may have moved while Chrome connected: read where it is now, so the popup says "Paused" if it must
    try { await pageEntry(mine); } catch (e) { /* the guard reads it again before any command */ }
    return { ok: true };
  }

  // the attach; when the share ended while Chrome was connecting, detached again before anyone is told
  async function join(s) {
    await s.door(s.tabId);
    if (shared === s) return;
    try { await chrome.debugger.detach({ tabId: s.tabId }); } catch (e) { /* gone */ }
  }

  // story BX6a: Page.enable, then one read that needs the page's main thread, the accessibility tree's root (read-only,
  // in the allowlist, run by the page's renderer on that thread, which a dialog blocks); true once both have answered,
  // false when 2 s pass first. Any of them failing fails it. Story BX12: between the two, the gate's rules and
  // the bypass of service workers; a tab the browser can't hold to the list is not shared. A call Chrome answers late sends nothing more: the share is gone.
  function answersInTime(owner) {
    return new Promise((resolve, reject) => {
      const timer = setTimer(() => resolve(false), PROBE_MS);
      (async () => {
        await cdp("Page.enable", {}, owner);
        if (shared !== owner) throw new Error("the share ended");
        await gate.start(owner);
        // Chrome bypasses service workers only while Network is on; its events are dropped by onEvent, unread
        await cdp("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 }, owner);
        await cdp("Network.setBypassServiceWorker", { bypass: true }, owner);
        // story BX16: Chrome holds each mouse event 5 s in a tab that is not in front, and may never hand it to the page;
        // with this the page counts as seen and focused, until the detach
        await cdp("Emulation.setFocusEmulationEnabled", { enabled: true }, owner);
        await cdp("Accessibility.getFullAXTree", { depth: 1 }, owner);
      })().then(() => { clearTimer(timer); resolve(true); }, (e) => { clearTimer(timer); reject(e); });
    });
  }

  // story BX16: whether an own tab, just attached, is on the folder's list: its history entry and its main frame
  async function onList(owner) {
    const page = await pageEntry(owner);
    const frame = await frameOrigin(owner);
    return page.origin !== null && frame !== null && await sites.allowed(owner.hub, owner.folder, frame)
      && sites.allowed(owner.hub, owner.folder, page.origin);
  }

  // story BX16: the tab being opened is not to be shared (with `entry`, only when it is that folder's, or none is picked yet)
  function cancelOpening(entry = null) {
    if (opening && (entry === null || opening.entry === null || sameFolder(opening.entry, entry))) opening.live = false;
  }

  // the ids are kept so that the worker after this one can close what is left; a tab that would not close stays among them
  function keepOwnTabs() { return chrome.storage.session.set({ ownTabs: [...ownTabs] }); }
  // and is tried again a few times, unless it is gone or the person's by then
  async function closeOwn(tabId, tries = CLOSE_TRIES) {
    if (!ownTabs.has(tabId) || closing.has(tabId)) return;
    closing.add(tabId);
    if (groups.able) await groups.drop([tabId]);   // closed in its group, it could be kept as a saved one
    let gone = true;
    try {
      await chrome.tabs.remove(tabId);
    } catch (e) {
      try { await chrome.tabs.get(tabId); gone = false; } catch (e2) { /* no such tab */ }
    }
    closing.delete(tabId);
    if (gone) ownTabs.delete(tabId);
    else if (tries > 0) setTimer(() => closeOwn(tabId, tries - 1), CLOSE_AGAIN_MS);
    try { await keepOwnTabs(); } catch (e) { /* closed all the same */ }
  }
  async function closeLeftOver() {
    try {
      const { ownTabs: left } = await chrome.storage.session.get("ownTabs");
      if (!Array.isArray(left) || !left.length) return;
      const ids = left.filter(Number.isInteger);
      for (const id of ids) ownTabs.add(id);
      await Promise.all(ids.map((id) => closeOwn(id)));
    } catch (e) { /* nothing kept, or no storage */ }
  }

  function inUse() {
    return new Promise((resolve) => {
      if (away) { resolve(false); return; }
      try { chrome.idle.queryState(IDLE_SECONDS, (s) => resolve(s === "active" && !away)); } catch (e) { resolve(false); }
    });
  }

  // story BX16: looks for a trusted folder that waits, and opens its tab; called whenever that may have changed
  function openNext() {
    if (opening) { opening.again = true; return; }
    if (shared || !waiting.length) return;
    const t = opening = { live: true, again: false, entry: null, auto: false, tabId: null, taken: null, why: NOT_OPENED };
    openOwn(t).catch(() => false).then((done) => {
      if (!done && t.live && t.entry) {
        const { hub, folder, hubName } = t.entry;
        skip.set(keyOfEntry(t.entry), "failed");
        failed = { hub, folder, hubName, error: t.why };
      }
      if (done && failed && sameFolder(failed, t.entry)) failed = null;
      // another trusted folder may wait: this one is skipped now, or what cancelled it says why it is not picked again
      if (!done && (t.entry !== null || !t.live)) t.again = true;
      t.live = false;
      if (!done && t.tabId !== null) closeOwn(t.tabId);
      opening = null;
      if (t.again) openNext();
    });
  }

  // the first waiting folder that is trusted, not held and has a site on its list: { entry, site, auto } or null; while
  // the person is away (here is false), only one with automation mode on
  async function pick(here) {
    for (const entry of waiting) {
      if (skip.has(keyOfEntry(entry))) continue;
      const { trusted, held } = await sites.trust(entry.hub, entry.folder);
      const [site] = trusted && !held ? await sites.list(entry.hub, entry.folder) : [];
      if (!site) continue;
      const auto = await sites.automation(entry.hub, entry.folder);
      if (here || auto) return { entry, site, auto };
    }
    return null;
  }

  // true once the tab is shared
  async function openOwn(t) {
    await leftOver;
    const found = await pick(await inUse());
    if (!found || !t.live || shared || (away && !found.auto)) return false;
    if (!waiting.some((e) => keyOfEntry(e) === keyOfEntry(found.entry))) return false;
    t.entry = found.entry;
    t.auto = found.auto;
    const { hub, folder, code } = found.entry;
    const { id } = await chrome.tabs.create({ url: found.site, active: false });
    if (t.taken === id) return false;   // the person shared it before Chrome said which tab it is
    t.tabId = id;
    ownTabs.add(t.tabId);
    groups.add(t.tabId);
    await keepOwnTabs();
    await loaded(t.tabId, t);
    return t.live && (await share(t.tabId, hub, folder, code, t)).ok;
  }

  // detach first, then clear the gate's rules, then answer what is pending, then tell the host
  async function stop(reason, how = {}) {
    const s = shared;
    if (!s) return false;
    if (show) show.leave(!how.detached);   // sent before the detach; not waited for
    shared = null;
    if (reason !== REPLACED) ended = reason;
    // story BX16: the tab it was opening is not shared; and the folder is held at once, ahead of storage
    if (s.own !== null) cancelOpening(s);
    if (HOLDS.includes(reason) && !how.keep) sites.hold(s.hub, s.folder).catch(() => {});
    if (BROKE.includes(reason)) skip.set(keyOfEntry(s), "broke");
    let off = Promise.resolve();
    if (!how.detached) {
      try { off = Promise.resolve(chrome.debugger.detach({ tabId: s.tabId })).catch(() => {}); } catch (e) { /* gone */ }
    }
    badge("");
    groups.drop();
    // story BX19: the person's Stop, or the debugging bar's Cancel, switches automation mode off too
    // whether or not the share had read the switch yet (it may still be starting)
    // Not waited for: it reads as off from this call on, and the write may queue behind a read that is still in flight
    if ((reason === "person" || reason === "browser") && !how.keep) sites.setAutomation(s.hub, s.folder, false).catch(() => {});
    await off;
    if (s.own !== null) closeOwn(s.own);   // not waited for: a page may ask before it closes
    await gate.clear(s);
    for (const [id, owner] of pending) {
      if (owner === s) { pending.delete(id); post({ id, ok: false, error: endedText(reason) }); }
    }
    if (s.ready) post({ type: "stopped", folder: s.folder, hub: s.hub, reason });
    openNext();   // story BX16: another trusted folder may wait
    return true;
  }

  // the only CDP door: the policy first, and only for the share the command runs in, on a copy of the params made on
  // entry, before waiting for its turn (a command's calls run one after another); a navigate only to a listed site, sent
  // as the address that was checked; back or forward only to an entry of the tab's history on the list, sent as its id
  // alone (story BX2). Story BX9: `chromeError`, when given, is the answer to Chrome's own error on the call.
  // Story BX12: no input until the gate holds new tabs too
  async function cdp(method, raw, owner, turn = null, chromeError = null) {
    const params = plain(raw);
    if (turn) await turn();
    if (!owner || shared !== owner) throw new Error("the share ended");
    checkCdp(method, params);
    let sent = params;
    if (method === "Page.navigate") {
      const target = originOf(params.url);
      if (target === null || !(await sites.allowed(owner.hub, owner.folder, target))) throw new Error(notAllowed(target));
      if (shared !== owner) throw new Error("the share ended");
      sent = { ...params, url: new URL(params.url).href };
    } else if (method === "Page.navigateToHistoryEntry") {
      const entryId = params && typeof params === "object" ? params.entryId : undefined;
      const h = Number.isInteger(entryId) ? await cdp("Page.getNavigationHistory", {}, owner) : null;
      const entry = entriesOf(h).find((e) => e && typeof e === "object" && e.id === entryId);
      if (!entry) throw new Error("not allowed: Page.navigateToHistoryEntry to an entry not in the tab's history");
      const target = originOf(entry.url);
      if (target === null || !(await sites.allowed(owner.hub, owner.folder, target))) throw new Error(notAllowed(target));
      if (shared !== owner) throw new Error("the share ended");
      sent = { entryId };
    }
    const input = method.startsWith("Input.");
    if (input) {
      await gate.openWindow(owner);
      if (shared !== owner) throw new Error("the share ended");
    }
    // story BX23: the pointer goes where the mouse event does; a screenshot is of the page without what is drawn on it
    if (show && method === "Input.dispatchMouseEvent") show.mouse(owner, sent);
    const picture = show !== null && method === "Page.captureScreenshot";
    if (picture) {
      await show.hide(owner);
      if (shared !== owner) throw new Error("the share ended");
    }
    try {
      return await chrome.debugger.sendCommand({ tabId: owner.tabId }, method, sent);
    } catch (e) {   // story BX9: an act's answer is fixed text, so Chrome's own error (it may quote the page) is not passed on
      throw chromeError === null ? e : new Error(chromeError);
    } finally {
      if (input) gate.closeSoon(owner);
      if (picture) show.unhide(owner);
    }
  }

  // the shared tab's current history entry, { id, origin, url }, never from tabs.get (no tabs permission); the newest
  // read sets the share's origin
  async function pageEntry(owner) {
    const n = ++owner.reads;
    const e = currentEntry(await cdp("Page.getNavigationHistory", {}, owner));
    const page = { id: e ? e.id : null, origin: originOf(e ? e.url : null), url: e ? e.url : null };
    if (n === owner.reads) owner.origin = page.origin;
    return page;
  }

  // the origin of the address the main frame has committed
  async function frameOrigin(owner) {
    const t = await cdp("Page.getFrameTree", {}, owner);
    const id = frameIdOf(t);
    if (id !== null) owner.mainFrame = id;
    return originOf(frameUrl(t));
  }

  // one of the guard's reads; a failure while the share still stands means the tab has gone, unless the
  // page was moving (story BX12): Chrome drops a read when the main frame changes process
  async function look(owner, read) {
    if (shared !== owner) throw new Error(endedText(ended));
    const gen = owner.gen;
    try {
      return await read(owner);
    } catch (e) {
      if (shared !== owner) throw new Error(endedText(ended));
      if (owner.move || owner.gen !== gen) throw new Error(CHANGED);
      throw new TabGone("tab closed");
    }
  }

  async function listed(owner, origin) {
    if (origin === null || !(await sites.allowed(owner.hub, owner.folder, origin))) throw new Error(notAllowed(origin));
  }

  // story BX2: before a command runs, the page now must be on the folder's list: its history entry, then the address
  // its main frame has committed; gives what it saw
  async function guard(owner) {
    const page = await look(owner, pageEntry);
    await listed(owner, page.origin);
    const frame = await look(owner, frameOrigin);
    await listed(owner, frame);
    return { id: page.id, origin: page.origin, frame, url: page.url };
  }

  // story BX2: once a call has run, the page must still be the one the guard saw, or the answer may be another page's
  async function samePage(owner, seen) {
    const page = await look(owner, pageEntry);
    if (page.id !== seen.id || page.origin !== seen.origin) throw new Error(CHANGED);
    if ((await look(owner, frameOrigin)) !== seen.frame) throw new Error(CHANGED);
  }

  // story BX6: a dialog the page opens while a command runs answers that command at once (watch.until), since Chrome
  // holds a call to a blocked page until the person closes it
  function watchDialog(owner) {
    let shown = false;
    const opened = owner.opened.promise.then(() => { shown = true; throw new Error(DIALOG); });
    opened.catch(() => {});
    return { get shown() { return shown || owner.dialog; }, until: (p) => Promise.race([p, opened]) };
  }

  // a command's own CDP calls run one after another. After a read or an act, the page must still be the one seen before
  // the next call and, for a read, at the end; after a navigation, the next call is checked against the page it landed
  // on. Once the command has finished, it can make no more calls. Story BX5: `url` is the address the guard last checked
  // (from the history, never the frame tree); `refs()` starts the share's fresh set of refs (e<n>, counting on from the
  // last snapshot's, in this share or an earlier one, so an old ref is never reused), each kept with its DOM node for
  // the acts. Story BX6: `node(ref)`
  // gives a ref's DOM node, or refuses it as stale; once the main frame has navigated, a command that used a ref makes
  // no more calls (but a navigation) and a snapshot's refs are never kept; a dialog stops every command. An act's own
  // answer is fixed text, so it is not checked against the page at the end: the page may move because of it.
  // Story BX6a: an act makes no call once `late()` (30 s since the command arrived). Story BX9: `allowed(url)` says
  // whether an address is http or https on the folder's list; once an act calls `checked()`, a main-frame navigation
  // since the command started refuses each later call; Chrome's own error on an act's call answers fixed text.
  async function runCommand(owner, seen, fn, args, act, watch, late) {
    let calls = Promise.resolve();
    let moved = false;    // a navigation was sent: what the guard saw is stale
    let looked = false;   // a read or an act was sent since the page was last checked
    let closed = false;
    let usedRef = false;  // the command named a ref
    let refused = null;   // why a call was refused before it was sent: this, not what the command made of it, is the answer
    let checked = false;  // story BX9: the act's checks have passed
    const gen = owner.gen;
    const still = (method) => {
      if (watch.shown) throw new Error(DIALOG);
      if (act && late()) throw new Error(LATE);
      if (checked && owner.gen !== gen) throw new Error(RECHECK);
      if (usedRef && owner.gen !== gen && !NAVIGATIONS.includes(method)) throw new Error(STALE);
    };
    const ctx = Object.freeze({
      cdp: (method, raw) => {
        if (closed) return Promise.reject(new Error("the command has finished"));
        const before = calls;
        const call = cdp(method, raw, owner, async () => {
          await before;
          try {
            still(method);
            if (moved) { seen = await guard(owner); moved = false; }
            else if (looked) { await samePage(owner, seen); looked = false; }
            still(method);
          } catch (e) {
            if (refused === null) refused = e;
            throw e;
          }
          if (NAVIGATIONS.includes(method)) moved = true; else looked = true;
        }, act ? REFUSED : null);
        calls = before.then(() => call).then(() => {}, () => {});   // a call refused at once still waits its turn
        return watch.until(call);
      },
      get url() { return seen.url; },
      allowed: async (url) => {
        if (closed) throw new Error("the command has finished");
        const origin = originOf(url);
        return origin !== null && (await sites.allowed(owner.hub, owner.folder, origin)) === true;
      },
      auto: owner.auto,
      checked: () => {
        if (closed) throw new Error("the command has finished");
        checked = true;
      },
      node: (ref) => {
        if (closed) throw new Error("the command has finished");
        usedRef = true;
        const node = typeof ref === "string" && owner.gen === gen ? owner.refs.get(ref) : undefined;
        if (!Number.isInteger(node)) throw new Error(STALE);
        return node;
      },
      refs: () => {
        if (closed) throw new Error("the command has finished");
        const map = new Map();
        if (owner.gen === gen) owner.refs = map;
        return (backendNodeId) => {
          if (closed) throw new Error("the command has finished");
          const ref = "e" + (++lastRef);
          map.set(ref, backendNodeId);
          return ref;
        };
      },
    });
    let result, failed = false, error;
    try {
      result = await fn(ctx, args);
    } catch (e) {
      failed = true;
      error = e;
    } finally {
      closed = true;
      await watch.until(calls).catch(() => {});
    }
    if (watch.shown) throw new Error(DIALOG);
    if (refused !== null) throw refused;
    if (looked && !act) await watch.until(samePage(owner, seen));   // an error after a read is checked like an answer
    if (failed) throw error;
    return result;
  }

  // story BX12: at most ms for a promise that never fails
  function within(ms, promise) {
    return new Promise((resolve) => {
      const timer = setTimer(resolve, ms);
      promise.then(() => { clearTimer(timer); resolve(); });
    });
  }

  // story BX12: Chrome refuses a call for a moment while it swaps the page for its error page: three tries in all
  async function tries(call) {
    for (let left = 2; ; left--) {
      try {
        return await call();
      } catch (e) {
        if (left === 0) throw e;
        await new Promise((resolve) => setTimer(resolve, RETRY_MS));
      }
    }
  }

  // story BX12: the main frame committed Chrome's error page. When the gate made it (the address asked for, or the one a
  // redirect led to, is off the list), the tab goes back one entry, if that one is on the list, and waits for it to land;
  // a page that leaves again within 5 s stays where it is, paused. True when the gate made it.
  async function goBack(s, asked) {
    const h = await tries(() => cdp("Page.getNavigationHistory", {}, s));
    const here = currentEntry(h);
    const onList = async (url) => { const o = originOf(url); return o !== null && await sites.allowed(s.hub, s.folder, o); };
    if (here && await onList(asked) && await onList(here.url)) return false;
    const before = here ? entriesOf(h)[h.currentIndex - 1] : undefined;
    const again = s.backAt !== null && now() - s.backAt < AGAIN_MS;
    if (again || !before || typeof before !== "object" || !(await onList(before.url))) return true;
    s.backAt = now();
    s.landed = deferred();
    await tries(() => cdp("Page.navigateToHistoryEntry", { entryId: before.id }, s));
    await within(BACK_MS, s.landed.promise);
    return true;
  }

  function stoppedByGate(s, asked) {
    const tell = gate.active(s) || [...pending.values()].includes(s);   // an act's doing, not the person's
    let blocked = false;
    const back = goBack(s, asked).then((was) => { blocked = was; }, () => { blocked = true; }).then(() => {
      s.landed = null;
      if (blocked && tell) s.left = true;
      if (s.back === back) s.back = null;
    });
    s.back = back;
  }

  // story BX12: after an act that went through, a load gets 0.1 s to begin; one that has begun is given 0.5 s to land, and
  // a going back its time; then whether to tell the agent
  async function settled(s, acted = false) {
    if (acted && !s.move && !s.back && !s.left) {
      s.begun = deferred();
      await within(BEGIN_MS, s.begun.promise);
    }
    if (s.move) await within(MOVE_MS, s.move.promise);
    if (s.back) await s.back;
    const left = s.left;
    s.left = false;
    return left;
  }

  // one command at a time in a share: the next is checked only once the one before has answered. One that Stop answered
  // while it waited is refused by the guard before any call, since the share has ended.
  // Story BX6: while the page shows a dialog, a command is answered at once, with no CDP call. Story BX6a: so is one that
  // arrived (at) more than 30 s ago; and the last ref number a command handed out is written to the session's storage
  // before it answers (a failed write drops that command's refs and says so). Story BX12: when the gate stopped a load
  // since the last answer, that is the answer, once.
  async function run(s, id, msg, at) {
    let reply;
    const late = () => now() - at > LATE_MS;
    const made = lastRef;
    try {
      if (late()) throw new Error(LATE);
      if (s.dialog) throw new Error(DIALOG);
      if (await settled(s)) throw new Error(LEFT);
      const watch = watchDialog(s);
      const seen = await watch.until(guard(s));
      const args = msg.args === undefined ? {} : msg.args;
      const act = Object.prototype.hasOwnProperty.call(acts, msg.cmd) && commands[msg.cmd] === acts[msg.cmd];
      try {
        reply = { id, ok: true, result: await runCommand(s, seen, commands[msg.cmd], args, act, watch, late) };
      } finally {
        if (!s.dialog && shared === s && await settled(s, act && reply !== undefined)) reply = { id, ok: false, error: LEFT };
      }
    } catch (e) {
      if (e instanceof TabGone && pending.get(id) === s) {   // the tab has gone: end the share, then say so plainly
        pending.delete(id);
        await stop("tab closed");
        return post({ id, ok: false, error: "tab closed" });
      }
      reply = reply || { id, ok: false, error: String((e && e.message) || e) };
    }
    if (lastRef !== made) {
      try {
        await chrome.storage.session.set({ lastRef });
      } catch (e) {
        s.refs = new Map();
        reply = { id, ok: false, error: "the refs could not be kept" };
      }
    }
    if (pending.get(id) !== s) return undefined;   // Stop has answered it already
    pending.delete(id);
    return post(reply);
  }

  // story BX19: the agent's tabs. Only one is attached at a time; only tabs in s.tabs are ever touched.
  async function hold(s, tabId) {
    s.tabId = tabId;
    s.refs = new Map();
    s.gen += 1;
    endMove(s);
    if (s.landed) s.landed.resolve();
    Object.assign(s, { origin: null, mainFrame: null, dialog: false, opened: deferred(), begun: deferred(),
      landed: null, back: null, backAt: null, left: false });
    await s.door(tabId);
    if (shared !== s) {
      try { await chrome.debugger.detach({ tabId }); } catch (e) { /* gone */ }
      throw new Error(endedText(ended));
    }
    if (!(await answersInTime(s))) throw new Error(DIALOG_AT_SHARE);
    await pageEntry(s);
    if (show) show.start(s);
  }

  async function move(s, tabId) {
    if (tabId === s.tabId) return;
    const from = s.tabId;
    s.tabs.set(from, s.origin);
    if (show) show.leave();
    try { await chrome.debugger.detach({ tabId: from }); } catch (e) { /* gone */ }
    if (shared !== s) throw new Error(endedText(ended));
    try {
      await hold(s, tabId);
    } catch (e) {
      if (shared !== s) throw new Error(endedText(ended));
      try { await chrome.debugger.detach({ tabId }); } catch (e2) { /* never attached */ }
      try { await hold(s, from); } catch (e2) { await stop("the tab could not be attached"); }
      throw new Error(NOT_ATTACHED);
    }
    if (shared !== s) throw new Error(endedText(ended));
    try { await chrome.tabs.update(tabId, { active: true }); } catch (e) { /* it is attached either way */ }
  }

  // a new tab gets up to 10 s to load before it is attached; an own tab (story BX16) only while it may still be shared
  async function loaded(tabId, own = null) {
    for (let i = 0; i < 100 && (own === null || own.live); i++) {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (e) { return; }
      if (!tab || tab.status !== "loading") return;
      await new Promise((resolve) => setTimer(resolve, 100));
    }
  }

  async function tabsCommand(s, args) {
    const a = args && typeof args === "object" ? args : {};
    if (a.action === "list") {
      return { tabs: [...s.tabs].map(([tab, site]) => ({ tab, current: tab === s.tabId, site: tab === s.tabId ? s.origin : site })) };
    }
    if (a.action === "open") {
      const origin = originOf(a.url);
      if (origin === null) throw new Error(NOT_PAGE);
      let tab = null;
      try { tab = await chrome.tabs.create({ url: new URL(a.url).href, active: true }); } catch (e) { throw new Error(NOT_OPENED); }
      if (shared !== s) throw new Error(endedText(ended));
      s.tabs.set(tab.id, origin);
      groups.add(tab.id);
      await loaded(tab.id);
      if (shared !== s) throw new Error(endedText(ended));
      await move(s, tab.id);
      return { tab: tab.id };
    }
    if (a.action !== "switch" && a.action !== "close") throw new Error("unknown command: tabs");
    if (!s.tabs.has(a.tab)) throw new Error(NOT_YOURS);
    if (a.action === "switch") {
      await move(s, a.tab);
      return { tab: a.tab };
    }
    if (s.tabs.size === 1) throw new Error(LAST_TAB);
    if (a.tab === s.tabId) await move(s, [...s.tabs.keys()].find((id) => id !== a.tab));
    s.tabs.delete(a.tab);
    if (groups.able) await groups.drop([a.tab]);
    try { await chrome.tabs.remove(a.tab); } catch (e) { /* already closed */ }
    return { tab: a.tab };
  }

  async function runTabs(s, id, msg, at) {
    let reply;
    try {
      if (now() - at > LATE_MS) throw new Error(LATE);
      reply = { id, ok: true, result: await tabsCommand(s, msg.args) };
    } catch (e) {
      reply = { id, ok: false, error: String((e && e.message) || e) };
    }
    if (pending.get(id) !== s) return undefined;
    pending.delete(id);
    return post(reply);
  }

  // a command from the host: { id, folder, hub, cmd, args }; the agent names a command, never a CDP method
  async function dispatch(msg) {
    const id = msg.id;
    const s = shared;
    if (!s) return post({ id, ok: false, error: endedText(ended) });
    if (!s.ready) return post({ id, ok: false, error: "the tab is not shared yet" });
    if (msg.folder !== s.folder || msg.hub !== s.hub) return post({ id, ok: false, error: "the shared tab is another folder's" });
    // story BX19: an auto_ command runs only while the person has automation mode on for this folder
    const auto = typeof msg.cmd === "string" && msg.cmd.startsWith("auto_");
    if (auto && !s.auto) return post({ id, ok: false, error: AUTO_OFF });
    const cmd = auto ? msg.cmd.slice(5) : msg.cmd;
    const isTabs = auto && cmd === "tabs";
    if (typeof cmd !== "string" || (!isTabs && !Object.prototype.hasOwnProperty.call(commands, cmd))) {
      return post({ id, ok: false, error: "unknown command: " + JSON.stringify(String(msg.cmd).slice(0, 100)) });
    }
    if (pending.has(id)) return post({ id, ok: false, error: "a command with this id is still running" });
    const at = now();
    pending.set(id, s);
    const turn = s.turn.then(() => (isTabs ? runTabs(s, id, msg, at) : run(s, id, { ...msg, cmd }, at)));
    s.turn = turn.then(() => {}, () => {});
    return turn;
  }

  function onHost(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "waiting") {
      waiting = cleanEntries(msg.entries);
      const listed = new Set(waiting.map(keyOfEntry));
      for (const [key, why] of skip) if (why === "ended" && !listed.has(key)) skip.delete(key);
      if (opening && opening.entry && !listed.has(keyOfEntry(opening.entry))) opening.live = false;
      openNext();
      return;
    }
    if (msg.type === "closed") {
      // story BX16: the list still names it until the host sends the next one, or for good when it turned the share down
      for (const e of waiting) {
        if (e.folder !== msg.folder || (msg.hub !== undefined && e.hub !== msg.hub)) continue;
        skip.set(keyOfEntry(e), "ended");
        cancelOpening(e);
      }
      if (shared && msg.folder === shared.folder && (msg.hub === undefined || msg.hub === shared.hub)) stop("the agent's session ended");
      return;
    }
    if (msg.type === undefined && (typeof msg.id === "number" || typeof msg.id === "string")) dispatch(msg);
  }

  // story BX19: switched off, the folder's share ends at once
  async function setAutomation(hub, folder, on) {
    await sites.setAutomation(hub, folder, on);
    if (!shared || shared.hub !== hub || shared.folder !== folder) return;
    if (on) shared.auto = true;
    else await stop("person");
  }

  // story BX16: "always allow", switched on or off by the person; off, a tab opened for the folder closes, and one shared
  // by hand stays
  async function setTrust(hub, folder, on) {
    const saved = sites.setTrust(hub, folder, on);
    if (on === false) {
      cancelOpening({ hub, folder });
      if (shared && shared.own !== null && sameFolder(shared, { hub, folder })) await stop("person", { keep: true });
    }
    await saved;
  }

  // the popup's Stop, also for a tab still opening (story BX16). named: the folder the pressed button was drawn for; its
  // opening or share may have ended since, and it is held all the same
  async function stopByPerson(named) {
    const t = opening;
    if (t && !t.entry) t.live = false;   // it may be picking the folder being stopped; it picks again, and sees the hold
    const current = shared || (t && t.live && t.entry) || null;
    if (typeof named.hub === "string" && typeof named.folder === "string" && !(current && sameFolder(current, named))) {
      sites.setAutomation(named.hub, named.folder, false).catch(() => {});
      sites.hold(named.hub, named.folder).catch(() => {});
    }
    if (shared || !t || !t.live || !t.entry) return stop("person");
    t.live = false;
    sites.setAutomation(t.entry.hub, t.entry.folder, false).catch(() => {});   // off from this call on, as in stop
    await sites.hold(t.entry.hub, t.entry.folder);
    return true;
  }

  // story BX2: the person allows a site for a folder an agent session is waiting on, or the shared one. Story BX17: so
  // too with "any site", which the person switches on or off
  function allow(m, change = () => sites.add(m.hub, m.folder, m.origin)) {
    const known = waiting.some((e) => e.hub === m.hub && e.folder === m.folder)
      || (shared !== null && shared.hub === m.hub && shared.folder === m.folder);
    if (!known) return Promise.resolve({ ok: false, error: "no agent session is waiting for that folder" });
    return change().then(followList).then(() => ({ ok: true }));
  }

  // story BX12: the gate's rules follow the list before the popup is answered; when they can't, the share ends
  async function followList() {
    const s = shared;
    try { await gate.refresh(); } catch (e) { if (s && shared === s) await stop("the allowed sites could not be applied"); }
  }

  // only the extension's own popup page may ask, never a page or another extension; so only the popup changes a list
  function fromPopup(sender) {
    return !!sender && sender.id === chrome.runtime.id && !sender.tab && sender.url === chrome.runtime.getURL("popup.html");
  }
  function onPopup(msg, sender, sendResponse) {
    if (!fromPopup(sender) || !msg || typeof msg !== "object") return false;
    let work;
    if (msg.type !== "state") {   // story BX16: the person acted: what broke before may be tried again, not what this breaks
      failed = null;
      for (const [key, why] of skip) if (why === "broke") skip.delete(key);
    }
    if (msg.type === "state") work = view();
    else if (msg.type === "share") work = share(msg.tabId, msg.hub, msg.folder, msg.code);
    else if (msg.type === "stop") work = stopByPerson({ hub: msg.hub, folder: msg.folder }).then((was) => ({ ok: true, stopped: was }));
    else if (msg.type === "allow") work = allow(msg);
    else if (msg.type === "any_site") work = allow(msg, () => sites.setAnySite(msg.hub, msg.folder, msg.on));
    else if (msg.type === "automation") {   // switching off needs no waiting session
      work = msg.on === false ? setAutomation(msg.hub, msg.folder, false).then(followList).then(() => ({ ok: true }))
        : allow(msg, () => setAutomation(msg.hub, msg.folder, msg.on));
    }
    else if (msg.type === "trust") {   // story BX16: so too
      work = msg.on === false ? setTrust(msg.hub, msg.folder, false).then(() => ({ ok: true }))
        : allow(msg, () => setTrust(msg.hub, msg.folder, msg.on));
    }
    else if (msg.type === "resume") work = sites.resume(msg.hub, msg.folder).then(() => ({ ok: true }));
    else if (msg.type === "remove") work = sites.remove(msg.hub, msg.folder, msg.origin).then(followList).then(() => ({ ok: true }));
    else return false;
    work.then(sendResponse, (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    if (msg.type !== "state") {   // story BX16: the person acted, so a tab that failed may be tried again
      const again = () => {
        for (const [key, why] of skip) if (why !== "broke") skip.delete(key);
        openNext();
      };
      work.then(again, again);
    }
    return true;
  }

  function endMove(s) { if (s.move) { s.move.resolve(); s.move = null; } }

  chrome.idle.setDetectionInterval(IDLE_SECONDS);
  chrome.idle.onStateChanged.addListener((s) => {
    away = s === "idle" || s === "locked";
    if (away) {
      if (opening && !opening.auto) cancelOpening();
      if (!(shared && shared.auto)) stop("idle");
    } else {   // story BX16: the person is back
      skip.clear();
      openNext();
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (ownTabs.delete(tabId)) keepOwnTabs().catch(() => {});
    if (opening && opening.live && opening.tabId === tabId) {   // story BX16: the person closed it as it opened
      opening.live = false;
      sites.hold(opening.entry.hub, opening.entry.folder).catch(() => {});
    }
    if (!shared) return;
    // story BX16: so too for the tab opened here while the agent is in another. One the agent closes has left s.tabs before
    if (shared.tabId === tabId || (shared.own === tabId && shared.tabs.has(tabId))) stop("tab closed");
    else shared.tabs.delete(tabId);
  });
  // story BX2: the shared tab moved by itself (a redirect, a link): read where it is, so the popup can say "Paused"
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    const s = shared;
    if (s && s.ready && s.tabId === tabId && info && typeof info.status === "string") pageEntry(s).catch(() => {});
  });
  chrome.debugger.onDetach.addListener((source, reason) => {
    if (shared && source && source.tabId === shared.tabId) stop(reason === "target_closed" ? "tab closed" : "browser", { detached: true });
  });
  // story BX6: the shared tab's events, only heard (never sent). A main-frame navigation clears every ref (a frame that
  // names no parent counts as the main frame); a dialog stops the commands until the person closes it. Story BX6a: so
  // does a same-document one (history.pushState, a #fragment), unless Chrome names a frame other than the main one.
  // Story BX12: a main-frame load that begins is waited for (settled), and Chrome's error page may be the gate's.
  chrome.debugger.onEvent.addListener((source, method, params) => {
    const s = shared;
    if (!s || !source || source.tabId !== s.tabId) return;
    const p = params && typeof params === "object" ? params : {};
    if (method === "Page.frameNavigated") {
      const frame = p.frame && typeof p.frame === "object" ? p.frame : {};
      if (typeof frame.parentId === "string" && frame.parentId.length > 0) return;
      s.refs = new Map();
      s.gen += 1;
      endMove(s);
      if (s.landed) s.landed.resolve();
      else if (typeof frame.unreachableUrl === "string" && s.ready) stoppedByGate(s, frame.unreachableUrl);
      if (show) show.moved(s);
    } else if (method === "Page.domContentEventFired") {
      if (show) show.loaded(s);
    } else if (method === "Page.frameRequestedNavigation" || method === "Page.frameStartedNavigating") {
      if (s.mainFrame !== null && p.frameId === s.mainFrame && !s.move) { s.move = deferred(); s.begun.resolve(); }
    } else if (method === "Page.frameStoppedLoading") {   // a download, or an answer with no page
      if (p.frameId === s.mainFrame) endMove(s);
    } else if (method === "Page.navigatedWithinDocument") {
      if (typeof p.frameId === "string" && p.frameId.length > 0 && s.mainFrame !== null && p.frameId !== s.mainFrame) return;
      s.refs = new Map();
      s.gen += 1;
    } else if (method === "Page.javascriptDialogOpening") {
      s.dialog = true;
      s.opened.resolve();
    } else if (method === "Page.javascriptDialogClosed" && s.dialog) {
      s.dialog = false;
      s.opened = deferred();
    }
  });
  chrome.runtime.onMessage.addListener(onPopup);
  port.onMessage.addListener(onHost);
  // story BX23: the person let the group have its name
  if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(() => { groups.nameAll(); });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    waiting = [];
    cancelOpening();
    stop("the agent's session ended");
  });
  badge("");
  const leftOver = closeLeftOver();   // story BX16: the own tab a worker before this one left; none opens before it is closed
  gate.clear();   // what a worker before this one left; a share made meanwhile writes its rules after it
  post({ type: "hello", browser: browserOf(opts.navigator) });
  return { share, stop, dispatch, state };
}

// in Chrome: connect to the native host and start; under node (the tests) there is no chrome object
if (typeof chrome === "object" && chrome && chrome.runtime && typeof chrome.runtime.connectNative === "function") {
  // stories BX18, BX19: listening for the browser's start is what makes Chrome run this worker then, so it connects
  if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(() => {});
  createBackground(chrome, chrome.runtime.connectNative(HOST), { navigator: globalThis.navigator, show: true });
}

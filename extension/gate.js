// Story BX12: the browser itself refuses what an act must not open. While a tab is shared, declarativeNetRequest session
// rules block every page load and link ping of that tab but to the folder's exact origins, whatever the page did to make
// it (a link, a form, a script, a redirect). From an act's first input until 6 s after its last, new tabs are held to the
// same list, and a tab the shared tab opens is closed; the tabs the person had, and the ones they open, are left out. A
// page can open a tab for about 5 s after a click. The rules block without telling the extension of a request; the
// Network events background.js drops are for the service-worker bypass. What still gets out: docs/notes/BX12.md.
const TYPES = Object.freeze(["main_frame", "ping"]);
const WINDOW_MS = 6000;
const NO_HOLD = "the browser could not hold the tab to the allowed sites";
const ENDED = "the share ended";

// the session rules: `tabId` and `children` (tabs it opened) may open only `origins`; while `others` is a list, so may
// every tab not in it. An origin with a character urlFilter reads as its own gets no allow rule: it stays blocked
export function rulesFor({ tabId, children, others, origins }) {
  const block = (condition) => ({ priority: 1, action: { type: "block" }, condition: { ...condition, resourceTypes: [...TYPES] } });
  const rules = [block({ tabIds: [tabId, ...children] })];
  if (others) rules.push(block({ excludedTabIds: [...others, -1] }));
  for (const o of origins) {
    if (/[*^|]/.test(o)) continue;
    rules.push({ priority: 2, action: { type: "allow" }, condition: { urlFilter: "|" + o + "/", resourceTypes: [...TYPES] } });
  }
  return rules.map((r, i) => ({ id: i + 1, ...r }));
}

// sites: the folders' lists; the rules are written one change at a time, each from what is held when its turn comes
export function createGate(chrome, sites, { setTimer, clearTimer }) {
  let held = null;   // { owner, children, others, timer }: the share the rules are for
  let queue = Promise.resolve();

  async function apply() {
    const h = held;
    // story BX17: with "any site" on there is no rule; the tabs the shared tab opens are still closed, below
    const addRules = h && !(await sites.anySite(h.owner.hub, h.owner.folder)) ? rulesFor({ tabId: h.owner.tabId,
      children: [...h.children], others: h.others && [...h.others], origins: await sites.list(h.owner.hub, h.owner.folder) }) : [];
    const old = await chrome.declarativeNetRequest.getSessionRules();
    await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: old.map((r) => r.id), addRules });
  }
  function write() {
    const done = queue.then(apply).catch(() => { throw new Error(NO_HOLD); });
    queue = done.catch(() => {});
    return done;
  }

  // the share's tab, held from here to clear()
  function start(owner) {
    held = { owner, children: new Set(), others: null, timer: null };
    return write();
  }

  // before an act's input: new tabs are held once this resolves, and the act is refused when it fails
  async function openWindow(owner) {
    const h = held;
    if (!h || h.owner !== owner) throw new Error(ENDED);
    if (h.timer !== null) { clearTimer(h.timer); h.timer = null; }
    if (h.others) return;
    let tabs;
    try { tabs = await chrome.tabs.query({}); } catch (e) { throw new Error(NO_HOLD); }
    if (held !== h) throw new Error(ENDED);
    h.others = new Set(tabs.map((t) => t.id).filter((id) => Number.isInteger(id) && id !== owner.tabId && !h.children.has(id)));
    try { await write(); } catch (e) { h.others = null; throw e; }
  }

  // once the input has been answered: 6 s later new tabs are free again, unless another input comes first
  function closeSoon(owner) {
    const h = held;
    if (!h || h.owner !== owner || !h.others) return;
    if (h.timer !== null) clearTimer(h.timer);
    h.timer = setTimer(() => { h.timer = null; h.others = null; if (held === h) write().catch(() => {}); }, WINDOW_MS);
  }

  chrome.tabs.onCreated.addListener((tab) => {
    const h = held;
    if (!h || !h.others || !tab || !Number.isInteger(tab.id)) return;
    if (tab.openerTabId === h.owner.tabId || h.children.has(tab.openerTabId)) {
      h.children.add(tab.id);   // held for the rest of the share if Chrome does not close it
      chrome.tabs.remove(tab.id).catch(() => {});
    } else {
      h.others.add(tab.id);
    }
    write().catch(() => {});
  });

  return {
    start, openWindow, closeSoon,
    active: (owner) => held !== null && held.owner === owner && held.others !== null,
    // a folder's list changed
    refresh: () => (held ? write() : Promise.resolve()),
    // the share has ended (or, with no owner, a worker starts): no rules. A share made since is left alone
    clear: (owner = null) => {
      if (owner !== null && (!held || held.owner !== owner)) return Promise.resolve();
      if (held && held.timer !== null) clearTimer(held.timer);
      held = null;
      return write().catch(() => {});
    },
  };
}

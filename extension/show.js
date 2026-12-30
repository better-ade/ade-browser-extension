// story BX23: the person sees where the agent is. createShow draws the border, the label and the agent's pointer in the
// shared tab, with two fixed functions (cdp-policy.js) through the one CDP door; createGroups keeps the tabs the agent opened
// in a tab group. Neither ever fails or holds up a share, a command or Stop.
import { FIXED_FUNCTIONS } from "./cdp-policy.js";

const BEAT_MS = 2000;   // the drawing takes itself away after 6 s with no word from here
const HIDE_MS = 1000;   // a screenshot waits this long at most for the drawing to hide

// send(method, params, owner) is background.js's cdp; onList(owner) reads the page and says whether it is on the folder's
// list, listed(owner) says so for the site last read. `owner` is the share.
export function createShow({ send, onList, listed, setTimer, clearTimer }) {
  // { owner, doc, handle, at, hidden, busy, turn, timer } for the tab drawn in, or null. doc and handle are the page's
  // document and what showAgent answered, at the last point, busy the look under way; turn counts the drawings
  let on = null;

  const run = (d, objectId, name, args, returnByValue) => send("Runtime.callFunctionOn", { objectId,
    functionDeclaration: FIXED_FUNCTIONS[name], arguments: args.map((value) => ({ value })), returnByValue }, d.owner);

  // false when there is nothing (any more) to move
  async function step(d, what, at = null) {
    if (d.owner.dialog) return true;   // the page answers nothing now
    if (d.handle === null) return false;
    const r = await run(d, d.handle, "showStep", at ? [what, at.x, at.y] : [what], true);
    return !!r && !!r.result && r.result.value === true;
  }

  function erase(d) {
    const doc = d.doc;
    d.doc = d.handle = null;
    d.turn += 1;
    if (doc !== null) run(d, doc, "showAgent", [null, null, true], true).catch(() => {});
  }

  // only in a page on the folder's list
  async function draw(d) {
    const turn = d.turn += 1;
    const current = () => on === d && d.turn === turn && !d.owner.dialog;
    d.doc = d.handle = null;
    if (!(await onList(d.owner)) || !current()) return;
    const tree = await send("Accessibility.getFullAXTree", { depth: 1 }, d.owner);
    const root = (tree && Array.isArray(tree.nodes) ? tree.nodes : []).find((n) => n && n.parentId === undefined);
    if (!root || !Number.isInteger(root.backendDOMNodeId) || !current()) return;
    const r = await send("DOM.resolveNode", { backendNodeId: root.backendDOMNodeId }, d.owner);
    if (!current() || typeof r.object.objectId !== "string") return;
    d.doc = r.object.objectId;   // from here on Stop takes the drawing away, also one still being made
    const at = d.at;
    const made = await run(d, d.doc, "showAgent", at ? [at.x, at.y] : [], false);
    const id = made && made.result ? made.result.objectId : undefined;
    if (!current() || typeof id !== "string") return;
    d.handle = id;
    if (d.hidden) await step(d, "hide");
    else if (d.at !== at) await step(d, "move", d.at);
  }

  // looks after the drawing: made when it is missing, taken away on a page off the list. One at a time (busy)
  function look(d) {
    if (on !== d || d.busy || d.hidden || d.owner.dialog) return;
    const turn = d.turn;
    const mine = (async () => {
      const ok = await listed(d.owner);
      if (on !== d || d.turn !== turn) return;
      if (!ok) { erase(d); return; }
      let there = false;
      try { there = await step(d, "stay"); } catch (e) { there = false; }   // its page has gone
      if (!there && on === d && d.turn === turn) await draw(d);
    })().catch(() => {})   // the page went on, or can't be drawn in: the next look tries again
      .then(() => { if (d.busy === mine) d.busy = null; });
    d.busy = mine;
  }
  function beat(d) {
    if (on !== d) return;
    d.timer = setTimer(() => beat(d), BEAT_MS);
    look(d);
  }

  // the drawing's tab is no longer the agent's; called while the share may still send. `sending` is false once Chrome has
  // detached the tab by itself
  function leave(sending = true) {
    const d = on;
    if (!d) return;
    clearTimer(d.timer);
    if (sending) erase(d);
    on = null;
  }
  function start(owner) {
    leave();
    on = { owner, doc: null, handle: null, at: null, hidden: false, busy: null, turn: 0, timer: null };
    beat(on);
  }
  // the main frame shows another page; its document may not be ready yet, so `loaded` looks again
  function moved(owner) {
    if (!on || on.owner !== owner) return;
    on.doc = on.handle = on.busy = null;
    on.turn += 1;
    look(on);
  }
  function loaded(owner) { if (on && on.owner === owner) look(on); }

  // the mouse event about to be sent; not waited for
  function mouse(owner, { type, x, y }) {
    if (!on || on.owner !== owner || type === "mouseReleased") return;
    on.at = { x, y };
    step(on, type === "mousePressed" ? "press" : "move", on.at).catch(() => {});
  }

  // before and after a screenshot; a drawing still being made hides itself
  async function hide(owner) {
    const d = on;
    if (!d || d.owner !== owner) return;
    d.hidden = true;
    let timer = null;
    await Promise.race([Promise.resolve(d.busy).then(() => step(d, "hide")).catch(() => {}), new Promise((resolve) => { timer = setTimer(resolve, HIDE_MS); })]);
    clearTimer(timer);
  }
  function unhide(owner) {
    const d = on;
    if (!d || d.owner !== owner || !d.hidden) return;
    d.hidden = false;
    if (d.handle === null) look(d);
    else step(d, "show").catch(() => {});
  }
  return { start, leave, moved, loaded, mouse, hide, unhide };
}

// a browser that can't group tabs, or won't, leaves them where they are. Only tabs opened here are ever put in a group, one
// group for each window, and only while they are still in it are they taken out. The group's name and colour need the
// tabGroups permission, which the person may give in the popup
export function createGroups(chrome) {
  const able = typeof chrome.tabs.group === "function" && typeof chrome.tabs.ungroup === "function";
  const ours = new Map();   // tab id -> the id of the group it was put in
  let line = Promise.resolve();
  const inLine = (f) => { line = line.then(f).catch(() => {}); return line; };
  const keep = () => chrome.storage.session.set({ groups: [...ours] });   // for the worker after this one

  // the tab, while it is still where it was put
  async function inGroup(tabId) {
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (e) { return null; }
    return tab && tab.groupId === ours.get(tabId) ? tab : null;
  }
  async function name(groupId) {
    if (!chrome.tabGroups) return;
    try { await chrome.tabGroups.update(groupId, { title: "ADE", color: "blue" }); } catch (e) { /* it stays unnamed */ }
  }
  async function take(ids) {
    for (const id of ids) {
      if (!ours.has(id)) continue;
      const tab = await inGroup(id);
      ours.delete(id);
      if (tab) try { await chrome.tabs.ungroup(id); } catch (e) { /* it stays in it */ }
    }
    await keep();
  }

  function add(tabId) {
    if (!able) return;
    inLine(async () => {
      const tab = await chrome.tabs.get(tabId);
      if (tab.groupId !== -1) {   // the browser put it with another of ours, or the person was quicker
        if ([...ours.values()].includes(tab.groupId)) ours.set(tabId, tab.groupId);
        return keep();
      }
      let groupId;
      for (const id of ours.keys()) {
        const other = await inGroup(id);
        if (other && other.windowId === tab.windowId) groupId = other.groupId;
      }
      const group = await chrome.tabs.group(groupId === undefined ? { tabIds: [tabId], createProperties: { windowId: tab.windowId } }
        : { tabIds: [tabId], groupId });
      ours.set(tabId, group);
      await keep();
      await name(group);
    });
  }
  // these tabs, or all of them; settles once they are out
  function drop(ids = null) {
    if (!able) return null;
    return inLine(() => take(ids || [...ours.keys()]));
  }
  function nameAll() { return inLine(async () => { for (const id of new Set(ours.values())) await name(id); }); }

  if (able) {
    inLine(async () => {   // what a worker before this one left
      const { groups } = await chrome.storage.session.get("groups");
      if (!Array.isArray(groups) || !groups.length) return;
      for (const pair of groups) if (Array.isArray(pair) && pair.every(Number.isInteger)) ours.set(pair[0], pair[1]);
      await take([...ours.keys()]);
    });
  }
  return { able, add, drop, nameAll };
}

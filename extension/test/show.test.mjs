// story BX23: the person sees where the agent is: a drawing in the shared tab, and a tab group for the tabs the agent
// opened. Each acceptance criterion is one top-level test.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackground } from "../background.js";
import { FIXED_FUNCTIONS } from "../cdp-policy.js";
import { createPopup, popupModel, render } from "../popup.js";
import { startChrome, wait } from "./chrome/chrome.mjs";
import { QUICK, CHROME_NAV, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

const OK = "https://example.test";
const A = "projects/a";
const LIST = { [`${HUB}|${A}`]: [OK, "https://second.test"] };
const TRUSTED = { ...LIST, [`|trust|${HUB}|${A}`]: true };
const AUTO = { ...LIST, [`|auto|${HUB}|${A}`]: true };
const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");

// ---- the tab group, on a fake Chrome: w.tabInfo is each tab's { windowId, groupId }, tab 7 being the person's
function grouping(w, { named = true } = {}) {
  const info = w.tabInfo = new Map([[7, { windowId: 1, groupId: -1 }]]);
  w.titles = new Map();
  let last = 100;
  const { create, get, remove } = w.chrome.tabs;
  const of = (id) => { if (!info.has(id)) throw new Error("No tab with id: " + id + "."); return info.get(id); };
  w.chrome.tabs.create = async (props) => { const tab = await create(props); info.set(tab.id, { windowId: w.nextWindow || 1, groupId: -1 }); return tab; };
  w.chrome.tabs.get = async (id) => ({ ...(await get(id)), ...of(id) });
  w.chrome.tabs.remove = async (id) => { w.log.push(["group at remove", id, info.get(id).groupId]); await remove(id); info.delete(id); w.ev.removed.fire(id); };
  w.chrome.tabs.group = async ({ tabIds, groupId, createProperties }) => {
    w.log.push(["group", tabIds, groupId]);
    if (w.groupError) throw new Error(w.groupError);
    const id = groupId === undefined ? ++last : groupId;
    if (groupId === undefined) assert.equal(createProperties.windowId, of(tabIds[0]).windowId, "in the tab's own window");
    for (const x of tabIds) of(x).groupId = id;
    return id;
  };
  w.chrome.tabs.ungroup = async (id) => { w.log.push(["ungroup", id]); of(id).groupId = -1; };
  if (named) w.chrome.tabGroups = { update: async (id, props) => { w.titles.set(id, props); } };
}
function setup(opts = {}, more = {}) {
  const w = world({ sites: LIST, send: () => ({}), ...opts });
  if (opts.group !== false) grouping(w, opts.group);
  if (opts.before) opts.before(w);
  const bg = createBackground(w.chrome, w.port, { ...QUICK, navigator: CHROME_NAV, ...more });
  w.host({ type: "waiting", entries: WAITING.entries.filter((e) => e.folder === A) });
  return { w, bg, share: (id = 7) => bg.share(id, HUB, A, "K7Q2") };
}
let nextId = 700;
async function run(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: A, hub: HUB, cmd, args });
  for (let i = 0; i < 400 && !w.replies().some((r) => r.id === id); i++) await settle(2);
  return w.replies().find((r) => r.id === id);
}
const groupOf = (w, id) => w.tabInfo.get(id).groupId;
const grouped = (w) => [...w.tabInfo].filter(([, x]) => x.groupId !== -1).map(([id]) => id);
const go = () => settle(80);

test("group_holds_agent_tabs", async (t) => {
  await t.test("the tab opened for a trusted folder is in a group named ADE", async () => {
    const { w } = setup({ sites: TRUSTED });
    await go();
    assert.equal(w.sent("shared").length, 1);
    assert.deepEqual(grouped(w), [8]);
    assert.deepEqual(w.titles.get(groupOf(w, 8)), { title: "ADE", color: "blue" });
  });
  await t.test("tabs opened in automation mode join one group; the shared tab and the person's group stay as they are", async () => {
    const { w, share } = setup({ sites: AUTO });
    w.tabInfo.set(7, { windowId: 1, groupId: 55 });
    assert.equal((await share()).ok, true);
    for (const url of [OK + "/a", OK + "/b"]) assert.equal((await run(w, "auto_tabs", { action: "open", url })).ok, true);
    await go();
    assert.equal(groupOf(w, 7), 55);
    assert.equal(groupOf(w, 8), groupOf(w, 9));
    assert.notEqual(groupOf(w, 8), 55);
    assert.deepEqual([...w.titles.keys()], [groupOf(w, 8)], "the person's group is not renamed");
  });
  await t.test("a tab in another window gets a group there; one the person put elsewhere stays", async () => {
    const { w, share } = setup({ sites: AUTO });
    await share();
    await run(w, "auto_tabs", { action: "open", url: OK + "/a" });
    w.nextWindow = 2;
    await run(w, "auto_tabs", { action: "open", url: OK + "/b" });
    await go();
    assert.notEqual(groupOf(w, 8), groupOf(w, 9));
    w.tabInfo.get(8).groupId = 55;
    w.fromPopup({ type: "stop", hub: HUB, folder: A });
    await go();
    assert.equal(groupOf(w, 8), 55, "the person's choice");
    assert.equal(groupOf(w, 9), -1);
  });
});

test("group_gone_after", async (t) => {
  await t.test("on Stop every tab is out of it, and an own tab is out before it closes", async () => {
    const { w } = setup({ sites: TRUSTED });
    await go();
    await w.fromPopup({ type: "stop", hub: HUB, folder: A });
    await go();
    assert.deepEqual(w.log.filter((e) => e[0] === "group at remove"), [["group at remove", 8, -1]]);
    assert.deepEqual(grouped(w), []);
    assert.deepEqual(w.session.get("groups"), []);
  });
  await t.test("so too on each other end of the share", async () => {
    const ends = { idle: (w) => w.ev.idle.fire("idle"), session: (w) => w.host({ type: "closed", folder: A, hub: HUB }),
      browser: (w) => w.ev.detach.fire({ tabId: 8 }, "canceled_by_user"), host: (w) => w.ev.portDisconnect.fire() };
    for (const [name, end] of Object.entries(ends)) {
      const { w } = setup({ sites: TRUSTED });
      await go();
      assert.deepEqual(grouped(w), [8], name);
      end(w);
      await go();
      assert.deepEqual(grouped(w), [], name);
    }
  });
  await t.test("a tab the agent closes leaves it first; one the person takes over leaves it", async () => {
    const { w, share } = setup({ sites: AUTO });
    await share();
    await run(w, "auto_tabs", { action: "open", url: OK + "/a" });
    await run(w, "auto_tabs", { action: "close", tab: 8 });
    assert.deepEqual(w.log.filter((e) => e[0] === "group at remove"), [["group at remove", 8, -1]]);
    const by = setup({ sites: TRUSTED, before: (x) => { x.holdEnable = true; } });
    await go();
    assert.deepEqual(grouped(by.w), [8]);
    by.w.holdEnable = false;
    assert.equal((await by.share(8)).ok, true);
    await go();
    assert.deepEqual(grouped(by.w), []);
    assert.ok(by.w.tabInfo.has(8), "and stays open");
  });
  await t.test("what a stopped worker left is taken apart by the next, only where it still is", async () => {
    const { w } = setup({ session: new Map([["groups", [[20, 140], [21, 140], [22, 140], ["x", 1], null]]]),
      before: (x) => { x.tabInfo.set(20, { windowId: 1, groupId: 140 }); x.tabInfo.set(21, { windowId: 1, groupId: 55 }); } });
    await go();
    assert.deepEqual(w.log.filter((e) => e[0] === "ungroup"), [["ungroup", 20]]);
    assert.equal(groupOf(w, 21), 55);
    assert.deepEqual(w.session.get("groups"), []);
  });
});

test("group_is_optional", async (t) => {
  await t.test("a browser that can't group, refuses to, or has no name for it, shares all the same", async () => {
    for (const opts of [{ group: false }, { before: (w) => { w.groupError = "Tabs cannot be edited right now"; } }, { group: { named: false } },
      { before: (w) => { w.chrome.tabGroups.update = async () => { throw new Error("no"); }; } }]) {
      const { w } = setup({ sites: TRUSTED, ...opts });
      await go();
      assert.equal(w.sent("shared").length, 1);
      await w.fromPopup({ type: "stop", hub: HUB, folder: A });
      await go();
      assert.equal(w.calls("tabs.remove").length, 1);
    }
  });
  await t.test("the manifest asks for tabGroups only as an optional permission, and the name comes with the person's yes", async () => {
    const m = JSON.parse(read("../manifest.json"));
    assert.deepEqual(m.optional_permissions, ["tabGroups"]);
    assert.ok(!m.permissions.includes("tabGroups"));
    let added = null;
    const { w } = setup({ sites: TRUSTED, group: { named: false }, before: (x) => { x.chrome.permissions = { onAdded: { addListener: (f) => { added = f; } } }; } });
    await go();
    w.chrome.tabGroups = { update: async (id, props) => { w.titles.set(id, props); } };
    added({ permissions: ["tabGroups"] });
    await go();
    assert.equal(w.titles.get(groupOf(w, 8)).title, "ADE");
  });
  await t.test("the popup's button: only where the agent may open tabs and the name is not allowed yet; the press asks", async () => {
    const label = "Name the agent's tab group ADE";
    const entry = { ...WAITING.entries[0], sites: [OK] };
    const state = (more) => ({ shared: null, waiting: [{ ...entry, ...more }] });
    assert.equal(popupModel({ ...state({ trusted: true }), canName: true }).nameGroup, label);
    assert.equal(popupModel({ ...state({ automation: true }), canName: true }).nameGroup, label);
    assert.equal(popupModel({ ...state({}), canName: true }).nameGroup, "");
    assert.equal(popupModel({ ...state({ trusted: true }), canName: false }).nameGroup, "");
    const asked = [];
    let granted = false;
    const chrome = { runtime: { sendMessage: async () => state({ trusted: true }) }, tabs: { query: async () => [{ id: 7, url: OK }] },
      permissions: { contains: async () => granted, request: (p) => { asked.push(p); granted = true; return Promise.resolve(true); } } };
    const doc = fakeDocument();
    const root = doc.createElement("main");
    await createPopup({ chrome, document: doc, root });
    const button = () => findAll(root, "button").find((b) => b.textContent.includes(label));
    button().click();
    assert.deepEqual(asked, [{ permissions: ["tabGroups"] }], "asked in the press itself, as the browser needs");
    await go();
    assert.equal(button(), undefined, "gone once allowed");
    delete chrome.permissions;
    await createPopup({ chrome, document: doc, root });
    assert.equal(button(), undefined, "a browser with no such permission");
    render(doc, root, popupModel({}), {});
  });
});

// ---- the drawing, first on the fake: `drawn` is what the page was told, in order
function drawing(opts = {}, answers = {}) {
  const drawn = [];
  const timers = new Map();
  let n = 0;
  const send = (method, params) => {
    if (method === "Accessibility.getFullAXTree") return { nodes: [{ nodeId: "1", backendDOMNodeId: 5 }] };
    if (method === "DOM.resolveNode") return { object: { objectId: "doc" } };
    if (method === "Runtime.callFunctionOn") {
      const args = params.arguments.map((a) => a.value);
      if (params.functionDeclaration === FIXED_FUNCTIONS.showAgent) {
        drawn.push([args[2] === true ? "erase" : "draw", ...args.slice(0, 2)]);
        return answers.draw ? answers.draw() : { result: { objectId: "handle" } };
      }
      drawn.push(args);
      return answers.step ? answers.step(args) : { result: { value: true } };
    }
    if (method === "Page.captureScreenshot") { drawn.push(["picture"]); return { data: "UE5H" }; }
    return {};
  };
  // the 2 s look runs when the test says so
  const mine = { setTimeout: (f, ms) => { if (ms !== 2000) return QUICK.setTimeout(f, ms); timers.set(++n, f); return n; },
    clearTimeout: (x) => { if (typeof x !== "number" || !timers.delete(x)) QUICK.clearTimeout(x); } };
  const raw = { tap: async (ctx) => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await ctx.cdp("Input.dispatchMouseEvent", { type, x: 30, y: 40,
    button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 }); return "clicked"; },
  picture: async (ctx) => { await ctx.cdp("Page.captureScreenshot", { format: "png" }); return "taken"; } };
  const s = setup({ group: false, ...opts, send }, { ...mine, commands: raw, acts: { tap: raw.tap }, show: true });
  const look = async () => { const due = [...timers]; timers.clear(); for (const [, f] of due) f(); await go(); };
  return { ...s, drawn, timers, look };
}

test("pointer_shows_clicks", async (t) => {
  await t.test("the pointer is sent where each mouse event goes, just before it, and drawn there again on the next page", async () => {
    const { w, share, drawn } = drawing();
    await share();
    await go();
    assert.deepEqual(drawn.splice(0), [["draw"]]);
    assert.equal((await run(w, "tap")).ok, true);
    assert.deepEqual(drawn.splice(0), [["move", 30, 40], ["press", 30, 40]]);
    const calls = w.log.filter((e) => e[0] === "sendCommand").map((e) => e[2]).slice(-20);
    assert.equal(calls[calls.indexOf("Input.dispatchMouseEvent") - 1], "Runtime.callFunctionOn");
    w.ev.cdpEvent.fire({ tabId: 7 }, "Page.frameNavigated", { frame: { id: "MAIN", url: OK + "/2" } });
    await go();
    assert.deepEqual(drawn, [["draw", 30, 40]]);
    await w.fromPopup({ type: "stop", hub: HUB, folder: A });
  });
  await t.test("a page that can't be drawn in, or never answers, holds up no click, picture or Stop", async () => {
    for (const answers of [{ draw: () => { throw new Error("no"); } }, { step: () => { throw new Error("no"); } }, { draw: () => new Promise(() => {}) },
      { step: () => new Promise(() => {}) }]) {
      const { w, share, look } = drawing({}, answers);
      assert.equal((await share()).ok, true);
      await go();
      assert.equal((await run(w, "tap")).ok, true);
      const from = Date.now();
      const id = ++nextId;
      w.host({ id, folder: A, hub: HUB, cmd: "picture", args: {} });
      while (!w.replies().some((r) => r.id === id) && Date.now() - from < 5000) await wait(20);
      assert.equal(w.replies().find((r) => r.id === id).result, "taken");
      await look();
      assert.deepEqual(await w.fromPopup({ type: "stop", hub: HUB, folder: A }), { ok: true, stopped: true });
    }
  });
  await t.test("the extension itself draws", () => {
    assert.match(read("../background.js"), /createBackground\(chrome, chrome\.runtime\.connectNative\(HOST\), \{ navigator: globalThis\.navigator, show: true \}\)/);
  });
  await t.test("in Chrome: at the point the page gets the click, also in a page with a strict content policy", async () => {
    const c = await chrome();
    c.pages["/p"] = page("p", "<button style='position:absolute;left:300px;top:200px;width:160px;height:60px' onclick='at.push([event.clientX,event.clientY])'>Press</button>",
      "var at = []");
    const p = await open(c, "/p");
    assert.equal((await c.t.share(p.tab, [c.at.ok])).ok, true);
    assert.ok(await until(() => p.value(HOSTS + " === 1")), "drawn");
    await press(c, "Press");
    const [[x, y]] = await p.value("at");
    await wait(900);   // the pointer glides for 0.7 s
    const shown = await p.inside();
    assert.match(shown.text, /ADE agent is using this tab/);
    assert.ok(Math.abs(shown.x + 7.3 - x) < 1 && Math.abs(shown.y + 3.7 - y) < 1, JSON.stringify([shown, x, y]));
    // the next page has it too, from the start
    c.pages["/p2"] = page("p2", "<h1>two</h1>");
    await p.value(`void (location.href = "/p2")`);
    assert.ok(await until(async () => (await p.value("document.title")) === "p2" && await p.value(HOSTS + " === 1")), "drawn on the next page");
    const next = await p.inside();
    assert.ok(Math.abs(next.x + 7.3 - x) < 1, JSON.stringify(next));
    await c.t.stop();
  });
});

test("overlay_changes_nothing", async (t) => {
  await t.test("hidden before a picture and back after it, also when it is still being drawn", async () => {
    const { w, share, drawn } = drawing();
    await share();
    await go();
    drawn.length = 0;
    await run(w, "picture");
    await go();
    assert.deepEqual(drawn, [["hide"], ["picture"], ["show"]]);
    let made;
    const slow = drawing({}, { draw: () => new Promise((r) => { made = () => r({ result: { objectId: "handle" } }); }) });
    await slow.share();
    await go();
    slow.drawn.length = 0;
    const id = ++nextId;
    slow.w.host({ id, folder: A, hub: HUB, cmd: "picture", args: {} });
    await go();
    assert.deepEqual(slow.drawn, [], "it waits");
    made();
    await go();
    assert.deepEqual([slow.drawn[0], slow.drawn.at(-2), slow.drawn.at(-1)], [["hide"], ["picture"], ["show"]]);
    for (const x of [w, slow.w]) await x.fromPopup({ type: "stop", hub: HUB, folder: A });
  });
  await t.test("in Chrome: clicks go through it, and focus, snapshot and screenshot are the page's own", async () => {
    const c = await chrome();
    // the button lies under the label
    c.pages["/q"] = page("q", "<input id=i autofocus><button id=b style='position:fixed;right:30px;bottom:30px;width:200px;height:30px' onclick='n++'>Under</button>", "var n = 0");
    const p = await open(c, "/q");
    await c.t.share(p.tab, [c.at.ok]);
    assert.ok(await until(() => p.value(HOSTS + " === 1")), "drawn");
    assert.equal(await p.value("document.activeElement.id"), "i");
    assert.equal(await p.value("(() => { const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + 100, r.y + 15).id; })()"), "b");
    const snap = JSON.stringify((await c.t.command("snapshot", {})).result);
    assert.doesNotMatch(snap, /ADE agent/);
    await press(c, "Under");
    assert.equal(await p.value("n"), 1);
    await wait(1100);
    // the border's blue is in what the person sees, and not in the agent's picture
    const blue = (data) => p.value(`(async () => { const i = new Image(); i.src = "data:image/png;base64,${data}"; await i.decode();
      const x = new OffscreenCanvas(i.width, i.height).getContext("2d"); x.drawImage(i, 0, 0); return [...x.getImageData(2, 100, 1, 1).data].join(); })()`);
    assert.equal(await blue(await p.picture()), "43,89,255,255");
    assert.equal(await blue((await c.t.command("screenshot", {})).result.data), "255,255,255,255");
    assert.ok(await until(async () => (await blue(await p.picture())) === "43,89,255,255"), "back after it");
    // a dialog of the page's own, opened later, is below it at the next move
    await p.value("void document.body.append(Object.assign(document.createElement('dialog'), { id: 'd' }))");
    await p.value("void (d.append(b), d.showModal())");
    await press(c, "Under");
    assert.equal(await p.value("n"), 2);
    await c.t.stop();
  });
});

test("overlay_gone_after", async (t) => {
  await t.test("it is taken away before the detach, on each end of the share", async () => {
    for (const end of [(w) => w.fromPopup({ type: "stop", hub: HUB, folder: A }), (w) => w.ev.idle.fire("idle"),
      (w) => w.host({ type: "closed", folder: A, hub: HUB }), (w) => w.ev.portDisconnect.fire()]) {
      const { w, share, drawn, timers } = drawing();
      await share();
      await go();
      drawn.length = 0;
      end(w);
      await go();
      assert.deepEqual(drawn.map((x) => x[0]), ["erase"]);
      const log = w.log.map((e) => e[0] === "sendCommand" ? e[2] : e[0]);
      assert.ok(log.lastIndexOf("Runtime.callFunctionOn") < log.indexOf("detach"));
      assert.equal(timers.size, 0, "and no look is left");
    }
  });
  await t.test("one still being drawn is taken away too", async () => {
    const { w, share, drawn } = drawing({}, { draw: () => new Promise(() => {}) });
    await share();
    await go();
    await w.fromPopup({ type: "stop", hub: HUB, folder: A });
    assert.deepEqual(drawn.map((x) => x[0]), ["draw", "erase"]);
  });
  await t.test("on a page off the folder's list there is none, and it goes when its site is removed", async () => {
    const { w, share, drawn, look } = drawing();
    await share();
    await go();
    drawn.length = 0;
    await w.fromPopup({ type: "remove", hub: HUB, folder: A, origin: OK });
    await look();
    assert.deepEqual(drawn.map((x) => x[0]), ["erase"]);
    drawn.length = 0;
    w.page = "https://evil.test/";
    w.ev.cdpEvent.fire({ tabId: 7 }, "Page.frameNavigated", { frame: { id: "MAIN", url: w.page } });
    await look();
    assert.deepEqual(drawn, []);
    await w.fromPopup({ type: "stop", hub: HUB, folder: A });
  });
  await t.test("in Chrome: it goes from a tab the agent leaves, on Stop, and by itself when nothing is heard any more", async () => {
    const c = await chrome();
    for (const x of ["/r", "/r2"]) c.pages[x] = page(x.slice(1), "<h1>r</h1>");
    const p = await open(c, "/r");
    await c.t.stop();
    await c.t.automation(true);
    await c.t.share(p.tab, [c.at.ok]);
    assert.ok(await until(() => p.value(HOSTS + " === 1")), "drawn");
    const opened = await c.t.command("auto_tabs", { action: "open", url: c.at.ok + "/r2" });
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const q = await look(c, "/r2", opened.result.tab);
    assert.ok(await until(() => q.value(HOSTS + " === 1")), "drawn in the new one");
    assert.equal(await p.value(HOSTS), 0, "gone from the tab it left");
    // the group, by Chrome itself: the opened tab in it, the shared one not
    const groups = () => c.run("chrome.tabGroups.query({})");
    const [group, ...more] = await until(async () => { const g = await groups(); return g.length && g[0].title ? g : null; });
    assert.deepEqual([group.title, group.color, more.length], ["ADE", "blue", 0]);
    assert.equal((await c.run(`chrome.tabs.get(${q.tab})`)).groupId, group.id);
    assert.equal((await c.run(`chrome.tabs.get(${p.tab})`)).groupId, -1);
    await c.t.stop();
    assert.equal(await q.value(HOSTS), 0, "gone on Stop");
    assert.ok(await until(async () => (await groups()).length === 0), "and no group is left");
    // Chrome's own Cancel, or a worker that ended: no word reaches the page
    await c.t.share(p.tab, [c.at.ok]);
    assert.ok(await until(() => p.value(HOSTS + " === 1")), "drawn again");
    await c.run(`t.chrome.debugger.detach({ tabId: ${p.tab} })`);
    assert.equal(await p.value(HOSTS), 1);
    assert.ok(await until(async () => (await p.value(HOSTS)) === 0, 12000), "it takes itself away");
    await c.t.stop();
  });
});

test("listing_says_shown", () => {
  const listing = read("../store/listing.md").replace(/\s+/g, " ");
  const privacy = read("../../docs/privacy.md").replace(/\s+/g, " ");
  for (const [name, text] of Object.entries({ listing, privacy })) {
    assert.match(text, /blue border/i, name);
    assert.match(text, /"ADE agent is using this tab"/, name);
    assert.match(text, /pointer/i, name);
    assert.match(text, /tab group/i, name);
    assert.match(text, /only if you (allow|say yes)|only after you allow/i, name);
    assert.match(text, /the page can (see|tell)/i, name);
  }
  assert.match(listing, /### tabGroups /);
});

// ---- a real Chrome, one for the file; the page as the person has it, read past the extension
const HOSTS = "document.querySelectorAll('[data-ade-browser]').length";
let starting = null;
const chrome = () => (starting = starting || startChrome({ named: true }));
after(async () => { if (starting) { const c = await starting.catch(() => null); if (c) await c.end(); } });
async function until(f, ms = 15000) { for (const end = Date.now() + ms; ;) { const v = await f(); if (v || Date.now() > end) return v; await wait(25); } }
function page(title, body, script = "") {
  return { html: `<!doctype html><title>${title}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src-attr 'unsafe-inline'">
    <body>${body}<script>${script}</script>` };
}
async function open(c, path) { return look(c, path, await c.t.open(c.at.ok + path)); }
async function look(c, path, tab) {
  const { targetInfos } = await c.browser("Target.getTargets");
  const { targetId } = targetInfos.find((x) => x.type === "page" && x.url === c.at.ok + path);
  const { sessionId } = await c.browser("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, params) => c.browser(method, params, sessionId);
  const value = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception));
    return r.result.value;
  };
  // what is in the closed shadow root: its text, and the pointer's place
  async function inside() {
    const { root } = await send("DOM.getDocument", { depth: -1, pierce: true });
    const all = (n) => [n, ...[...(n.children || []), ...(n.shadowRoots || [])].flatMap(all)];
    const host = all(root).find((n) => (n.attributes || []).includes("data-ade-browser"));
    const [shadow] = host.shadowRoots;
    const { object } = await send("DOM.resolveNode", { backendNodeId: shadow.backendNodeId });
    const r = await send("Runtime.callFunctionOn", { objectId: object.objectId, returnByValue: true, functionDeclaration: `function () {
      const b = [...this.children].find((e) => e.style.width === "44px").getBoundingClientRect(); return { text: this.textContent, x: b.x, y: b.y }; }` });
    return r.result.value;
  }
  return { tab, value, inside, picture: async () => (await send("Page.captureScreenshot", { format: "png" })).data };
}
async function press(c, name) {
  const { outline } = (await c.t.command("snapshot", {})).result;
  const [ref] = /\be\d+\b/.exec(outline.split("\n").find((l) => l.includes(`button "${name}"`)));
  const r = await c.t.command("click", { ref });
  assert.equal(r.result, "clicked", JSON.stringify(r));
}

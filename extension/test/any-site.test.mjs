// story BX17: a per-folder "any site" switch in the popup, off by default. Each acceptance criterion is one top-level test.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackground } from "../background.js";
import { createSites } from "../sites.js";
import { createPopup, popupModel, render } from "../popup.js";
import { findChrome, startChrome, wait } from "./chrome/chrome.mjs";
import { QUICK, CHROME_NAV, HUB, WAITING, fakeDocument, fakeDom, findAll, settle, world } from "./fakes.mjs";

const O = "https://example.test";
const EVIL = "https://evil.test";
const KEY = "Input.dispatchKeyEvent";
const FLAG = `|any|${HUB}|projects/a`;
const LIST = `${HUB}|projects/a`;
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

const commands = {
  key: async (ctx) => { await ctx.cdp(KEY, { type: "keyDown", key: "Tab" }); return "pressed"; },
  look: async () => "seen",
  go: async (ctx, args) => { await ctx.cdp("Page.navigate", { url: args.url }); return "went"; },
  may: async (ctx, args) => ctx.allowed(args.url),
};
function setup(opts = {}, mine = { commands, acts: { key: commands.key } }) {
  const sent = [];
  const answer = opts.send || (() => ({}));
  const w = world({ sites: {}, page: EVIL + "/page", ...opts, send: (m, p, wd) => { sent.push([m, p]); return answer(m, p, wd); } });
  const bg = createBackground(w.chrome, w.port, { ...QUICK, navigator: CHROME_NAV, ...mine });
  w.host(WAITING);
  return { w, bg, sent, share: () => bg.share(7, HUB, "projects/a", "K7Q2") };
}
const popup = (w, msg) => w.fromPopup(msg);
const any = (w, on, more = {}) => popup(w, { type: "any_site", hub: HUB, folder: "projects/a", on, ...more });
const state = (w) => popup(w, { type: "state" });
let nextId = 9000;
async function run(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd, args });
  await settle(30);
  return w.replies().find((r) => r.id === id);
}
const rules = (w) => [...w.rules.values()];

test("any_site_off_by_default", async (t) => {
  await t.test("nothing stored: the view says off, and an unlisted site is not shared", async () => {
    const { w, share } = setup();
    assert.deepEqual((await state(w)).waiting.map((e) => e.anySite), [false, false]);
    const r = await share();
    assert.equal(r.ok, false);
    assert.match(r.error, /^site not allowed: /);
    assert.deepEqual(w.calls("attach"), []);
  });
  await t.test("only a stored true is on", async () => {
    for (const v of [false, "true", 1, {}, [], null]) {
      const { w, share } = setup({ sites: { [FLAG]: v } });
      assert.equal((await share()).ok, false, JSON.stringify(v));
      assert.equal(await createSites(w.chrome.storage.local).anySite(HUB, "projects/a"), false, JSON.stringify(v));
    }
  });
  await t.test("a flag that can't be read is off", async () => {
    const { w, share } = setup({ sites: { [FLAG]: true } });
    w.chrome.storage.local.get = async () => { throw new Error("storage broke"); };
    assert.equal((await share()).ok, false);
    assert.deepEqual(w.calls("attach"), []);
  });
});

test("any_site_only_from_popup", async (t) => {
  await t.test("the popup switches it on and off for a waiting folder", async () => {
    const { w } = setup();
    assert.deepEqual(await any(w, true), { ok: true });
    assert.equal(w.store.get(FLAG), true);
    assert.equal((await state(w)).waiting[0].anySite, true);
    assert.deepEqual(await any(w, false), { ok: true });
    assert.equal(w.store.has(FLAG), false);
  });
  await t.test("not for a folder no session waits on, and only with a boolean", async () => {
    const { w } = setup();
    for (const r of [await any(w, true, { folder: "projects/z" }), await any(w, true, { hub: "ffffffffffff" }),
      await any(w, "true"), await any(w, 1), await any(w, undefined)]) assert.equal(r.ok, false);
    assert.deepEqual([...w.store.keys()], []);
  });
  await t.test("not from the host, a page or another extension", async () => {
    const { w } = setup();
    const msg = { type: "any_site", hub: HUB, folder: "projects/a", on: true };
    w.host(msg);
    const url = w.chrome.runtime.getURL("popup.html");
    for (const sender of [{ id: "other", url }, { id: w.chrome.runtime.id, url, tab: { id: 7 } },
      { id: w.chrome.runtime.id, url: EVIL + "/popup.html" }]) w.ev.message.fire(msg, sender, () => {});
    await settle();
    assert.deepEqual([...w.store.keys()], []);
  });
});

test("any_site_per_folder", async () => {
  const { w, bg } = setup();
  const sites = createSites(w.chrome.storage.local);
  await sites.setAnySite(HUB, "projects/a", true);
  assert.equal(await sites.allowed(HUB, "projects/a", EVIL), true);
  assert.equal(await sites.allowed(HUB, "ops/b", EVIL), false, "another folder");
  assert.equal(await sites.allowed("ffffffffffff", "projects/a", EVIL), false, "the same folder in another hub");
  assert.deepEqual(await sites.list(HUB, "projects/a"), [], "the list is as it was");
  assert.deepEqual([...w.store.keys()], [FLAG]);
  assert.equal((await bg.share(7, HUB, "ops/b", "M3X9")).ok, false);
  await assert.rejects(sites.setAnySite(HUB, "projects/a", "yes"));
  await assert.rejects(sites.setAnySite("a|b", "projects/a", true));
});

test("any_site_lifts_the_list", async (t) => {
  await t.test("an unlisted site is shared, read and navigated, and the popup doesn't say paused", async () => {
    const { w, sent, share } = setup({ sites: { [FLAG]: true } });
    assert.deepEqual(await share(), { ok: true });
    const s = (await state(w)).shared;
    assert.deepEqual([s.origin, s.anySite, s.paused], [EVIL, true, false]);
    assert.equal((await run(w, "look")).ok, true);
    assert.equal((await run(w, "go", { url: "http://other.test/x" })).ok, true);
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigate").map(([, p]) => p.url), ["http://other.test/x"]);
    assert.equal((await run(w, "may", { url: "https://third.test/a" })).result, true);
  });
  await t.test("other schemes are still refused", async () => {
    for (const page of ["chrome://settings/", "file:///etc/hosts", "data:text/html,hi", "about:blank"]) {
      const { w, share } = setup({ sites: { [FLAG]: true }, page });
      assert.equal((await share()).ok, false, page);
      assert.deepEqual(w.calls("attach"), [], page);
    }
    const { w, sent, share } = setup({ sites: { [FLAG]: true } });
    await share();
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "data:text/html,hi", "chrome://settings/"]) {
      assert.equal((await run(w, "go", { url })).ok, false, url);
      assert.equal((await run(w, "may", { url })).result, false, url);
    }
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigate"), []);
  });
  await t.test("a page that fails to load is left where it is: no going back, nothing told", async () => {
    const { w, sent, share } = setup({ sites: { [FLAG]: true } });
    await share();
    w.page = "https://no-such.test/";
    w.frame = "chrome-error://chromewebdata/";
    w.cdpEvent("Page.frameNavigated", { frame: { id: "MAIN", url: w.frame, unreachableUrl: w.page } });
    await settle(30);
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigateToHistoryEntry"), []);
    assert.doesNotMatch((await run(w, "look")).error || "", /would have left/);
  });
});

test("any_site_browser_rules", async (t) => {
  await t.test("no rules during the share or an act", async () => {
    const { w, share } = setup({ sites: { [FLAG]: true, [LIST]: [O] } });
    await share();
    assert.deepEqual(rules(w), []);
    assert.equal((await run(w, "key")).ok, true);
    assert.deepEqual(rules(w), []);
  });
  await t.test("a tab the shared page opens during an act is still closed; the person's own is left", async () => {
    const { w, share } = setup({ sites: { [FLAG]: true } });
    await share();
    await run(w, "key");
    w.openTab({ id: 41, openerTabId: 7 });
    w.openTab({ id: 42 });
    await settle();
    assert.deepEqual(w.calls("tabs.remove").map((c) => c[1]).filter((id) => id === 41 || id === 42), [41]);
    assert.deepEqual(rules(w), []);
  });
});

test("any_site_off_takes_effect_now", async (t) => {
  await t.test("off: the rules come back, the unlisted page pauses and commands are refused; on again: gone", async () => {
    const { w, share } = setup({ sites: { [FLAG]: true, [LIST]: [O] } });
    await share();
    assert.deepEqual(await any(w, false), { ok: true });
    assert.deepEqual(rules(w).map((r) => r.action.type), ["block", "allow"]);
    assert.equal((await state(w)).shared.paused, true);
    const r = await run(w, "look");
    assert.equal(r.ok, false);
    assert.match(r.error, /^site not allowed: /);
    assert.deepEqual(await any(w, true), { ok: true });
    assert.deepEqual(rules(w), []);
    assert.equal((await run(w, "look")).ok, true);
  });
  await t.test("the rules can't be written: the share ends", async () => {
    const { w, bg, share } = setup({ sites: { [FLAG]: true } });
    await share();
    w.chrome.declarativeNetRequest.updateSessionRules = async () => { throw new Error("no"); };
    await any(w, false);
    await settle();
    assert.equal(bg.state().shared, null);
  });
});

// one link, or one field, with a box; the shipped fixed functions run against it
const BOX = [10, 10, 110, 50];
async function acts(dom) {
  const s = setup({ sites: { [FLAG]: true }, page: O + "/page", send: dom.answer }, {});   // the shipped commands
  assert.deepEqual(await s.share(), { ok: true });
  const snap = await run(s.w, "snapshot");
  const ref = /\[ref=(e[0-9]+)\]/.exec(snap.result.outline)[1];
  return { w: s.w, ref };
}
function linkPage(attrs) {
  const dom = fakeDom();
  dom.item("link", "Next", dom.add(dom.body, "a", attrs, { box: BOX }));
  return dom;
}

test("any_site_other_guards_stay", async (t) => {
  await t.test("the share code, Stop and idle", async () => {
    const { w, bg, share } = setup({ sites: { [FLAG]: true } });
    assert.equal((await bg.share(7, HUB, "projects/a", "NOPE")).ok, false);
    assert.deepEqual(w.calls("attach"), []);
    for (const end of [() => popup(w, { type: "stop" }), async () => w.ev.idle.fire("idle"), async () => w.ev.idle.fire("locked")]) {
      assert.deepEqual(await share(), { ok: true });
      await end();
      await settle();
      assert.equal(bg.state().shared, null);
    }
  });
  await t.test("an unlisted link is clicked; a new-tab link and a javascript: link are not", async () => {
    for (const [attrs, ok] of [[{ href: EVIL + "/x" }, true], [{ href: EVIL + "/x", target: "_blank" }, false], [{ href: "javascript:alert(1)" }, false]]) {
      const { w, ref } = await acts(linkPage(attrs));
      const r = await run(w, "click", { ref });
      assert.equal(r.ok, ok, JSON.stringify([attrs, r]));
    }
  });
  await t.test("nothing is typed into a password field", async () => {
    const dom = fakeDom();
    dom.item("textbox", "Password", dom.add(dom.body, "input", { type: "password" }, { box: BOX }));
    const { w, ref } = await acts(dom);
    assert.deepEqual(await run(w, "type", { ref, text: "hunter2" }), { id: nextId, ok: false, error: "the person types passwords" });
    assert.ok(!JSON.stringify(w.commandCalls()).includes("hunter2"));
  });
});

test("any_site_popup", async (t) => {
  const waiting = (more) => ({ shared: null, waiting: [{ folder: "projects/a", hub: HUB, hubName: "laptop", code: "K7Q2", sites: [], ...more }] });
  const sharedState = (more) => ({ shared: { folder: "projects/a", hub: HUB, origin: O, sites: [O], paused: false, ...more }, waiting: [] });
  const draw = (s) => {
    const doc = fakeDocument(), root = doc.createElement("main"), asked = [];
    const note = (name) => (...a) => asked.push([name, ...a]);
    render(doc, root, popupModel(s, O), { share: note("share"), stop: note("stop"), allow: note("allow"), allowAndShare: note("allowAndShare"), remove: note("remove"), anySite: note("anySite") });
    return { root, asked, buttons: findAll(root, "button") };
  };
  await t.test("waiting, off: share is as before, and a button switches any site on", () => {
    const { buttons, asked, root } = draw(waiting({ anySite: false }));
    assert.match(buttons[0].textContent, /^Allow https:\/\/example\.test for projects\/a and share this tab/);
    assert.match(buttons[1].textContent, /^Allow any site for projects\/aHub: laptop$/);
    assert.match(root.textContent, /including ones you are signed in to/);
    buttons[1].click();
    assert.deepEqual(asked, [["anySite", HUB, "projects/a", true]]);
  });
  await t.test("waiting, on: an unlisted tab is shared by the plain button, and the popup says it is on", () => {
    const { buttons, asked, root } = draw(waiting({ anySite: true }));
    assert.match(buttons[0].textContent, /^Share this tab with projects\/a/);
    assert.equal(buttons[0].attrs.disabled, undefined);
    assert.match(root.textContent, /Any site is on for projects\/a/);
    buttons[1].click();
    assert.equal(buttons[1].textContent, "Turn off any site for projects/aHub: laptop");
    assert.deepEqual(asked, [["anySite", HUB, "projects/a", false]]);
  });
  await t.test("shared: off offers it; on says so instead of 'only these sites'", () => {
    const off = draw(sharedState({ anySite: false }));
    assert.deepEqual(off.buttons.map((b) => b.textContent), ["Remove " + O, "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
    assert.match(off.root.textContent, /This tab can open only these sites/);
    const on = draw(sharedState({ anySite: true }));
    assert.deepEqual(on.buttons.map((b) => b.textContent), ["Remove " + O, "Turn off any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
    assert.match(on.root.textContent, /Any site is on: this tab can open any website, including ones you are signed in to\./);
    assert.doesNotMatch(on.root.textContent, /only these sites/);
    on.buttons[1].click();
    assert.deepEqual(on.asked, [["anySite", HUB, "projects/a", false]]);
  });
  await t.test("the button reaches the background, and a refusal is shown", async () => {
    const { w } = setup();
    const doc = fakeDocument(), root = doc.createElement("main");
    w.chrome.runtime.sendMessage = async (m) => popup(w, m);
    await createPopup({ chrome: w.chrome, document: doc, root });
    findAll(root, "button").find((b) => b.textContent.startsWith("Allow any site for projects/a")).click();
    await settle(30);
    assert.equal(w.store.get(FLAG), true);
    assert.match(root.textContent, /Any site is on for projects\/a/);
    w.host({ type: "waiting", entries: [] });
    findAll(root, "button").find((b) => b.textContent.startsWith("Turn off any site")).click();
    await settle(30);
    assert.match(root.textContent, /no agent session is waiting for that folder/);
  });
});

test("any_site_words", () => {
  const flat = (p) => read(p).replace(/\s+/g, " ");
  const listing = flat("../store/listing.md"), privacy = flat("../../docs/privacy.md");
  for (const [name, text] of [["listing", listing], ["privacy", privacy]]) {
    assert.match(text, /any site/i, name);
    assert.match(text, /off until you switch it on/i, name);
    assert.match(text, /signed in/i, name);
  }
  assert.match(privacy, /which folders you switched "any site" on for/);
  const part = (name) => listing.split(`### ${name} `)[1].split(" ##")[0];
  for (const name of ["debugger", "storage", "declarativeNetRequest"]) assert.match(part(name), /any site/i, name);
});

let starting = null;
after(async () => { if (starting) { const c = await starting.catch(() => null); if (c) await c.end(); } });

test("any_site_in_chrome", async () => {
  findChrome();
  const c = await (starting = startChrome());
  const before = await c.t.tabs();
  const evilHits = () => c.hits.filter((h) => h.split(" ")[1].startsWith(new URL(c.at.evil).host));
  const until = async (f) => { for (const end = Date.now() + 8000; ;) { const v = await f(); if (v || Date.now() > end) return v; await wait(25); } };
  const open = (markup) => { c.pages["/page"] = { html: `<!doctype html><title>shared</title><body>${markup}` }; return c.t.open(c.at.ok + "/page"); };
  const link = (target) => `<a id="t" ${target} href="${c.at.evil}/x">Go</a>`;
  try {
    let tab = await open(link(""));
    assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
    assert.deepEqual(await c.t.anySite(true), { ok: true });
    assert.deepEqual(await c.t.rules(), []);
    c.hits.length = 0;
    await c.t.act(tab, "#t");
    assert.ok(await until(() => evilHits().length > 0), "on: the unlisted site loads");
    assert.equal((await c.t.command("snapshot", {})).ok, true, "and is read");
    await c.t.stop();

    tab = await open(link('target="_blank"'));
    assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
    const had = await c.t.tabs();
    await c.t.act(tab, "#t");
    await wait(700);
    assert.deepEqual(await c.t.tabs(), had, "a tab the page opens is closed");
    await c.t.stop();

    tab = await open(link(""));
    assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
    assert.deepEqual(await c.t.anySite(false), { ok: true });
    c.hits.length = 0;
    await c.t.act(tab, "#t");
    await wait(700);
    assert.deepEqual(evilHits(), [], "off: stopped");
  } finally {
    await c.t.anySite(false);
    await c.t.stop();
    for (const id of await c.t.tabs()) if (!before.includes(id)) await c.run(`chrome.tabs.remove(${id}).catch(() => {})`);
  }
});

// story BX19: a per-folder "automation mode" switch in the popup, off by default. Each acceptance criterion is one
// top-level test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackground } from "../background.js";
import { createSites } from "../sites.js";
import { popupModel, render } from "../popup.js";
import { QUICK, CHROME_NAV, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

const EVIL = "https://evil.test";
const OTHER = "https://other.test";
const KEY = "Input.dispatchKeyEvent";
const FLAG = `|auto|${HUB}|projects/a`;
const ON = { [FLAG]: true };
const OFF_ERROR = "automation mode is off for this folder; the person switches it on in the ADE Browser popup";

const commands = {
  key: async (ctx) => { await ctx.cdp(KEY, { type: "keyDown", key: "Tab" }); return "pressed"; },
  look: async () => "seen",
  go: async (ctx, args) => { await ctx.cdp("Page.navigate", { url: args.url }); return "went"; },
};
function setup(opts = {}, mine = { commands, acts: { key: commands.key } }) {
  const sent = [];
  const answer = opts.send || (() => ({}));
  const w = world({ sites: {}, page: EVIL + "/page", ...opts, send: (m, p, wd) => { sent.push([m, p]); return answer(m, p, wd); } });
  const bg = createBackground(w.chrome, w.port, { ...QUICK, navigator: CHROME_NAV, ...mine });
  w.host(WAITING);
  return { w, bg, sent, share: () => bg.share(7, HUB, "projects/a", "K7Q2") };
}
const auto = (w, on, more = {}) => w.fromPopup({ type: "automation", hub: HUB, folder: "projects/a", on, ...more });
const state = (w) => w.fromPopup({ type: "state" });
let nextId = 9500;
async function run(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd, args });
  await settle(60);
  return w.replies().find((r) => r.id === id);
}
const tabs = (w, args) => run(w, "auto_tabs", args);

test("automation_off_by_default", async (t) => {
  await t.test("nothing stored: off, and every auto_ command is refused with no call", async () => {
    const { w, share } = setup({ sites: { [`${HUB}|projects/a`]: [EVIL] } });
    assert.deepEqual((await state(w)).waiting.map((e) => e.automation), [false, false]);
    assert.equal((await share()).ok, true);
    await settle(30);
    const before = w.commandCalls().length;
    for (const cmd of ["auto_look", "auto_key", "auto_go", "auto_tabs"]) {
      assert.equal((await run(w, cmd, { action: "open", url: OTHER, tab: 7 })).error, OFF_ERROR, cmd);
    }
    assert.equal(w.commandCalls().length, before);
    assert.deepEqual(w.calls("tabs.create"), []);
  });
  await t.test("only a stored true is on", async () => {
    for (const v of [false, "true", 1, {}, [], null]) {
      const { w } = setup({ sites: { [FLAG]: v } });
      assert.equal(await createSites(w.chrome.storage.local).automation(HUB, "projects/a"), false, JSON.stringify(v));
    }
  });
});

test("automation_only_from_popup", async (t) => {
  await t.test("the popup switches it on and off", async () => {
    const { w } = setup();
    assert.equal((await auto(w, true)).ok, true);
    assert.equal(w.store.get(FLAG), true);
    assert.equal((await auto(w, false)).ok, true);
    assert.equal(w.store.has(FLAG), false);
  });
  await t.test("not the host, a page, a tab or another extension", async () => {
    const { w } = setup();
    const msg = { type: "automation", hub: HUB, folder: "projects/a", on: true };
    w.host(msg);
    for (const sender of [{ id: "other", url: w.popupSender.url }, { ...w.popupSender, tab: { id: 7 } },
      { id: w.popupSender.id, url: "https://evil.test/popup.html" }]) await w.message(msg, sender);
    await settle(30);
    assert.equal(w.store.has(FLAG), false);
  });
  await t.test("only for a folder a session is waiting on, and only true or false", async () => {
    const { w } = setup();
    assert.equal((await auto(w, true, { folder: "projects/nobody" })).ok, false);
    assert.equal((await auto(w, "yes")).ok, false);
    assert.equal(w.store.has(FLAG), false);
  });
});

test("automation_per_folder", async () => {
  const { w } = setup({ sites: ON });
  const s = createSites(w.chrome.storage.local);
  assert.equal(await s.automation(HUB, "projects/a"), true);
  assert.equal(await s.automation(HUB, "projects/b"), false);
  assert.equal(await s.automation("ba9876543210", "projects/a"), false);
  assert.equal(await s.allowed(HUB, "projects/b", EVIL), false);
});

test("automation_any_site", async (t) => {
  await t.test("any http or https site is allowed, with no rule", async () => {
    const { w, share, sent } = setup({ sites: ON });
    assert.equal((await share()).ok, true);
    assert.equal(w.rules.size, 0);
    assert.equal((await run(w, "auto_go", { url: OTHER + "/x" })).result, "went");
    assert.ok(sent.some(([m]) => m === "Page.navigate"));
  });
  await t.test("another scheme is not", async () => {
    const { w, share, sent } = setup({ sites: ON });
    await share();
    for (const url of ["file:///etc/passwd", "chrome://settings", "data:text/html,x", "javascript:1"]) {
      assert.equal((await run(w, "auto_go", { url })).ok, false, url);
    }
    assert.ok(!sent.some(([m]) => m === "Page.navigate"));
  });
});

test("automation_no_idle_stop", async (t) => {
  for (const [sites, stays] of [[ON, true], [{ [`${HUB}|projects/a`]: [EVIL] }, false]]) {
    await t.test(stays ? "with the switch the share stays" : "without it the share ends", async () => {
      const { w, share, bg } = setup({ sites });
      await share();
      for (const s of ["idle", "locked"]) w.ev.idle.fire(s);
      await settle(30);
      assert.equal(bg.state().shared !== null, stays);
    });
  }
});

test("automation_tabs", async (t) => {
  await t.test("open, list, switch and close its own tabs", async () => {
    const { w, share } = setup({ sites: ON });
    await share();
    const opened = (await tabs(w, { action: "open", url: OTHER + "/a" })).result;
    assert.equal(opened.tab, 8);
    assert.deepEqual(w.calls("tabs.create").map((c) => c[1].url), [OTHER + "/a"]);
    assert.deepEqual(w.calls("attach").map((c) => c[1]), [7, 8]);
    assert.deepEqual(w.calls("detach").map((c) => c[1]), [7]);
    let list = (await tabs(w, { action: "list" })).result.tabs;
    assert.deepEqual(list.map((x) => [x.tab, x.current]), [[7, false], [8, true]]);
    assert.equal((await run(w, "auto_key")).result, "pressed");
    assert.deepEqual(w.calls("sendCommand").filter((c) => c[2] === KEY).map((c) => c[1]), [8]);
    assert.equal((await tabs(w, { action: "switch", tab: 7 })).ok, true);
    list = (await tabs(w, { action: "list" })).result.tabs;
    assert.deepEqual(list.map((x) => [x.tab, x.current]), [[7, true], [8, false]]);
    assert.equal((await tabs(w, { action: "close", tab: 7 })).ok, true);
    assert.deepEqual(w.calls("tabs.remove").map((c) => c[1]), [7]);
    list = (await tabs(w, { action: "list" })).result.tabs;
    assert.deepEqual(list.map((x) => [x.tab, x.current]), [[8, true]]);
  });
  await t.test("never a tab of the person's, and not the last one", async () => {
    const { w, share } = setup({ sites: ON });
    w.tabs.push(99);
    await share();
    for (const action of ["switch", "close"]) {
      assert.equal((await tabs(w, { action, tab: 99 })).error, "no such tab of yours", action);
    }
    assert.equal((await tabs(w, { action: "close", tab: 7 })).error, "that is the only tab; it stays open");
    assert.deepEqual(w.calls("tabs.remove"), []);
    assert.deepEqual(w.calls("attach").map((c) => c[1]), [7]);
  });
  await t.test("only an http or https address is opened", async () => {
    const { w, share } = setup({ sites: ON });
    await share();
    for (const url of ["file:///etc/passwd", "chrome://settings", "about:blank", 5]) {
      assert.equal((await tabs(w, { action: "open", url })).error, "that address is not an http or https page");
    }
    assert.deepEqual(w.calls("tabs.create"), []);
  });
  await t.test("a tab the person closes leaves the list; closing the current one ends the share", async () => {
    const { w, share, bg } = setup({ sites: ON });
    await share();
    await tabs(w, { action: "open", url: OTHER });
    w.ev.removed.fire(7);
    assert.deepEqual((await tabs(w, { action: "list" })).result.tabs.map((x) => x.tab), [8]);
    w.ev.removed.fire(8);
    await settle(30);
    assert.equal(bg.state().shared, null);
  });
});

test("automation_stop", async (t) => {
  await t.test("Stop detaches the current tab, answers what is pending and switches it off", async () => {
    const { w, share, bg } = setup({ sites: ON, send: () => new Promise(() => {}) });
    await share();
    await tabs(w, { action: "open", url: OTHER });
    const id = ++nextId;
    w.host({ id, folder: "projects/a", hub: HUB, cmd: "auto_key", args: {} });
    await settle(30);
    assert.equal((await w.fromPopup({ type: "stop" })).ok, true);
    assert.equal(bg.state().shared, null);
    assert.equal(w.calls("detach").at(-1)[1], 8);
    assert.equal(w.replies().find((r) => r.id === id).ok, false);
    assert.equal(w.store.has(FLAG), false);
  });
  await t.test("the debugging bar's Cancel and switching it off end it too", async () => {
    for (const end of [(w) => w.ev.detach.fire({ tabId: 7 }, "canceled_by_user"), (w) => auto(w, false)]) {
      const { w, share, bg } = setup({ sites: ON });
      await share();
      await end(w);
      await settle(30);
      assert.equal(bg.state().shared, null);
      assert.equal(w.store.has(FLAG), false);
    }
  });
  await t.test("the agent's session ending keeps the switch", async () => {
    const { w, share, bg } = setup({ sites: ON });
    await share();
    w.host({ type: "closed", folder: "projects/a", hub: HUB });
    await settle(30);
    assert.equal(bg.state().shared, null);
    assert.equal(w.store.get(FLAG), true);
  });
  await t.test("Stop while a tab is being opened leaves nothing attached", async () => {
    const { w, share, bg } = setup({ sites: ON });
    await share();
    let release;
    w.chrome.tabs.create = () => new Promise((resolve) => { release = () => resolve({ id: 8 }); });
    const id = ++nextId;
    w.host({ id, folder: "projects/a", hub: HUB, cmd: "auto_tabs", args: { action: "open", url: OTHER } });
    await settle(30);
    await w.fromPopup({ type: "stop" });
    release();
    await settle(30);
    assert.equal(bg.state().shared, null);
    assert.deepEqual(w.calls("attach").map((c) => c[1]), [7]);
    assert.equal(w.replies().find((r) => r.id === id).ok, false);
  });
});

test("automation_no_passwords", async (t) => {
  // the real press_key, on a page whose focus the fixed function reports as `kind`
  const page = (kind) => (method) => {
    if (method === "Accessibility.getFullAXTree") return { nodes: [{ backendDOMNodeId: 1 }] };
    if (method === "DOM.resolveNode") return { object: { objectId: "doc" } };
    if (method === "DOM.describeNode") return { node: { nodeName: "#document", backendNodeId: 1, children: [] } };
    if (method === "Runtime.callFunctionOn") return { result: { value: kind } };
    return {};
  };
  for (const kind of ["password", "secret-field", "other-frame", undefined]) {
    await t.test(`no single key into ${kind}`, async () => {
      for (const key of ["a", " "]) {
        const { w, share, sent } = setup({ sites: ON, send: page(kind) }, {});
        await share();
        assert.equal((await run(w, "auto_press_key", { key })).ok, false, key);
        assert.ok(!sent.some(([m]) => m === KEY), key);
      }
    });
  }
  await t.test("an ordinary field and the page itself take keys", async () => {
    for (const kind of ["ok", "none", "moved"]) {
      const { w, share, sent } = setup({ sites: ON, send: page(kind) }, {});
      await share();
      assert.equal((await run(w, "auto_press_key", { key: "a" })).result, "pressed", kind);
      assert.ok(sent.some(([m]) => m === KEY), kind);
    }
  });
});

test("automation_popup", async () => {
  const base = { folder: "projects/a", hub: HUB, hubName: "h", code: "K7Q2", sites: [], anySite: false };
  const draw = (state) => {
    const doc = fakeDocument();
    const root = doc.createElement("div");
    const calls = [];
    const none = () => {};
    render(doc, root, popupModel(state, EVIL), { share: none, stop: none, allow: none, allowAndShare: none, remove: none,
      anySite: none, automation: (...a) => calls.push(a) });
    const buttons = findAll(root, "button");
    const text = findAll(root, "p").map((p) => p.textContent).join("\n");
    return { buttons, text, calls, button: (label) => buttons.find((b) => [b.textContent, ...b.children.map((c) => c.textContent)].includes(label)) };
  };
  const off = draw({ waiting: [{ ...base, automation: false }] });
  assert.ok(off.button("Turn on automation mode for projects/a"));
  assert.doesNotMatch(off.text, /without asking/);
  const on = draw({ shared: { ...base, origin: EVIL, automation: true } });
  assert.ok(on.button("Turn off automation mode for projects/a"));
  assert.match(on.text, /Automation mode is on for projects\/a: the agent opens and uses its own tabs on any website, signed in as you, without asking\. It does not stop when you are away\. Stop ends it\./);
});

test("automation_stop_always_off", async (t) => {
  await t.test("Stop while the share is still starting switches it off", async () => {
    const { w, share, bg } = setup({ sites: ON });
    w.holdStorage = true;   // the site check: the folder's switch is not read yet
    const sharing = share();
    await settle(30);
    const stopping = w.fromPopup({ type: "stop" });
    await settle(30);
    w.heldStorage.shift()();
    assert.equal((await stopping).ok, true);
    assert.equal((await sharing).ok, false);
    assert.equal(bg.state().shared, null);
    await settle(30);
    assert.equal(w.store.has(FLAG), false);
  });
  await t.test("a removal that fails still leaves it off, also for the worker after this one", async () => {
    const { w, share } = setup({ sites: ON });
    await share();
    w.chrome.storage.local.remove = async () => { throw new Error("disk"); };
    assert.equal((await w.fromPopup({ type: "stop" })).ok, true);
    await settle(30);
    assert.equal(await createSites(w.chrome.storage.local).automation(HUB, "projects/a"), false);
  });
  await t.test("storage that takes no writes at all: this worker reads it as off", async () => {
    const { w, share } = setup({ sites: ON });
    await share();
    w.chrome.storage.local.remove = w.chrome.storage.local.set = async () => { throw new Error("disk"); };
    assert.equal((await w.fromPopup({ type: "stop" })).ok, true);
    assert.equal((await state(w)).waiting[0].automation, false);
    assert.equal((await share()).ok, false);   // EVIL is on no list, and the switch no longer opens it
  });
});

test("automation_off_without_a_session", async (t) => {
  await t.test("the popup lists it and switches it off with no session waiting", async () => {
    const { w } = setup({ sites: ON });
    w.host({ type: "waiting", entries: [] });
    await settle(30);
    const view = await state(w);
    assert.deepEqual(view.automating, [{ hub: HUB, folder: "projects/a" }]);
    const model = popupModel(view, EVIL);
    const doc = fakeDocument();
    const root = doc.createElement("div");
    const calls = [];
    const none = () => {};
    render(doc, root, model, { share: none, stop: none, allow: none, allowAndShare: none, remove: none, anySite: none,
      automation: (...a) => calls.push(a) });
    assert.ok(findAll(root, "button").some((b) => b.children.some((c) => c.textContent === "Turn off automation mode for projects/a")));
    assert.equal((await auto(w, false)).ok, true);
    assert.equal(w.store.has(FLAG), false);
    assert.deepEqual((await state(w)).automating, []);
  });
  await t.test("switching it on still needs a session", async () => {
    const { w } = setup();
    w.host({ type: "waiting", entries: [] });
    assert.equal((await auto(w, true)).ok, false);
    assert.equal(w.store.has(FLAG), false);
  });
});

test("automation_popup_no_only_these_sites", () => {
  const sh = { folder: "projects/a", hub: HUB, sites: [EVIL], origin: EVIL };
  assert.equal(popupModel({ shared: { ...sh, automation: true } }).shared.only, "");
  assert.notEqual(popupModel({ shared: { ...sh, automation: false } }).shared.only, "");
});

test("automation_share_adds_no_site", () => {
  const base = { folder: "projects/a", hub: HUB, hubName: "h", code: "K7Q2", sites: [], anySite: false };
  const click = (automation) => {
    const doc = fakeDocument();
    const root = doc.createElement("div");
    const calls = [];
    const note = (name) => () => calls.push(name);
    const model = popupModel({ waiting: [{ ...base, automation }] }, EVIL);
    render(doc, root, model, { share: note("share"), stop: note("stop"), allow: note("allow"), allowAndShare: note("allowAndShare"),
      remove: note("remove"), anySite: note("anySite"), automation: note("automation") });
    const b = findAll(root, "button").find((x) => x.children.some((c) => /this tab/i.test(c.textContent)));
    b.click();
    return { item: model.items[0], calls };
  };
  // while automating, sharing is only sharing: nothing goes on the folder's list
  const on = click(true);
  assert.equal(on.item.allow, "");
  assert.deepEqual(on.calls, ["share"]);
  const off = click(false);
  assert.deepEqual(off.calls, ["allowAndShare"]);
});

test("connects_at_browser_start", () => {
  assert.match(readFileSync(new URL("../background.js", import.meta.url), "utf8"),
    /chrome\.runtime\.onStartup\.addListener\(/);
});

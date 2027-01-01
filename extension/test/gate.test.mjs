// story BX12, AC5 and AC7 to AC10 on the fakes: when the gate's rules are set, changed and cleared, and what the agent
// is told. gate-chrome.test.mjs checks in a real Chrome that the rules stop the requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackground } from "../background.js";
import { rulesFor } from "../gate.js";
import { popupModel } from "../popup.js";
import { CHROME_NAV, HUB, WAITING, settle, world } from "./fakes.mjs";

const O = "https://example.test";
const EVIL = "https://evil.test/x";
const LEFT = "that would have left the allowed sites";
const KEY = "Input.dispatchKeyEvent";
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

// timers the test runs itself: tick(ms) runs those set for exactly ms. The short waits (100 ms: for a move to begin after
// an act, and between tries) run by themselves unless `hold` is set
function clock() {
  const timers = [];
  const time = {
    timers, hold: false,
    setTimeout: (f, ms) => { const x = { f, ms, on: true }; if (ms === 100 && !time.hold) queueMicrotask(() => { if (x.on) f(); }); else timers.push(x); return x; },
    clearTimeout: (x) => { if (x) x.on = false; },
    tick: async (ms) => { for (const x of timers.splice(0)) { if (x.on && x.ms === ms) x.f(); else if (x.on) timers.push(x); } await settle(); },
    waiting: (ms) => timers.filter((x) => x.on && x.ms === ms).length,
  };
  return time;
}
const key = async (ctx) => { await ctx.cdp(KEY, { type: "keyDown", key: "Tab" }); return "pressed"; };
const look = async () => "seen";
async function setup(opts = {}) {
  const w = world({ send: () => ({}), ...opts });
  const time = clock();
  const commands = { key, look, ...opts.commands };
  const b = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands, acts: { key, ...opts.commands }, setTimeout: time.setTimeout, clearTimeout: time.clearTimeout });
  w.ev.portMessage.fire(WAITING);
  await settle();
  return { w, b, time, share: () => b.share(7, HUB, "projects/a", "K7Q2") };
}
async function shared(opts) {
  const s = await setup(opts);
  assert.deepEqual(await s.share(), { ok: true });
  return s;
}
let lastId = 0;
async function send(w, cmd) { const id = ++lastId; w.ev.portMessage.fire({ id, folder: "projects/a", hub: HUB, cmd }); await settle(); return id; }
const answer = (w, id) => w.replies().find((m) => m.id === id);
const rules = (w) => [...w.rules.values()];
const blocks = (w) => rules(w).filter((r) => r.action.type === "block").map((r) => r.condition);
const allowed = (w) => rules(w).filter((r) => r.action.type === "allow").map((r) => r.condition.urlFilter);
const inputs = (w) => w.calls("sendCommand").filter((c) => c[2].startsWith("Input."));
// the shared tab is refused an address: Chrome commits its error page there, a new entry after the page it left
function blocked(w, url = EVIL) {
  w.earlier = w.page;
  w.page = url;
  w.frame = "chrome-error://chromewebdata/";
  w.cdpEvent("Page.frameNavigated", { frame: { id: "MAIN", url: w.frame, unreachableUrl: url } });
}
const TYPES = ["main_frame", "ping"];

test("gate_exact_origins", async (t) => {
  await t.test("the shared tab may open only the folder's exact origins", () => {
    assert.deepEqual(rulesFor({ tabId: 7, children: [], others: null, origins: [O, "http://localhost:8080"] }), [
      { id: 1, priority: 1, action: { type: "block" }, condition: { tabIds: [7], resourceTypes: TYPES } },
      { id: 2, priority: 2, action: { type: "allow" }, condition: { urlFilter: "|https://example.test/", resourceTypes: TYPES } },
      { id: 3, priority: 2, action: { type: "allow" }, condition: { urlFilter: "|http://localhost:8080/", resourceTypes: TYPES } },
    ]);
  });
  await t.test("while new tabs are held, every tab but the person's is blocked too", () => {
    const made = rulesFor({ tabId: 7, children: [9], others: [3], origins: [] });
    assert.deepEqual(made.map((r) => r.condition), [{ tabIds: [7, 9], resourceTypes: TYPES }, { excludedTabIds: [3, -1], resourceTypes: TYPES }]);
  });
  await t.test("an origin holding a filter's own characters gets no allow rule", () => {
    for (const o of ["https://*.test", "https://a^b", "https://a|b"]) assert.equal(rulesFor({ tabId: 7, children: [], others: null, origins: [o] }).length, 1, o);
  });
  await t.test("a site allowed or removed in the popup changes the rules before the popup is answered", async () => {
    const { w } = await shared();
    assert.deepEqual(allowed(w), ["|https://example.test/"]);
    assert.deepEqual(await w.fromPopup({ type: "allow", hub: HUB, folder: "projects/a", origin: "https://two.test" }), { ok: true });
    assert.deepEqual(allowed(w), ["|https://example.test/", "|https://two.test/"]);
    assert.deepEqual(await w.fromPopup({ type: "remove", hub: HUB, folder: "projects/a", origin: O }), { ok: true });
    assert.deepEqual(allowed(w), ["|https://two.test/"]);
  });
  await t.test("rules that can't follow the list end the share", async () => {
    const { w, b } = await shared();
    w.rulesError = "no";
    await w.fromPopup({ type: "remove", hub: HUB, folder: "projects/a", origin: O });
    assert.equal(b.state().shared, null);
  });
});

test("gate_before_input", async (t) => {
  await t.test("the share sets the rules, then bypasses service workers, before it is made", async () => {
    const { w } = await shared();
    const names = w.log.map((e) => (e[0] === "sendCommand" ? e[2] : e[0]));
    const set = w.log.findIndex((e) => e[0] === "rules" && e[1].length > 0);
    assert.ok(names.indexOf("Page.enable") < set && set < names.indexOf("Network.enable"));
    assert.deepEqual(w.bypasses, [["Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 }],
      ["Network.setBypassServiceWorker", { bypass: true }]]);
    assert.deepEqual(w.focuses, [{ enabled: true }]);
  });
  await t.test("no share when the rules or the bypass fail, and no rules are left", async () => {
    for (const [name, why] of [["rulesError", "the browser could not hold the tab to the allowed sites"], ["bypassError", "no"], ["focusError", "no"]]) {
      const { w, b, share } = await setup();
      w[name] = "no";
      assert.deepEqual(await share(), { ok: false, error: "the tab was not shared: " + why });
      await settle();
      assert.equal(b.state().shared, null);
      assert.equal(w.calls("detach").length, 1);
      assert.deepEqual(rules(w), []);
    }
  });
  await t.test("no Input call until new tabs are held; the person's own tabs are left out", async () => {
    const { w } = await shared();
    w.tabs = [3, 7, 4];
    w.holdRules = true;
    const id = await send(w, "key");
    assert.deepEqual(inputs(w), []);
    w.heldRules();
    await settle();
    assert.equal(inputs(w).length, 1);
    assert.deepEqual(blocks(w), [{ tabIds: [7], resourceTypes: TYPES }, { excludedTabIds: [3, 4, -1], resourceTypes: TYPES }]);
    assert.equal(answer(w, id).ok, true);
  });
  await t.test("the act is refused when new tabs can't be held", async () => {
    const { w } = await shared();
    w.rulesError = "no";
    const id = await send(w, "key");
    assert.deepEqual(inputs(w), []);
    assert.deepEqual(answer(w, id), { id, ok: false, error: "the browser could not hold the tab to the allowed sites" });
  });
  await t.test("Stop while the rules are being set: no Input call", async () => {
    const { w, b } = await shared();
    w.holdRules = true;
    await send(w, "key");
    const stopped = b.stop("person");
    await settle();
    w.heldRules();
    await stopped;
    await settle();
    assert.deepEqual(inputs(w), []);
    assert.deepEqual(rules(w), []);
  });
  await t.test("new tabs are held until 6 s after the last input has been answered", async () => {
    let answerInput;
    const { w, time } = await shared({ send: () => new Promise((r) => { answerInput = r; }) });
    await send(w, "key");
    assert.equal(time.waiting(6000), 0);   // the input is still in flight
    answerInput({});
    await settle();
    assert.equal(time.waiting(6000), 1);
    await send(w, "key");
    assert.equal(time.waiting(6000), 0);   // a second act starts it over
    answerInput({});
    await settle();
    assert.equal(blocks(w).length, 2);
    await time.tick(6000);
    assert.deepEqual(blocks(w), [{ tabIds: [7], resourceTypes: TYPES }]);
  });
  await t.test("a tab the shared tab opens is closed, and so is one that tab opens; the person's is not", async () => {
    const { w, time } = await shared();
    w.openTab({ id: 20, openerTabId: 7 });   // before any act: the person's own click
    await settle();
    await send(w, "key");
    w.removeError = "no";
    w.openTab({ id: 21, openerTabId: 7 });
    w.openTab({ id: 22, openerTabId: 21 });
    w.openTab({ id: 23 });
    w.openTab({ id: 24, openerTabId: 3 });
    await settle();
    assert.deepEqual(w.calls("tabs.remove").map((c) => c[1]), [21, 22]);
    assert.deepEqual(blocks(w).map((c) => c.tabIds || c.excludedTabIds), [[7, 21, 22], [20, 23, 24, -1]]);
    await time.tick(6000);
    assert.deepEqual(blocks(w).map((c) => c.tabIds), [[7, 21, 22]]);   // one Chrome did not close stays held
  });
});

test("gate_recovers", async (t) => {
  const back = (w) => w.calls("sendCommand").filter((c) => c[2] === "Page.navigateToHistoryEntry").length;
  // an act whose input leads off the list; going back lands on the page before
  const leaving = (w, url) => (method) => {
    if (method === KEY) blocked(w(), url);
    if (method === "Page.navigateToHistoryEntry") setImmediate(() => { w().frame = undefined; w().page = w().earlier; w().cdpEvent("Page.frameNavigated", { frame: { id: "MAIN", url: w().page } }); });
    return {};
  };
  await t.test("the tab goes back, the act answers fixed text, and the next command runs", async () => {
    let w;
    const s = await shared({ send: leaving(() => w) });
    w = s.w;
    const id = await send(w, "key");
    assert.deepEqual(answer(w, id), { id, ok: false, error: LEFT });
    assert.equal(back(w), 1);
    assert.equal(w.page, "https://example.test/page");
    const next = await send(w, "look");
    assert.deepEqual(answer(w, next), { id: next, ok: true, result: "seen" });
  });
  await t.test("an act waits for a move that has begun, not for one that has not", async () => {
    let w;
    const s = await shared({ send: (method) => { if (method === KEY) w.cdpEvent("Page.frameStartedNavigating", { frameId: "MAIN", url: EVIL }); return leaving(() => w)(method === KEY ? "" : method); } });
    w = s.w;
    const id = await send(w, "key");
    assert.equal(answer(w, id), undefined);
    blocked(w);
    await settle();
    assert.deepEqual(answer(w, id), { id, ok: false, error: LEFT });
    const slow = await send(w, "key");
    assert.equal(answer(w, slow), undefined);
    await s.time.tick(500);   // a slow page: the act answers without it
    assert.equal(answer(w, slow).ok, true);
  });
  await t.test("a move that begins just after the act's last call is still the act's answer; a read does not wait", async () => {
    let w;
    const s = await shared({ send: (m) => (m === KEY ? {} : leaving(() => w)(m)) });
    w = s.w;
    s.time.hold = true;
    const id = await send(w, "key");
    assert.equal(answer(w, id), undefined);
    w.cdpEvent("Page.frameRequestedNavigation", { frameId: "MAIN", url: EVIL });
    await settle();
    assert.equal(answer(w, id), undefined);
    blocked(w);
    await settle();
    assert.deepEqual(answer(w, id), { id, ok: false, error: LEFT });
    const read = await send(w, "look");
    assert.equal(answer(w, read).ok, true);
    const still = await send(w, "key");
    assert.equal(answer(w, still), undefined);
    await s.time.tick(100);
    assert.equal(answer(w, still).ok, true);
  });
  await t.test("Chrome refuses the history while it swaps the page: tried again, at most three times", async () => {
    for (const [refusals, backs] of [[1, 1], [2, 1], [3, 0]]) {
      let w, failing = 0;
      const s = await shared({ send: (m) => { if (m === KEY) failing = refusals; return leaving(() => w)(m); } });
      w = s.w;
      const real = w.chrome.debugger.sendCommand;
      w.chrome.debugger.sendCommand = async (...a) => {
        if (a[1] === "Page.getNavigationHistory" && failing > 0) { failing -= 1; throw new Error('{"code":-32000,"message":"Not attached to an active page"}'); }
        return real(...a);
      };
      const id = await send(w, "key");
      assert.deepEqual(answer(w, id), { id, ok: false, error: LEFT }, String(refusals));
      assert.equal(back(w), backs, String(refusals));
    }
  });
  await t.test("a page that moves by itself after the act: the next command says so once", async () => {
    let w;
    const s = await shared({ send: (m) => (m === KEY ? {} : leaving(() => w)(m)) });
    w = s.w;
    await send(w, "key");
    blocked(w);
    await settle();
    const id = await send(w, "look");
    assert.deepEqual(answer(w, id), { id, ok: false, error: LEFT });
    const next = await send(w, "look");
    assert.equal(answer(w, next).ok, true);
  });
  await t.test("the person's own move goes back too, with nothing said to the agent", async () => {
    let w;
    const s = await shared({ send: (m) => leaving(() => w)(m) });
    w = s.w;
    blocked(w);
    await settle();
    assert.equal(back(w), 1);
    assert.equal(answer(w, await send(w, "look")).ok, true);
  });
  await t.test("no going back to a page off the list, from a listed site that failed to load, or over and over", async () => {
    const a = (await shared()).w;
    blocked(a);
    a.earlier = "https://other.test/";
    await settle();
    assert.equal(back(a), 0);
    const b = (await shared()).w;
    blocked(b, O + "/down");
    await settle();
    assert.equal(back(b), 0);
    let w;
    const s = await shared({ send: (m) => leaving(() => w)(m) });
    w = s.w;
    for (let i = 0; i < 4; i++) { blocked(w); await settle(); }
    assert.equal(back(w), 1);
  });
  await t.test("a read that a move cuts short is a changed page, not a closed tab", async () => {
    let w;
    const twice = async (ctx) => { await ctx.cdp(KEY, { type: "keyDown", key: "Tab" }); return ctx.cdp(KEY, { type: "keyUp", key: "Tab" }); };
    const { w: made, b, time } = await shared({ commands: { twice }, send: () => { w.cdpEvent("Page.frameStartedNavigating", { frameId: "MAIN" }); w.held = w.page; w.page = null; return {}; } });
    w = made;
    const id = await send(w, "twice");
    await time.tick(500);
    assert.deepEqual(answer(w, id), { id, ok: false, error: "the page changed while the command ran; try again" });
    assert.notEqual(b.state().shared, null);
  });
});

test("gate_cleared", async (t) => {
  const ends = {
    "Stop": ({ b }) => b.stop("person"),
    "a closed tab": ({ w }) => w.ev.removed.fire(7),
    "Cancel on the browser's bar": ({ w }) => w.ev.detach.fire({ tabId: 7 }, "canceled_by_user"),
    "an idle computer": ({ w }) => w.ev.idle.fire("idle"),
    "a locked screen": ({ w }) => w.ev.idle.fire("locked"),
    "the agent's session ending": ({ w }) => w.ev.portMessage.fire({ type: "closed", folder: "projects/a", hub: HUB }),
    "the hub disconnecting": ({ w }) => w.ev.portDisconnect.fire(),
  };
  for (const [name, end] of Object.entries(ends)) {
    await t.test(name + " leaves no rules", async () => {
      const s = await shared();
      await send(s.w, "key");
      assert.equal(rules(s.w).length, 3);
      await end(s);
      await settle();
      assert.deepEqual(rules(s.w), []);
      await s.time.tick(6000);
      s.w.openTab({ id: 30, openerTabId: 7 });
      await settle();
      assert.deepEqual(rules(s.w), []);
      assert.deepEqual(s.w.calls("tabs.remove"), []);
    });
  }
  await t.test("a new worker clears what the one before left", async () => {
    const left = rulesFor({ tabId: 5, children: [], others: [1], origins: [O] });
    const { w } = await setup({ rules: left });
    assert.deepEqual(rules(w), []);
  });
  await t.test("a share refused for a dialog leaves none", async () => {
    const { w, time, share } = await setup();
    w.dialogAtShare = true;
    const made = share();
    await settle();
    assert.ok(rules(w).length > 0);
    await time.tick(2000);
    assert.equal((await made).ok, false);
    assert.deepEqual(rules(w), []);
  });
});

test("gate_words", async (t) => {
  const manifest = JSON.parse(read("../manifest.json"));
  const flat = (s) => s.replace(/\s+/g, " ");
  const listing = flat(read("../store/listing.md"));
  const privacy = flat(read("../../docs/privacy.md"));
  await t.test("exactly six permissions, and still no host access", () => {
    assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "debugger", "declarativeNetRequest", "idle", "nativeMessaging", "storage"]);
    assert.equal(manifest.host_permissions, undefined);
  });
  await t.test("the listing, the privacy policy and the popup say the shared tab opens only listed sites", () => {
    assert.match(listing, /While a tab is shared, it can open only those sites\. Stop the share to go elsewhere\./);
    assert.match(listing, /### declarativeNetRequest To keep the shared tab on the sites you allowed\./);
    assert.match(privacy, /While you share a tab, it can open only the sites you allowed/);
    // A tab open before the act is not held, so both texts say so.
    for (const text of [listing, privacy]) assert.match(text, /A tab that was already open is not held, even one the shared page opened/);
    assert.match(privacy, /new tabs are held to the same list/);
    for (const text of [listing, privacy]) assert.doesNotMatch(text, /the share pauses/);
    const model = popupModel({ shared: { folder: "projects/a", hub: HUB, origin: O, sites: [O], paused: false } });
    assert.equal(model.shared.only, "This tab can open only these sites. Stop to go elsewhere.");
  });
  await t.test("both say that Chrome reports the shared tab's requests, and that they are discarded", () => {
    for (const text of [listing, privacy]) {
      assert.match(text, /Chrome (also )?reports (the shared|that) tab's requests/);
      assert.match(text, /discards/);
      assert.doesNotMatch(text, /does not see your requests|scrolling or network traffic/);
    }
  });
  await t.test("both say what still gets out", () => {
    for (const text of [listing, privacy]) assert.match(text, /service worker/);
  });
});

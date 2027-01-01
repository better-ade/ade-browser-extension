// story BX16: a folder the person trusts gets a tab of its own, opened by the extension, with no click. Each acceptance
// criterion is one top-level test.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createBackground } from "../background.js";
import { createSites } from "../sites.js";
import { createPopup, popupModel, render } from "../popup.js";
import { startChrome, wait } from "./chrome/chrome.mjs";
import { QUICK, CHROME_NAV, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

const OK = "https://example.test";
const EVIL = "https://evil.test";
const HUB2 = "ba9876543210";
const A = "projects/a", B = "ops/b";
const list = (folder, hub = HUB) => `${hub}|${folder}`;
const trustKey = (folder, hub = HUB) => `|trust|${hub}|${folder}`;
const holdKey = (folder, hub = HUB) => `|hold|${hub}|${folder}`;
const LISTS = { [list(A)]: [OK, "https://second.test"], [list(B)]: [OK] };
const TRUSTED = { ...LISTS, [trustKey(A)]: true };
const BOTH = { ...TRUSTED, [trustKey(B)]: true };
const ONLY = (folder) => ({ type: "waiting", entries: WAITING.entries.filter((e) => e.folder === folder) });
const NONE = { type: "waiting", entries: [] };

// a worker on a fake Chrome whose tabs.remove says so (tabs.onRemoved), as Chrome's does
function setup(opts = {}, more = {}) {
  const w = world({ sites: TRUSTED, send: () => ({}), ...opts });
  const remove = w.chrome.tabs.remove;
  w.chrome.tabs.remove = async (id) => { await remove(id); w.ev.removed.fire(id); };
  if (opts.before) opts.before(w);
  const bg = createBackground(w.chrome, w.port, { ...QUICK, navigator: CHROME_NAV, ...more });
  return { w, bg };
}
const go = () => settle(80);
async function shared(opts, more) {
  const s = setup(opts, more);
  s.w.host(WAITING);
  await go();
  assert.equal(s.w.sent("shared").length, 1, "the trusted folder's own tab is shared");
  return s;
}
const ask = (w, type, more = {}) => w.fromPopup({ type, hub: HUB, folder: A, ...more });
const trust = (w, on, more = {}) => ask(w, "trust", { on, ...more });
const created = (w) => w.calls("tabs.create").map((c) => c[1]);
const removed = (w) => w.calls("tabs.remove").map((c) => c[1]);
const attached = (w) => w.calls("attach").map((c) => c[1]);
const heldInStore = (w, folder = A) => w.store.get(holdKey(folder)) === true;

test("trust_only_from_popup", async (t) => {
  await t.test("the popup switches it on and off", async () => {
    const { w } = setup({ sites: {} });
    w.host(WAITING);
    assert.equal((await trust(w, true)).ok, true);
    assert.equal(w.store.get(trustKey(A)), true);
    assert.equal((await ask(w, "state")).waiting[0].trusted, true);
    assert.equal((await trust(w, false)).ok, true);
    assert.equal(w.store.has(trustKey(A)), false);
  });
  await t.test("not the host, a page, a tab or another extension; nor do they resume", async () => {
    const { w } = setup({ sites: { ...LISTS, [trustKey(B)]: true, [holdKey(B)]: true } });
    w.host(WAITING);
    for (const msg of [{ type: "trust", hub: HUB, folder: A, on: true }, { type: "resume", hub: HUB, folder: B }]) {
      w.host(msg);
      for (const sender of [undefined, { id: "other", url: w.popupSender.url }, { ...w.popupSender, tab: { id: 7 } },
        { id: w.popupSender.id, url: "https://evil.test/popup.html" }]) await w.message(msg, sender);
    }
    await go();
    assert.equal(w.store.has(trustKey(A)), false);
    assert.equal(heldInStore(w, B), true);
    assert.deepEqual(created(w), []);
  });
  await t.test("on only for a folder a session is waiting on, and only true or false; off needs no session", async () => {
    const { w } = setup({ sites: {} });
    w.host(WAITING);
    assert.equal((await trust(w, true, { folder: "projects/nobody" })).ok, false);
    for (const on of ["yes", 1, undefined, null]) assert.equal((await trust(w, on)).ok, false);
    assert.equal(w.store.size, 0);
    assert.equal((await trust(w, true)).ok, true);
    w.host(NONE);
    assert.deepEqual((await ask(w, "state")).trusting, [{ hub: HUB, folder: A, held: false }]);
    assert.equal((await trust(w, false)).ok, true);
    assert.deepEqual((await ask(w, "state")).trusting, []);
  });
  await t.test("only a stored true is on, and a removal that fails still leaves it off", async () => {
    for (const v of [false, "true", 1, {}, [], null]) {
      const { w } = setup({ sites: { ...LISTS, [trustKey(A)]: v } });
      w.host(WAITING);
      await go();
      assert.deepEqual(created(w), [], JSON.stringify(v));
    }
    const { w } = await shared();
    w.chrome.storage.local.remove = async () => { throw new Error("disk"); };
    assert.equal((await trust(w, false)).ok, true);
    assert.deepEqual(await createSites(w.chrome.storage.local).trust(HUB, A), { trusted: false, held: false });
  });
  await t.test("a popup message cannot ask for the own-tab path", async () => {
    const { w } = setup({ sites: LISTS, page: EVIL + "/x" });
    w.host(WAITING);
    const r = await ask(w, "share", { tabId: 7, code: "K7Q2", own: { live: true }, tab: 7 });
    assert.equal(r.ok, false);
    assert.deepEqual(attached(w), []);
  });
});

test("untrusted_opens_nothing", async (t) => {
  await t.test("no tab, whatever else is on", async () => {
    for (const extra of [{}, { [`|any|${HUB}|${A}`]: true }, { [`|auto|${HUB}|${A}`]: true }]) {
      const { w } = setup({ sites: { ...LISTS, ...extra } });
      w.host(WAITING);
      w.goes("active");
      await go();
      assert.deepEqual(created(w), []);
      assert.deepEqual(attached(w), []);
    }
  });
  await t.test("a share by hand is as before, and its tab is never closed", async () => {
    const { w } = setup({ sites: LISTS });
    w.host(WAITING);
    assert.equal((await ask(w, "share", { tabId: 7, code: "K7Q2" })).ok, true);
    assert.equal((await ask(w, "stop")).ok, true);
    await go();
    assert.deepEqual(removed(w), []);
    assert.equal(w.store.has(holdKey(A)), false, "nothing to hold");
  });
});

test("trusted_gets_own_tab", async (t) => {
  await t.test("one background tab on the first site, attached, checked, then shared with the entry's code", async () => {
    const { w } = await shared();
    assert.deepEqual(created(w), [{ url: OK, active: false }]);
    assert.deepEqual(attached(w), [8]);
    assert.deepEqual(w.sent("shared"), [{ type: "shared", folder: A, hub: HUB, origin: OK, code: "K7Q2" }]);
    assert.equal(w.badge, "ADE");
    const at = (f) => w.log.findIndex(f);
    const read = at((e) => e[0] === "sendCommand" && e[2] === "Page.getNavigationHistory");
    assert.ok(at((e) => e[0] === "attach") < read && read < at((e) => e[0] === "post" && e[1].type === "shared"));
    assert.deepEqual([...w.rules.values()][0].condition.tabIds, [8], "the gate holds it");
    assert.deepEqual(removed(w), []);
  });
  await t.test("lists that arrive while one opens open no second one", async () => {
    const { w } = setup();
    for (let i = 0; i < 5; i++) { w.host(WAITING); await settle(i); }
    await go();
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 1);
    assert.equal(w.sent("shared").length, 1);
  });
  await t.test("switched on, and a first site allowed, while the session waits", async () => {
    const { w } = setup({ sites: {} });
    w.host(WAITING);
    await trust(w, true);
    await go();
    assert.deepEqual(created(w), []);
    assert.equal((await ask(w, "allow", { origin: OK })).ok, true);
    await go();
    assert.deepEqual(created(w).map((c) => c.url), [OK]);
    assert.equal(w.sent("shared").length, 1);
  });
  await t.test("when its session ends the tab closes, and another trusted folder gets its own", async () => {
    const { w } = await shared({ sites: BOTH });
    w.host({ type: "closed", folder: A, hub: HUB });
    w.host(ONLY(B));
    await go();
    assert.deepEqual(removed(w), [8]);
    assert.deepEqual(w.sent("shared").map((m) => [m.folder, m.code]), [[A, "K7Q2"], [B, "M3X9"]]);
    assert.equal(heldInStore(w), false);
  });
  await t.test("a share the host turns down is not tried again and again; a session that comes back is", async () => {
    const { w } = await shared();
    w.host({ type: "closed", folder: A, hub: HUB });   // the list still names it
    await go();
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 1);
    assert.deepEqual(removed(w), [8]);
    w.host(ONLY(B));
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 2);
  });
  await t.test("the host gone: the tab closes and nothing opens", async () => {
    const { w } = await shared();
    w.ev.portDisconnect.fire();
    await go();
    assert.deepEqual(removed(w), [8]);
    assert.equal(created(w).length, 1);
  });
  await t.test("switched off during its own share: the share ends, the tab closes, nothing is held", async () => {
    const { w, bg } = await shared();
    assert.equal((await trust(w, false)).ok, true);
    await go();
    assert.equal(bg.state().shared, null);
    assert.deepEqual(removed(w), [8]);
    assert.equal(w.sent("stopped").length, 1);
    assert.equal(w.store.has(holdKey(A)), false);
    assert.equal(created(w).length, 1);
  });
  await t.test("switched off during a share by hand: that share stays", async () => {
    const { w, bg } = setup({ sites: { ...TRUSTED, [holdKey(A)]: true } });
    w.host(WAITING);
    assert.equal((await ask(w, "share", { tabId: 7, code: "K7Q2" })).ok, true);
    await trust(w, false);
    await go();
    assert.equal(bg.state().shared.folder, A);
  });
  await t.test("a tab a worker before this one left is closed first; a failed close is ignored", async () => {
    for (const removeError of [null, "No tab with id: 8."]) {
      const session = new Map();
      await shared({ session });
      assert.deepEqual(session.get("ownTabs"), [8]);
      const { w } = setup({ session, before: (x) => { x.tabs.push(8); x.removeError = removeError; } });
      w.host(WAITING);
      await go();
      assert.deepEqual(removed(w), [8]);
      const order = w.log.filter((e) => ["tabs.remove", "tabs.create"].includes(e[0])).map((e) => e[0]);
      assert.deepEqual(order, ["tabs.remove", "tabs.create"]);
      assert.equal(w.sent("shared").length, 1);
    }
  });
  await t.test("with automation mode, the tab this opened closes at the end and the agent's others stay", async () => {
    const { w } = await shared({ sites: { ...TRUSTED, [`|auto|${HUB}|${A}`]: true } });
    w.host({ id: 9900, folder: A, hub: HUB, cmd: "auto_tabs", args: { action: "open", url: EVIL } });
    await go();
    assert.deepEqual(attached(w), [8, 9]);
    w.host({ type: "closed", folder: A, hub: HUB });
    await go();
    assert.equal(w.calls("detach").at(-1)[1], 9);
    assert.deepEqual(removed(w), [8]);
  });
});

test("own_tab_checked_before_shared", async (t) => {
  const none = async (w, tabs = [8]) => {
    assert.deepEqual(w.sent("shared"), []);
    assert.deepEqual(removed(w), tabs);
    assert.equal(w.rules.size, 0);
    assert.notEqual(w.badge, "ADE");
  };
  for (const [name, opts] of Object.entries({
    "its history entry is off the list": { page: EVIL + "/login" },
    "its main frame is off the list": { before: (w) => { w.frame = EVIL + "/x"; } },
    "it is no web page": { page: "chrome-error://chromewebdata/" },
    "its address can't be read": { page: null },
    "it can't be attached": { attachError: "Cannot attach to this target." },
    "a dialog blocks it": { before: (w) => { w.dialogAtShare = true; } },
    "its events can't be had": { before: (w) => { w.enableError = "no"; } },
    "the browser can't hold it to the list": { before: (w) => { w.rulesError = "no"; } },
  })) {
    await t.test(name + ": not shared, closed, not tried again until the person acts or is back", async () => {
      const { w } = setup(opts, { setTimeout: (f, ms) => setImmediate(f) });
      w.host(WAITING);
      await go();
      w.host(WAITING);
      await go();
      assert.equal(created(w).length, 1);
      if (name !== "the browser can't hold it to the list") await none(w);
      assert.equal(heldInStore(w), false);
      w.goes("active");
      await go();
      assert.equal(created(w).length, 2);
      await ask(w, "resume");
      await go();
      assert.equal(created(w).length, 3);
    });
  }
  await t.test("the tab can't be opened: nothing is shared or closed", async () => {
    const { w } = setup({ before: (x) => { x.chrome.tabs.create = async () => { throw new Error("no window"); }; } });
    w.host(WAITING);
    await go();
    await none(w, []);
  });
  await t.test("its id can't be kept: closed, not shared", async () => {
    const { w } = setup({ before: (x) => { x.sessionSetError = "full"; } });
    w.host(WAITING);
    await go();
    await none(w);
  });
  await t.test("a dialog that opens while its address is read: not shared, closed", async () => {
    const { w } = setup({ before: (x) => { x.holdHistory = true; } });
    w.host(WAITING);
    await go();
    assert.deepEqual(attached(w), [8]);
    w.cdpEvent("Page.javascriptDialogOpening", { url: OK + "/", message: "hi", type: "alert" }, 8);
    await go();
    await none(w);
  });
  await t.test("a share that breaks later is not opened again by itself either", async () => {
    const { w, bg } = await shared({ sites: { ...TRUSTED, [`|auto|${HUB}|${A}`]: true } });
    const { attach } = w.chrome.debugger;
    w.chrome.debugger.attach = async () => { throw new Error("Cannot attach to this target."); };   // the agent's new tab fails, and so does going back to this one
    w.host({ id: 9900, folder: A, hub: HUB, cmd: "auto_tabs", args: { action: "open", url: OK } });
    await go();
    assert.equal(bg.state().shared, null);
    w.chrome.debugger.attach = attach;
    const had = created(w).length;
    assert.deepEqual(created(w).filter((p) => !p.active).length, 1, "not at once either");
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, had);
    assert.ok(removed(w).includes(8));
    w.goes("active");
    await go();
    assert.equal(created(w).length, had + 1);
  });
  // what may change while the tab opens (or is attached): nothing is shared, and the tab is closed
  const changes = {
    "trust switched off": (w) => trust(w, false),
    "the session gone from the list": (w) => w.host(ONLY(B)),
    "another code for the folder": (w) => w.host({ type: "waiting", entries: [{ ...WAITING.entries[0], code: "ZZZZ" }] }),
    "the session closed": (w) => w.host({ type: "closed", folder: A, hub: HUB }),
    "the host gone": (w) => w.ev.portDisconnect.fire(),
    "idle": (w) => w.goes("idle"),
    "locked": (w) => w.goes("locked"),
    "Stop": (w) => ask(w, "stop"),
    "its site removed": (w) => ask(w, "remove", { origin: OK }),
    "a share by hand of another folder": (w) => ask(w, "share", { tabId: 7, folder: B, code: "M3X9" }),
  };
  for (const [name, change] of Object.entries(changes)) {
    for (const stage of ["opening", "loading", "attached"]) {
      for (const auto of name === "idle" || name === "locked" ? [false, true] : [false]) {
        await t.test(`${name} while it is ${stage}${auto ? ", with automation mode" : ""}`, async () => {
          let release;
          const { w } = setup({ sites: { ...TRUSTED, "0|x": [], ...(auto ? { [`|auto|${HUB}|${A}`]: true } : {}) } });
          const { create, get } = w.chrome.tabs;
          if (stage === "opening") w.chrome.tabs.create = async (p) => { const tab = await create(p); if (!release) await new Promise((r) => { release = r; }); return tab; };
          if (stage === "loading") {
            let loading = true;
            release = () => { loading = false; };
            w.chrome.tabs.get = async (id) => (id === 8 && loading ? { id, status: "loading" } : get(id));
          }
          if (stage === "attached") { w.holdEnable = true; release = () => { w.holdEnable = false; w.heldEnable(); }; }
          w.host(WAITING);
          await settle(30);
          assert.equal(created(w).length, 1);
          const changing = change(w);
          await settle(30);
          release();
          await changing;
          await go();
          if (auto) {   // away, with automation mode on: the same tab goes on and is shared
            assert.deepEqual(w.sent("shared").map((m) => m.folder), [A]);
            assert.deepEqual([created(w).length, removed(w), heldInStore(w)], [1, [], false]);
            return;
          }
          assert.deepEqual(w.sent("shared").filter((m) => m.folder === A && m.code === "K7Q2"), []);
          assert.ok(removed(w).includes(8), "closed");
          // the fake gives the closed tab's id again to the tab of the session that took this one's place
          if (name === "another code for the folder") assert.deepEqual(w.sent("shared").map((m) => m.code), ["ZZZZ"]);
          else assert.ok(!w.tabs.includes(8));
          assert.ok(w.tabs.includes(7), "the person's tab stays");
          assert.equal(heldInStore(w), name === "Stop");
          if (name.startsWith("a share by hand")) assert.deepEqual(w.sent("shared").map((m) => m.folder), [B]);
        });
      }
    }
  }
});

test("no_site_no_tab", async () => {
  for (const extra of [{}, { [`|any|${HUB}|${A}`]: true }, { [`|auto|${HUB}|${A}`]: true }, { [list(A)]: [] }]) {
    const { w } = setup({ sites: { [trustKey(A)]: true, ...extra } });
    w.host(WAITING);
    w.goes("active");
    await go();
    assert.deepEqual(created(w), []);
  }
});

test("stop_holds", async (t) => {
  const ends = {
    "Stop": (w) => ask(w, "stop"),
    "Cancel on the debugging bar": (w) => w.ev.detach.fire({ tabId: 8 }, "canceled_by_user"),
    "the tab closed": (w) => w.ev.removed.fire(8),
    "the tab closed, as the debugger says it": (w) => w.ev.detach.fire({ tabId: 8 }, "target_closed"),
  };
  for (const [name, end] of Object.entries(ends)) {
    await t.test(name + ": nothing opens until Resume, past a worker restart too", async () => {
      const { w } = await shared();
      const ending = end(w);
      w.host(WAITING);   // at once: the hold is there before storage has it
      await ending;
      await go();
      w.goes("active");
      await go();
      assert.equal(created(w).length, 1);
      assert.equal(heldInStore(w), true);
      assert.equal((await ask(w, "state")).waiting[0].held, true);
      const next = setup({ sites: Object.fromEntries(w.store), session: w.session });
      next.w.host(WAITING);
      await go();
      assert.deepEqual(created(next.w), []);
      assert.equal((await ask(next.w, "resume")).ok, true);
      await go();
      assert.equal(created(next.w).length, 1);
      assert.equal(next.w.sent("shared").length, 1);
      assert.equal(heldInStore(next.w), false);
    });
  }
  await t.test("the tab closed while it opens holds the folder", async () => {
    let done;
    const { w } = setup({ before: (x) => { x.chrome.tabs.get = async (id) => (done ? Promise.reject(new Error("gone")) : { id, status: "loading" }); } });
    w.host(WAITING);
    await settle(30);
    done = true;
    w.ev.removed.fire(8);
    await go();
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 1);
    assert.equal(heldInStore(w), true);
    assert.deepEqual(w.sent("shared"), []);
  });
  await t.test("Stop of a share by hand holds a trusted folder; sharing by hand and switching on again end the hold", async () => {
    const { w } = setup({ sites: { ...TRUSTED, [holdKey(A)]: true } });
    w.host(WAITING);
    await go();
    assert.deepEqual(created(w), []);
    assert.equal((await ask(w, "share", { tabId: 7, code: "K7Q2" })).ok, true);
    await go();
    assert.equal(heldInStore(w), false);
    await ask(w, "stop");
    await go();
    assert.equal(heldInStore(w), true);
    assert.deepEqual(removed(w), [], "the person's tab stays");
    assert.deepEqual(created(w), []);
    assert.equal((await trust(w, true)).ok, true);
    await go();
    assert.equal(heldInStore(w), false);
    assert.equal(created(w).length, 1);
  });
  await t.test("storage that takes no writes: this worker still holds", async () => {
    const { w } = await shared();
    w.chrome.storage.local.set = async () => { throw new Error("disk"); };
    await ask(w, "stop");
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 1);
  });
  await t.test("Stop still switches automation mode off", async () => {
    const { w } = await shared({ sites: { ...TRUSTED, [`|auto|${HUB}|${A}`]: true } });
    await ask(w, "stop");
    await go();
    assert.equal(w.store.has(`|auto|${HUB}|${A}`), false);
    assert.deepEqual(removed(w), [8]);
  });
  for (const [what, before, line] of [
    ["the opening", true, /Opening a tab for projects\/a \(/],
    ["the share", false, /Shared with projects\/a/]]) {
    await t.test(`Stop on a popup drawn before ${what} failed holds the folder it names, and opens nothing`, async () => {
      let w, p;
      if (before) {
        const s = await openingAt("loading", { sites: { ...TRUSTED, [auto(A)]: true } });
        w = s.w;
        p = await popupOf(w);
        w.probeError = "boom";
        s.release();
      } else {
        const s = await shared({ sites: { ...TRUSTED, [auto(A)]: true } });
        w = s.w;
        p = await popupOf(w);
        await s.bg.stop("the allowed sites could not be applied");
      }
      await go();
      w.probeError = null;
      const opened = created(w).length, given = w.sent("shared").length;
      assert.match(p.text(), line);
      p.press("Stop");
      await go();
      assert.equal(heldInStore(w), true);
      assert.equal(w.store.has(auto(A)), false);
      w.host(NONE);
      w.host(WAITING);
      await go();
      assert.equal(created(w).length, opened);
      assert.equal(w.sent("shared").length, given);
      p.press("Resume " + A);
      await go();
      assert.equal(created(w).length, opened + 1);
    });
  }
  await t.test("Stop on an old popup also ends what is shared now, and holds both folders", async () => {
    const { w } = await shared({ sites: BOTH });
    await w.fromPopup({ type: "stop", hub: HUB, folder: B });
    await go();
    assert.equal(w.sent("stopped").length, 1);
    assert.deepEqual([heldInStore(w), heldInStore(w, B)], [true, true]);
    assert.equal(created(w).length, 1);
  });
  await t.test("automation mode: the person closes the tab this opened while the agent is in another", async () => {
    const { w } = await shared({ sites: { ...TRUSTED, [auto(A)]: true } });
    w.host({ id: 9900, folder: A, hub: HUB, cmd: "auto_tabs", args: { action: "open", url: EVIL } });
    await go();
    w.tabs = w.tabs.filter((id) => id !== 8);
    w.ev.removed.fire(8);
    await go();
    assert.deepEqual(w.sent("stopped").map((m) => m.reason), ["tab closed"]);
    assert.equal(heldInStore(w), true);
    w.host(NONE);
    w.host(WAITING);
    await go();
    assert.equal(created(w).length, 2);
  });
  await t.test("automation mode: the agent closes that tab itself, and the share goes on", async () => {
    const { w } = await shared({ sites: { ...TRUSTED, [auto(A)]: true } });
    w.host({ id: 9900, folder: A, hub: HUB, cmd: "auto_tabs", args: { action: "open", url: EVIL } });
    await go();
    w.host({ id: 9901, folder: A, hub: HUB, cmd: "auto_tabs", args: { action: "close", tab: 8 } });
    await go();
    assert.deepEqual(removed(w), [8]);
    assert.deepEqual(w.sent("stopped"), []);
    assert.equal(heldInStore(w), false);
  });
  await t.test("the popup: the switch, a warning, Resume, and off with no session", async () => {
    const base = { folder: A, hub: HUB, hubName: "h", code: "K7Q2", sites: [OK] };
    const draw = (state, origin = OK) => {
      const doc = fakeDocument(), root = doc.createElement("div"), calls = [];
      const none = () => {};
      render(doc, root, popupModel(state, origin), { share: none, stop: none, allow: none, allowAndShare: none, remove: none, anySite: none,
        automation: none, trust: (...a) => calls.push(["trust", ...a]), resume: (...a) => calls.push(["resume", ...a]) });
      const button = (label) => findAll(root, "button").find((b) => [b.textContent, ...b.children.map((c) => c.textContent)].includes(label));
      return { button, calls, text: findAll(root, "p").map((p) => p.textContent).join("\n") };
    };
    const off = draw({ waiting: [{ ...base, trusted: false }] });
    off.button("Always allow " + A).click();
    assert.deepEqual(off.calls, [["trust", HUB, A, true]]);
    assert.ok(!off.button("Resume " + A));
    assert.doesNotMatch(off.text, /is always allowed/);
    for (const state of [{ waiting: [{ ...base, trusted: true, held: true }] }, { shared: { ...base, origin: OK, trusted: true, held: true } },
      { waiting: [], trusting: [{ hub: HUB, folder: A, held: true }] }]) {
      const on = draw(state);
      on.button("Stop always allowing " + A).click();
      assert.deepEqual(on.calls, [["trust", HUB, A, false]]);
      assert.match(on.text, /projects\/a is always allowed: any agent session of that folder gets its own tab, with no click and no code to check, signed in as you on its sites\./);
      if (!state.shared) { on.button("Resume " + A).click(); assert.deepEqual(on.calls[1], ["resume", HUB, A]); }
    }
    assert.ok(!draw({ waiting: [{ ...base, trusted: true, held: false }] }).button("Resume " + A));
    // on a page that can't be shared: not offered, but one that is on can be switched off
    assert.ok(!draw({ waiting: [{ ...base, trusted: false }] }, null).button("Always allow " + A));
    assert.ok(draw({ waiting: [{ ...base, trusted: true }] }, null).button("Stop always allowing " + A));
    // and end to end
    const { w } = await shared();
    await ask(w, "stop");
    await go();
    w.chrome.runtime.sendMessage = w.fromPopup;
    const doc = fakeDocument(), root = doc.createElement("main");
    await createPopup({ chrome: w.chrome, document: doc, root });
    findAll(root, "button").find((b) => b.textContent.startsWith("Resume")).click();
    await go();
    assert.equal(created(w).length, 2);
  });
});

test("stop_while_a_folder_is_picked", async () => {
  // Stop is pressed while each of the reads that pick the folder is still to be answered
  let reads = 1;
  for (let at = 1; at <= reads; at += 1) {
    const { w, bg } = setup();
    const { local } = w.chrome.storage;
    const get = local.get.bind(local);
    let n = 0, stopping = null;
    local.get = async (...keys) => {
      n += 1;
      const got = await get(...keys);
      if (n === at && !stopping && !created(w).length) { stopping = ask(w, "stop"); await settle(5); }
      return got;
    };
    w.host(WAITING);
    await go();
    if (!stopping) break;
    reads = at + 1;
    await stopping;
    await go();
    assert.equal(bg.state().shared, null, `Stop during read ${at}`);
    assert.equal(heldInStore(w), true, `Stop during read ${at}`);
    assert.deepEqual(w.tabs, [7], `Stop during read ${at}`);
  }
  assert.ok(reads > 2, "Stop came during the pick");
});

test("idle_then_back", async (t) => {
  for (const away of ["idle", "locked"]) {
    await t.test(away + " ends the share and closes the tab; active again opens one", async () => {
      const { w, bg } = await shared();
      w.goes(away);
      await go();
      assert.equal(bg.state().shared, null);
      assert.deepEqual(removed(w), [8]);
      w.host(WAITING);
      await go();
      assert.equal(created(w).length, 1, "nothing opens meanwhile");
      w.goes("active");
      w.goes("active");
      await go();
      assert.equal(created(w).length, 2);
      assert.equal(w.sent("shared").length, 2);
    });
    await t.test(away + " when the list arrives, with no event yet: nothing opens", async () => {
      const { w } = setup({ before: (x) => { x.idleState = away; } });
      w.host(WAITING);
      await go();
      assert.deepEqual(created(w), []);
      assert.deepEqual(w.calls("idle.queryState")[0], ["idle.queryState", 300]);
    });
  }
  const AUTO = { ...TRUSTED, [`|auto|${HUB}|${A}`]: true };
  for (const away of ["idle", "locked"]) {
    await t.test(away + ", with automation mode on too: the tab opens and is shared, before or after the event", async () => {
      for (const event of [true, false]) {
        const { w, bg } = setup({ sites: AUTO, before: (x) => { x.idleState = away; } });
        if (event) w.goes(away);
        w.host(WAITING);
        await go();
        assert.equal(created(w).length, 1);
        assert.equal(w.sent("shared").length, 1);
        assert.equal(bg.state().shared.folder, A);
      }
    });
    await t.test(away + " with automation mode on, but not always allowed, held, or with no site: nothing opens", async () => {
      for (const change of [{ [trustKey(A)]: undefined }, { [holdKey(A)]: true }, { [list(A)]: [] }]) {
        const { w } = setup({ sites: { ...AUTO, ...change }, before: (x) => { x.idleState = away; } });
        w.goes(away);
        w.host(WAITING);
        await go();
        assert.deepEqual(created(w), [], JSON.stringify(change));
      }
    });
    await t.test(away + " while the tab opens: kept with automation mode on, closed without", async () => {
      for (const [sites, n] of [[AUTO, 1], [TRUSTED, 0]]) {
        let release;
        const { w } = setup({ sites });
        const { create } = w.chrome.tabs;
        w.chrome.tabs.create = async (p) => { const tab = await create(p); if (!release) await new Promise((r) => { release = r; }); return tab; };
        w.host(WAITING);
        await settle(30);
        w.goes(away);
        release();
        await go();
        assert.equal(created(w).length, 1);
        assert.equal(w.sent("shared").length, n);
        assert.equal(removed(w).length, 1 - n);
      }
    });
    await t.test(away + " ends a share without automation mode, then the folder with it gets its tab", async () => {
      const both = { type: "waiting", entries: [{ folder: B, hub: HUB, hubName: "one", code: "M3X9" }, ...WAITING.entries] };
      const { w, bg } = setup({ sites: { ...AUTO, [trustKey(B)]: true, [list(B)]: [OK] } });
      w.host(both);
      await go();
      assert.equal(bg.state().shared.folder, B);
      w.goes(away);
      await go();
      assert.equal(bg.state().shared.folder, A);
      assert.equal(created(w).length, 2);
    });
  }
  await t.test("away, and the switch can't be read when the tab is shared: it is not shared", async () => {
    const { w } = setup({ sites: AUTO });
    w.goes("locked");
    const { create } = w.chrome.tabs;
    w.chrome.tabs.create = async (p) => { w.store.delete(`|auto|${HUB}|${A}`); return create(p); };
    w.host(WAITING);
    await go();
    assert.deepEqual(w.sent("shared"), []);
    assert.equal(removed(w).length, 1);
  });
  await t.test("back before the first tab is done with: one is shared", async () => {
    let release;
    const { w } = setup();
    const { create } = w.chrome.tabs;
    w.chrome.tabs.create = async (p) => { const tab = await create(p); if (!release) await new Promise((r) => { release = r; }); return tab; };
    w.host(WAITING);
    await settle(30);
    w.goes("locked");
    w.goes("active");
    release();
    await go();
    assert.deepEqual(removed(w).length, 1);
    assert.equal(w.sent("shared").length, 1);
  });
});

test("trust_is_per_hub_and_folder", async () => {
  const entries = [{ folder: A, hub: HUB2, hubName: "two", code: "AAAA" }, { folder: B, hub: HUB, hubName: "one", code: "M3X9" }];
  const { w } = setup({ sites: { ...TRUSTED, [list(A, HUB2)]: [OK] } });
  w.host({ type: "waiting", entries });
  await go();
  assert.deepEqual(created(w), []);
  const s = createSites(w.chrome.storage.local);
  assert.deepEqual(await s.trust(HUB, A), { trusted: true, held: false });
  assert.deepEqual(await s.trust(HUB2, A), { trusted: false, held: false });
  assert.deepEqual(await s.trust("x|y", A), { trusted: false, held: false });
  await s.setTrust(HUB2, A, true);
  await s.hold(HUB, A);
  assert.deepEqual(await s.trust(HUB, A), { trusted: true, held: true });
  assert.deepEqual(await s.trust(HUB2, A), { trusted: true, held: false });
  w.host({ type: "waiting", entries });
  await go();
  assert.deepEqual(w.sent("shared").map((m) => [m.hub, m.folder, m.code]), [[HUB2, A, "AAAA"]]);
});

// the tab opening for projects/a, stopped at a stage until release() (or its debugging session ends)
const STAGES = ["opening", "loading", "attaching", "answering", "attached", "read"];
async function openingAt(stage, opts = {}, more = {}) {
  const s = setup(opts, more);
  const { w } = s, { create, get } = w.chrome.tabs, d = w.chrome.debugger;
  const { attach, detach, sendCommand } = d;
  // attached to a tab once, as Chrome is; a detach ends the calls in flight
  const on = s.on = new Set(), cuts = [];
  let held = true, open;
  const gate = new Promise((r) => { open = r; });
  const wait1 = (name) => (stage === name && held ? gate : undefined);
  s.release = () => { held = false; open(); };
  w.chrome.tabs.create = async (p) => { const tab = await create(p); await wait1("opening"); return tab; };
  w.chrome.tabs.get = async (id) => (stage === "loading" && held && id === 8 ? { ...(await get(id)), status: "loading" } : get(id));
  d.attach = async (t, v) => {
    await attach(t, v);
    await wait1("attaching");
    if (on.has(t.tabId)) throw new Error("Another debugger is already attached to the tab with id: " + t.tabId + ".");
    on.add(t.tabId);
    await wait1("answering");   // attached, and the answer is still on its way
  };
  d.detach = async (t) => {
    await detach(t);
    if (!on.delete(t.tabId)) throw new Error("Debugger is not attached to the tab with id: " + t.tabId + ".");
    if (!s.late) for (const cut of cuts.splice(0)) cut();
  };
  const holds = { attached: "Page.enable", read: "Page.getNavigationHistory" };
  d.sendCommand = (t, m, p) => (on.has(t.tabId)
    ? Promise.race([Promise.resolve(holds[stage] === m && wait1(stage)).then(() => sendCommand(t, m, p)),
      new Promise((_, no) => cuts.push(() => no(new Error("Detached while handling command."))))])
    : Promise.reject(new Error("Debugger is not attached to the tab with id: " + t.tabId + ".")));
  s.letNext = () => { held = false; };   // what comes next is not held; what is held stays so
  w.host(WAITING);
  await settle(30);
  assert.deepEqual(created(w).length, 1);
  assert.deepEqual(w.sent("shared"), []);
  return s;
}
async function popupOf(w) {
  w.chrome.runtime.sendMessage = w.fromPopup;
  const doc = fakeDocument(), root = doc.createElement("main");
  const { refresh } = await createPopup({ chrome: w.chrome, document: doc, root });
  const labels = () => findAll(root, "button").map((b) => (b.children.length ? b.children[0] : b).textContent);
  return { refresh, labels, text: () => findAll(root, "p").map((p) => p.textContent).join("\n"),
    press: (label) => findAll(root, "button")[labels().indexOf(label)].click() };
}
const auto = (folder) => `|auto|${HUB}|${folder}`;

test("stop_while_opening", async (t) => {
  for (const stage of STAGES) {
    await t.test(`the popup shows the tab that is ${stage} and its Stop, which holds and ends automation mode at once`, async () => {
      const { w, release } = await openingAt(stage, { sites: { ...TRUSTED, [auto(A)]: true } });
      const p = await popupOf(w);
      assert.match(p.text(), /Opening a tab for projects\/a \(/);
      assert.deepEqual(p.labels().filter((l) => l === "Stop"), ["Stop"]);
      p.press("Stop");
      const at = await ask(w, "state");
      assert.equal(at.waiting[0].held, true);
      assert.equal(at.waiting[0].automation, false);
      assert.equal(at.opening, null);
      await settle(30);
      assert.equal(w.store.has(auto(A)), false);
      assert.equal(heldInStore(w), true);
      release();
      await go();
      assert.deepEqual(w.sent("shared"), []);
      assert.deepEqual(removed(w), [8]);
      assert.equal(created(w).length, 1);
      await p.refresh();
      assert.ok(!p.labels().includes("Stop"));
      assert.doesNotMatch(p.text(), /Opening a tab/);
    });
  }
  await t.test("nothing opening, or a tab shared: no such line", async () => {
    const none = await popupOf(setup({ sites: LISTS }).w);
    assert.doesNotMatch(none.text(), /Opening a tab/);
    const { w } = await shared();
    const p = await popupOf(w);
    assert.doesNotMatch(p.text(), /Opening a tab/);
    assert.deepEqual(p.labels().filter((l) => l === "Stop"), ["Stop"]);
  });
});

test("hand_share_of_the_opening_tab", async (t) => {
  for (const stage of STAGES) {
    for (const [folder, code] of [[A, "K7Q2"], [B, "M3X9"]]) {
      await t.test(`while it is ${stage}, with ${folder}: shared, and the person's from then on`, async () => {
        const { w, bg, on, release, letNext } = await openingAt(stage);
        letNext();
        const sharing = ask(w, "share", { tabId: 8, folder, code });
        await settle(30);
        release();
        assert.deepEqual(await sharing, { ok: true });
        await go();
        assert.equal(bg.state().shared.folder, folder);
        assert.deepEqual(w.sent("shared").map((m) => m.folder), [folder]);
        assert.ok(on.has(8), "still attached");
        assert.deepEqual([...w.rules.values()][0].condition.tabIds, [8], "the gate holds it");
        assert.deepEqual(w.session.get("ownTabs") || [], []);
        await ask(w, "stop");
        await go();
        assert.ok(!removed(w).includes(8), "never closed by us");
        assert.ok(w.tabs.includes(8));
      });
    }
  }
  await t.test("a call of the opening that is answered late does not detach the person's share", async () => {
    const s = await openingAt("attached"), { w, bg, on } = s;
    s.late = true;
    s.letNext();
    assert.deepEqual(await ask(w, "share", { tabId: 8, folder: B, code: "M3X9" }), { ok: true });
    s.release();
    await go();
    assert.ok(on.has(8), "still attached");
    assert.equal(bg.state().shared.folder, B);
  });
  await t.test("a wrong code takes nothing: the tab is shared as the folder's own", async () => {
    const { w, bg, release } = await openingAt("loading");
    assert.equal((await ask(w, "share", { tabId: 8, code: "AAAA" })).ok, false);
    release();
    await wait(120);
    await go();
    assert.equal(bg.state().shared.folder, A);
    await ask(w, "stop");
    await go();
    assert.deepEqual(removed(w), [8]);
  });
  await t.test("a tab that would not close, shared by hand: no longer ours to close", async () => {
    const later = timers();
    const { w } = await shared({}, later.opts);
    w.removeError = "Tabs cannot be edited right now";
    await ask(w, "stop");
    await go();
    assert.deepEqual(w.session.get("ownTabs"), [8]);
    assert.equal((await ask(w, "share", { tabId: 8, code: "K7Q2" })).ok, true);
    w.removeError = null;
    await later.run();
    await ask(w, "stop");
    await go();
    assert.deepEqual(removed(w), [8], "the first try only");
    assert.deepEqual(w.session.get("ownTabs"), []);
  });
});

test("another_folder_gets_its_turn", async (t) => {
  const last = { ...BOTH, [list(A)]: ["https://second.test"] };   // the page is on example.test: off this list
  await t.test("after a failed opening, with no further message; then it ends", async () => {
    const { w } = setup({ sites: last });
    w.host(WAITING);
    await go();
    assert.deepEqual(created(w).map((c) => c.url), ["https://second.test", OK]);
    assert.deepEqual(w.sent("shared").map((m) => m.folder), [B]);
    const bad = setup({ sites: BOTH, page: EVIL + "/" });
    bad.w.host(WAITING);
    await go();
    assert.equal(created(bad.w).length, 2, "one try each");
    assert.equal(bad.w.tabs.length, 1);
  });
  await t.test("after a cancel that lands before a folder is picked", async () => {
    const { w } = setup({ sites: BOTH });
    w.host(WAITING);
    w.host({ type: "closed", folder: A, hub: HUB });
    await go();
    assert.deepEqual(w.sent("shared").map((m) => m.folder), [B]);
    assert.equal(created(w).length, 1);
  });
  const ends = { "Cancel on the debugging bar": (w) => w.ev.detach.fire({ tabId: 8 }, "canceled_by_user"), "the tab closed": (w) => w.ev.removed.fire(8) };
  for (const [name, end] of Object.entries(ends)) {
    for (const stage of ["shared", "attached"]) {
      await t.test(`${name} (${stage}): A is held and B gets its tab, with no further message`, async () => {
        const { w, release, on } = stage === "shared" ? await shared({ sites: BOTH }) : await openingAt(stage, { sites: BOTH });
        if (on) on.delete(8);   // Chrome has ended the session itself
        end(w);
        if (release) release();
        await go();
        assert.equal(heldInStore(w), true);
        assert.equal(w.sent("shared").at(-1).folder, B);
        assert.equal(created(w).length, 2);
      });
    }
  }
  for (const [name, change] of Object.entries({ "closed": (w) => w.host({ type: "closed", folder: B, hub: HUB }), "trust off": (w) => trust(w, false, { folder: B }) })) {
    await t.test(`${name} for B while A opens: A is shared all the same`, async () => {
      const { w, release } = await openingAt("attached", { sites: BOTH });
      await change(w);
      release();
      await go();
      assert.deepEqual(w.sent("shared").map((m) => m.folder), [A]);
      assert.deepEqual(removed(w), []);
    });
  }
  await t.test("a session closed in one hub leaves the same folder of another hub its turn", async () => {
    const entries = [WAITING.entries[0], { folder: A, hub: HUB2, hubName: "two", code: "AAAA" }];
    const { w } = setup({ sites: { ...TRUSTED, [list(A, HUB2)]: [OK], [trustKey(A, HUB2)]: true } });
    w.host({ type: "waiting", entries });
    await go();
    w.host({ type: "closed", folder: A, hub: HUB });
    await go();
    assert.deepEqual(w.sent("shared").map((m) => m.hub), [HUB, HUB2]);
  });
});

// the worker's timers of over 100 ms, run when the test says so
function timers() {
  let kept = [];
  return { opts: { setTimeout: (f, ms) => { if (ms === 100) return setImmediate(f); const x = { f, ms }; kept.push(x); return x; },
    clearTimeout: (x) => { kept = kept.filter((k) => k !== x); } },
  get waiting() { return kept.length; },
  run: async () => { const now = kept; kept = []; for (const x of now) x.f(); await go(); } };
}

test("a_tab_that_would_not_close", async (t) => {
  const stuck = "Tabs cannot be edited right now (user may be dragging a tab).";
  const starts = {
    "its share ended": async (later) => { const s = await shared({}, later.opts); s.w.removeError = stuck; await ask(s.w, "stop"); await go(); return s; },
    "a worker before this one left it": async (later) => {
      const s = setup({ sites: LISTS, session: new Map([["ownTabs", [8]]]), before: (x) => { x.tabs.push(8); x.removeError = stuck; } }, later.opts);
      await go();
      return s;
    },
  };
  for (const [name, start] of Object.entries(starts)) {
    await t.test(name + ": its id is kept, and it is tried again a few times at most", async () => {
      const later = timers();
      const { w } = await start(later);
      assert.deepEqual(w.session.get("ownTabs"), [8]);
      assert.deepEqual(removed(w), [8]);
      for (let i = 0; i < 10; i++) await later.run();
      assert.equal(later.waiting, 0);
      assert.deepEqual(removed(w), [8, 8, 8, 8]);
      assert.deepEqual(w.session.get("ownTabs"), [8], "left for the next worker");
    });
    await t.test(name + ": closed by the next try", async () => {
      const later = timers();
      const { w } = await start(later);
      w.removeError = null;
      await later.run();
      assert.ok(!w.tabs.includes(8));
      assert.deepEqual(w.session.get("ownTabs"), []);
      assert.equal(later.waiting, 0);
    });
    await t.test(name + ": the person closes it: not tried again", async () => {
      const later = timers();
      const { w } = await start(later);
      w.ev.removed.fire(8);
      await later.run();
      assert.deepEqual(removed(w), [8]);
      assert.deepEqual(w.session.get("ownTabs"), []);
    });
  }
  await t.test("a tab that is gone is not tried again", async () => {
    const later = timers();
    const { w } = setup({ sites: LISTS, session: new Map([["ownTabs", [8]]]),
      before: (x) => { x.removeError = "No tab with id: 8."; x.chrome.tabs.get = async () => { throw new Error("No tab with id: 8."); }; } }, later.opts);
    await go();
    assert.equal(later.waiting, 0);
    assert.deepEqual(removed(w), [8]);
    assert.deepEqual(w.session.get("ownTabs"), []);
  });
});

test("popup_says_why_no_tab", async (t) => {
  const line = /No tab was shared with projects\/a \([^)]*\): (.*)\.$/m;
  const cases = {
    "the page went to a site that is not allowed": { page: EVIL + "/secret-path" },
    "the page did not load, or its address could not be read": { page: null },
    "the tab could not be attached": { attachError: "chrome-says-this" },
    "the page shows a dialog": { before: (w) => { w.dialogAtShare = true; } },
    "the tab could not be made ready": { before: (w) => { w.rulesError = "chrome-says-this"; } },
    "the tab could not be opened": { before: (w) => { w.chrome.tabs.create = async () => { throw new Error("chrome-says-this"); }; } },
  };
  for (const [why, opts] of Object.entries(cases)) {
    await t.test(why, async () => {
      const { w } = setup(opts, { setTimeout: (f) => setImmediate(f) });
      w.host(WAITING);
      await go();
      const p = await popupOf(w);
      assert.equal((p.text().match(line) || [])[1], why);
      assert.doesNotMatch(p.text().match(line)[0], /evil/);   // the person's own tab is on that site here, and is named
      assert.doesNotMatch(p.text(), /secret-path|chrome-says-this/);
      assert.equal(p.text().match(/No tab was shared/g).length, 1);
    });
  }
  await t.test("gone once a tab is shared for the folder, or the person acts; not when another folder's is shared", async () => {
    const off = { page: EVIL + "/" };
    const one = setup(off);
    one.w.host(WAITING);
    await go();
    assert.match((await popupOf(one.w)).text(), line);
    one.w.page = OK + "/";
    one.w.goes("active");
    await go();
    assert.equal(one.w.sent("shared").length, 1);
    assert.doesNotMatch((await popupOf(one.w)).text(), line);
    const two = setup({ sites: { ...LISTS, ...BOTH, [list(A)]: ["https://second.test"] } });
    two.w.host(WAITING);
    await go();
    assert.equal(two.bg.state().shared.folder, B);
    const p = await popupOf(two.w);
    assert.match(p.text(), line);
    p.press("Stop");
    await go();
    const three = setup(off);
    three.w.host(WAITING);
    await go();
    await trust(three.w, false);
    await go();
    assert.doesNotMatch((await popupOf(three.w)).text(), line);
  });
  await t.test("an opening the person or the session ended is no failure", async () => {
    for (const end of [(w) => ask(w, "stop"), (w) => w.host({ type: "closed", folder: A, hub: HUB }), (w) => w.goes("idle")]) {
      const { w, release } = await openingAt("attached");
      await end(w);
      release();
      await go();
      assert.doesNotMatch((await popupOf(w)).text(), line);
    }
  });
});

test("trust_and_what_it_leaves_alone", async (t) => {
  await t.test("a share by hand while an own tab is shared is refused; the own tab stays", async () => {
    const { w, bg } = await shared();
    for (const [folder, code] of [[A, "K7Q2"], [B, "M3X9"]]) assert.equal((await ask(w, "share", { tabId: 7, folder, code })).ok, false);
    await go();
    assert.equal(bg.state().shared.folder, A);
    assert.deepEqual(removed(w), []);
    assert.deepEqual(w.sent("stopped"), []);
  });
  await t.test("switched off with automation mode on: automation mode stays on", async () => {
    const { w } = await shared({ sites: { ...TRUSTED, [auto(A)]: true } });
    await trust(w, false);
    await go();
    assert.equal(w.store.get(auto(A)), true);
  });
  await t.test("switched off for another folder: the shared one stays", async () => {
    const { w, bg } = await shared({ sites: BOTH });
    await trust(w, false, { folder: B });
    await go();
    assert.equal(bg.state().shared.folder, A);
    assert.deepEqual(removed(w), []);
  });
  await t.test("the rules fail on a list change: the share ends and no second tab opens by itself", async () => {
    const { w, bg } = await shared();
    w.rulesError = "no";
    await ask(w, "remove", { origin: "https://second.test" });
    w.host(WAITING);
    await go();
    assert.equal(bg.state().shared, null);
    assert.equal(created(w).length, 1);
    w.rulesError = null;
    await ask(w, "resume");
    await go();
    assert.equal(created(w).length, 2, "the person acted again");
  });
  await t.test("a refused switch and a refused Resume show their errors", async () => {
    for (const [type, label, sites] of [["trust", "Always allow " + A, LISTS], ["resume", "Resume " + A, { ...TRUSTED, [holdKey(A)]: true }]]) {
      const { w } = setup({ sites });
      w.host(WAITING);
      const p = await popupOf(w);
      w.chrome.runtime.sendMessage = async (m) => (m.type === type ? { ok: false, error: "refused: " + type } : w.fromPopup(m));
      p.press(label);
      await go();
      assert.match(p.text(), new RegExp("refused: " + type));
      w.chrome.runtime.sendMessage = async (m) => (m.type === type ? undefined : w.fromPopup(m));
      p.press(label);
      await go();
      assert.match(p.text(), type === "trust" ? /always allow was not changed/ : /the folder was not resumed/);
    }
  });
  await t.test("a waiting trusted folder has one switch, though it is in the list of trusted ones too", async () => {
    const { w } = setup({ sites: { ...TRUSTED, [holdKey(A)]: true } });
    w.host(WAITING);
    const state = await ask(w, "state");
    assert.equal(state.trusting.length, 1);
    const p = await popupOf(w);
    assert.equal(p.labels().filter((l) => l === "Stop always allowing " + A).length, 1);
    assert.equal(p.labels().filter((l) => l === "Resume " + A).length, 1);
  });
  await t.test("Resume when storage removes nothing: a worker after this one reads it as not held", async () => {
    const { w } = setup({ sites: { ...TRUSTED, [holdKey(A)]: true } });
    w.chrome.storage.local.remove = async () => { throw new Error("disk"); };
    assert.equal((await ask(w, "resume")).ok, true);
    assert.deepEqual(await createSites(w.chrome.storage.local).trust(HUB, A), { trusted: true, held: false });
  });
});

test("listing_says_so", () => {
  const flat = (p) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\s+/g, " ");
  const listing = flat("../store/listing.md"), privacy = flat("../../docs/privacy.md");
  for (const [name, text] of [["listing", listing], ["privacy", privacy]]) {
    assert.match(text, /always allow/i, name);
    assert.match(text, /with no click/i, name);
    assert.match(text, /off until you switch it on/i, name);
    assert.match(text, /no code to check/i, name);
    assert.match(text, /any agent session of that folder/i, name);
    assert.match(text, /signed in/i, name);
    assert.match(text, /until you press "Resume"/i, name);
  }
  assert.match(privacy, /which folders you always allow/);
  for (const text of [listing, privacy]) assert.match(text, /With automation mode on too, [^.]*while you are away/);
  const part = (name) => listing.split(`### ${name} `)[1].split(" ##")[0];
  for (const name of ["debugger", "storage", "activeTab", "idle"]) assert.match(part(name), /always allow/i, name);
  assert.match(listing.split("## Single purpose")[1].split(" ## ")[0], /always allow/i);
});

let starting = null;
after(async () => { if (starting) { const c = await starting.catch(() => null); if (c) await c.end(); } });

// the plan asks for this beyond the criteria: Chrome itself attaches and reads a background tab the extension opened
test("own_tab_in_chrome", async (t) => {
  const c = await (starting = startChrome());
  const until = async (f) => { for (const end = Date.now() + 15000; ;) { const v = await f(); if (v || Date.now() > end) return v; await wait(25); } };
  const before = await c.t.tabs();
  const others = async () => (await c.t.tabs()).filter((id) => !before.includes(id));
  const shares = async () => (await c.run("t.posted.filter((m) => m.type === 'shared')"));
  await t.test("a background tab is attached, read and closed, with no tabs permission", async () => {
    assert.ok(!(await c.run("chrome.runtime.getManifest().permissions")).includes("tabs"));
    c.pages["/"] = { html: "<!doctype html><title>own</title><body><h1>own tab</h1><button onclick='clicks++'>Press</button><script>var clicks = 0</script>" };
    await c.t.trust([c.at.ok]);
    assert.ok(await until(async () => (await shares()).length === 1), "shared");
    const [tab, ...more] = await others();
    assert.deepEqual(more, []);
    const seen = await c.run(`chrome.tabs.get(${tab})`);
    assert.equal(seen.active, false);
    assert.equal(seen.url, undefined, "Chrome gives no address without the permission");
    assert.notEqual(seen.groupId, -1, "in a tab group with no tabGroups permission (story BX23)");
    const snap = await c.t.command("snapshot", {});
    assert.equal(snap.ok, true, JSON.stringify(snap));
    assert.match(JSON.stringify(snap.result), /own tab/);
    const seenText = JSON.stringify(snap.result);
    const line = seenText.split("\\n").find((l) => l.includes("Press") && /\be\d+\b/.test(l));
    assert.ok(line, seenText);
    const ref = /\be\d+\b/.exec(line)[0];
    const from = Date.now();
    assert.deepEqual((await c.t.command("click", { ref })).result, "clicked");
    const took = Date.now() - from;
    assert.equal(await c.t.value(tab, "clicks"), 1, "the page got the click in a tab nobody is looking at");
    assert.ok(took < 3000, `Chrome holds each click in a hidden tab for 5 s: ${took} ms`);
    assert.equal((await c.run(`chrome.tabs.get(${tab})`)).active, false, "still in the background");
    await c.t.idle();
    assert.ok(await until(async () => (await others()).length === 0), "closed when the share ends");
  });
  await t.test("a site that sends the tab off the list: not shared, closed", async () => {
    c.pages["/"] = { html: `<!doctype html><script>location.replace(${JSON.stringify(c.at.evil + "/x")})</script>` };
    const had = (await shares()).length;
    c.hits.length = 0;
    await c.t.back();
    assert.ok(await until(() => c.hits.some((h) => h.includes("evil.test"))), "it went there");
    assert.ok(await until(async () => (await others()).length === 0), "closed");
    await wait(500);
    assert.equal((await shares()).length, had);
    assert.deepEqual(await others(), []);
  });
  await t.test("the tab a stopped worker left is closed by the next", async () => {
    c.pages["/"] = { html: "<!doctype html><title>own</title><body>own" };
    await c.t.idle();
    await c.t.back();
    const [left] = await until(async () => { const o = await others(); return o.length === 1 && (await c.run("t.posted.at(-1).type")) === "shared" ? o : null; });
    await c.restart();
    assert.ok(await until(async () => !(await c.t.tabs()).includes(left)), "closed");
  });
});

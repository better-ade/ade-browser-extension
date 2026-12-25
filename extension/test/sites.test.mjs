// story BX2, AC1, AC2, AC7 and AC8: each folder of each hub has its own list of exact origins; only the popup changes
// it, and a share needs the tab's origin on it
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBackground } from "../background.js";
import { createPopup } from "../popup.js";
import { createSites, originOf } from "../sites.js";
import { CHROME_NAV, EXT_ID, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

const OTHER_HUB = "ba9876543210";
const KEY = HUB + "|projects/a";
const NOT_ALLOWED = (o) => `site not allowed: ${JSON.stringify(o)}; add it from the ADE Browser button`;
const PROBE = Object.freeze({ probe: (ctx) => ctx.cdp("Page.enable", {}) });

function setup({ sites = {}, waiting = WAITING, ...rest } = {}) {
  const w = world({ sites, send: () => ({}), ...rest });
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands: PROBE });
  w.host(waiting);
  // the popup reaches the background the way Chrome delivers it: a runtime message from popup.html
  w.chrome.runtime.sendMessage = (msg) => w.fromPopup(msg);
  return { w, bg };
}
async function openPopup(w) {
  const doc = fakeDocument();
  const root = doc.createElement("main");
  await createPopup({ chrome: w.chrome, document: doc, root });
  return root;
}

test("site_added_only_from_popup", async () => {
  const { w } = setup();
  const allow = { type: "allow", hub: HUB, folder: "projects/a", origin: "https://example.test" };
  // from the host: as a message, with an id, and as a command
  w.host(allow);
  w.host({ ...allow, id: 1 });
  w.host({ id: 2, folder: "projects/a", hub: HUB, cmd: "allow", args: allow });
  await settle();
  // from a page, another extension, another page of this extension, the popup page in a tab, or no sender
  const senders = [
    { id: EXT_ID, url: "https://example.test/", tab: { id: 7 } },
    { id: "ponmlkjihgfedcbaponmlkjihgfedcba", url: "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/popup.html" },
    { id: EXT_ID, url: `chrome-extension://${EXT_ID}/other.html` },
    { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html`, tab: { id: 7 } },
    { id: EXT_ID },
    { url: `chrome-extension://${EXT_ID}/popup.html` },
    undefined,
  ];
  for (const sender of senders) {
    assert.equal(await w.message(allow, sender), undefined, JSON.stringify(sender));
  }
  await settle();
  assert.deepEqual([...w.store.keys()], [], "the list is unchanged");
  assert.deepEqual(w.calls("storage.set"), []);
  // nor can they remove a site the person allowed
  w.store.set(HUB + "|ops/b", ["https://example.test"]);
  const remove = { type: "remove", hub: HUB, folder: "ops/b", origin: "https://example.test" };
  w.host(remove);
  for (const sender of senders) assert.equal(await w.message(remove, sender), undefined);
  await settle();
  assert.deepEqual(w.store.get(HUB + "|ops/b"), ["https://example.test"]);
  assert.deepEqual(w.calls("storage.remove"), []);
  // the popup can't fill a list for a folder no agent session is waiting for
  assert.equal((await w.fromPopup({ ...allow, folder: "nowhere" })).ok, false);
  assert.equal((await w.fromPopup({ ...allow, hub: OTHER_HUB })).ok, false);
  assert.deepEqual(w.calls("storage.set"), []);
  // from the popup page it is added
  assert.deepEqual(await w.fromPopup(allow), { ok: true });
  assert.deepEqual(w.store.get(KEY), ["https://example.test"]);
});

test("share_needs_allowed_origin", async (t) => {
  await t.test("off the list: refused, and nothing attaches; after Allow it works", async () => {
    const { w, bg } = setup();
    assert.deepEqual(await bg.share(7, HUB, "projects/a", "K7Q2"), { ok: false, error: NOT_ALLOWED("https://example.test") });
    const viaPopup = await w.fromPopup({ type: "share", tabId: 7, folder: "projects/a", hub: HUB, code: "K7Q2" });
    assert.deepEqual(viaPopup, { ok: false, error: NOT_ALLOWED("https://example.test") });
    assert.deepEqual(w.calls("attach"), []);
    assert.deepEqual(w.sent("shared"), []);
    assert.equal(bg.state().shared, null);
    assert.notEqual(w.badge, "ADE");
    // allowed for another folder is not enough
    assert.deepEqual(await w.fromPopup({ type: "allow", hub: HUB, folder: "ops/b", origin: "https://example.test" }), { ok: true });
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, false);
    assert.deepEqual(w.calls("attach"), []);
    // after Allow it works
    assert.deepEqual(await w.fromPopup({ type: "allow", hub: HUB, folder: "projects/a", origin: "https://example.test" }), { ok: true });
    assert.deepEqual(await bg.share(7, HUB, "projects/a", "K7Q2"), { ok: true });
    assert.deepEqual(w.calls("attach"), [["attach", 7, "1.3"]]);
    assert.deepEqual(w.sent("shared"), [{ type: "shared", folder: "projects/a", hub: HUB, origin: "https://example.test", code: "K7Q2" }]);
  });
  await t.test("a page that is not http or https: nothing to allow, nothing shared", async () => {
    for (const page of ["chrome://settings/", "file:///etc/hosts", "about:blank", "data:text/html,hi"]) {
      const { w, bg } = setup({ sites: { [KEY]: ["https://example.test"] }, page });
      const root = await openPopup(w);
      assert.ok(!root.textContent.includes("Allow"), page);
      assert.ok(root.textContent.includes("Only http and https sites can be shared."), page);
      for (const b of findAll(root, "button")) b.click();
      await settle();
      assert.deepEqual(w.calls("attach"), [], page);
      assert.deepEqual(await bg.share(7, HUB, "projects/a", "K7Q2"), { ok: false, error: NOT_ALLOWED("this page") });
      assert.deepEqual(w.calls("attach"), []);
    }
  });
  await t.test("no url from Chrome (no activeTab grant): refused", async () => {
    const { w, bg } = setup({ sites: { [KEY]: ["https://example.test"] } });
    w.noTabUrls = true;
    assert.deepEqual(await bg.share(7, HUB, "projects/a", "K7Q2"), { ok: false, error: NOT_ALLOWED("this page") });
    assert.deepEqual(w.calls("attach"), []);
  });
});

// story BX15: on a site not yet allowed, one press allows it for that folder and shares the tab; the button shows the
// site, the folder, the hub and the code it stands for, and share() still makes its own checks
test("allow_shares_in_one_click", async (t) => {
  await t.test("the button names the site, folder, hub and code; pressing it allows the site and shares the tab", async () => {
    const { w, bg } = setup();
    const root = await openPopup(w);
    const b = findAll(root, "button");
    assert.equal(b.length, 8, "a share button, then an any-site, an automation and an always-allow switch, for each folder");
    for (const [i, e] of WAITING.entries.entries()) {
      const text = b[i].textContent;
      assert.ok(text.startsWith("Allow https://example.test for " + e.folder + " and share this tab"), text);
      assert.ok(text.includes("Hub: " + e.hubName), text);
      assert.ok(text.includes("Code: " + e.code), text);
    }
    assert.deepEqual(w.calls("attach"), [], "nothing is shared before the press");
    b[0].click();
    await settle();
    assert.deepEqual(w.store.get(KEY), ["https://example.test"]);
    assert.equal(w.store.get(HUB + "|ops/b"), undefined, "the other folder's list is its own");
    assert.deepEqual(w.calls("attach"), [["attach", 7, "1.3"]]);
    assert.deepEqual(w.sent("shared"), [{ type: "shared", folder: "projects/a", hub: HUB, origin: "https://example.test", code: "K7Q2" }]);
    assert.equal(bg.state().shared.folder, "projects/a");
    assert.deepEqual(findAll(root, "button").map((x) => x.textContent), ["Remove https://example.test", "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
  });
  await t.test("the site was not allowed: nothing is shared, and the popup says so", async () => {
    const { w, bg } = setup();
    const asked = [];
    w.chrome.runtime.sendMessage = async (msg) => {
      asked.push(msg.type);
      return msg.type === "allow" ? { ok: false, error: "the list could not be written" } : w.fromPopup(msg);
    };
    const root = await openPopup(w);
    findAll(root, "button")[0].click();
    await settle();
    assert.ok(!asked.includes("share"), "no share is asked for");
    assert.deepEqual(w.calls("attach"), []);
    assert.equal(bg.state().shared, null);
    assert.ok(root.textContent.includes("the list could not be written"));
  });
  await t.test("the tab moved to another site after the popup opened: only the site shown is allowed, nothing is shared", async () => {
    const { w } = setup();
    const root = await openPopup(w);
    w.page = "https://moved.test/";
    findAll(root, "button")[0].click();
    await settle();
    assert.deepEqual(w.store.get(KEY), ["https://example.test"]);
    assert.deepEqual(w.calls("attach"), []);
    assert.ok(root.textContent.includes("the tab moved to another site; it was not shared"));
  });
  await t.test("the tab moved to another site already on the list: that site is not shared in its place", async () => {
    const { w, bg } = setup({ sites: { [KEY]: ["https://bank.test"] } });
    const root = await openPopup(w);
    w.page = "https://bank.test/";
    findAll(root, "button")[0].click();
    await settle();
    assert.deepEqual(w.calls("attach"), []);
    assert.equal(bg.state().shared, null);
    assert.ok(root.textContent.includes("the tab moved to another site; it was not shared"));
  });
  await t.test("the code changed after the popup opened: nothing is shared", async () => {
    const { w } = setup();
    const root = await openPopup(w);
    w.host({ type: "waiting", entries: [{ ...WAITING.entries[0], code: "NEW9" }] });
    findAll(root, "button")[0].click();
    await settle();
    assert.deepEqual(w.calls("attach"), []);
    assert.ok(root.textContent.includes("that code is not the one the agent's session gave"));
  });
});

test("lists_are_per_hub_and_folder", async (t) => {
  await t.test("one list per hub id and folder, under the key <hub id>|<folder>", async () => {
    const w = world({ sites: {} });
    const sites = createSites(w.chrome.storage.local);
    await sites.add(HUB, "projects/a", "https://example.test");
    assert.equal(await sites.allowed(HUB, "projects/a", "https://example.test"), true);
    assert.equal(await sites.allowed(HUB, "ops/b", "https://example.test"), false, "another folder");
    assert.equal(await sites.allowed(OTHER_HUB, "projects/a", "https://example.test"), false, "the same folder in another hub");
    assert.deepEqual(await sites.list(OTHER_HUB, "projects/a"), [], "starts empty");
    assert.deepEqual([...w.store.keys()], [KEY]);
    // twice is once
    await sites.add(HUB, "projects/a", "https://example.test");
    assert.deepEqual(await sites.list(HUB, "projects/a"), ["https://example.test"]);
    // two at once: neither is lost
    await Promise.all([sites.add(HUB, "ops/b", "https://one.test"), sites.add(HUB, "ops/b", "https://two.test")]);
    assert.deepEqual((await sites.list(HUB, "ops/b")).sort(), ["https://one.test", "https://two.test"]);
    // a hub id never holds "|", so no two (hub, folder) pairs share a key
    await sites.add(HUB, "p|q", "https://example.test");
    assert.equal(await sites.allowed(HUB + "|p", "q", "https://example.test"), false);
    assert.deepEqual(await sites.list(HUB + "|p", "q"), []);
    await assert.rejects(sites.add(HUB + "|p", "q", "https://example.test"));
    for (const [hub, folder] of [["", "projects/a"], [HUB, ""], [undefined, "projects/a"], [HUB, null], [HUB, "x".repeat(513)]]) {
      assert.equal(await sites.allowed(hub, folder, "https://example.test"), false);
      await assert.rejects(sites.add(hub, folder, "https://example.test"));
    }
  });
  await t.test("the same folder under two hubs: two lists, and the popup shows each hub's name", async () => {
    const waiting = { type: "waiting", entries: [
      { folder: "projects/a", hub: HUB, hubName: "hub-one", code: "K7Q2" },
      { folder: "projects/a", hub: OTHER_HUB, hubName: "hub-two", code: "Z9Z9" },
    ] };
    const { w, bg } = setup({ sites: { [KEY]: ["https://example.test"] }, waiting });
    const root = await openPopup(w);
    const b = findAll(root, "button");
    assert.equal(b.length, 8, "a share button, then an any-site, an automation and an always-allow switch, for each folder");
    assert.ok(b[0].textContent.startsWith("Share this tab with projects/a"), b[0].textContent);
    assert.ok(b[0].textContent.includes("Hub: hub-one"));
    assert.ok(b[1].textContent.startsWith("Allow https://example.test for projects/a"), b[1].textContent);
    assert.ok(b[1].textContent.includes("Hub: hub-two"));
    // the second hub's folder can't share on the first hub's list
    assert.deepEqual(await bg.share(7, OTHER_HUB, "projects/a", "Z9Z9"), { ok: false, error: NOT_ALLOWED("https://example.test") });
    assert.deepEqual(w.calls("attach"), []);
    // allowing it for the second hub leaves the first hub's list as it was
    b[1].click();
    await settle();
    assert.deepEqual(w.store.get(OTHER_HUB + "|projects/a"), ["https://example.test"]);
    assert.deepEqual(w.store.get(KEY), ["https://example.test"]);
    // that press shared the tab with the second hub's folder, not the first's (story BX15)
    assert.equal(bg.state().shared.hub, OTHER_HUB);
    assert.deepEqual(await w.fromPopup({ type: "stop" }), { ok: true, stopped: true });
    // shared: the popup names the hub next to the folder
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
    const shared = await openPopup(w);
    assert.ok(shared.textContent.includes("Shared with projects/a"));
    assert.ok(shared.textContent.includes("Hub: hub-one"));
    assert.ok(!shared.textContent.includes("hub-two"));
  });
  await t.test("a hub with no name shows its id", async () => {
    const waiting = { type: "waiting", entries: [
      { folder: "projects/a", hub: HUB, code: "K7Q2" },
      { folder: "projects/a", hub: OTHER_HUB, hubName: "", code: "Z9Z9" },
    ] };
    const { w, bg } = setup({ sites: { [KEY]: ["https://example.test"] }, waiting });
    const b = findAll(await openPopup(w), "button");
    assert.ok(b[0].textContent.includes("Hub: " + HUB), b[0].textContent);
    assert.ok(b[1].textContent.includes("Hub: " + OTHER_HUB), b[1].textContent);
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
    assert.ok((await openPopup(w)).textContent.includes("Hub: " + HUB));
  });
});

test("origin_exact", async (t) => {
  await t.test("originOf gives scheme, host and port, for http and https only", () => {
    assert.equal(originOf("https://a.test:8443/x?y#z"), "https://a.test:8443");
    assert.equal(originOf("https://a.test:443/x"), "https://a.test");
    assert.equal(originOf("http://a.test/"), "http://a.test");
    assert.equal(originOf("HTTPS://A.TEST/"), "https://a.test");
    assert.equal(originOf("https://a.test@evil.test/"), "https://evil.test", "the host is evil.test");
    for (const u of ["chrome://settings/", "file:///etc/hosts", "data:text/html,hi", "about:blank", "view-source:https://a.test/",
      "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html", "javascript:alert(1)", "blob:https://a.test/1",
      "ftp://a.test/", "ws://a.test/", "not a url", "/relative", "", undefined, null, 42, {}, { toString: () => "https://a.test/" }]) {
      assert.equal(originOf(u), null, String(u));
    }
  });
  await t.test("https://a.test allows itself and nothing else", async () => {
    const w = world({ sites: { [KEY]: ["https://a.test"] } });
    const sites = createSites(w.chrome.storage.local);
    assert.equal(await sites.allowed(HUB, "projects/a", "https://a.test"), true);
    assert.equal(await sites.allowed(HUB, "projects/a", originOf("https://a.test:443/any/path?q=1")), true);
    for (const url of ["http://a.test", "https://a.test:8443", "https://sub.a.test", "https://a.test.evil.test", "https://a.test@evil.test"]) {
      assert.equal(await sites.allowed(HUB, "projects/a", originOf(url)), false, url);
    }
    // only an exact origin is ever looked up or stored: no paths, other spellings or wildcards
    for (const o of ["https://a.test/", "https://A.test", "https://a.test:443", " https://a.test", "https://*.test", "*", "a.test"]) {
      assert.equal(await sites.allowed(HUB, "projects/a", o), false, o);
      await assert.rejects(sites.add(HUB, "projects/a", o), o);
    }
    assert.deepEqual(await sites.list(HUB, "projects/a"), ["https://a.test"]);
  });
  await t.test("the guard and the popup agree", async () => {
    const { w, bg } = setup({ sites: { [KEY]: ["https://a.test"] }, page: "https://a.test/start" });
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
    let id = 0;
    const run = async () => { w.host({ id: ++id, folder: "projects/a", hub: HUB, cmd: "probe", args: {} }); await settle(); return w.replies().find((r) => r.id === id); };
    assert.equal((await run()).ok, true);
    const cases = [["http://a.test/", "http://a.test"], ["https://a.test:8443/", "https://a.test:8443"], ["https://sub.a.test/", "https://sub.a.test"],
      ["https://a.test.evil.test/", "https://a.test.evil.test"], ["https://a.test@evil.test/", "https://evil.test"]];
    for (const [page, origin] of cases) {
      w.page = page;
      assert.deepEqual(await run(), { id, ok: false, error: NOT_ALLOWED(origin) }, page);
    }
    assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
    w.page = "https://a.test/other?x=1";
    assert.equal((await run()).ok, true);
    // the popup sends only an exact origin, and the background takes only an exact one
    for (const origin of ["https://a.test/", "https://evil.test/x", "HTTPS://A.TEST"]) {
      assert.equal((await w.fromPopup({ type: "allow", hub: HUB, folder: "projects/a", origin })).ok, false, origin);
    }
    assert.deepEqual(w.store.get(KEY), ["https://a.test"]);
  });
});

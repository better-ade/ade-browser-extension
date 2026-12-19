// story BX2, AC3 to AC6, AC9 and AC10: every command is checked when it runs, against the origin the page's own history
// gives; navigate checks its target; a tab that lands off the list pauses the share
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createBackground } from "../background.js";
import { checkCdp } from "../cdp-policy.js";
import { createPopup } from "../popup.js";
import { createSites } from "../sites.js";
import { CHROME_NAV, EXT_ID, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

const KEY = HUB + "|projects/a";
const NOT_ALLOWED = (o) => `site not allowed: ${JSON.stringify(o)}; add it from the ADE Browser button`;
// a read, an act and a navigate, for the tests only (BX5 and BX6 ship the real ones)
const COMMANDS = Object.freeze({
  read: (ctx) => ctx.cdp("Accessibility.getFullAXTree", {}),
  act: (ctx) => ctx.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 }),
  navigate: (ctx, a) => ctx.cdp("Page.navigate", { url: a.url }),
  raw: (ctx, a) => ctx.cdp(a.method, a.params),
});
const BAD_URLS = ["javascript:alert(document.cookie)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd",
  "chrome://settings/", "about:blank", "view-source:https://example.test/", "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html",
  "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "blob:https://example.test/1"];

function setup({ sites = { [KEY]: ["https://example.test"] }, ...rest } = {}) {
  const sent = [];
  const w = world({ sites, send: (method, params) => { sent.push([method, params]); return { done: method }; }, ...rest });
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands: COMMANDS });
  w.host(WAITING);
  w.chrome.runtime.sendMessage = (msg) => w.fromPopup(msg);
  return { w, bg, sent };
}
let nextId = 500;
async function run(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd, args });
  await settle();
  const replies = w.replies().filter((r) => r.id === id);
  assert.equal(replies.length, 1, "one answer for " + cmd);
  return replies[0];
}
async function openPopup(w) {
  const doc = fakeDocument();
  const root = doc.createElement("main");
  await createPopup({ chrome: w.chrome, document: doc, root });
  return root;
}
const labels = (root) => findAll(root, "button").map((b) => b.textContent);

test("command_refused_off_list", async () => {
  const { w, bg } = setup();
  assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
  assert.deepEqual(await run(w, "read"), { id: nextId, ok: true, result: { done: "Accessibility.getFullAXTree" } });
  // the tab moved and Chrome said nothing: the next command reads where it is now
  w.page = "https://other.test/path?q=1";
  const before = w.calls("sendCommand").length;
  for (const [cmd, args] of [["read", {}], ["act", {}], ["navigate", { url: "https://example.test/" }]]) {
    assert.deepEqual(await run(w, cmd, args), { id: nextId, ok: false, error: NOT_ALLOWED("https://other.test") }, cmd);
  }
  assert.deepEqual(w.calls("sendCommand").slice(before).map((c) => c[2]),
    ["Page.getNavigationHistory", "Page.getNavigationHistory", "Page.getNavigationHistory"], "no CDP call but the history read");
  // a page that is not http or https
  for (const page of ["about:blank", "chrome-error://chromewebdata/", "data:text/html,hi"]) {
    w.page = page;
    assert.equal((await run(w, "read")).error, NOT_ALLOWED("this page"), page);
  }
  // the origin goes out JSON-quoted
  w.page = "https://xn--80ak6aa92e.test/";
  assert.equal((await run(w, "act")).error, 'site not allowed: "https://xn--80ak6aa92e.test"; add it from the ADE Browser button');
  // back on the list: commands run again (the guard reads the current entry, not the first or the last)
  w.page = "https://example.test/again";
  assert.equal((await run(w, "read")).ok, true);
  assert.deepEqual(w.commandCalls().map((c) => c[2]), ["Accessibility.getFullAXTree", "Accessibility.getFullAXTree"]);
  assert.equal(bg.state().shared.folder, "projects/a", "a refusal does not end the share");
});

test("navigate_target_checked", async (t) => {
  await t.test("an off-list target is refused, with no Page.navigate", async () => {
    const { w, bg, sent } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    const cases = [["https://other.test/", "https://other.test"], ["http://example.test/", "http://example.test"],
      ["https://example.test:8443/", "https://example.test:8443"], ["https://sub.example.test/", "https://sub.example.test"],
      ["https://example.test@evil.test/", "https://evil.test"]];
    for (const [url, origin] of cases) {
      assert.equal((await run(w, "navigate", { url })).error, NOT_ALLOWED(origin), url);
    }
    assert.deepEqual(w.commandCalls(), []);
    // on the list: Chrome gets the address that was checked
    assert.equal((await run(w, "navigate", { url: "https://example.test/next?q=1" })).ok, true);
    assert.equal((await run(w, "navigate", { url: "https://EXAMPLE.test:443/a/../b" })).ok, true);
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigate"),
      [["Page.navigate", { url: "https://example.test/next?q=1" }], ["Page.navigate", { url: "https://example.test/b" }]]);
  });
  await t.test("javascript:, data:, file: and chrome: are refused, even after adding them", async () => {
    const { w, bg } = setup();
    // adding them from the popup is refused
    for (const origin of BAD_URLS) {
      assert.equal((await w.fromPopup({ type: "allow", hub: HUB, folder: "projects/a", origin })).ok, false, origin);
    }
    assert.deepEqual(w.store.get(KEY), ["https://example.test"]);
    const sites = createSites(w.chrome.storage.local);
    for (const origin of BAD_URLS) await assert.rejects(sites.add(HUB, "projects/a", origin), origin);
    // written into storage some other way, they still count for nothing
    w.store.set(KEY, ["https://example.test", ...BAD_URLS, "javascript:", "data:", "file:", "chrome:"]);
    assert.deepEqual(await sites.list(HUB, "projects/a"), ["https://example.test"]);
    await bg.share(7, HUB, "projects/a", "K7Q2");
    for (const url of BAD_URLS) {
      const r = await run(w, "navigate", { url });
      assert.equal(r.ok, false, url);
      assert.match(r.error, /^not allowed: Page\.navigate/, url);
    }
    assert.deepEqual(w.commandCalls(), []);
  });
  await t.test("checkCdp refuses Page.navigate unless the protocol is http: or https:", () => {
    for (const url of [...BAD_URLS, undefined, null, 42, {}, [], "", "not a url", "//example.test/", "/relative", "ws://example.test/",
      { toString: () => "https://example.test/" }]) {
      assert.throws(() => checkCdp("Page.navigate", { url }), /^Error: not allowed: Page\.navigate/, String(url));
    }
    assert.throws(() => checkCdp("Page.navigate"), /not allowed/);
    assert.throws(() => checkCdp("Page.navigate", null), /not allowed/);
    for (const url of ["https://example.test/", "http://example.test/x", "HTTPS://example.test"]) {
      assert.doesNotThrow(() => checkCdp("Page.navigate", { url }), url);
    }
  });
  await t.test("a command that skips the navigate check still can't run a javascript: URL", async () => {
    const { w, bg } = setup({ sites: { [KEY]: ["https://example.test", "javascript:alert(1)"] } });
    await bg.share(7, HUB, "projects/a", "K7Q2");
    for (const url of BAD_URLS) {
      const r = await run(w, "raw", { method: "Page.navigate", params: { url } });
      assert.match(r.error, /^not allowed: Page\.navigate/, url);
    }
    assert.deepEqual(w.commandCalls(), []);
  });
});

test("redirect_pauses", async () => {
  const { w, bg } = setup();
  await bg.share(7, HUB, "projects/a", "K7Q2");
  let root = await openPopup(w);
  assert.ok(root.textContent.includes("Site: https://example.test"), "the popup shows the shared tab's origin");
  assert.ok(!/Paused/.test(root.textContent));
  // a redirect: the main frame lands off the list by itself
  w.navigate("https://login.other.test/sso");
  await settle();
  root = await openPopup(w);
  assert.match(root.textContent, /Paused: https:\/\/login\.other\.test is not on the list for projects\/a/);
  assert.deepEqual(labels(root), ["Allow https://login.other.test for projects/a", "Remove https://example.test", "Stop"]);
  for (const cmd of ["read", "act"]) {
    assert.equal((await run(w, cmd)).error, NOT_ALLOWED("https://login.other.test"), cmd);
  }
  assert.equal((await run(w, "navigate", { url: "https://example.test/" })).error, NOT_ALLOWED("https://login.other.test"), "acts include navigate");
  assert.deepEqual(w.commandCalls(), []);
  assert.equal(bg.state().shared.folder, "projects/a", "paused, not ended");
  assert.deepEqual(w.sent("stopped"), []);
  // an update for another tab reads nothing
  const reads = w.calls("sendCommand").length;
  w.ev.updated.fire(8, { status: "complete" }, { id: 8 });
  await settle();
  assert.equal(w.calls("sendCommand").length, reads);
  // back on an allowed origin: no longer paused, and commands run
  w.navigate("https://example.test/home");
  await settle();
  root = await openPopup(w);
  assert.ok(!/Paused/.test(root.textContent));
  assert.equal((await run(w, "read")).ok, true);
  // off again: the person allows that site from the popup, and it runs on it
  w.navigate("https://login.other.test/sso");
  await settle();
  root = await openPopup(w);
  findAll(root, "button").find((b) => b.textContent.startsWith("Allow")).click();
  await settle();
  assert.deepEqual(w.store.get(KEY), ["https://example.test", "https://login.other.test"]);
  assert.ok(!/Paused/.test(root.textContent));
  assert.equal((await run(w, "read")).ok, true);
  // or the person stops while it is paused
  w.navigate("https://third.test/");
  await settle();
  root = await openPopup(w);
  assert.match(root.textContent, /Paused/);
  findAll(root, "button").find((b) => b.textContent === "Stop").click();
  await settle();
  assert.equal(bg.state().shared, null);
  assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "person" }]);
});

test("remove_takes_effect_now", async () => {
  const { w, bg } = setup({ sites: { [KEY]: ["https://example.test", "https://docs.test"] } });
  await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal((await run(w, "read")).ok, true);
  const root = await openPopup(w);
  assert.deepEqual(labels(root), ["Remove https://example.test", "Remove https://docs.test", "Stop"]);
  // the person removes the site the tab is on
  findAll(root, "button")[0].click();
  await settle();
  assert.deepEqual(w.store.get(KEY), ["https://docs.test"]);
  assert.equal((await run(w, "read")).error, NOT_ALLOWED("https://example.test"), "the next command is refused");
  assert.equal((await run(w, "navigate", { url: "https://example.test/" })).error, NOT_ALLOWED("https://example.test"));
  assert.match(root.textContent, /Paused/, "the popup says so");
  // a command that arrives before the popup has its answer sees the removal too
  w.page = "https://docs.test/";
  assert.equal((await run(w, "read")).ok, true);
  const removing = w.fromPopup({ type: "remove", hub: HUB, folder: "projects/a", origin: "https://docs.test" });
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd: "read", args: {} });
  assert.deepEqual(await removing, { ok: true });
  await settle();
  assert.deepEqual(w.replies().filter((r) => r.id === id), [{ id, ok: false, error: NOT_ALLOWED("https://docs.test") }]);
  assert.equal(w.store.has(KEY), false, "an empty list leaves no key");
  assert.deepEqual(w.commandCalls().map((c) => c[2]), ["Accessibility.getFullAXTree", "Accessibility.getFullAXTree"]);
});

test("guard_needs_no_tabs_permission", async () => {
  // the manifest has only BX1's five permissions: no tabs, no host permissions
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../manifest.json", import.meta.url)), "utf8"));
  assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "debugger", "idle", "nativeMessaging", "storage"]);
  assert.equal(manifest.host_permissions, undefined);
  const { w, bg } = setup();
  // at the click, activeTab lets share see the tab's url
  assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
  // then the grant lapses: tabs.get gives no url or title, as Chrome does without the tabs permission
  w.noTabUrls = true;
  const before = w.calls("tabs.get").length;
  assert.equal((await run(w, "read")).ok, true, "a listed origin is allowed");
  w.page = "https://other.test/";
  assert.equal((await run(w, "read")).error, NOT_ALLOWED("https://other.test"), "an off-list one is refused");
  w.navigate("https://example.test/back");
  await settle();
  assert.equal((await run(w, "act")).ok, true);
  assert.ok(!/Paused/.test((await openPopup(w)).textContent));
  assert.equal(w.calls("tabs.get").length, before, "the guard never calls chrome.tabs.get");
  // without the grant at all, share can't see the origin, so it is refused and nothing attaches
  const { w: w2, bg: bg2 } = setup();
  w2.noTabUrls = true;
  assert.equal((await bg2.share(7, HUB, "projects/a", "K7Q2")).ok, false);
  assert.deepEqual(w2.calls("attach"), []);
});

test("guard_errors_are_plain", async (t) => {
  await t.test("after Stop: stopped by the person, and no Chrome or CDP call", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    await w.fromPopup({ type: "stop" });
    const mark = w.log.length;
    for (const cmd of ["read", "act", "navigate"]) {
      assert.deepEqual(await run(w, cmd, { url: "https://example.test/" }), { id: nextId, ok: false, error: "stopped by the person" });
    }
    assert.deepEqual(w.log.slice(mark).filter((e) => e[0] !== "post"), [], "no sendCommand, tabs or storage call");
  });
  await t.test("Stop while the guard reads the history: answered at once, and nothing runs after", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    w.holdHistory = true;
    const id = ++nextId;
    w.host({ id, folder: "projects/a", hub: HUB, cmd: "act", args: {} });
    await settle();
    assert.deepEqual(w.inflight.map((c) => c.method), ["Page.getNavigationHistory"]);
    await w.fromPopup({ type: "stop" });
    assert.deepEqual(w.replies().filter((r) => r.id === id), [{ id, ok: false, error: "stopped by the person" }]);
    // Chrome fails the read once detached: that is not a closed tab
    w.inflight[0].reject(new Error("Debugger is not attached to the tab with id: 7."));
    await settle();
    assert.equal(w.replies().filter((r) => r.id === id).length, 1);
    assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "person" }]);
    assert.deepEqual(w.commandCalls(), []);
  });
  await t.test("the tab is gone when the guard runs: tab closed, and the share has ended", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    w.page = null;
    const r = await run(w, "read");
    assert.deepEqual(r, { id: nextId, ok: false, error: "tab closed" });
    assert.equal(bg.state().shared, null);
    assert.equal(w.badge, "");
    assert.deepEqual(w.calls("detach"), [["detach", 7]]);
    assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "tab closed" }]);
    const order = w.log.map((e) => (e[0] === "post" ? "post:" + (e[1].type || "reply") : e[0]));
    assert.ok(order.lastIndexOf("detach") < order.lastIndexOf("post:reply"), "detach comes before the answer");
    assert.ok(!JSON.stringify(w.port.posted).includes("No tab with given id"), "no raw Chrome error");
    assert.deepEqual(w.commandCalls(), []);
    assert.equal((await run(w, "read")).error, "the share ended (tab closed)");
    // a navigation check that finds the tab gone leaves the ending to Chrome's own events
    const { w: w2, bg: bg2 } = setup();
    await bg2.share(7, HUB, "projects/a", "K7Q2");
    w2.navigate(null);
    await settle();
    assert.equal(bg2.state().shared.folder, "projects/a");
    w2.ev.removed.fire(7, { windowId: 1, isWindowClosing: false });
    await settle();
    assert.equal(bg2.state().shared, null);
    assert.deepEqual(w2.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "tab closed" }]);
  });
  await t.test("the popup's own messages answer in plain words too", async () => {
    const { w } = setup();
    for (const msg of [{ type: "allow", hub: HUB, folder: "projects/a", origin: "javascript:alert(1)" },
      { type: "allow", hub: HUB, folder: "nowhere", origin: "https://example.test" }, { type: "remove", hub: "", folder: "projects/a", origin: "https://example.test" }]) {
      const r = await w.fromPopup(msg);
      assert.equal(r.ok, false);
      assert.equal(typeof r.error, "string");
      assert.ok(!/TypeError|undefined|\bat\b /.test(r.error), r.error);
    }
    assert.equal(EXT_ID.length, 32);
  });
});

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
const CHANGED = "the page changed while the command ran; try again";
const NO_ENTRY = "not allowed: Page.navigateToHistoryEntry to an entry not in the tab's history";
const H = "Page.getNavigationHistory";
const F = "Page.getFrameTree";
const AX = "Accessibility.getFullAXTree";
// a read, an act and a navigate, for the tests only (BX5 and BX6 ship the real ones)
const COMMANDS = Object.freeze({
  read: (ctx) => ctx.cdp(AX, {}),
  act: (ctx) => ctx.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1, button: "none" }),   // BX6a's mouse door
  navigate: (ctx, a) => ctx.cdp("Page.navigate", { url: a.url }),
  raw: (ctx, a) => ctx.cdp(a.method, a.params),
  goThenRead: async (ctx, a) => { await ctx.cdp("Page.navigate", { url: a.url }); return ctx.cdp(AX, {}); },
  readThenGo: async (ctx, a) => { const r = await ctx.cdp(AX, {}); await ctx.cdp("Page.navigate", { url: a.url }); return r; },
});
const BAD_URLS = ["javascript:alert(document.cookie)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd",
  "chrome://settings/", "about:blank", "view-source:https://example.test/", "chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html",
  "JavaScript:alert(1)", " javascript:alert(1)", "java\tscript:alert(1)", "blob:https://example.test/1"];

// answer(method, params, w) is Chrome's answer to a command's own call; it may move the page (w.page), as Chrome does
function setup({ sites = { [KEY]: ["https://example.test"] }, commands = COMMANDS, answer = (method) => ({ done: method }), ...rest } = {}) {
  const sent = [];
  const w = world({ sites, send: (method, params) => { sent.push([method, params]); return answer(method, params, w); }, ...rest });
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands });
  w.host(WAITING);
  w.chrome.runtime.sendMessage = (msg) => w.fromPopup(msg);
  return { w, bg, sent };
}
// a share whose commands' own calls stay in flight (w.inflight) until the test answers them
async function heldShare(commands = COMMANDS) {
  const w = world({ sites: { [KEY]: ["https://example.test"] } });
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands });
  w.host(WAITING);
  assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
  return { w, bg };
}
let nextId = 500;
function send(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd, args });
  return id;
}
const answers = (w, id) => w.replies().filter((r) => r.id === id);
async function run(w, cmd, args = {}) {
  const id = send(w, cmd, args);
  await settle();
  const replies = answers(w, id);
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

test("command_refused_off_list", async (t) => {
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
  await t.test("a pending back or forward: the main frame on screen is checked too", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    // Chrome's history gives the pending entry, on the list, while the main frame still shows a page off it
    w.frame = "https://bank.test/account";
    const before = w.calls("sendCommand").length;
    assert.deepEqual(await run(w, "read"), { id: nextId, ok: false, error: NOT_ALLOWED("https://bank.test") });
    assert.deepEqual(w.calls("sendCommand").slice(before).map((c) => c[2]), [H, F]);
    for (const frame of ["about:blank", "chrome-error://chromewebdata/"]) {
      w.frame = frame;
      assert.equal((await run(w, "act")).error, NOT_ALLOWED("this page"), frame);
    }
    assert.deepEqual(w.commandCalls(), []);
    // the main frame commits the listed page: commands run
    w.frame = undefined;
    assert.equal((await run(w, "read")).ok, true);
    assert.deepEqual(w.commandCalls().map((c) => c[2]), [AX]);
  });
  await t.test("one command at a time: the next is checked only once the one before has answered", async () => {
    const { w } = await heldShare();
    const mark = w.calls("sendCommand").length;
    const since = () => w.calls("sendCommand").slice(mark).map((c) => c[2]);
    const [a, b, c] = [send(w, "read"), send(w, "read"), send(w, "act")];
    await settle();
    assert.deepEqual(since(), [H, F, AX], "the second and third wait, with no Chrome call");
    // an id still waiting counts as running
    w.host({ id: b, folder: "projects/a", hub: HUB, cmd: "read", args: {} });
    await settle();
    assert.deepEqual(answers(w, b), [{ id: b, ok: false, error: "a command with this id is still running" }]);
    w.inflight.shift().resolve({ nodes: ["first"] });
    await settle();
    assert.deepEqual(answers(w, a), [{ id: a, ok: true, result: { nodes: ["first"] } }]);
    assert.deepEqual(since(), [H, F, AX, H, F, H, F, AX], "checked after it ran; then the second is checked and runs");
    assert.deepEqual(answers(w, c), []);
    // Stop while one runs and one waits: both are answered, and nothing more reaches Chrome
    const calls = w.calls("sendCommand").length;
    await w.fromPopup({ type: "stop" });
    w.inflight.shift().resolve({ nodes: ["second"] });
    await settle();
    assert.deepEqual(answers(w, b).at(-1), { id: b, ok: false, error: "stopped by the person" });
    assert.deepEqual(answers(w, c), [{ id: c, ok: false, error: "stopped by the person" }]);
    assert.equal(w.calls("sendCommand").length, calls);
    assert.ok(!JSON.stringify(w.port.posted).includes("second"));
    // in one command too: a call refused at once (params that are not plain data) lets no later call overlap an earlier one
    const { w: w3 } = await heldShare(Object.freeze({
      mixed: (ctx) => Promise.all([ctx.cdp(AX, {}), ctx.cdp(AX, { n: 1n }).catch((e) => e.message), ctx.cdp(AX, { last: true })]),
    }));
    const mark3 = w3.calls("sendCommand").length;
    const id3 = send(w3, "mixed");
    await settle();
    assert.deepEqual(w3.inflight.map((c) => c.method), [AX], "the third call waits for the first");
    w3.inflight.shift().resolve({ nodes: [1] });
    await settle();
    assert.deepEqual(w3.inflight.map((c) => c.params), [{ last: true }]);
    w3.inflight.shift().resolve({ nodes: [3] });
    await settle();
    assert.deepEqual(w3.calls("sendCommand").slice(mark3).map((c) => c[2]), [H, F, AX, H, F, AX, H, F]);
    assert.deepEqual(answers(w3, id3), [{ id: id3, ok: true, result: [{ nodes: [1] }, "not allowed: params that are not plain data", { nodes: [3] }] }]);
    // a command that keeps its door and calls it once it has answered: refused, so it never overlaps the next one
    let kept = null;
    const { w: w2, bg: bg2 } = setup({ commands: Object.freeze({ keep: (ctx) => { kept = ctx; return "kept"; } }) });
    await bg2.share(7, HUB, "projects/a", "K7Q2");
    assert.deepEqual(await run(w2, "keep"), { id: nextId, ok: true, result: "kept" });
    const before = w2.calls("sendCommand").length;
    await assert.rejects(kept.cdp(AX, {}), { message: "the command has finished" });
    assert.equal(w2.calls("sendCommand").length, before);
  });
  await t.test("a read whose answer comes back after the page moved is refused", async () => {
    const { w, bg } = await heldShare();
    const moves = [
      ["to another site", () => { w.page = "https://bank.test/"; }],
      ["to another page of the same site (a new history entry)", () => { w.page = "https://example.test/other"; }],
      ["the same entry, now on another site, the frame not yet", () => { const id = w.entryId; w.page = "https://bank.test/"; w.entryId = id; w.frame = "https://example.test/page"; }],
      ["the main frame, behind a pending entry", () => { w.frame = "https://bank.test/"; }],
    ];
    for (const [name, move] of moves) {
      w.page = "https://example.test/page";
      w.frame = undefined;
      const id = send(w, "read");
      await settle();
      const call = w.inflight.shift();
      assert.equal(call.method, AX, name);
      move();
      call.resolve({ nodes: [{ name: "balance 1,000,000" }] });
      await settle();
      assert.deepEqual(answers(w, id), [{ id, ok: false, error: CHANGED }], name);
    }
    assert.ok(!JSON.stringify(w.port.posted).includes("1,000,000"), "no answer carries what the read saw");
    // the page stayed: the answer goes out
    w.page = "https://example.test/page";
    w.frame = undefined;
    const id = send(w, "read");
    await settle();
    w.inflight.shift().resolve({ nodes: [{ name: "welcome" }] });
    await settle();
    assert.deepEqual(answers(w, id), [{ id, ok: true, result: { nodes: [{ name: "welcome" }] } }]);
    assert.equal(bg.state().shared.folder, "projects/a", "a refusal does not end the share");
  });
  await t.test("a command that throws after a read: its error is checked like an answer", async () => {
    const { w } = await heldShare(Object.freeze({
      // a lookup that finds nothing and names what it read in its error
      find: async (ctx, a) => {
        const tree = await ctx.cdp(AX, {});
        const hit = tree.nodes.find((n) => n.name === a.name);
        if (!hit) throw new Error("no element named " + JSON.stringify(a.name) + "; the page has " + JSON.stringify(tree.nodes.map((n) => n.name)));
        return hit;
      },
      // one that catches the refusal of its next call and throws its own error with what it read
      wrap: async (ctx) => {
        const tree = await ctx.cdp(AX, {});
        try { return await ctx.cdp(AX, {}); } catch (e) { throw new Error(e.message + " / " + JSON.stringify(tree)); }
      },
      nothing: async (ctx) => { await ctx.cdp(AX, {}); throw undefined; },
    }));
    for (const cmd of ["find", "wrap"]) {
      w.page = "https://example.test/page";
      const id = send(w, cmd, { name: "Submit" });
      await settle();
      const call = w.inflight.shift();
      assert.equal(call.method, AX, cmd);
      w.page = "https://bank.test/account";   // the main frame committed bank.test before Chrome ran the read
      call.resolve({ nodes: [{ name: "Balance 1,000,000" }, { name: "Account 12-3456" }] });
      await settle();
      assert.deepEqual(answers(w, id), [{ id, ok: false, error: CHANGED }], cmd);
      assert.deepEqual(w.inflight, [], cmd + ": no call after the read reached Chrome");
    }
    assert.ok(!JSON.stringify(w.port.posted).includes("1,000,000"), "no error carries what the read saw");
    // the page stayed: the command's own error goes out, and a command that throws nothing still fails
    for (const [cmd, error] of [["find", 'no element named "Submit"; the page has ["Cancel"]'], ["nothing", "undefined"]]) {
      w.page = "https://example.test/page";
      const id = send(w, cmd, { name: "Submit" });
      await settle();
      w.inflight.shift().resolve({ nodes: [{ name: "Cancel" }] });
      await settle();
      assert.deepEqual(answers(w, id), [{ id, ok: false, error }], cmd);
    }
  });
  await t.test("a command that answers before its call has: the call ends before the next command starts", async () => {
    const { w } = await heldShare(Object.freeze({ early: (ctx) => { ctx.cdp(AX, {}).catch(() => {}); return "started"; }, read: COMMANDS.read }));
    const mark = w.calls("sendCommand").length;
    const since = () => w.calls("sendCommand").slice(mark).map((c) => c[2]);
    const [a, b] = [send(w, "early"), send(w, "read")];
    await settle();
    assert.deepEqual(since(), [H, F, AX], "the next command waits for the call");
    assert.deepEqual(answers(w, a), [], "no answer while its call runs");
    w.inflight.shift().resolve({ nodes: ["early"] });
    await settle();
    assert.deepEqual(answers(w, a), [{ id: a, ok: true, result: "started" }]);
    assert.deepEqual(since(), [H, F, AX, H, F, H, F, AX], "checked after its call ran; then the next one runs");
    w.inflight.shift().resolve({ nodes: ["read"] });
    await settle();
    assert.deepEqual(answers(w, b), [{ id: b, ok: true, result: { nodes: ["read"] } }]);
  });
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
  await t.test("Page.navigateToHistoryEntry goes only to an entry on the list, and Chrome gets only its id", async () => {
    const { w, bg, sent } = setup();
    w.earlier = "https://example.test/before";   // entry 1; entry 3 is https://forward.test/
    await bg.share(7, HUB, "projects/a", "K7Q2");
    const back = (params) => run(w, "raw", { method: "Page.navigateToHistoryEntry", params });
    assert.equal((await back({ entryId: 3 })).error, NOT_ALLOWED("https://forward.test"));
    for (const params of [{ entryId: 99 }, { entryId: "1" }, { entryId: 1.5 }, { entryId: null }, {}, undefined]) {
      assert.equal((await back(params)).error, NO_ENTRY, JSON.stringify(params));
    }
    for (const later of ["", "javascript:alert(1)", "chrome://settings/"]) {   // "": Chrome hides an entry the client may not open
      w.later = later;
      assert.equal((await back({ entryId: 3 })).error, NOT_ALLOWED("this page"), later);
    }
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigateToHistoryEntry"), [], "none reached Chrome");
    assert.equal((await back({ entryId: 1, url: "javascript:alert(1)" })).ok, true);
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigateToHistoryEntry"), [["Page.navigateToHistoryEntry", { entryId: 1 }]]);
  });
  await t.test("the share ends while the target is checked: nothing is sent", async () => {
    for (const [method, params] of [["Page.navigate", { url: "https://example.test/next" }], ["Page.navigateToHistoryEntry", { entryId: 1 }]]) {
      const hold = { w: null };
      const { w, bg } = setup({ commands: Object.freeze({ go: (ctx) => { hold.w.holdStorage = true; return ctx.cdp(method, params); } }) });
      hold.w = w;
      w.earlier = "https://example.test/before";
      await bg.share(7, HUB, "projects/a", "K7Q2");
      const id = send(w, "go");
      await settle();
      assert.equal(w.heldStorage.length, 1, method + ": the target's list read is in flight");
      await w.fromPopup({ type: "stop" });
      assert.deepEqual(answers(w, id), [{ id, ok: false, error: "stopped by the person" }]);
      w.heldStorage.shift()();
      await settle();
      assert.deepEqual(w.commandCalls(), [], method + " never reached Chrome");
      assert.equal(answers(w, id).length, 1);
    }
  });
  await t.test("a navigation's own answer is not refused for moving the page; a call after it is checked on the new page", async () => {
    const REDIRECTS = { "https://example.test/out": "https://bank.test/account" };
    const { w, bg } = setup({ answer: (method, params, w) => {
      if (method === "Page.navigate") { w.page = REDIRECTS[params.url] || params.url; return { frameId: "MAIN" }; }
      if (method === "Page.navigateToHistoryEntry") { w.page = w.earlier; return {}; }
      if (method === AX) {
        if (w.moveOnRead) { w.page = w.moveOnRead; w.moveOnRead = null; }
        return { nodes: [{ name: "content of " + w.page }] };
      }
      return {};
    } });
    w.earlier = "https://example.test/before";
    await bg.share(7, HUB, "projects/a", "K7Q2");
    assert.deepEqual(await run(w, "navigate", { url: "https://example.test/next" }), { id: nextId, ok: true, result: { frameId: "MAIN" } });
    assert.deepEqual(await run(w, "raw", { method: "Page.navigateToHistoryEntry", params: { entryId: 1 } }), { id: nextId, ok: true, result: {} });
    // in one command, a read after a navigate is checked against the page the navigate landed on
    assert.deepEqual(await run(w, "goThenRead", { url: "https://example.test/next" }),
      { id: nextId, ok: true, result: { nodes: [{ name: "content of https://example.test/next" }] } });
    assert.deepEqual(await run(w, "goThenRead", { url: "https://example.test/out" }), { id: nextId, ok: false, error: NOT_ALLOWED("https://bank.test") });
    // a navigate that lands off the list: its own answer goes out, and the share pauses
    w.page = "https://example.test/page";
    assert.deepEqual(await run(w, "navigate", { url: "https://example.test/out" }), { id: nextId, ok: true, result: { frameId: "MAIN" } });
    assert.equal((await run(w, "read")).error, NOT_ALLOWED("https://bank.test"));
    // a read before a navigate is checked before the navigate is sent
    w.page = "https://example.test/page";
    w.moveOnRead = "https://bank.test/account";
    const navigates = () => w.commandCalls().filter((c) => c[2] === "Page.navigate").length;
    const sentBefore = navigates();
    assert.deepEqual(await run(w, "readThenGo", { url: "https://example.test/next" }), { id: nextId, ok: false, error: CHANGED });
    assert.equal(navigates(), sentBefore, "the navigate was not sent");
    assert.ok(!JSON.stringify(w.port.posted).includes("content of https://bank.test"));
  });
  await t.test("the door copies the params once: changing them after the call changes nothing sent", async () => {
    const commands = Object.freeze({
      swap: (ctx) => { const p = { url: "https://example.test/next" }; const r = ctx.cdp("Page.navigate", p); p.url = "javascript:alert(document.cookie)"; return r; },
      later: async (ctx) => {
        const p = { url: "https://example.test/two" };
        const r = ctx.cdp("Page.navigate", p);
        for (let i = 0; i < 5; i++) await Promise.resolve();   // while the target is checked
        p.url = "javascript:alert(2)";
        return r;
      },
      getter: (ctx) => { let n = 0; return ctx.cdp("Page.navigate", { get url() { return n++ === 0 ? "https://example.test/one" : "javascript:alert(1)"; } }); },
      back: (ctx) => { const p = { entryId: 1 }; const r = ctx.cdp("Page.navigateToHistoryEntry", p); p.entryId = 3; return r; },
    });
    const { w, bg, sent } = setup({ commands });
    w.earlier = "https://example.test/before";
    await bg.share(7, HUB, "projects/a", "K7Q2");
    for (const cmd of ["swap", "later", "getter", "back"]) assert.equal((await run(w, cmd)).ok, true, cmd);
    assert.deepEqual(sent, [["Page.navigate", { url: "https://example.test/next" }], ["Page.navigate", { url: "https://example.test/two" }],
      ["Page.navigate", { url: "https://example.test/one" }], ["Page.navigateToHistoryEntry", { entryId: 1 }]]);
  });
});

test("redirect_pauses", async (t) => {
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
  assert.deepEqual(labels(root), ["Allow https://login.other.test for projects/a", "Remove https://example.test", "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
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
  await t.test("a page that is not http or https pauses the share too", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    for (const page of ["about:blank", "chrome-error://chromewebdata/"]) {
      w.navigate(page);
      await settle();
      const root = await openPopup(w);
      assert.match(root.textContent, /Paused: this page is not on the list for projects\/a/, page);
      assert.deepEqual(labels(root), ["Remove https://example.test", "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"], "nothing to allow");
      assert.equal((await run(w, "read")).error, NOT_ALLOWED("this page"));
    }
  });
  await t.test("a tab that moves while Chrome connects: the popup shows where it is once shared", async () => {
    const { w, bg } = setup();
    let release;
    w.chrome.debugger.attach = (target, v) => { w.log.push(["attach", target.tabId, v]); return new Promise((r) => { release = r; }); };
    const sharing = bg.share(7, HUB, "projects/a", "K7Q2");
    await settle();
    w.navigate("https://bank.test/");   // Chrome says so before the share is ready
    release();
    assert.equal((await sharing).ok, true);
    const root = await openPopup(w);
    assert.match(root.textContent, /Paused: https:\/\/bank\.test is not on the list for projects\/a/);
    assert.ok(root.textContent.includes("Site: https://bank.test"));
    assert.equal((await run(w, "read")).error, NOT_ALLOWED("https://bank.test"));
  });
  await t.test("a burst of reads after a navigate that redirects off the list gets no off-list content", async () => {
    for (const late of [false, true]) {
      let landing = null;   // late: the redirect commits a moment after Page.navigate answers, while the next command is checked
      const { w, bg } = setup({ answer: (method, params, w) => {
        if (method === "Page.navigate") {
          if (late) landing = "https://bank.test/account"; else w.page = "https://bank.test/account";
          return { frameId: "MAIN" };
        }
        if (method === AX) return { nodes: [{ name: "content of " + w.page }] };
        return {};
      } });
      const get = w.chrome.storage.local.get;
      w.chrome.storage.local.get = async (key) => { const got = await get(key); if (landing) { w.page = landing; landing = null; } return got; };
      await bg.share(7, HUB, "projects/a", "K7Q2");
      // an open redirect on a listed site
      const go = send(w, "navigate", { url: "https://example.test/out?to=https://bank.test/account" });
      const reads = [1, 2, 3, 4].map(() => send(w, "read"));
      await settle();
      assert.deepEqual(answers(w, go), [{ id: go, ok: true, result: { frameId: "MAIN" } }], "late: " + late);
      for (const id of reads) assert.deepEqual(answers(w, id), [{ id, ok: false, error: NOT_ALLOWED("https://bank.test") }], "late: " + late);
      assert.ok(!JSON.stringify(w.port.posted).includes("content of"), "no read reached the page");
      assert.deepEqual(w.commandCalls().map((c) => c[2]), ["Page.navigate"]);
    }
  });
  await t.test("two reads of where the tab is: the popup shows the newest, whichever answers last", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    w.holdHistory = true;
    w.ev.updated.fire(7, { status: "loading" }, { id: 7 });    // an older read
    w.ev.updated.fire(7, { status: "complete" }, { id: 7 });   // the newer one
    await settle();
    const [older, newer] = w.inflight.splice(0);
    assert.deepEqual([older.method, newer.method], [H, H]);
    const at = (url) => ({ currentIndex: 0, entries: [{ id: 20, url }] });
    newer.resolve(at("https://bank.test/account"));
    await settle();
    older.resolve(at("https://example.test/page"));   // from before the redirect, answered last
    await settle();
    w.holdHistory = false;
    const root = await openPopup(w);
    assert.match(root.textContent, /Paused: https:\/\/bank\.test is not on the list for projects\/a/);
    assert.ok(root.textContent.includes("Site: https://bank.test"));
  });
});

test("remove_takes_effect_now", async () => {
  const { w, bg } = setup({ sites: { [KEY]: ["https://example.test", "https://docs.test"] } });
  await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal((await run(w, "read")).ok, true);
  const root = await openPopup(w);
  assert.deepEqual(labels(root), ["Remove https://example.test", "Remove https://docs.test", "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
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
  // each Remove button removes its own site: the second of three, then the last
  const { w: w2, bg: bg2 } = setup({ sites: { [KEY]: ["https://example.test", "https://docs.test", "https://wiki.test"] } });
  await bg2.share(7, HUB, "projects/a", "K7Q2");
  const root2 = await openPopup(w2);
  findAll(root2, "button")[1].click();
  await settle();
  assert.deepEqual(w2.store.get(KEY), ["https://example.test", "https://wiki.test"]);
  assert.deepEqual(labels(root2), ["Remove https://example.test", "Remove https://wiki.test", "Allow any site for projects/a", "Turn on automation mode for projects/a", "Always allow projects/a", "Stop"]);
  findAll(root2, "button")[1].click();
  await settle();
  assert.deepEqual(w2.store.get(KEY), ["https://example.test"]);
  assert.equal((await run(w2, "read")).ok, true, "the tab's own site is still on the list");
});

test("guard_needs_no_tabs_permission", async () => {
  // BX1's five permissions and story BX12's: no tabs, no host permissions
  const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../manifest.json", import.meta.url)), "utf8"));
  assert.deepEqual([...manifest.permissions].sort(), ["activeTab", "debugger", "declarativeNetRequest", "idle", "nativeMessaging", "storage"]);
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
    await settle();   // story BX16: the end of a share looks in storage for another folder to open a tab for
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
  await t.test("Stop while the guard reads the list for the main frame: the command's first call is not sent", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    let reads = 0;   // the guard's second list read (the main frame's origin) stays in flight
    const get = w.chrome.storage.local.get;
    w.chrome.storage.local.get = (key) => { if (++reads === 2) w.holdStorage = true; return get(key); };
    const id = ++nextId;
    w.host({ id, folder: "projects/a", hub: HUB, cmd: "act", args: {} });
    await settle();
    assert.equal(w.heldStorage.length, 1, "the guard's last list read is in flight");
    assert.deepEqual(w.calls("sendCommand").slice(-2).map((c) => c[2]), [H, F], "after both of the guard's reads");
    await w.fromPopup({ type: "stop" });
    assert.deepEqual(answers(w, id), [{ id, ok: false, error: "stopped by the person" }]);
    w.heldStorage.shift()();
    await settle();
    assert.deepEqual(w.commandCalls(), [], "the act never reached Chrome");
    assert.equal(answers(w, id).length, 1);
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

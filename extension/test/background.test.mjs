// story BX1, AC2 to AC5 and AC9: one shared tab, the badge, Stop, and every other way a share ends
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDLE_SECONDS, createBackground } from "../background.js";
import { CHROME_NAV, HUB, WAITING, settle, world } from "./fakes.mjs";

// a command table for the tests only (BX5 ships the reads, test/read.test.mjs; BX6 the acts). Its one CDP call stays in flight
// until the test answers it; the guard's reads before and after it (story BX2) the fake answers at once.
const TEST_COMMANDS = Object.freeze({ probe: (ctx) => ctx.cdp("Page.enable", {}) });

function setup(opts = {}) {
  const w = world(opts);
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands: TEST_COMMANDS });
  w.host(WAITING);
  return { w, bg };
}
let nextId = 100;
async function command(w, folder = "projects/a", hub = HUB) {
  const id = ++nextId;
  w.host({ id, folder, hub, cmd: "probe", args: {} });
  await settle();
  return id;
}
const replyFor = (w, id) => w.replies().filter((r) => r.id === id);

test("share_attaches_one_tab", async () => {
  const { w, bg } = setup();
  const first = await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal(first.ok, true);
  assert.deepEqual(w.calls("attach"), [["attach", 7, "1.3"]], "attaches tab 7, CDP 1.3, nothing else");
  assert.deepEqual(w.sent("shared"), [{ type: "shared", folder: "projects/a", hub: HUB, origin: "https://example.test", code: "K7Q2" }]);
  // a second share while one is live: refused, and nothing more is attached
  const second = await bg.share(8, HUB, "ops/b", "M3X9");
  assert.equal(second.ok, false);
  assert.match(second.error, /already shared/);
  const again = await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal(again.ok, false);
  assert.deepEqual(w.calls("attach"), [["attach", 7, "1.3"]]);
  assert.equal(w.sent("shared").length, 1);
  // two clicks at once: one attach
  const { w: w2, bg: bg2 } = setup();
  const both = await Promise.all([bg2.share(7, HUB, "projects/a", "K7Q2"), bg2.share(8, HUB, "ops/b", "M3X9")]);
  assert.deepEqual(both.map((r) => r.ok), [true, false]);
  assert.deepEqual(w2.calls("attach"), [["attach", 7, "1.3"]]);
  // commands run in the shared tab only
  const id = await command(w);
  w.inflight[0].resolve({ currentIndex: 0, entries: [] });
  await settle();
  assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
  assert.deepEqual(w.calls("sendCommand").filter((c) => c[1] !== 7), [], "the guard's reads too");
  assert.deepEqual(replyFor(w, id), [{ id, ok: true, result: { currentIndex: 0, entries: [] } }]);
  // a command for a folder that is not the shared one never reaches Chrome
  const calls = w.calls("sendCommand").length;
  const other = await command(w, "ops/b");
  assert.equal(replyFor(w, other)[0].ok, false);
  assert.equal(w.calls("sendCommand").length, calls);
  // an unknown command is refused by name
  w.host({ id: 999, folder: "projects/a", hub: HUB, cmd: "evaluate", args: {} });
  await settle();
  assert.deepEqual(replyFor(w, 999), [{ id: 999, ok: false, error: 'unknown command: "evaluate"' }]);
  // a share that Chrome refuses leaves nothing shared
  const { w: w3, bg: bg3 } = setup({ attachError: "Cannot access a chrome:// URL" });
  const failed = await bg3.share(7, HUB, "projects/a", "K7Q2");
  assert.equal(failed.ok, false);
  assert.equal(bg3.state().shared, null);
  assert.deepEqual(w3.sent("shared"), []);
  assert.notEqual(w3.badge, "ADE");
  // a tab id that is not a number is refused before Chrome sees it
  const { w: w4, bg: bg4 } = setup();
  assert.equal((await bg4.share("7", HUB, "projects/a", "K7Q2")).ok, false);
  assert.deepEqual(w4.calls("attach"), []);
});

test("badge_shows_driving", async () => {
  const { w, bg } = setup();
  await settle();
  assert.equal(w.badge, "", "empty at start");
  await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal(w.badge, "ADE");
  await bg.stop("person");
  assert.equal(w.badge, "");
  await bg.share(7, HUB, "projects/a", "K7Q2");
  assert.equal(w.badge, "ADE");
  w.ev.removed.fire(7, { windowId: 1, isWindowClosing: false });
  await settle();
  assert.equal(w.badge, "");
});

test("stop_detaches_at_once", async () => {
  const { w, bg } = setup();
  await bg.share(7, HUB, "projects/a", "K7Q2");
  const id = await command(w);
  assert.equal(w.inflight.length, 1, "the command is in flight");
  assert.deepEqual(replyFor(w, id), []);
  // Stop comes from the popup
  const calls = w.calls("sendCommand").length;
  const answer = await w.fromPopup({ type: "stop" });
  assert.equal(answer.ok, true);
  const order = w.log.map((e) => (e[0] === "post" ? "post:" + (e[1].type || "reply") : e[0]));
  const detachAt = order.indexOf("detach");
  assert.ok(detachAt >= 0, "detach is called");
  assert.ok(detachAt < order.indexOf("post:reply"), "detach comes before the answer");
  assert.ok(detachAt < order.indexOf("post:stopped"), "detach comes before the host is told");
  assert.deepEqual(w.calls("detach"), [["detach", 7]]);
  assert.deepEqual(replyFor(w, id), [{ id, ok: false, error: "stopped by the person" }]);
  assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "person" }]);
  // the late CDP answer is dropped: one reply only
  w.inflight[0].resolve({ currentIndex: 3 });
  await settle();
  assert.equal(replyFor(w, id).length, 1);
  // later commands: the same answer, and no Chrome call
  for (let i = 0; i < 2; i++) {
    const later = await command(w);
    assert.deepEqual(replyFor(w, later), [{ id: later, ok: false, error: "stopped by the person" }]);
  }
  assert.equal(w.calls("sendCommand").length, calls, "nothing reaches Chrome after Stop");
  assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
  // until a new share
  await bg.share(7, HUB, "projects/a", "K7Q2");
  const fresh = await command(w);
  w.inflight[1].resolve({ currentIndex: 0 });
  await settle();
  assert.deepEqual(replyFor(w, fresh), [{ id: fresh, ok: true, result: { currentIndex: 0 } }]);
  // a slow detach: nothing is answered, and the host is not told, until Chrome has detached
  const wd = world();
  let detached;
  wd.chrome.debugger.detach = (target) => { wd.log.push(["detach", target.tabId]); return new Promise((r) => { detached = r; }); };
  const bgd = createBackground(wd.chrome, wd.port, { navigator: CHROME_NAV, commands: TEST_COMMANDS });
  wd.host(WAITING);
  await bgd.share(7, HUB, "projects/a", "K7Q2");
  const slowId = await command(wd);
  const stopping = bgd.stop("person");
  await settle();
  assert.deepEqual(wd.calls("detach"), [["detach", 7]]);
  assert.equal(bgd.state().shared, null, "no command reaches the tab meanwhile");
  assert.deepEqual(replyFor(wd, slowId), [], "no answer before the detach is done");
  assert.deepEqual(wd.sent("stopped"), []);
  detached();
  await stopping;
  assert.deepEqual(replyFor(wd, slowId), [{ id: slowId, ok: false, error: "stopped by the person" }]);
  assert.equal(wd.sent("stopped").length, 1);
  // a command bound to the old share cannot reach the new one
  const w2 = world();
  const slow = Object.freeze({ twice: async (ctx) => { await ctx.cdp("Page.enable", {}); return ctx.cdp("Page.captureScreenshot", {}); } });
  const bg3 = createBackground(w2.chrome, w2.port, { navigator: CHROME_NAV, commands: slow });
  w2.host(WAITING);
  await bg3.share(7, HUB, "projects/a", "K7Q2");
  w2.host({ id: 1, folder: "projects/a", hub: HUB, cmd: "twice", args: {} });
  await settle();
  await bg3.stop("person");
  await bg3.share(7, HUB, "projects/a", "K7Q2");
  w2.inflight[0].resolve({});
  await settle();
  assert.deepEqual(w2.commandCalls().map((c) => c[2]), ["Page.enable"], "the old command made no second call");
});

test("closed_or_cancelled_stops", async (t) => {
  const cases = [
    ["the tab closes", (w) => w.ev.removed.fire(7, { windowId: 1, isWindowClosing: false }), "tab closed"],
    ["Chrome closes the target", (w) => w.ev.detach.fire({ tabId: 7 }, "target_closed"), "tab closed"],
    ["the person cancels Chrome's bar", (w) => w.ev.detach.fire({ tabId: 7 }, "canceled_by_user"), "browser"],
    ["the host says the folder's server is gone", (w) => w.host({ type: "closed", folder: "projects/a", hub: HUB }), "the agent's session ended"],
    ["the host itself goes away", (w) => w.ev.portDisconnect.fire(w.port), "the agent's session ended"],
  ];
  for (const [name, fire, reason] of cases) {
    await t.test(name, async () => {
      const { w, bg } = setup();
      await bg.share(7, HUB, "projects/a", "K7Q2");
      const id = await command(w);
      const calls = w.calls("sendCommand").length;
      fire(w);
      await settle();
      assert.equal(bg.state().shared, null, "the share ended");
      assert.equal(w.badge, "");
      assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason }], "the host is told");
      assert.deepEqual(replyFor(w, id), [{ id, ok: false, error: `the share ended (${reason})` }]);
      const later = await command(w);
      assert.deepEqual(replyFor(w, later), [{ id: later, ok: false, error: `the share ended (${reason})` }]);
      assert.equal(w.calls("sendCommand").length, calls, "nothing reaches Chrome after the end");
      assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
    });
  }
  await t.test("events for anything else change nothing", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    w.host({ type: "closed", folder: "ops/b", hub: HUB });
    w.host({ type: "closed", folder: "projects/a", hub: "ffffffffffff" });
    w.ev.removed.fire(8, { windowId: 1, isWindowClosing: false });
    w.ev.detach.fire({ tabId: 8 }, "target_closed");
    await settle();
    assert.equal(bg.state().shared.folder, "projects/a");
    assert.equal(w.badge, "ADE");
    assert.deepEqual(w.sent("stopped"), []);
    assert.deepEqual(w.calls("detach"), []);
    const id = await command(w);
    w.inflight[0].resolve({ currentIndex: 1 });
    await settle();
    assert.deepEqual(replyFor(w, id), [{ id, ok: true, result: { currentIndex: 1 } }]);
  });
});

test("idle_or_lock_stops", async (t) => {
  await t.test("the idle limit is 300 s", () => {
    const { w } = setup();
    assert.equal(IDLE_SECONDS, 300);
    assert.deepEqual(w.calls("idleInterval"), [["idleInterval", 300]]);
  });
  for (const state of ["idle", "locked"]) {
    await t.test(state + " ends the share", async () => {
      const { w, bg } = setup();
      await bg.share(7, HUB, "projects/a", "K7Q2");
      const id = await command(w);
      const calls = w.calls("sendCommand").length;
      w.ev.idle.fire(state);
      await settle();
      const order = w.log.map((e) => (e[0] === "post" ? "post:" + (e[1].type || "reply") : e[0]));
      assert.ok(order.indexOf("detach") >= 0 && order.indexOf("detach") < order.indexOf("post:reply"), "detach first");
      assert.ok(order.indexOf("detach") < order.indexOf("post:stopped"));
      assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "projects/a", hub: HUB, reason: "idle" }]);
      assert.equal(w.badge, "");
      assert.deepEqual(replyFor(w, id), [{ id, ok: false, error: "the share ended (idle)" }]);
      const later = await command(w);
      assert.deepEqual(replyFor(w, later), [{ id: later, ok: false, error: "the share ended (idle)" }]);
      assert.equal(w.calls("sendCommand").length, calls, "nothing reaches Chrome after the end");
      assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
    });
  }
  await t.test("active does nothing", async () => {
    const { w, bg } = setup();
    await bg.share(7, HUB, "projects/a", "K7Q2");
    w.ev.idle.fire("active");
    await settle();
    assert.equal(bg.state().shared.folder, "projects/a");
    assert.deepEqual(w.calls("detach"), []);
    assert.deepEqual(w.sent("stopped"), []);
  });
  await t.test("idle during the attach leaves nothing attached", async () => {
    const w = world();
    let release;
    w.chrome.debugger.attach = (target, v) => { w.log.push(["attach", target.tabId, v]); return new Promise((r) => { release = r; }); };
    const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands: TEST_COMMANDS });
    w.host(WAITING);
    const pending = bg.share(7, HUB, "projects/a", "K7Q2");
    await settle();
    w.ev.idle.fire("idle");
    await settle();
    release();
    const r = await pending;
    assert.equal(r.ok, false);
    assert.equal(bg.state().shared, null);
    assert.ok(w.calls("detach").length >= 1, "detached after the late attach");
    assert.notEqual(w.badge, "ADE");
    assert.deepEqual(w.sent("shared"), []);
  });
});

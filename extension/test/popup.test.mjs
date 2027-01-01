// story BX1, AC10: the popup lists each waiting folder with its hub name and code; a share needs the host's code;
// hello names the browser
import { test } from "node:test";
import assert from "node:assert/strict";
import { browserOf, createBackground } from "../background.js";
import { createPopup } from "../popup.js";
import { BRAVE_NAV, CHROMIUM_NAV, CHROME_NAV, EXT_ID, HUB, WAITING, fakeDocument, findAll, settle, world } from "./fakes.mjs";

function wired(nav = CHROME_NAV) {
  const w = world();
  const bg = createBackground(w.chrome, w.port, { navigator: nav });
  w.host(WAITING);
  // the popup reaches the background the way Chrome delivers it: a runtime message from popup.html
  w.chrome.runtime.sendMessage = (msg) => w.fromPopup(msg);
  return { w, bg };
}

test("code_and_hello", async (t) => {
  await t.test("the popup lists each waiting folder with its hub name and code", async () => {
    const { w } = wired();
    const doc = fakeDocument();
    const root = doc.createElement("main");
    await createPopup({ chrome: w.chrome, document: doc, root });
    const buttons = findAll(root, "button");
    assert.equal(buttons.length, 8, "a share button, then an any-site, an automation and an always-allow switch, for each folder");
    for (const [i, e] of WAITING.entries.entries()) {
      const text = buttons[i].textContent;
      assert.ok(text.includes("Share this tab with " + e.folder), text);
      assert.ok(text.includes(e.hubName), text);
      assert.ok(text.includes(e.code), text);
    }
  });
  await t.test("sharing sends that code", async () => {
    const { w, bg } = wired();
    const doc = fakeDocument();
    const root = doc.createElement("main");
    await createPopup({ chrome: w.chrome, document: doc, root });
    findAll(root, "button")[1].click();
    await settle();
    assert.deepEqual(w.calls("attach"), [["attach", 7, "1.3"]]);
    assert.deepEqual(w.sent("shared"), [{ type: "shared", folder: "ops/b", hub: HUB, origin: "https://example.test", code: "M3X9" }]);
    assert.equal(bg.state().shared.folder, "ops/b");
    // the popup now shows the folder, its sites each with Remove (story BX2), and Stop, and no share buttons
    const now = findAll(root, "button");
    assert.deepEqual(now.map((b) => b.textContent), ["Remove https://example.test", "Allow any site for ops/b", "Turn on automation mode for ops/b", "Always allow ops/b", "Stop"]);
    assert.ok(root.textContent.includes("ops/b"));
    now.find((b) => b.textContent === "Stop").click();
    await settle();
    assert.deepEqual(w.sent("stopped"), [{ type: "stopped", folder: "ops/b", hub: HUB, reason: "person" }]);
    assert.equal(findAll(root, "button").length, 8, "the folders are back after Stop");
  });
  await t.test("a code that is not the host's is refused and attaches nothing", async () => {
    const { w, bg } = wired();
    const wrong = [
      ["projects/a", HUB, "XXXX"],        // made up
      ["projects/a", HUB, "M3X9"],        // another folder's code
      ["projects/a", "ffffffffffff", "K7Q2"], // another hub
      ["nowhere", HUB, "K7Q2"],           // a folder nobody is waiting for
      ["projects/a", HUB, ""],
      ["projects/a", HUB, undefined],
    ];
    for (const [folder, hub, code] of wrong) {
      const r = await bg.share(7, hub, folder, code);
      assert.equal(r.ok, false, JSON.stringify([folder, hub, code]));
      const viaPopup = await w.fromPopup({ type: "share", tabId: 7, folder, hub, code });
      assert.equal(viaPopup.ok, false);
    }
    assert.deepEqual(w.calls("attach"), []);
    assert.deepEqual(w.sent("shared"), []);
    // only popup.html can ask: a message from a page, another extension or another extension page is ignored
    const asks = [
      { id: EXT_ID, url: "https://example.test/", tab: { id: 7 } },
      { id: "ponmlkjihgfedcbaponmlkjihgfedcba", url: `chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/popup.html` },
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}/popup.html`, tab: { id: 7 } },
      { id: EXT_ID, url: `chrome-extension://${EXT_ID}/other.html` },
    ];
    for (const sender of asks) {
      const r = await w.message({ type: "share", tabId: 7, folder: "projects/a", hub: HUB, code: "K7Q2" }, sender);
      assert.equal(r, undefined);
    }
    assert.deepEqual(w.calls("attach"), []);
    // the host's own list changes the codes: an old code no longer works
    w.host({ type: "waiting", entries: [{ folder: "projects/a", hub: HUB, hubName: "hub-one", code: "NEW1" }] });
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, false);
    assert.deepEqual(w.calls("attach"), []);
    assert.equal((await bg.share(7, HUB, "projects/a", "NEW1")).ok, true);
  });
  await t.test("hello names the browser", () => {
    for (const [nav, want] of [[CHROME_NAV, "chrome"], [CHROMIUM_NAV, "chrome"], [BRAVE_NAV, "brave"]]) {
      const w = world();
      createBackground(w.chrome, w.port, { navigator: nav });
      assert.deepEqual(w.port.posted[0], { type: "hello", browser: want });
      assert.equal(browserOf(nav), want);
    }
    assert.equal(browserOf({ brave: {}, userAgentData: CHROMIUM_NAV.userAgentData }), "brave");
    assert.equal(browserOf({}), "chrome");
    assert.equal(browserOf(undefined), "chrome");
  });
});

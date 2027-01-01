// story BX1, AC6: every CDP call passes an allowlist of methods; callFunctionOn only runs a function the extension ships
import { test } from "node:test";
import assert from "node:assert/strict";
import { ALLOWED, FIXED_FUNCTIONS, checkCdp } from "../cdp-policy.js";
import { createBackground } from "../background.js";
import { CHROME_NAV, HUB, WAITING, settle, world } from "./fakes.mjs";

const LIST = [
  "Accessibility.getFullAXTree", "DOM.getBoxModel", "DOM.scrollIntoViewIfNeeded", "DOM.focus", "DOM.resolveNode",
  "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
  "Page.enable", "Page.captureScreenshot", "Page.navigate", "Page.getNavigationHistory",
  "Page.navigateToHistoryEntry", "Runtime.callFunctionOn",
  "Page.getFrameTree",   // story BX2: the guard reads the main frame's committed address (read-only)
  "DOM.describeNode",    // story BX9: the checks find the page's closed shadow roots (read-only)
  "Network.enable", "Network.setBypassServiceWorker",   // story BX12: a shared tab's page loads skip service workers
  "Emulation.setFocusEmulationEnabled",   // a click in a tab in the background reaches the page
];
const NETWORK = { maxTotalBufferSize: 0, maxResourceBufferSize: 0, maxPostDataSize: 0 };   // story BX12: nothing kept
const REFUSED = [
  "Runtime.evaluate", "Runtime.compileScript", "Runtime.runScript", "Page.addScriptToEvaluateOnNewDocument",
  "Fetch.enable", "Fetch.fulfillRequest", "Fetch.continueRequest", "Network.getCookies", "Network.getAllCookies",
  "Network.setCookie", "Storage.getCookies", "Storage.clearDataForOrigin", "Target.createTarget", "Target.attachToTarget",
  "Target.setAutoAttach", "Debugger.enable", "Debugger.setScriptSource", "Browser.close", "Browser.getVersion",
  "Browser.grantPermissions", "page.navigate", "Page.navigate ", "", "constructor", "toString", "__proto__",
];

test("cdp_policy_allowlist", async (t) => {
  await t.test("the allowed set is exactly the story's list, and frozen", () => {
    assert.equal(ALLOWED.length, LIST.length);
    assert.deepEqual([...ALLOWED].sort(), [...LIST].sort());
    assert.ok(Object.isFrozen(ALLOWED));
    assert.ok(Object.isFrozen(FIXED_FUNCTIONS));
    assert.throws(() => { ALLOWED.push("Runtime.evaluate"); }, TypeError);
    assert.throws(() => { FIXED_FUNCTIONS.mine = "function () {}"; }, TypeError);
    // Page.navigate needs an http or https url (story BX2, navigate_target_checked); a mouse event a plain left click's
    // part (story BX6a, mouse_door_only_left_clicks)
    const valid = { "Page.navigate": { url: "https://example.test/" }, "Input.dispatchMouseEvent": { type: "mouseMoved", x: 1, y: 1, button: "none" },
      "Network.enable": NETWORK, "Network.setBypassServiceWorker": { bypass: true },
      "Emulation.setFocusEmulationEnabled": { enabled: true } };
    for (const m of LIST.filter((m) => m !== "Runtime.callFunctionOn")) {
      assert.doesNotThrow(() => checkCdp(m, valid[m] || {}), m);
    }
  });
  await t.test("service workers are only ever bypassed, and Network is on only with no buffers", () => {
    for (const p of [undefined, null, {}, { bypass: false }, { bypass: 1 }, { bypass: true, more: 1 }]) {
      assert.throws(() => checkCdp("Network.setBypassServiceWorker", p), /^Error: not allowed/, JSON.stringify(p));
    }
    for (const p of [undefined, null, {}, { ...NETWORK, maxPostDataSize: 1 }, { ...NETWORK, reportDirectSocketTraffic: true }]) {
      assert.throws(() => checkCdp("Network.enable", p), /^Error: not allowed/, JSON.stringify(p));
    }
  });
  await t.test("the tab is only ever told it has the focus", () => {
    for (const p of [undefined, null, {}, { enabled: false }, { enabled: 1 }, { enabled: true, more: 1 }]) {
      assert.throws(() => checkCdp("Emulation.setFocusEmulationEnabled", p), /^Error: not allowed/, JSON.stringify(p));
    }
  });
  await t.test("everything else is refused", () => {
    for (const m of REFUSED) assert.throws(() => checkCdp(m, {}), /^Error: not allowed/, JSON.stringify(m));
    for (const m of [undefined, null, 1, {}, ["Page.enable"]]) assert.throws(() => checkCdp(m, {}), /not allowed/);
  });
  await t.test("callFunctionOn runs only a function the extension ships", () => {
    // BX1 shipped none; BX6 adds the list pick (and a password check); BX9 replaces that check with its own four; BX23 adds the drawing
    assert.deepEqual(Object.keys(FIXED_FUNCTIONS).sort(), ["clickTarget", "focusKind", "hitTest", "inTopDocument", "selectOption", "showAgent", "showStep"]);
    for (const fd of Object.values(FIXED_FUNCTIONS)) {
      assert.doesNotThrow(() => checkCdp("Runtime.callFunctionOn", { functionDeclaration: fd, objectId: "1" }));
      assert.throws(() => checkCdp("Runtime.callFunctionOn", { functionDeclaration: fd + " ", objectId: "1" }), /not allowed/);
    }
    for (const fd of ["function () { return document.cookie; }", "() => 1", "", " ", undefined, null, 42, {}]) {
      assert.throws(() => checkCdp("Runtime.callFunctionOn", { functionDeclaration: fd, objectId: "1" }), /not allowed/);
    }
    assert.throws(() => checkCdp("Runtime.callFunctionOn"), /not allowed/);
    assert.throws(() => checkCdp("Runtime.callFunctionOn", null), /not allowed/);
  });
  await t.test("a refused method never reaches Chrome", async () => {
    const w = world({ send: () => ({}) });
    const raw = Object.freeze({ raw: (ctx, a) => ctx.cdp(a.method, a.params) });
    const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV, commands: raw });
    w.host(WAITING);
    await bg.share(7, HUB, "projects/a", "K7Q2");
    let id = 0;
    for (const method of ["Runtime.evaluate", "Network.getCookies", "Target.createTarget", "Runtime.callFunctionOn"]) {
      w.host({ id: ++id, folder: "projects/a", hub: HUB, cmd: "raw", args: { method, params: { expression: "1", functionDeclaration: "() => 1" } } });
      await settle();
      const r = w.replies().at(-1);
      assert.equal(r.id, id);
      assert.equal(r.ok, false);
      assert.match(r.error, /^not allowed/);
    }
    assert.deepEqual(w.commandCalls(), [], "only the guard's history reads reached Chrome");
    w.host({ id: ++id, folder: "projects/a", hub: HUB, cmd: "raw", args: { method: "Page.enable", params: {} } });
    await settle();
    assert.deepEqual(w.commandCalls(), [["sendCommand", 7, "Page.enable"]]);
    assert.deepEqual(w.replies().at(-1), { id, ok: true, result: {} });
  });
});

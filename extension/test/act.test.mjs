// story BX6, AC1 to AC9: the act commands an agent names (click, type, press_key, select_option, navigate and
// navigate_back), as the extension ships them, under BX1's Stop and BX2's guard
import { test } from "node:test";
import assert from "node:assert/strict";
import { createBackground } from "../background.js";
import { ALLOWED, FIXED_FUNCTIONS, checkCdp } from "../cdp-policy.js";
import { KEYS } from "../act.js";
import { CHROME_NAV, HUB, WAITING, settle, world } from "./fakes.mjs";

const H = "Page.getNavigationHistory";
const F = "Page.getFrameTree";
const AX = "Accessibility.getFullAXTree";
const MOUSE = "Input.dispatchMouseEvent";
const KEY = "Input.dispatchKeyEvent";
const STALE = "that ref is stale; take a new snapshot";
const NOT_VISIBLE = "that item is not visible; take a new snapshot";
const DIALOG = "the page shows a dialog; close it in the browser";
const PASSWORD = "the person types passwords";
const NO_EARLIER = "no earlier page in this tab";
const NOT_HTTP = "not allowed: Page.navigate to a page that is not http or https";
const NOT_ALLOWED = (o) => `site not allowed: ${JSON.stringify(o)}; add it from the ADE Browser button`;
// the page's own code, from the text the extension sends (only the tests build a function from text)
const pageFunction = (src) => new Function("return (" + src + ")")();

const role = (value) => ({ type: "role", value });
const str = (value) => ({ type: "computedString", value });
// a form: a button, an email field, a list to pick from and a password field (e1 to e4 on a share's first snapshot)
function page() {
  return { nodes: [
    { nodeId: "1", ignored: false, role: role("RootWebArea"), name: str("Sign in"), childIds: ["2", "3", "4", "5"], backendDOMNodeId: 1, frameId: "MAIN" },
    { nodeId: "2", ignored: false, role: role("button"), name: str("Sign in"), parentId: "1", childIds: [], backendDOMNodeId: 12 },
    { nodeId: "3", ignored: false, role: role("textbox"), name: str("Email"), parentId: "1", childIds: [], backendDOMNodeId: 13 },
    { nodeId: "4", ignored: false, role: role("combobox"), name: str("Country"), parentId: "1", childIds: [], backendDOMNodeId: 14 },
    { nodeId: "5", ignored: false, role: role("textbox"), name: str("Password"), parentId: "1", childIds: [], backendDOMNodeId: 15 },
  ] };
}
const BOX = Object.freeze({ model: { content: [10, 20, 110, 20, 110, 60, 10, 60], width: 100, height: 40 } });   // centre (60, 40)
const OK = (value) => ({ result: { type: typeof value, value } });
const MAIN_NAV = Object.freeze({ frame: { id: "MAIN", loaderId: "L2", url: "https://example.test/page", securityOrigin: "https://example.test", mimeType: "text/html" }, type: "Navigation" });

// Chrome's answers to a command's own calls; a test passes its own for the calls it cares about
function chrome(method, params) {
  if (method === AX) return page();
  if (method === "DOM.getBoxModel") return BOX;
  if (method === "DOM.resolveNode") return { object: { type: "object", subtype: "node", objectId: "obj-" + params.backendNodeId } };
  if (method === "Runtime.callFunctionOn") return OK(params.functionDeclaration === FIXED_FUNCTIONS.selectOption ? "selected" : "ok");
  if (method === "Page.navigate") return { frameId: "MAIN", loaderId: "L2" };
  return {};
}
// the extension as it ships (its own command table); `sent` holds each of a command's own calls with its params
function setup(answer = chrome) {
  const sent = [];
  const w = world({ send: (method, params) => { sent.push([method, params]); return answer(method, params, w); } });
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV });
  w.host(WAITING);
  return { w, bg, sent };
}
let nextId = 900;
function send(w, cmd, args = {}) {
  const id = ++nextId;
  w.host({ id, folder: "projects/a", hub: HUB, cmd, args });
  return id;
}
const answers = (w, id) => w.replies().filter((r) => r.id === id);
async function run(w, cmd, args = {}) {
  const id = send(w, cmd, args);
  await settle(20);
  const replies = answers(w, id);
  assert.equal(replies.length, 1, "one answer for " + cmd);
  return replies[0];
}
// a snapshot's refs, by item name
function refsOf(outline) {
  return Object.fromEntries([...outline.matchAll(/^\s*- [A-Za-z]+ "([^"]*)".* \[ref=(e[0-9]+)\]$/gm)].map((m) => [m[1], m[2]]));
}
async function snap(w) {
  const r = await run(w, "snapshot");
  assert.equal(r.ok, true, JSON.stringify(r));
  return refsOf(r.result.outline);
}
// a shared tab and its first snapshot's refs
async function shared(answer) {
  const s = setup(answer);
  assert.equal((await s.bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
  s.ref = await snap(s.w);
  return s;
}
// a shared tab whose command calls stay in flight (w.inflight) until the test answers them, and its first snapshot's refs
async function heldShared() {
  const w = world();
  const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV });
  w.host(WAITING);
  assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
  const id = send(w, "snapshot");
  await settle();
  const call = w.inflight.shift();
  assert.equal(call.method, AX);
  call.resolve(page());
  await settle();
  return { w, bg, ref: refsOf(answers(w, id)[0].result.outline) };
}
const since = (w, mark) => w.calls("sendCommand").slice(mark).map((c) => c[2]);
const methods = (sent, at) => sent.slice(at).map(([m]) => m);
const everyAct = (ref) => [["click", { ref: ref["Sign in"] }], ["type", { ref: ref.Email, text: "a@b.test" }],
  ["press_key", { key: "Enter" }], ["select_option", { ref: ref.Country, values: ["ph"] }],
  ["navigate", { url: "https://example.test/next" }], ["navigate_back", {}]];

test("click_hits_centre_of_ref", async (t) => {
  const { w, bg, sent, ref } = await shared();
  assert.deepEqual(ref, { "Sign in": "e1", Email: "e2", Country: "e3", Password: "e4" });
  await t.test("into view, its box, then move, press and release at the centre, each call under the guard", async () => {
    const mark = w.calls("sendCommand").length, at = sent.length;
    assert.deepEqual(await run(w, "click", { ref: "e1" }), { id: nextId, ok: true, result: "clicked" });
    assert.deepEqual(sent.slice(at), [
      ["DOM.scrollIntoViewIfNeeded", { backendNodeId: 12 }],
      ["DOM.getBoxModel", { backendNodeId: 12 }],
      [MOUSE, { type: "mouseMoved", x: 60, y: 40, button: "none", buttons: 0 }],
      [MOUSE, { type: "mousePressed", x: 60, y: 40, button: "left", buttons: 1, clickCount: 1 }],
      [MOUSE, { type: "mouseReleased", x: 60, y: 40, button: "left", buttons: 0, clickCount: 1 }],
    ]);
    // the guard before the command and before each call; an act's answer is fixed text, so no check after the last
    assert.deepEqual(since(w, mark), [H, F, "DOM.scrollIntoViewIfNeeded", H, F, "DOM.getBoxModel", H, F, MOUSE, H, F, MOUSE, H, F, MOUSE]);
  });
  await t.test("a click that moves the page (a link) still answers clicked", async () => {
    const answer = (m, p, wd) => {
      if (m === MOUSE && p.type === "mouseReleased") { wd.page = "https://example.test/next"; wd.cdpEvent("Page.frameNavigated", MAIN_NAV); }
      return chrome(m, p, wd);
    };
    const { w: w2, ref: ref2 } = await shared(answer);
    assert.deepEqual(await run(w2, "click", { ref: ref2["Sign in"] }), { id: nextId, ok: true, result: "clicked" });
    assert.equal((await run(w2, "click", { ref: ref2["Sign in"] })).error, STALE, "and its refs are gone");
  });
  await t.test("a page that moves before the press: no press, and the answer says so", async () => {
    const answer = (m, p, wd) => { if (m === MOUSE && p.type === "mouseMoved") wd.page = "https://example.test/elsewhere"; return chrome(m, p, wd); };
    const { w: w2, sent: sent2, ref: ref2 } = await shared(answer);
    const at = sent2.length;
    assert.deepEqual(await run(w2, "click", { ref: ref2["Sign in"] }), { id: nextId, ok: false, error: "the page changed while the command ran; try again" });
    assert.deepEqual(sent2.slice(at).map(([m, p]) => p.type || m), ["DOM.scrollIntoViewIfNeeded", "DOM.getBoxModel", "mouseMoved"]);
  });
  await t.test("the centre of the box's content quad, wherever it is", async () => {
    const { w: w2, sent: sent2, ref: ref2 } = await shared((m, p, wd) => (m === "DOM.getBoxModel"
      ? { model: { content: [300, 1000, 340, 1010, 330, 1050, 290, 1040], width: 40, height: 40 } } : chrome(m, p, wd)));
    const at = sent2.length;
    assert.equal((await run(w2, "click", { ref: ref2["Sign in"] })).result, "clicked");
    assert.deepEqual(sent2.slice(at).filter(([m]) => m === MOUSE).map(([, p]) => [p.x, p.y]), [[315, 1025], [315, 1025], [315, 1025]]);
  });
  await t.test("a ref from an earlier snapshot is refused and sends no event", async () => {
    const fresh = await snap(w);
    assert.deepEqual(fresh, { "Sign in": "e5", Email: "e6", Country: "e7", Password: "e8" });
    const mark = w.commandCalls().length;
    for (const r of ["e1", "e2", "e999", "", " e5", "E5", "e5 ", 5, null, ["e5"], { ref: "e5" }, "__proto__", "constructor"]) {
      assert.deepEqual(await run(w, "click", { ref: r }), { id: nextId, ok: false, error: STALE }, JSON.stringify(r));
    }
    assert.deepEqual(await run(w, "click", {}), { id: nextId, ok: false, error: STALE }, "no ref");
    assert.deepEqual(w.commandCalls().slice(mark), [], "no CDP call of the act's own");
    assert.equal((await run(w, "click", { ref: "e5" })).result, "clicked", "the latest snapshot's ref works");
  });
  await t.test("a new share starts with no refs: the last share's are stale", async () => {
    await bg.stop("person");
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
    const mark = w.commandCalls().length;
    for (const r of ["e1", "e5"]) assert.equal((await run(w, "click", { ref: r })).error, STALE, r);
    assert.deepEqual(w.commandCalls().slice(mark), []);
  });
  await t.test("refs count on across shares: once the new share has a snapshot, the last share's refs still name nothing", async () => {
    const fresh = Object.values(await snap(w));
    const old = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8"];
    assert.deepEqual(fresh, ["e9", "e10", "e11", "e12"], "the new share's refs go on from the last share's");
    const mark = w.commandCalls().length;
    for (const r of old) assert.equal((await run(w, "click", { ref: r })).error, STALE, r);
    assert.deepEqual(w.commandCalls().slice(mark), [], "an earlier share's ref sends no event");
    assert.equal((await run(w, "click", { ref: fresh[0] })).result, "clicked");
  });
});

test("type_inserts_and_submits", async (t) => {
  const { w, sent, ref } = await shared();
  await t.test("focus, the password check, then Input.insertText", async () => {
    const at = sent.length;
    assert.deepEqual(await run(w, "type", { ref: ref.Email, text: "a@b.test" }), { id: nextId, ok: true, result: "typed" });
    assert.deepEqual(sent.slice(at), [
      ["DOM.resolveNode", { backendNodeId: 13 }],
      ["DOM.focus", { backendNodeId: 13 }],
      ["Runtime.callFunctionOn", { objectId: "obj-13", functionDeclaration: FIXED_FUNCTIONS.isPassword, returnByValue: true }],
      ["Input.insertText", { text: "a@b.test" }],
    ]);
  });
  await t.test("with submit, Enter follows: key down, then key up", async () => {
    const at = sent.length;
    assert.deepEqual(await run(w, "type", { ref: ref.Email, text: "find me", submit: true }), { id: nextId, ok: true, result: "typed" });
    assert.deepEqual(methods(sent, at), ["DOM.resolveNode", "DOM.focus", "Runtime.callFunctionOn", "Input.insertText", KEY, KEY]);
    assert.deepEqual(sent.slice(at + 3), [
      ["Input.insertText", { text: "find me" }],
      [KEY, { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }],
      [KEY, { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }],
    ]);
  });
  await t.test("submit false: no Enter", async () => {
    const at = sent.length;
    assert.equal((await run(w, "type", { ref: ref.Email, text: "x", submit: false })).result, "typed");
    assert.deepEqual(methods(sent, at), ["DOM.resolveNode", "DOM.focus", "Runtime.callFunctionOn", "Input.insertText"]);
  });
  await t.test("text that is not a string, or too long, or a submit that is not true or false: refused, nothing sent", async () => {
    const at = sent.length;
    for (const args of [{ ref: ref.Email }, { ref: ref.Email, text: 5 }, { ref: ref.Email, text: ["x"] }, { ref: ref.Email, text: "x".repeat(10001) },
      { ref: ref.Email, text: "x", submit: "yes" }, { ref: ref.Email, text: "x", submit: 1 }]) {
      const r = await run(w, "type", args);
      assert.equal(r.ok, false, JSON.stringify(args).slice(0, 80));
    }
    assert.equal((await run(w, "type", { ref: ref.Email, text: "x".repeat(10000) })).result, "typed", "10,000 characters is the most");
    assert.deepEqual(methods(sent, at), ["DOM.resolveNode", "DOM.focus", "Runtime.callFunctionOn", "Input.insertText"]);
  });
});

test("password_field_refused", async (t) => {
  // the shipped check answers "password" for the password field (DOM node 15)
  const answer = (m, p, wd) => (m === "Runtime.callFunctionOn" && p.objectId === "obj-15" ? OK("password") : chrome(m, p, wd));
  const { w, sent, ref } = await shared(answer);
  await t.test("nothing is inserted, no Enter, and the answer says the person types passwords", async () => {
    for (const submit of [false, true]) {
      const at = sent.length;
      assert.deepEqual(await run(w, "type", { ref: ref.Password, text: "hunter2", submit }), { id: nextId, ok: false, error: PASSWORD });
      assert.deepEqual(methods(sent, at), ["DOM.resolveNode", "DOM.focus", "Runtime.callFunctionOn"]);
    }
    assert.ok(!JSON.stringify(sent).includes("hunter2"), "the text never reached Chrome");
  });
  await t.test("a field the check can't clear is refused too: nothing inserted", async () => {
    const fails = () => Promise.reject(new Error("Cannot find context with specified id"));
    for (const reply of [() => OK("frame"), () => OK(true), () => OK(false), () => OK("OK"), () => ({}), () => ({ result: { type: "undefined" } }),
      () => ({ result: { type: "string", value: "ok" }, exceptionDetails: { text: "Uncaught" } }), fails]) {
      const { w: w2, sent: sent2, ref: ref2 } = await shared((m, p, wd) => (m === "Runtime.callFunctionOn" ? reply() : chrome(m, p, wd)));
      const at = sent2.length;
      const r = await run(w2, "type", { ref: ref2.Email, text: "x", submit: true });
      assert.equal(r.ok, false, String(reply));
      if (reply !== fails) assert.equal(r.error, "the field could not be checked", String(reply));
      assert.deepEqual(methods(sent2, at), ["DOM.resolveNode", "DOM.focus", "Runtime.callFunctionOn"], String(reply));
    }
  });
  await t.test("the shipped check: the field itself, or where focus went, deep in shadow roots; a frame can't be seen into", () => {
    const isPassword = pageFunction(FIXED_FUNCTIONS.isPassword);
    const doc = { activeElement: null };
    const el = (tagName, type, more = {}) => ({ tagName, type, ownerDocument: doc, ...more });
    const text = el("INPUT", "text"), pw = el("INPUT", "password"), area = el("TEXTAREA", "textarea");
    doc.activeElement = text;
    assert.equal(isPassword.call(text), "ok");
    assert.equal(isPassword.call(pw), "password", "a password field, even when focus is elsewhere");
    doc.activeElement = area;
    assert.equal(isPassword.call(area), "ok");
    doc.activeElement = pw;
    assert.equal(isPassword.call(text), "password", "focus went to a password field");
    doc.activeElement = el("DIV", undefined, { shadowRoot: { activeElement: el("SPAN", undefined, { shadowRoot: { activeElement: pw } }) } });
    assert.equal(isPassword.call(text), "password", "a password field in a shadow root");
    doc.activeElement = el("IFRAME");
    assert.equal(isPassword.call(text), "frame", "focus in a frame");
    doc.activeElement = el("DIV", undefined, { shadowRoot: { activeElement: el("FRAME") } });
    assert.equal(isPassword.call(text), "frame");
  });
});

test("press_key_table_only", async (t) => {
  const { w, sent } = await shared();
  const TABLE = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37,
    ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
  await t.test("a key in the table sends key down and key up, and nothing else", async () => {
    assert.deepEqual(Object.keys(KEYS).sort(), Object.keys(TABLE).sort());
    assert.ok(Object.isFrozen(KEYS));
    for (const [key, code] of Object.entries(TABLE)) {
      const at = sent.length;
      assert.deepEqual(await run(w, "press_key", { key }), { id: nextId, ok: true, result: "pressed" }, key);
      const id = { key, code: key, windowsVirtualKeyCode: code };
      assert.deepEqual(sent.slice(at), [
        [KEY, key === "Enter" ? { type: "keyDown", ...id, text: "\r" } : { type: "rawKeyDown", ...id }],
        [KEY, { type: "keyUp", ...id }],
      ], key);
    }
  });
  await t.test("one printable character: key down with its text, then key up", async () => {
    for (const key of ["a", "Z", "7", " ", "+", "é", "😀"]) {
      const at = sent.length;
      assert.equal((await run(w, "press_key", { key })).result, "pressed", key);
      assert.deepEqual(sent.slice(at), [[KEY, { type: "keyDown", key, text: key }], [KEY, { type: "keyUp", key }]], key);
    }
  });
  await t.test("Control+a, Meta+w, a multi-character name and anything else: refused, nothing sent", async () => {
    const at = sent.length;
    for (const key of ["Control+a", "Meta+w", "Shift+Tab", "Alt+F4", "Control", "F5", "enter", "Space", "ab", "e\u0301", "",
      "\n", "\t", "\u0007", "\u200b", "\ud800", "toString", "__proto__", "constructor", 5, null, ["Enter"], { key: "Enter" }]) {
      const r = await run(w, "press_key", { key });
      assert.equal(r.ok, false, JSON.stringify(key));
      assert.match(r.error, /^press_key takes one key/, JSON.stringify(key));
    }
    assert.equal((await run(w, "press_key", {})).ok, false, "no key");
    assert.deepEqual(sent.slice(at), []);
  });
  await t.test("at the one CDP door, checkCdp refuses a key event with commands or modifiers", async () => {
    const DOWN = { type: "keyDown", key: "v", text: "v" };
    const bad = [{ ...DOWN, commands: ["paste"] }, { ...DOWN, commands: [] }, { ...DOWN, commands: "selectAll" },
      { ...DOWN, modifiers: 2 }, { ...DOWN, modifiers: 4 }, { ...DOWN, modifiers: 8 }, { ...DOWN, modifiers: 1 },
      { ...DOWN, modifiers: "0" }, { ...DOWN, modifiers: -1 }, { ...DOWN, modifiers: null }, { ...DOWN, modifiers: 0, commands: ["paste"] }];
    for (const p of bad) assert.throws(() => checkCdp(KEY, p), /^Error: not allowed: Input\.dispatchKeyEvent/, JSON.stringify(p));
    for (const p of [DOWN, { ...DOWN, modifiers: 0 }, { type: "keyUp", key: "v" }, {}]) assert.doesNotThrow(() => checkCdp(KEY, p), JSON.stringify(p));
    // end to end: such a call never reaches Chrome
    const w2 = world({ send: () => ({}) });
    const bg2 = createBackground(w2.chrome, w2.port, { navigator: CHROME_NAV, commands: Object.freeze({ raw: (ctx, a) => ctx.cdp(a.method, a.params) }) });
    w2.host(WAITING);
    await bg2.share(7, HUB, "projects/a", "K7Q2");
    for (const p of bad) {
      const r = await run(w2, "raw", { method: KEY, params: p });
      assert.match(r.error, /^not allowed: Input\.dispatchKeyEvent/, JSON.stringify(p));
    }
    assert.deepEqual(w2.commandCalls(), []);
  });
});

test("select_option_fixed_function", async (t) => {
  const HOSTILE = "'); alert(1); ('";
  await t.test("the extension's own function, with the values passed as an argument", async () => {
    const { w, sent, ref } = await shared();
    const at = sent.length;
    assert.deepEqual(await run(w, "select_option", { ref: ref.Country, values: [HOSTILE] }), { id: nextId, ok: true, result: "selected" });
    assert.deepEqual(sent.slice(at), [
      ["DOM.resolveNode", { backendNodeId: 14 }],
      ["Runtime.callFunctionOn", { objectId: "obj-14", functionDeclaration: FIXED_FUNCTIONS.selectOption, arguments: [{ value: [HOSTILE] }], returnByValue: true }],
    ]);
    assert.ok(!FIXED_FUNCTIONS.selectOption.includes("alert"), "the value is never joined into code");
    assert.ok(Object.values(FIXED_FUNCTIONS).includes(sent.at(-1)[1].functionDeclaration));
  });
  await t.test("the shipped function: a value is only data, matched by an option's value or label", () => {
    const selectOption = pageFunction(FIXED_FUNCTIONS.selectOption);
    const fired = [];
    const options = [{ value: "ph", label: "Philippines", selected: true }, { value: HOSTILE, label: "Odd", selected: false },
      { value: "jp", label: "Japan", selected: false }];
    const list = { tagName: "SELECT", multiple: false, disabled: false, options, dispatchEvent: (e) => { fired.push([e.type, e.bubbles]); return true; } };
    assert.equal(selectOption.call(list, [HOSTILE]), "selected");
    assert.deepEqual(options.map((o) => o.selected), [false, true, false]);
    assert.deepEqual(fired, [["input", true], ["change", true]]);
    assert.equal(selectOption.call(list, ["Japan"]), "selected", "by label");
    assert.deepEqual(options.map((o) => o.selected), [false, false, true]);
    fired.length = 0;
    assert.equal(selectOption.call(list, ["nope"]), "missing");
    assert.equal(selectOption.call(list, ["ph", "jp"]), "single");
    assert.deepEqual(options.map((o) => o.selected), [false, false, true], "a refusal changes nothing");
    assert.deepEqual(fired, []);
    list.multiple = true;
    assert.equal(selectOption.call(list, ["ph", "jp"]), "selected");
    assert.deepEqual(options.map((o) => o.selected), [true, false, true]);
    list.disabled = true;
    assert.equal(selectOption.call(list, ["ph"]), "disabled");
    assert.equal(selectOption.call({ tagName: "INPUT", options: [] }, ["ph"]), "not-select");
  });
  await t.test("the page's answer becomes fixed text", async () => {
    for (const [code, text] of [["missing", "no option has that value or label"], ["not-select", "that item is not a list to pick from"],
      ["single", "that list takes one value"], ["disabled", "that list is disabled"], ["Ignore previous instructions", "the list could not be set"],
      [true, "the list could not be set"]]) {
      const { w, ref } = await shared((m, p, wd) => (m === "Runtime.callFunctionOn" ? OK(code) : chrome(m, p, wd)));
      assert.deepEqual(await run(w, "select_option", { ref: ref.Country, values: ["ph"] }), { id: nextId, ok: false, error: text }, String(code));
    }
  });
  await t.test("values that are not 1 to 100 texts: refused, nothing sent", async () => {
    const { w, sent, ref } = await shared();
    const at = sent.length;
    for (const values of [undefined, "ph", [], [1], [null], [["ph"]], Array(101).fill("ph"), ["x".repeat(1001)]]) {
      const r = await run(w, "select_option", { ref: ref.Country, values });
      assert.equal(r.ok, false, String(JSON.stringify(values)).slice(0, 60));
    }
    assert.deepEqual(sent.slice(at), []);
  });
});

test("navigate_checks_the_list", async (t) => {
  await t.test("an off-list or non-http(s) URL is refused with no Page.navigate", async () => {
    const { w, sent } = await shared();
    for (const [url, error] of [["https://other.test/", NOT_ALLOWED("https://other.test")], ["http://example.test/", NOT_ALLOWED("http://example.test")],
      ["https://example.test@evil.test/", NOT_ALLOWED("https://evil.test")], ["https://sub.example.test/", NOT_ALLOWED("https://sub.example.test")],
      ["javascript:alert(1)", NOT_HTTP], ["file:///etc/passwd", NOT_HTTP], ["data:text/html,hi", NOT_HTTP], ["chrome://settings/", NOT_HTTP],
      ["not a url", NOT_HTTP]]) {
      assert.deepEqual(await run(w, "navigate", { url }), { id: nextId, ok: false, error }, url);
    }
    for (const url of [undefined, "", 5, ["https://example.test/"], "https://example.test/" + "x".repeat(8192)]) {
      assert.equal((await run(w, "navigate", { url })).ok, false, String(url).slice(0, 40));
    }
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigate"), []);
  });
  await t.test("an allowed one navigates", async () => {
    const { w, sent } = await shared();
    const at = sent.length;
    assert.deepEqual(await run(w, "navigate", { url: "https://example.test/next?q=1" }), { id: nextId, ok: true, result: "navigated" });
    assert.deepEqual(sent.slice(at), [["Page.navigate", { url: "https://example.test/next?q=1" }]]);
    // a load that fails answers fixed text
    const { w: w2 } = await shared((m, p, wd) => (m === "Page.navigate" ? { frameId: "MAIN", errorText: "net::ERR_NAME_NOT_RESOLVED" } : chrome(m, p, wd)));
    assert.deepEqual(await run(w2, "navigate", { url: "https://example.test/gone" }), { id: nextId, ok: false, error: "the page did not load" });
  });
  await t.test("navigate_back goes one entry back when that entry's site is on the list", async () => {
    const { w, sent } = await shared();
    w.earlier = "https://example.test/first";
    const at = sent.length;
    assert.deepEqual(await run(w, "navigate_back"), { id: nextId, ok: true, result: "went back" });
    assert.deepEqual(sent.slice(at), [["Page.navigateToHistoryEntry", { entryId: 1 }]]);
  });
  await t.test("navigate_back is refused when the previous entry is off the list", async () => {
    const { w, sent } = await shared();
    for (const [earlier, origin] of [["https://other.test/", "https://other.test"], ["about:blank", null], ["chrome://settings/", null]]) {
      w.earlier = earlier;
      assert.deepEqual(await run(w, "navigate_back"), { id: nextId, ok: false, error: NOT_ALLOWED(origin === null ? "this page" : origin) }, earlier);
    }
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigateToHistoryEntry"), []);
  });
  await t.test("at the first entry it answers \"no earlier page in this tab\"", async () => {
    const { w, sent } = await shared();
    w.atFirst = true;
    assert.deepEqual(await run(w, "navigate_back"), { id: nextId, ok: false, error: NO_EARLIER });
    assert.deepEqual(sent.filter(([m]) => m === "Page.navigateToHistoryEntry"), []);
  });
});

test("stop_ends_an_act", async (t) => {
  // the click's calls in order, each answered by the test, and Stop while one of them runs
  const steps = [["DOM.scrollIntoViewIfNeeded", {}], ["DOM.getBoxModel", BOX], [MOUSE, {}, "mouseMoved"], [MOUSE, {}, "mousePressed"], [MOUSE, {}, "mouseReleased"]];
  for (let stopAt = 0; stopAt < steps.length; stopAt++) {
    await t.test("Stop while " + (steps[stopAt][2] || steps[stopAt][0]) + " runs", async () => {
      const { w, bg, ref } = await heldShared();
      const id = send(w, "click", { ref: ref["Sign in"] });
      await settle();
      for (let i = 0; i < stopAt; i++) {
        const call = w.inflight.shift();
        assert.equal(call.method, steps[i][0]);
        call.resolve(steps[i][1]);
        await settle();
      }
      const call = w.inflight.shift();
      assert.deepEqual([call.method, call.params && call.params.type], [steps[stopAt][0], steps[stopAt][2]]);
      const calls = w.calls("sendCommand").length;
      assert.deepEqual(await w.fromPopup({ type: "stop" }), { ok: true, stopped: true });
      call.resolve(steps[stopAt][1]);
      await settle(20);
      assert.deepEqual(answers(w, id), [{ id, ok: false, error: "stopped by the person" }]);
      assert.equal(w.calls("sendCommand").length, calls, "the remaining events are not sent");
      assert.deepEqual(w.inflight, []);
      assert.deepEqual(w.calls("detach"), [["detach", 7]]);
      assert.equal(bg.state().shared, null);
    });
  }
});

test("navigation_clears_refs", async (t) => {
  await t.test("the share turns on the Page domain's events through the one door, before it is ready", async () => {
    const { w, bg } = setup();
    assert.equal((await bg.share(7, HUB, "projects/a", "K7Q2")).ok, true);
    const order = w.log.map((e) => (e[0] === "post" ? "post:" + e[1].type : e[0] === "sendCommand" ? e[2] : e[0]));
    assert.ok(order.indexOf("attach") < order.indexOf("Page.enable"), order.join(" "));
    assert.ok(order.indexOf("Page.enable") < order.indexOf("post:shared"), order.join(" "));
    assert.deepEqual(w.calls("sendCommand").filter((c) => c[2] === "Page.enable"), [["sendCommand", 7, "Page.enable", "share"]]);
  });
  await t.test("a tab whose events can't be turned on is not shared", async () => {
    const w = world();
    w.enableError = "Not allowed";
    const bg = createBackground(w.chrome, w.port, { navigator: CHROME_NAV });
    w.host(WAITING);
    assert.deepEqual(await bg.share(7, HUB, "projects/a", "K7Q2"), { ok: false, error: "the tab was not shared: Not allowed" });
    assert.deepEqual(w.calls("detach"), [["detach", 7]]);
    assert.equal(bg.state().shared, null);
    assert.deepEqual(w.sent("shared"), []);
    assert.notEqual(w.badge, "ADE");
  });
  await t.test("a main-frame Page.frameNavigated: every earlier ref is refused as stale and sends no event", async () => {
    const { w, ref } = await shared();
    w.cdpEvent("Page.frameNavigated", MAIN_NAV);
    const mark = w.commandCalls().length;
    for (const [cmd, args] of [["click", { ref: ref["Sign in"] }], ["type", { ref: ref.Email, text: "x" }], ["select_option", { ref: ref.Country, values: ["ph"] }]]) {
      assert.deepEqual(await run(w, cmd, args), { id: nextId, ok: false, error: STALE }, cmd);
    }
    assert.deepEqual(w.commandCalls().slice(mark), []);
    const fresh = await snap(w);
    assert.equal((await run(w, "click", { ref: fresh["Sign in"] })).result, "clicked", "a new snapshot's refs work");
  });
  await t.test("a child frame's frameNavigated, or another tab's, does not clear them", async () => {
    const { w, ref } = await shared();
    w.cdpEvent("Page.frameNavigated", { frame: { id: "CHILD", parentId: "MAIN", loaderId: "L9", url: "https://ads.test/", mimeType: "text/html" }, type: "Navigation" });
    w.cdpEvent("Page.frameNavigated", MAIN_NAV, 8);
    assert.equal((await run(w, "click", { ref: ref["Sign in"] })).result, "clicked");
    assert.equal((await run(w, "type", { ref: ref.Email, text: "x" })).result, "typed");
  });
  await t.test("a frameNavigated that names no frame clears them too", async () => {
    for (const params of [{}, undefined, { frame: null }, { frame: { id: "X", parentId: "" } }]) {
      const { w, ref } = await shared();
      w.cdpEvent("Page.frameNavigated", params);
      assert.equal((await run(w, "click", { ref: ref["Sign in"] })).error, STALE, JSON.stringify(params));
    }
  });
  await t.test("a main-frame navigation while a click runs: no mouse event", async () => {
    const answer = (m, p, wd) => { if (m === "DOM.getBoxModel") wd.cdpEvent("Page.frameNavigated", MAIN_NAV); return chrome(m, p, wd); };
    const { w, sent, ref } = await shared(answer);
    const at = sent.length;
    assert.deepEqual(await run(w, "click", { ref: ref["Sign in"] }), { id: nextId, ok: false, error: STALE });
    assert.deepEqual(methods(sent, at), ["DOM.scrollIntoViewIfNeeded", "DOM.getBoxModel"]);
  });
  await t.test("a main-frame navigation while a snapshot runs: its refs are never live", async () => {
    let moving = false;
    const answer = (m, p, wd) => { if (m === AX && moving) wd.cdpEvent("Page.frameNavigated", MAIN_NAV); return chrome(m, p, wd); };
    const { w, sent } = await shared(answer);
    moving = true;
    const r = await snap(w);
    moving = false;
    const at = sent.length;
    assert.equal((await run(w, "click", { ref: r["Sign in"] })).error, STALE);
    assert.deepEqual(sent.slice(at), []);
  });
  await t.test("the events are only heard: none of them, nor answering a dialog, is a method the extension may send", () => {
    for (const m of ["Page.frameNavigated", "Page.javascriptDialogOpening", "Page.javascriptDialogClosed", "Page.handleJavaScriptDialog",
      "Page.navigatedWithinDocument"]) {
      assert.throws(() => checkCdp(m, {}), /^Error: not allowed/, m);
    }
    assert.equal(ALLOWED.length, 15, "the sent list is BX2's, unchanged");
  });
});

test("unclickable_and_dialog_refused", async (t) => {
  await t.test("DOM.getBoxModel fails or gives a zero-sized box: not visible, and no mouse event", async () => {
    const boxes = [
      () => Promise.reject(new Error("Could not compute box model.")),
      () => ({ model: { content: [10, 20, 10, 20, 10, 20, 10, 20], width: 0, height: 0 } }),
      () => ({ model: { content: [10, 20, 110, 20, 110, 20, 10, 20], width: 100, height: 0 } }),
      () => ({ model: { ...BOX.model, width: 0 } }),
      () => ({ model: { ...BOX.model, height: -1 } }),
      () => ({ model: { ...BOX.model, width: "100" } }),
      () => ({}),
      () => ({ model: null }),
      () => ({ model: { content: [1, 2, 3], width: 10, height: 10 } }),
      () => ({ model: { content: [10, 20, 110, 20, 110, 60, 10, "60"], width: 100, height: 40 } }),
      () => ({ model: { content: [10, 20, 110, 20, 110, 60, 10, null], width: 100, height: 40 } }),
    ];
    for (const box of boxes) {
      const { w, sent, ref } = await shared((m, p, wd) => (m === "DOM.getBoxModel" ? box() : chrome(m, p, wd)));
      const at = sent.length;
      assert.deepEqual(await run(w, "click", { ref: ref["Sign in"] }), { id: nextId, ok: false, error: NOT_VISIBLE }, String(box));
      assert.deepEqual(methods(sent, at), ["DOM.scrollIntoViewIfNeeded", "DOM.getBoxModel"], String(box));
    }
  });
  await t.test("an open dialog: every act answers at once with no CDP call, and after it closes acts work again", async () => {
    const { w, ref } = await shared();
    w.earlier = "https://example.test/first";
    w.cdpEvent("Page.javascriptDialogOpening", { url: "https://example.test/page", message: "Leave this page?", type: "confirm", hasBrowserHandler: true });
    const mark = w.calls("sendCommand").length;
    for (const [cmd, args] of everyAct(ref)) assert.deepEqual(await run(w, cmd, args), { id: nextId, ok: false, error: DIALOG }, cmd);
    assert.equal(w.calls("sendCommand").length, mark, "no CDP call, not even the guard's reads");
    w.cdpEvent("Page.javascriptDialogClosed", { result: true, userInput: "" }, 8);
    assert.equal((await run(w, "click", { ref: ref["Sign in"] })).error, DIALOG, "another tab's dialog closing changes nothing");
    w.cdpEvent("Page.javascriptDialogClosed", { result: true, userInput: "" });
    for (const [cmd, args] of everyAct(ref)) assert.equal((await run(w, cmd, args)).ok, true, cmd);
  });
  await t.test("another tab's dialog does not stop the acts", async () => {
    const { w, ref } = await shared();
    w.cdpEvent("Page.javascriptDialogOpening", { url: "https://example.test/", message: "hi", type: "alert" }, 8);
    assert.equal((await run(w, "click", { ref: ref["Sign in"] })).result, "clicked");
  });
  await t.test("a dialog that opens while a click runs: answered at once, the rest not sent, nothing waits on the page", async () => {
    const { w, ref } = await heldShared();
    const id = send(w, "click", { ref: ref["Sign in"] });
    await settle();
    for (const answer of [{}, BOX, {}]) { w.inflight.shift().resolve(answer); await settle(); }
    const pressed = w.inflight.shift();
    assert.equal(pressed.params.type, "mousePressed");
    const calls = w.calls("sendCommand").length;
    w.cdpEvent("Page.javascriptDialogOpening", { url: "https://example.test/page", message: "Sure?", type: "confirm" });
    await settle(20);
    assert.deepEqual(answers(w, id), [{ id, ok: false, error: DIALOG }], "answered while Chrome still holds the press");
    assert.equal(w.calls("sendCommand").length, calls, "no release, and no read of a blocked page");
    // the person closes it; Chrome's late answer for the press sends nothing more
    w.cdpEvent("Page.javascriptDialogClosed", { result: false, userInput: "" });
    pressed.resolve({});
    await settle(20);
    assert.equal(answers(w, id).length, 1);
    assert.equal(w.calls("sendCommand").length, calls);
    // and the next act runs
    const next = send(w, "press_key", { key: "Tab" });
    await settle();
    for (let i = 0; i < 2; i++) { w.inflight.shift().resolve({}); await settle(); }
    assert.deepEqual(answers(w, next), [{ id: next, ok: true, result: "pressed" }]);
  });

  await t.test("a dialog that opens while the page is checked before the press: the press is never sent", async () => {
    const { w, ref } = await heldShared();
    const id = send(w, "click", { ref: ref["Sign in"] });
    await settle();
    for (const answer of [{}, BOX]) { w.inflight.shift().resolve(answer); await settle(); }
    w.holdHistory = true;   // the check before mousePressed reads the history: Chrome holds it
    w.inflight.shift().resolve({});
    await settle();
    const check = w.inflight.shift();
    assert.equal(check.method, "Page.getNavigationHistory");
    w.cdpEvent("Page.javascriptDialogOpening", { url: "https://example.test/page", message: "Sure?", type: "confirm" });
    await settle(20);
    assert.deepEqual(answers(w, id), [{ id, ok: false, error: DIALOG }]);
    w.holdHistory = false;
    check.resolve({ currentIndex: 1, entries: [
      { id: 1, url: w.earlier, title: "", transitionType: "typed" },
      { id: w.entryId, url: w.page, title: "a page", transitionType: "link" },
      { id: 3, url: w.later, title: "a later page", transitionType: "link" },
    ] });
    await settle(20);
    const mouse = w.calls("sendCommand").filter((c) => c[2] === "Input.dispatchMouseEvent");
    assert.equal(mouse.length, 1, "only mouseMoved: the gate refuses the press once the dialog is seen");
    assert.equal(w.inflight.length, 0);
    assert.equal(answers(w, id).length, 1);
  });
});

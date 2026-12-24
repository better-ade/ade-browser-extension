// story BX6: the act commands an agent may name (background.js runs them under BX1's Stop and BX2's guard). Each answers
// fixed text, never what the page wrote. ctx.node(ref) gives the DOM node a ref from the latest snapshot names, or refuses
// the ref as stale; ctx.cdp goes through the one CDP door.
// Story BX9: each act first checks where it lands, with the extension's own fixed functions (cdp-policy.js): the item is
// in the main frame, nothing covers it, every link or form address the click or Enter may follow stays in the tab and on
// the folder's list (ctx.allowed), and the field focus went to takes no secret. Once its checks pass, an act calls
// ctx.checked(): a main-frame navigation from then on refuses its next call. An answer that is not the check's: refused.
// The checks see into closed shadow roots, which CDP finds (closedRoots); a page whose roots can't all be found: refused.
import { FIXED_FUNCTIONS } from "./cdp-policy.js";

const NOT_VISIBLE = "that item is not visible; take a new snapshot";
const PASSWORD = "the person types passwords";
const FIELD = "the field could not be checked";
const LEAVES = "that link leaves the allowed sites";
const NEW_TAB = "that link opens another tab";
const COVERED = "something else covers that item";
const OTHER_FRAME = "that is in another frame; the extension acts in the main frame only";
const SECRET_FIELD = "that field takes a secret; the person types it";
const MOVED = "the focus moved away from that item; take a new snapshot";
const UNCHECKED = "where the act lands could not be checked";
const FOCUS = Object.freeze({ password: PASSWORD, "secret-field": SECRET_FIELD, "other-frame": OTHER_FRAME, moved: MOVED });
// a link or form target that keeps the act in the shared tab (the extension acts in the main frame only)
const SAME_TAB = Object.freeze(["", "_self", "_top", "_parent"]);
const MAX_ADDRESSES = 100;
// closed shadow roots: at most this many, found in at most this many reads of this depth (Chrome fails a read of a tree
// some 160 deep)
const MAX_CLOSED = 100;
const MAX_READS = 50;
const READ_DEPTH = 80;
const MAX_TEXT = 10000;
const MAX_URL = 8192;
const MAX_VALUES = 100;
const MAX_VALUE = 1000;

// the keys press_key takes by name; each has its DOM code and Windows key code (Enter also its text, as Chrome sends it)
const key = (name, code, text) => Object.freeze(text ? { key: name, code: name, windowsVirtualKeyCode: code, text }
  : { key: name, code: name, windowsVirtualKeyCode: code });
export const KEYS = Object.freeze({
  Enter: key("Enter", 13, "\r"), Tab: key("Tab", 9), Escape: key("Escape", 27), Backspace: key("Backspace", 8),
  Delete: key("Delete", 46), ArrowUp: key("ArrowUp", 38), ArrowDown: key("ArrowDown", 40), ArrowLeft: key("ArrowLeft", 37),
  ArrowRight: key("ArrowRight", 39), Home: key("Home", 36), End: key("End", 35), PageUp: key("PageUp", 33),
  PageDown: key("PageDown", 34),
});
const ONE_KEY = "press_key takes one key: " + Object.keys(KEYS).join(", ") + ", or one printable character";
// one code point that prints: no control, format, private-use, unassigned or lone surrogate, no line or paragraph break
const PRINTABLE = /^[^\p{C}\p{Zl}\p{Zp}]$/u;

function argsOf(args) { return args && typeof args === "object" && !Array.isArray(args) ? args : {}; }

// key down, then key up, of a key from the table or one printable character; never a modifier or an editing command
async function sendKey(ctx, k) {
  const { text, ...id } = k;
  await ctx.cdp("Input.dispatchKeyEvent", text === undefined ? { type: "rawKeyDown", ...id } : { type: "keyDown", ...id, text });
  await ctx.cdp("Input.dispatchKeyEvent", { type: "keyUp", ...id });
}

// the centre of a box's content quad, or null when the box is missing, empty or not numbers
function centreOf(box) {
  const m = box && typeof box === "object" ? box.model : undefined;
  if (!m || typeof m !== "object") return null;
  const { content, width, height } = m;
  if (typeof width !== "number" || typeof height !== "number" || !(width > 0) || !(height > 0)) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  if (!Array.isArray(content) || content.length !== 8 || !content.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const x = (content[0] + content[2] + content[4] + content[6]) / 4;
  const y = (content[1] + content[3] + content[5] + content[7]) / 4;
  return { x, y };
}

// the value a fixed function answered, or undefined when it threw or answered nothing
function answered(r) {
  if (!r || typeof r !== "object" || r.exceptionDetails !== undefined) return undefined;
  const v = r.result && typeof r.result === "object" ? r.result.value : undefined;
  return typeof v === "string" ? v : undefined;
}

// story BX9: one of the checks, run on the item (its only inputs the click point and the page's closed shadow roots); its
// answer, any value, or undefined when it threw or Chrome refused it
async function check(ctx, objectId, name, at, roots = []) {
  const params = { objectId, functionDeclaration: FIXED_FUNCTIONS[name], returnByValue: true };
  if (at || roots.length > 0) {
    params.arguments = [{ value: at ? at.x : null }, { value: at ? at.y : null }, ...roots.map((id) => ({ objectId: id }))];
  }
  let r = null;
  try { r = await ctx.cdp("Runtime.callFunctionOn", params); } catch (e) { return undefined; }
  if (!r || typeof r !== "object" || r.exceptionDetails !== undefined) return undefined;
  return r.result && typeof r.result === "object" ? r.result.value : undefined;
}

// the item is in the main frame's document, before anything is done to it
async function inMainFrame(ctx, objectId) {
  const where = await check(ctx, objectId, "inTopDocument");
  if (where === "top") return;
  if (where === "gone") throw new Error(NOT_VISIBLE);
  throw new Error(where === "other" ? OTHER_FRAME : UNCHECKED);
}

// what is at the click's point is the item, or inside it
async function nothingCovers(ctx, objectId, at, roots) {
  const hit = await check(ctx, objectId, "hitTest", at, roots);
  if (hit === "ok") return;
  throw new Error(hit === "covered" || hit === "frame" ? COVERED : UNCHECKED);
}

// every address a click at the point (or Enter where focus is, with no point) may follow: in this tab, and resolved
// here, against the page's base, to an http or https site on the folder's list
async function landsOnList(ctx, objectId, at, roots) {
  const v = await check(ctx, objectId, "clickTarget", at, roots);
  if (v === "none") return;
  if (v === "frame") throw new Error(OTHER_FRAME);
  if (!Array.isArray(v) || v[0] !== "go" || v.length < 4 || v.length % 2 !== 0 || v.length > 2 + 2 * MAX_ADDRESSES
    || !v.every((x) => typeof x === "string")) {
    throw new Error(UNCHECKED);
  }
  for (let i = 2; i < v.length; i += 2) {
    if (!SAME_TAB.includes(v[i + 1].toLowerCase())) throw new Error(NEW_TAB);
    let url = null;
    try { url = new URL(v[i], v[1]).href; } catch (e) { url = null; }
    if (url === null) throw new Error(LEAVES);
    let listed = false;
    try { listed = await ctx.allowed(url); } catch (e) { throw new Error(UNCHECKED); }
    if (listed !== true) throw new Error(LEAVES);
  }
}

// a failed call here means the node has gone or has no layout: the item is not there to act on (background.js answers
// a Stop, a dialog, a stale ref or a changed page instead, when one of those is why)
async function objectOf(ctx, node) {
  let r = null;
  try { r = await ctx.cdp("DOM.resolveNode", { backendNodeId: node }); } catch (e) { r = null; }
  const id = r && typeof r === "object" && r.object && typeof r.object === "object" ? r.object.objectId : undefined;
  if (typeof id !== "string" || id.length === 0) throw new Error(NOT_VISIBLE);
  return id;
}

// the main frame's document: the accessibility tree's root names it
async function documentNode(ctx) {
  let tree = null;
  try { tree = await ctx.cdp("Accessibility.getFullAXTree", { depth: 1 }); } catch (e) { tree = null; }
  const all = tree && typeof tree === "object" && Array.isArray(tree.nodes) ? tree.nodes : [];
  const root = all.find((n) => n && typeof n === "object" && n.parentId === undefined);
  const doc = root ? root.backendDOMNodeId : undefined;
  if (!Number.isInteger(doc)) throw new Error(UNCHECKED);
  return doc;
}

// the closed shadow roots in the document (not in its frames, nor Chrome's own controls), as objects the checks take.
// A page's script can't tell a closed root from none, so without this every custom element would have to be refused
async function closedRoots(ctx, doc) {
  const found = [];
  const unread = [doc];
  for (let reads = 0; unread.length > 0; reads += 1) {
    if (reads === MAX_READS) throw new Error(UNCHECKED);
    let r = null;
    try { r = await ctx.cdp("DOM.describeNode", { backendNodeId: unread.pop(), depth: READ_DEPTH, pierce: true }); } catch (e) { r = null; }
    const nodes = [r && typeof r === "object" ? r.node : undefined];
    while (nodes.length > 0) {
      const n = nodes.pop();
      if (!n || typeof n !== "object" || !Number.isInteger(n.backendNodeId)) throw new Error(UNCHECKED);
      if (n.shadowRootType === "closed") found.push(n.backendNodeId);
      const children = Array.isArray(n.children) ? n.children : [];
      if (children.length === 0 && n.childNodeCount > 0) unread.push(n.backendNodeId);   // below this read's depth
      for (const c of children) nodes.push(c);
      for (const s of Array.isArray(n.shadowRoots) ? n.shadowRoots : []) if (!s || s.shadowRootType !== "user-agent") nodes.push(s);
    }
  }
  const ids = [...new Set(found)];
  if (ids.length > MAX_CLOSED) throw new Error(UNCHECKED);
  const roots = [];
  for (const id of ids) {
    try { roots.push(await objectOf(ctx, id)); } catch (e) { throw new Error(UNCHECKED); }
  }
  return roots;
}

// in the main frame, into view, its box, nothing over its centre, where it leads; then move, the same two checks again
// (the page may show something else under the mouse), press and release at its centre; no box, no event
async function click(ctx, args) {
  const node = ctx.node(argsOf(args).ref);
  const objectId = await objectOf(ctx, node);
  await inMainFrame(ctx, objectId);
  try { await ctx.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }); } catch (e) { throw new Error(NOT_VISIBLE); }
  let box = null;
  try { box = await ctx.cdp("DOM.getBoxModel", { backendNodeId: node }); } catch (e) { box = null; }
  const at = centreOf(box);
  if (!at) throw new Error(NOT_VISIBLE);
  const doc = await documentNode(ctx);
  const landing = async () => {
    const roots = await closedRoots(ctx, doc);
    await nothingCovers(ctx, objectId, at, roots);
    await landsOnList(ctx, objectId, at, roots);
  };
  await landing();
  ctx.checked();
  const { x, y } = at;
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
  await landing();
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  return "clicked";
}

// in the main frame, focus, then where focus went (no password or secret field, not moved away), where Enter leads if
// asked; then the text, then Enter. A field that fails gets nothing
async function type(ctx, args) {
  const { ref, text, submit } = argsOf(args);
  if (typeof text !== "string" || text.length > MAX_TEXT) throw new Error("type takes a text of at most 10,000 characters");
  if (submit !== undefined && typeof submit !== "boolean") throw new Error("submit is true or false");
  const node = ctx.node(ref);
  const objectId = await objectOf(ctx, node);
  await inMainFrame(ctx, objectId);
  try { await ctx.cdp("DOM.focus", { backendNodeId: node }); } catch (e) { throw new Error(FIELD); }
  const roots = await closedRoots(ctx, await documentNode(ctx));
  const kind = await check(ctx, objectId, "focusKind", null, roots);
  if (kind !== "ok") throw new Error(typeof kind === "string" && Object.prototype.hasOwnProperty.call(FOCUS, kind) ? FOCUS[kind] : FIELD);
  if (submit === true) await landsOnList(ctx, objectId, null, roots);
  ctx.checked();
  await ctx.cdp("Input.insertText", { text });
  if (submit === true) await sendKey(ctx, KEYS.Enter);
  return "typed";
}

// story BX9: before Enter, where focus is leads only to listed sites
async function enterLandsOnList(ctx) {
  const doc = await documentNode(ctx);
  let objectId = null;
  try { objectId = await objectOf(ctx, doc); } catch (e) { throw new Error(UNCHECKED); }
  await landsOnList(ctx, objectId, null, await closedRoots(ctx, doc));
  ctx.checked();
}

async function focusTakesKeys(ctx) {
  const doc = await documentNode(ctx);
  let objectId = null;
  try { objectId = await objectOf(ctx, doc); } catch (e) { throw new Error(FIELD); }
  const kind = await check(ctx, objectId, "focusKind", null, await closedRoots(ctx, doc));
  if (kind !== "ok" && kind !== "none" && kind !== "moved") {
    throw new Error(typeof kind === "string" && Object.prototype.hasOwnProperty.call(FOCUS, kind) ? FOCUS[kind] : FIELD);
  }
  ctx.checked();
}

async function press_key(ctx, args) {
  const name = argsOf(args).key;
  let k = null;
  if (typeof name === "string" && Object.prototype.hasOwnProperty.call(KEYS, name)) k = KEYS[name];
  else if (typeof name === "string" && PRINTABLE.test(name)) k = { key: name, text: name };
  if (!k) throw new Error(ONE_KEY);
  if (name === "Enter") await enterLandsOnList(ctx);
  // story BX19: with no prompt per key, a password must not be typed one key at a time
  if (ctx.auto === true && k.code === undefined) await focusTakesKeys(ctx);
  if (k.code === undefined) {   // a printable character: its text on key down, nothing else
    await ctx.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: name, text: name });
    await ctx.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: name });
  } else {
    await sendKey(ctx, k);
  }
  return "pressed";
}

const PICKED = Object.freeze({ "not-select": "that item is not a list to pick from", missing: "no option has that value or label",
  single: "that list takes one value", disabled: "that list is disabled" });

// the extension's own function, the values passed to it as data
async function select_option(ctx, args) {
  const { ref, values } = argsOf(args);
  if (!Array.isArray(values) || values.length < 1 || values.length > MAX_VALUES
    || !values.every((v) => typeof v === "string" && v.length <= MAX_VALUE)) {
    throw new Error("select_option takes 1 to 100 values, each a text of at most 1,000 characters");
  }
  const node = ctx.node(ref);
  const objectId = await objectOf(ctx, node);
  await inMainFrame(ctx, objectId);
  const code = answered(await ctx.cdp("Runtime.callFunctionOn",
    { objectId, functionDeclaration: FIXED_FUNCTIONS.selectOption, arguments: [{ value: values }], returnByValue: true }));
  if (code === "selected") return "selected";
  throw new Error(Object.prototype.hasOwnProperty.call(PICKED, code) ? PICKED[code] : "the list could not be set");
}

// the door checks the address (http or https, on the folder's list) before Chrome sees it
async function navigate(ctx, args) {
  const { url } = argsOf(args);
  if (typeof url !== "string" || url.length > MAX_URL) throw new Error("navigate takes an http or https address of at most 8192 characters");
  const r = await ctx.cdp("Page.navigate", { url });
  if (r && typeof r === "object" && r.errorText !== undefined) throw new Error("the page did not load");
  return "navigated";
}

// one entry back; the door checks that entry's site is on the list
async function navigate_back(ctx) {
  const h = await ctx.cdp("Page.getNavigationHistory", {});
  const i = h && typeof h === "object" ? h.currentIndex : undefined;
  const entries = h && typeof h === "object" && Array.isArray(h.entries) ? h.entries : [];
  if (!Number.isInteger(i) || i <= 0 || i > entries.length) throw new Error("no earlier page in this tab");
  const prev = entries[i - 1];
  const entryId = prev && typeof prev === "object" ? prev.id : undefined;
  if (!Number.isInteger(entryId)) throw new Error("no earlier page in this tab");
  await ctx.cdp("Page.navigateToHistoryEntry", { entryId });
  return "went back";
}

export const ACT_COMMANDS = Object.freeze({ click, type, press_key, select_option, navigate, navigate_back });

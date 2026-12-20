// story BX6: the act commands an agent may name (background.js runs them under BX1's Stop and BX2's guard). Each answers
// fixed text, never what the page wrote. ctx.node(ref) gives the DOM node a ref from the latest snapshot names, or refuses
// the ref as stale; ctx.cdp goes through the one CDP door.
import { FIXED_FUNCTIONS } from "./cdp-policy.js";

const NOT_VISIBLE = "that item is not visible; take a new snapshot";
const PASSWORD = "the person types passwords";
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

// a failed call here means the node has gone or has no layout: the item is not there to act on (background.js answers
// a Stop, a dialog, a stale ref or a changed page instead, when one of those is why)
async function objectOf(ctx, node) {
  let r = null;
  try { r = await ctx.cdp("DOM.resolveNode", { backendNodeId: node }); } catch (e) { r = null; }
  const id = r && typeof r === "object" && r.object && typeof r.object === "object" ? r.object.objectId : undefined;
  if (typeof id !== "string" || id.length === 0) throw new Error(NOT_VISIBLE);
  return id;
}

// into view, its box, then move, press and release at its centre; no box, no event
async function click(ctx, args) {
  const node = ctx.node(argsOf(args).ref);
  try { await ctx.cdp("DOM.scrollIntoViewIfNeeded", { backendNodeId: node }); } catch (e) { throw new Error(NOT_VISIBLE); }
  let box = null;
  try { box = await ctx.cdp("DOM.getBoxModel", { backendNodeId: node }); } catch (e) { box = null; }
  const at = centreOf(box);
  if (!at) throw new Error(NOT_VISIBLE);
  const { x, y } = at;
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
  await ctx.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  return "clicked";
}

// focus, the password check, the text, then Enter if asked; a password field gets nothing
async function type(ctx, args) {
  const { ref, text, submit } = argsOf(args);
  if (typeof text !== "string" || text.length > MAX_TEXT) throw new Error("type takes a text of at most 10,000 characters");
  if (submit !== undefined && typeof submit !== "boolean") throw new Error("submit is true or false");
  const node = ctx.node(ref);
  const objectId = await objectOf(ctx, node);
  await ctx.cdp("DOM.focus", { backendNodeId: node });
  const check = answered(await ctx.cdp("Runtime.callFunctionOn",
    { objectId, functionDeclaration: FIXED_FUNCTIONS.isPassword, returnByValue: true }));
  if (check === "password") throw new Error(PASSWORD);
  if (check !== "ok") throw new Error("the field could not be checked");
  await ctx.cdp("Input.insertText", { text });
  if (submit === true) await sendKey(ctx, KEYS.Enter);
  return "typed";
}

async function press_key(ctx, args) {
  const name = argsOf(args).key;
  let k = null;
  if (typeof name === "string" && Object.prototype.hasOwnProperty.call(KEYS, name)) k = KEYS[name];
  else if (typeof name === "string" && PRINTABLE.test(name)) k = { key: name, text: name };
  if (!k) throw new Error(ONE_KEY);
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

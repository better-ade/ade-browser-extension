// story BX1: every CDP call passes this allowlist first (background.js, function cdp). A method not listed does nothing
// until a reviewed change adds it. Story BX2 adds Page.getFrameTree, read-only: the guard reads the main frame's address.
export const ALLOWED = Object.freeze([
  "Accessibility.getFullAXTree", "DOM.getBoxModel", "DOM.scrollIntoViewIfNeeded", "DOM.focus", "DOM.resolveNode",
  "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
  "Page.enable", "Page.captureScreenshot", "Page.navigate", "Page.getNavigationHistory",
  "Page.navigateToHistoryEntry", "Runtime.callFunctionOn", "Page.getFrameTree",
]);

// story BX6: run in the page on the item a ref names (`this`), with nothing joined into their text. isPassword answers
// "password" when the item, or where focus went (through shadow roots), is a password field, "frame" when focus is in a
// frame (its field can't be seen from here), else "ok". selectOption takes the values as an argument and picks the
// options whose value or label matches; it answers one fixed word.
function isPassword() {
  const pw = (e) => !!e && e.tagName === "INPUT" && String(e.type).toLowerCase() === "password";
  let a = this.ownerDocument ? this.ownerDocument.activeElement : null;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  if (pw(this) || pw(a)) return "password";
  if (a && (a.tagName === "IFRAME" || a.tagName === "FRAME")) return "frame";
  return "ok";
}

function selectOption(values) {
  if (!this || this.tagName !== "SELECT") return "not-select";
  if (this.disabled) return "disabled";
  if (!Array.isArray(values) || values.length === 0) return "missing";
  if (values.length > 1 && !this.multiple) return "single";
  const options = Array.from(this.options);
  const picked = [];
  for (const v of values) {
    const o = options.find((x) => x.value === v || x.label === v);
    if (!o) return "missing";
    picked.push(o);
  }
  for (const o of options) o.selected = picked.includes(o);
  this.dispatchEvent(new Event("input", { bubbles: true }));
  this.dispatchEvent(new Event("change", { bubbles: true }));
  return "selected";
}

// Runtime.callFunctionOn runs only a function the extension ships, named here, as its exact text. BX1 shipped none; BX6
// adds the two above; BX9 adds its own.
export const FIXED_FUNCTIONS = Object.freeze({ isPassword: String(isPassword), selectOption: String(selectOption) });

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// story BX6a: the parts of a plain left click, as act.js sends them
const MOUSE_TYPES = Object.freeze(["mouseMoved", "mousePressed", "mouseReleased"]);
const MOUSE_BUTTONS = Object.freeze(["none", "left"]);

export function checkCdp(method, params) {
  if (typeof method !== "string" || !ALLOWED.includes(method)) throw new Error("not allowed: " + String(method));
  if (method === "Runtime.callFunctionOn") {
    const fn = params && typeof params === "object" ? params.functionDeclaration : undefined;
    if (typeof fn !== "string" || !Object.values(FIXED_FUNCTIONS).includes(fn)) {
      throw new Error("not allowed: a function the extension does not ship");
    }
    // story BX6a: on the item a ref names only; a context instead would run it on the page's global object
    if (typeof params.objectId !== "string" || params.objectId === "" || has(params, "executionContextId") || has(params, "uniqueContextId")) {
      throw new Error("not allowed: Runtime.callFunctionOn on anything but an item (an objectId)");
    }
  }
  // story BX6a: a mouse event is a move, press or release with no button or the left one, and no modifier: no wheel, no
  // middle or right click, no Ctrl- or Cmd-click (each can open a tab outside the share)
  if (method === "Input.dispatchMouseEvent") {
    const p = params && typeof params === "object" ? params : {};
    if (!MOUSE_TYPES.includes(p.type) || !MOUSE_BUTTONS.includes(p.button) || (has(p, "modifiers") && p.modifiers !== 0)) {
      throw new Error("not allowed: Input.dispatchMouseEvent other than a plain left click's move, press or release");
    }
  }
  // story BX6: a key event never carries editing commands (one can paste the person's clipboard) or a modifier (Ctrl or
  // Cmd with a key can run a browser command)
  if (method === "Input.dispatchKeyEvent" && params && typeof params === "object"
    && (Object.prototype.hasOwnProperty.call(params, "commands") || (Object.prototype.hasOwnProperty.call(params, "modifiers") && params.modifiers !== 0))) {
    throw new Error("not allowed: Input.dispatchKeyEvent with commands or modifiers");
  }
  // story BX2: navigate only to an http or https page; javascript:, data:, file: and chrome: never reach Chrome
  if (method === "Page.navigate") {
    const url = params && typeof params === "object" ? params.url : undefined;
    let protocol = null;
    try { protocol = typeof url === "string" ? new URL(url).protocol : null; } catch (e) { protocol = null; }
    if (protocol !== "http:" && protocol !== "https:") {
      throw new Error("not allowed: Page.navigate to a page that is not http or https");
    }
  }
}

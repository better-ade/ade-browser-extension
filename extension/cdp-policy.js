// story BX1: every CDP call passes this allowlist first (background.js, function cdp). A method not listed does nothing
// until a reviewed change adds it. Story BX2 adds Page.getFrameTree, read-only: the guard reads the main frame's address.
// Story BX16 adds Emulation.setFocusEmulationEnabled, only ever on: input to a tab in the background reaches its page.
// Story BX9 adds DOM.describeNode, read-only: the checks before an act find the page's closed shadow roots with it.
export const ALLOWED = Object.freeze([
  "Accessibility.getFullAXTree", "DOM.getBoxModel", "DOM.scrollIntoViewIfNeeded", "DOM.focus", "DOM.resolveNode",
  "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
  "Page.enable", "Page.captureScreenshot", "Page.navigate", "Page.getNavigationHistory",
  "Page.navigateToHistoryEntry", "Network.enable", "Network.setBypassServiceWorker", "Runtime.callFunctionOn", "Page.getFrameTree", "DOM.describeNode",
  "Emulation.setFocusEmulationEnabled",
]);

// story BX6: run in the page on the item a ref names (`this`), with nothing joined into their text. selectOption takes the
// values as an argument and picks the options whose value or label matches; it answers one fixed word.
// Story BX9: the checks before an act (act.js); each answers a fixed word, clickTarget an array of strings. Each reads
// the DOM only through the prototype chain (`g`), never an object's own properties, so a page's named items (a form's
// <input name="action">, a document's <img name="activeElement">) can't stand in for what they read.
// hitTest, clickTarget and focusKind take the page's closed shadow roots after the point (null, null when there is no
// point): a page's script can't reach those, CDP can. Each walks up the flat tree (`up`), as a click does: from what is
// slotted into a shadow root to its slot, from a root to its host. Each carries its own copy: it runs as its text alone.
// inTopDocument: "top" when the item is in the top window's document, "gone" when it has left it, else "other".
function inTopDocument() {
  const g = (o, k) => {
    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (d) return d.get ? d.get.call(o) : d.value;
    }
    return undefined;
  };
  const doc = g(this, "nodeType") === 9 ? this : g(this, "ownerDocument");
  const view = doc ? g(doc, "defaultView") : null;
  if (!view || view.top !== view) return "other";
  if (doc !== this && g(this, "isConnected") !== true) return "gone";
  return "top";
}

// hitTest(x, y, ...closed): "ok" when what is at the point, through shadow roots, is the item or inside it (a text item:
// its element); "frame" when it is a frame; else "covered"
function hitTest(x, y, ...closed) {
  const g = (o, k) => {
    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (d) return d.get ? d.get.call(o) : d.value;
    }
    return undefined;
  };
  const shadow = (e) => g(e, "shadowRoot") || closed.find((r) => g(r, "host") === e) || null;
  const up = (n) => {
    if (g(n, "nodeType") === 11) return g(n, "host");
    const slot = g(n, "assignedSlot");
    if (slot) return slot;
    const parent = g(n, "parentNode");
    const root = parent ? closed.find((r) => g(r, "host") === parent) : null;   // assignedSlot hides a closed root's slot
    if (root) for (const s of g(root, "querySelectorAll").call(root, "slot")) if (g(s, "assignedNodes").call(s).includes(n)) return s;
    return parent;
  };
  if (typeof x !== "number" || typeof y !== "number") return "unknown";
  const doc = g(this, "nodeType") === 9 ? this : g(this, "ownerDocument");
  if (!doc) return "unknown";
  let e = g(doc, "elementFromPoint").call(doc, x, y);
  for (let i = 0; e && i < 64; i += 1) {
    const root = shadow(e);
    const inner = root ? g(root, "elementFromPoint").call(root, x, y) : null;
    if (!inner || inner === e) break;
    e = inner;
  }
  if (!e) return "covered";
  if (["iframe", "frame", "object", "embed"].includes(String(g(e, "localName")).toLowerCase())) return "frame";
  const me = g(this, "nodeType") === 3 ? g(this, "parentNode") : this;
  const within = (n) => {
    for (let p = n, i = 0; p && i < 4096; i += 1) {
      if (p === me) return true;
      p = up(p);
    }
    return false;
  };
  if (within(e)) return "ok";
  if (!shadow(e)) return "covered";
  // Chrome answers the host for a bare text slotted into its root: the text whose own box holds the point is what is hit
  for (const n of g(e, "childNodes")) {
    if (g(n, "nodeType") !== 3) continue;
    const range = g(doc, "createRange").call(doc);
    g(range, "selectNodeContents").call(range, n);
    const rects = g(range, "getClientRects").call(range);
    for (let i = 0; i < g(rects, "length"); i += 1) {
      const b = g(rects, "item").call(rects, i);
      if (x >= g(b, "left") && x <= g(b, "right") && y >= g(b, "top") && y <= g(b, "bottom") && within(n)) return "ok";
    }
  }
  return "covered";
}

// clickTarget(x, y, ...closed), or no point for Enter where focus is: every address the act may follow, as the page wrote it,
// with its target: each link (a or area with an href) and each submit button's form (its formaction, else the form's
// action; empty is the page itself) from what is at the point, or focused, up through its ancestors, and a label's
// control; at a shadow host, also from each text slotted into its root (Chrome answers the host for those). An empty
// target is the page's <base target>, as Chrome has it. A focused input in a form is implicit submission: the form's own address and each of its submit buttons'.
// Answers ["go", baseURI, href, target, ...], "none", "frame" (in another frame) or "unknown" (too many to check).
function clickTarget(x, y, ...closed) {
  const g = (o, k) => {
    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (d) return d.get ? d.get.call(o) : d.value;
    }
    return undefined;
  };
  const name = (e) => String(g(e, "localName")).toLowerCase();
  const attr = (e, k) => g(e, "getAttribute").call(e, k);
  const framed = (e) => ["iframe", "frame", "object", "embed"].includes(name(e));
  const shadow = (e) => g(e, "shadowRoot") || closed.find((r) => g(r, "host") === e) || null;
  const up = (n) => {
    if (g(n, "nodeType") === 11) return g(n, "host");
    const slot = g(n, "assignedSlot");
    if (slot) return slot;
    const parent = g(n, "parentNode");
    const root = parent ? closed.find((r) => g(r, "host") === parent) : null;   // assignedSlot hides a closed root's slot
    if (root) for (const s of g(root, "querySelectorAll").call(root, "slot")) if (g(s, "assignedNodes").call(s).includes(n)) return s;
    return parent;
  };
  const doc = g(this, "nodeType") === 9 ? this : g(this, "ownerDocument");
  const view = doc ? g(doc, "defaultView") : null;
  if (!view || view.top !== view) return "frame";
  const point = typeof x === "number" && typeof y === "number";
  let e = null;
  if (point) {
    e = g(doc, "elementFromPoint").call(doc, x, y);
    for (let i = 0; e && i < 64; i += 1) {
      const root = shadow(e);
      const inner = root ? g(root, "elementFromPoint").call(root, x, y) : null;
      if (!inner || inner === e) break;
      e = inner;
    }
  } else {
    e = g(doc, "activeElement");
    for (let i = 0; e && i < 64; i += 1) {
      const root = shadow(e);
      const inner = root ? g(root, "activeElement") : null;
      if (!inner) break;
      e = inner;
    }
  }
  if (!e) return "none";
  if (framed(e)) return "frame";
  const base = g(doc, "querySelector").call(doc, "base[target]");
  const baseTarget = base ? String(attr(base, "target")) : "";
  const page = String(g(doc, "URL"));
  const out = ["go", String(g(doc, "baseURI"))];
  const submits = (b) => {
    const n = name(b);
    const t = String(g(b, "type")).toLowerCase();
    return (n === "button" && t === "submit") || (n === "input" && (t === "submit" || t === "image"));
  };
  const sends = (form, b) => {
    const action = b && attr(b, "formaction") !== null ? attr(b, "formaction") : attr(form, "action");
    const target = b && attr(b, "formtarget") !== null ? attr(b, "formtarget") : attr(form, "target");
    out.push(action ? String(action) : page, target ? String(target) : baseTarget);
  };
  const follows = (n) => {
    const tag = name(n);
    if (tag === "a" || tag === "area") {
      const href = attr(n, "href") !== null ? attr(n, "href") : attr(n, "xlink:href");
      if (href !== null) out.push(String(href), attr(n, "target") ? String(attr(n, "target")) : baseTarget);
    }
    const form = tag === "button" || tag === "input" ? g(n, "form") : null;
    if (form && submits(n)) sends(form, n);
  };
  const from = [e];
  if (point && shadow(e)) for (const n of g(e, "childNodes")) if (g(n, "nodeType") === 3) from.push(n);
  const seen = new Set();
  for (let p of from) {
    for (let i = 0; p && !seen.has(p) && i < 512; i += 1) {
      seen.add(p);
      if (g(p, "nodeType") === 1) {
        follows(p);
        const control = name(p) === "label" ? g(p, "control") : null;
        if (control) follows(control);
      }
      p = up(p);
    }
    if (p && !seen.has(p)) return "unknown";
  }
  const form = !point && name(e) === "input" && !submits(e) ? g(e, "form") : null;
  if (form) {
    sends(form, null);
    const root = g(form, "getRootNode").call(form);
    for (const b of g(root, "querySelectorAll").call(root, "button,input")) if (g(b, "form") === form && submits(b)) sends(form, b);
  }
  if (out.length > 202) return "unknown";
  return out.length === 2 ? "none" : out;
}

// focusKind(null, null, ...closed): after DOM.focus, where focus went, through open shadow roots: "password", "secret-field" (masked text, a
// one-time code, a card field, or a closed shadow root it can't see into), "other-frame", "moved" (not the item or
// inside it), "none", or "ok" only for an input, a textarea or a contenteditable item (fails closed)
function focusKind(x, y, ...closed) {
  const g = (o, k) => {
    for (let p = Object.getPrototypeOf(o); p !== null; p = Object.getPrototypeOf(p)) {
      const d = Object.getOwnPropertyDescriptor(p, k);
      if (d) return d.get ? d.get.call(o) : d.value;
    }
    return undefined;
  };
  const name = (e) => String(g(e, "localName")).toLowerCase();
  const attr = (e, k) => g(e, "getAttribute").call(e, k);
  const framed = (e) => ["iframe", "frame", "object", "embed"].includes(name(e));
  const up = (n) => {
    if (g(n, "nodeType") === 11) return g(n, "host");
    const slot = g(n, "assignedSlot");
    if (slot) return slot;
    const parent = g(n, "parentNode");
    const root = parent ? closed.find((r) => g(r, "host") === parent) : null;   // assignedSlot hides a closed root's slot
    if (root) for (const s of g(root, "querySelectorAll").call(root, "slot")) if (g(s, "assignedNodes").call(s).includes(n)) return s;
    return parent;
  };
  const element = (e) => !!e && g(e, "nodeType") === 1;
  const doc = g(this, "nodeType") === 9 ? this : g(this, "ownerDocument");
  const view = doc ? g(doc, "defaultView") : null;
  if (!view || view.top !== view) return "other-frame";
  let a = g(doc, "activeElement");
  for (let i = 0; a && i < 64; i += 1) {
    const root = g(a, "shadowRoot");
    const inner = root ? g(root, "activeElement") : null;
    if (!inner) break;
    a = inner;
  }
  if (element(a) && framed(a)) return "other-frame";
  const password = (e) => element(e) && name(e) === "input"
    && (String(g(e, "type")).toLowerCase() === "password" || String(attr(e, "type")).toLowerCase() === "password");
  if (password(this) || password(a)) return "password";
  const tokens = element(a) ? String(attr(a, "autocomplete") || "").toLowerCase().split(/\s+/) : [];
  if (tokens.includes("current-password") || tokens.includes("new-password")) return "password";
  if (["one-time-code", "cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year"].some((t) => tokens.includes(t))) return "secret-field";
  if (element(a)) {
    const mask = String(view.getComputedStyle(a).getPropertyValue("-webkit-text-security")).trim().toLowerCase();
    if (mask !== "" && mask !== "none") return "secret-field";
  }
  if (!element(a) || a === g(doc, "body") || a === g(doc, "documentElement")) return "none";
  let p = a;
  for (let i = 0; p && p !== this && i < 4096; i += 1) p = up(p);
  if (p !== this) return "moved";
  if (closed.some((r) => g(r, "host") === a) || (name(a).includes("-") && g(a, "shadowRoot") === null)) return "secret-field";
  if (name(a) === "input" || name(a) === "textarea" || g(a, "isContentEditable") === true) return "ok";
  return "none";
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
// added selectOption (and isPassword, which BX9's focusKind replaces); BX9 adds its checks.
export const FIXED_FUNCTIONS = Object.freeze({
  clickTarget: String(clickTarget), focusKind: String(focusKind), hitTest: String(hitTest), inTopDocument: String(inTopDocument),
  selectOption: String(selectOption),
});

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
  // story BX12: a site's own service worker could answer a page load past the gate's rules, so it is bypassed: only ever
  // switched on. Chrome bypasses only with the Network domain on; its buffers are zero, so no body can be kept
  if (method === "Network.enable" && !(params && typeof params === "object" && Object.keys(params).length === 3
    && params.maxTotalBufferSize === 0 && params.maxResourceBufferSize === 0 && params.maxPostDataSize === 0)) {
    throw new Error("not allowed: Network.enable with buffers");
  }
  if (method === "Network.setBypassServiceWorker" && !(params && typeof params === "object" && Object.keys(params).length === 1 && params.bypass === true)) {
    throw new Error("not allowed: Network.setBypassServiceWorker with anything but bypass: true");
  }
  if (method === "Emulation.setFocusEmulationEnabled" && !(params && typeof params === "object" && Object.keys(params).length === 1 && params.enabled === true)) {
    throw new Error("not allowed: Emulation.setFocusEmulationEnabled with anything but enabled: true");
  }
  if (method === "Page.navigate") {
    const url = params && typeof params === "object" ? params.url : undefined;
    let protocol = null;
    try { protocol = typeof url === "string" ? new URL(url).protocol : null; } catch (e) { protocol = null; }
    if (protocol !== "http:" && protocol !== "https:") {
      throw new Error("not allowed: Page.navigate to a page that is not http or https");
    }
  }
}

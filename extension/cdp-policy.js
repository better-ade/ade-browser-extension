// story BX1: every CDP call passes this allowlist first (background.js, function cdp). A method not listed does nothing
// until a reviewed change adds it.
export const ALLOWED = Object.freeze([
  "Accessibility.getFullAXTree", "DOM.getBoxModel", "DOM.scrollIntoViewIfNeeded", "DOM.focus", "DOM.resolveNode",
  "Input.dispatchMouseEvent", "Input.dispatchKeyEvent", "Input.insertText",
  "Page.enable", "Page.captureScreenshot", "Page.navigate", "Page.getNavigationHistory",
  "Page.navigateToHistoryEntry", "Runtime.callFunctionOn",
]);

// Runtime.callFunctionOn runs only a function the extension ships, named here. Empty in BX1: BX6 and BX9 add to it.
export const FIXED_FUNCTIONS = Object.freeze({});

export function checkCdp(method, params) {
  if (typeof method !== "string" || !ALLOWED.includes(method)) throw new Error("not allowed: " + String(method));
  if (method === "Runtime.callFunctionOn") {
    const fn = params && typeof params === "object" ? params.functionDeclaration : undefined;
    if (typeof fn !== "string" || !Object.values(FIXED_FUNCTIONS).includes(fn)) {
      throw new Error("not allowed: a function the extension does not ship");
    }
  }
}

// story BX5: the read commands an agent may name, snapshot and screenshot. Each makes one CDP call through ctx.cdp,
// so the policy (cdp-policy.js) and BX2's guard, before and after, apply. Page text is data: every name and value in
// the outline is JSON-quoted, so a page can't start a line of its own, and the hub's server frames it again. Only the
// main frame's nodes are kept: a child frame (another frameId, same site or not) is not the origin the person allowed.
export const MAX_TEXT = 200000;   // the outline, cut at a whole line before it is sent (the host takes up to 64 MiB)
export const MAX_LINE = 4000;     // the url and the title (story BX5a: the hub masks them, then cuts them to 2,000,
                                  // so a key across the hub's cut reaches it whole)

// a CDP AXValue's value as text
function axText(v) {
  const x = v && typeof v === "object" ? v.value : undefined;
  if (typeof x === "string") return x;
  if (typeof x === "number" || typeof x === "boolean") return String(x);
  return "";
}

function roleOf(n) { return axText(n.role).replace(/[^A-Za-z]/g, "").slice(0, 40) || "unknown"; }

function cut(s) { return s.length > MAX_LINE ? s.slice(0, MAX_LINE) : s; }

// the main frame's outline from Accessibility.getFullAXTree: ignored nodes dropped (their children move up a level),
// a node of another frame dropped with everything under it, each item with a fresh ref for its DOM node. Chrome names
// the frame only on a node with no parent, so a node that names none is in its parent's frame; another document's root
// (a second RootWebArea) is another frame even when it names none
function outline(tree, ref) {
  const nodes = tree && typeof tree === "object" && Array.isArray(tree.nodes) ? tree.nodes : [];
  const byId = new Map();
  for (const n of nodes) {
    if (n && typeof n === "object" && typeof n.nodeId === "string" && !byId.has(n.nodeId)) byId.set(n.nodeId, n);
  }
  const root = nodes.find((n) => n && typeof n === "object" && typeof n.nodeId === "string" && n.parentId === undefined);
  if (!root) return { title: "", lines: [], truncated: false };
  if (typeof root.frameId !== "string" || root.frameId === "") throw new Error("the page's accessibility tree names no frame");
  const frame = root.frameId;
  const lines = [];
  let size = 0, truncated = false;
  const seen = new Set([root.nodeId]);
  const childrenOf = (n) => (Array.isArray(n.childIds) ? n.childIds : []);
  const stack = childrenOf(root).slice().reverse().map((id) => [id, 0]);   // depth first, in the page's order
  while (stack.length) {
    const [id, depth] = stack.pop();
    const n = byId.get(id);
    if (!n || seen.has(id)) continue;
    seen.add(id);
    // another frame's node: neither it nor anything under it
    if (n.frameId !== undefined && n.frameId !== frame) continue;
    if (roleOf(n) === "RootWebArea") continue;
    const kept = n.ignored !== true && roleOf(n) !== "InlineTextBox";   // an inline text box repeats its text's
    if (kept) {
      const name = axText(n.name), value = axText(n.value);
      const r = Number.isInteger(n.backendDOMNodeId) ? ref(n.backendDOMNodeId) : null;
      const line = "  ".repeat(depth) + "- " + roleOf(n) + (name ? " " + JSON.stringify(name) : "")
        + (value ? " value=" + JSON.stringify(value) : "") + (r ? " [ref=" + r + "]" : "");
      if (size + line.length + (lines.length ? 1 : 0) > MAX_TEXT) { truncated = true; break; }
      size += line.length + (lines.length ? 1 : 0);
      lines.push(line);
    }
    const next = kept ? depth + 1 : depth;
    for (const c of childrenOf(n).slice().reverse()) stack.push([c, next]);
  }
  return { title: axText(root.name), lines, truncated };
}

// { url, title, outline, truncated }: the url the guard checked, the title from the tree's root
export async function snapshot(ctx) {
  const tree = await ctx.cdp("Accessibility.getFullAXTree", {});
  const o = outline(tree, ctx.refs());
  const url = typeof ctx.url === "string" ? ctx.url : "";
  return { url: cut(url), title: cut(o.title), outline: o.lines.join("\n"),
    truncated: o.truncated || url.length > MAX_LINE || o.title.length > MAX_LINE };
}

// { format: "png", data }: the visible viewport, frames from other sites included, nothing masked
export async function screenshot(ctx) {
  const r = await ctx.cdp("Page.captureScreenshot", { format: "png" });
  const data = r && typeof r === "object" ? r.data : undefined;
  if (typeof data !== "string" || data === "") throw new Error("the browser gave no screenshot");
  return { format: "png", data };
}

export const READ_COMMANDS = Object.freeze({ snapshot, screenshot });

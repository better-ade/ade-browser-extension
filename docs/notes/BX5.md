# BX5, the extension repo's half: the read commands

Story BX5 in ade-brain (ACs 2, 3 and 4 here; the hub's bin/browser_mcp.py has the rest), risk high.

- The commands live in `extension/read.js`, not `extension/commands/read.js` as the story sketched: the shipped-file
  scan allows only same-folder imports (`./name.js`).
- `snapshot` makes one CDP call, `Accessibility.getFullAXTree`; `screenshot` makes one, `Page.captureScreenshot`
  (PNG). Both go through `ctx.cdp`, so the CDP policy and BX2's guard run before and after each. read.js names no
  `chrome` API and never calls `Page.getFrameTree`: the url it returns is the history entry the guard checked
  (`ctx.url`), so frame-tree output never reaches the agent.
- Main frame only. Chrome names the frame (`frameId`) only on a node with no parent, so a node that names none is in its
  parent's frame. A node that names another frame, or a second `RootWebArea` (another document's root, even with no
  frame named), is dropped with everything under it and gets no ref. The tree's root must name its frame, or the
  snapshot is refused.
- Ignored nodes and `InlineTextBox` nodes give no line; their children move up a level. Each kept node with a DOM node
  gets a ref `e<n>`. `ctx.refs()` starts a fresh set per snapshot and keeps counting per share, so an old ref is never
  reused; each ref is kept with its DOM node for the acts (BX6).
- Each name and value is JSON-quoted, so page text can't start a line of its own. The outline is cut at a whole line
  before it passes 200,000 characters; the url and title at 2,000. Either cut sets `truncated`.
- Not done: the popup still ignores the host's `{"type":"error"}` event. Showing it is more than a one-line change.

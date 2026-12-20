# BX6, the extension repo's half: the act commands

Story BX6 in ade-brain (ACs 1 to 9 here; AC10 and the six tools are in the hub's bin/browser_mcp.py), risk high.

- The commands live in `extension/act.js` (`click`, `type`, `press_key`, `select_option`, `navigate`, `navigate_back`),
  not `extension/commands/act.js` as the story sketched: the shipped-file scan allows only same-folder imports. Each
  answers fixed text ("clicked", "typed", "pressed", "selected", "navigated", "went back") or a fixed error; act.js
  names no `chrome` API.
- Refs: `ctx.node(ref)` gives the DOM node a ref from the latest snapshot names, or "that ref is stale; take a new
  snapshot". The share turns on the Page domain's events (`Page.enable`, through the one door) before it is ready; a
  tab that won't is not shared. A `Page.frameNavigated` whose frame names no parent clears every ref and bumps the
  share's navigation count. A command that used a ref makes no more calls (but a navigation) once that count moves, and
  a snapshot that ran across a navigation keeps no refs.
- Refs count on across shares (one counter for the service worker's life, BX5 review): a ref an agent kept from an
  earlier share is stale in the next one, even after that share's first snapshot.
- Dialogs: `Page.javascriptDialogOpening` sets the share's dialog until a `Page.javascriptDialogClosed`. While it is
  set, every command (reads too: "none of the commands wait on a page that is blocked") answers "the page shows a
  dialog; close it in the browser" before the guard, with no CDP call. A dialog that opens mid-command answers it at
  once; its calls still held by Chrome send nothing more. The extension never answers a dialog
  (`Page.handleJavaScriptDialog` stays off the allowlist).
- An act's answer is not checked against the page once its last call has run: the act is what moves the page (a link,
  a submit). Each call before the last still is, as in BX2, so a page that moves mid-act gets no more events.
- `checkCdp` refuses `Input.dispatchKeyEvent` with a `commands` field (any value) or `modifiers` other than 0.
  `FIXED_FUNCTIONS` gains `isPassword` and `selectOption`, shipped as the exact text of functions in cdp-policy.js; the
  select values go as a call argument. The sent allowlist is unchanged: BX1 already listed the methods the story adds.
- `type` refuses a password field (the item itself, or where focus went, through shadow roots) and a field the check
  can't clear (focus in a frame, an error, any other answer). Text is at most 10,000 characters; `select_option` takes
  1 to 100 values of at most 1,000; `navigate` an address of at most 8,192.
- `press_key`: the 13 named keys, or one printable code point. No modifiers, no editing commands.
- Not done (follow-ups): mouse events' `modifiers` are not checked at the door; `Page.navigatedWithinDocument` (a
  same-page history change) does not clear refs; a dialog already open when the tab is shared is not seen; the two
  fixed functions run in the page's own world, where its scripts can change what they see (BX9); `DOM.resolveNode`
  objects are not released; a service-worker restart ends the share and starts refs again from `e1` (keeping the
  counter in `chrome.storage.session` would close that, but only the site list is stored today).

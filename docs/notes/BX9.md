# BX9, the extension repo's half: an act checks where it lands

Story BX9 in ade-brain (ACs 1 to 4 and 6 to 8 here; AC5 and AC7's hub half in the hub's bin/browser_mcp.py), risk high.

- Layout (default): the four fixed functions go in `extension/cdp-policy.js` (`FIXED_FUNCTIONS`, beside BX6's) and the
  checks in `extension/act.js`, not in a new `extension/commands/` folder as the story's sketch has it. The scan test
  fixes the shipped files and allows only `./name.js` imports; a new folder would change that test for no gain.
- The fixed functions run on the ref's item (`Runtime.callFunctionOn` with its `objectId`; `ALLOWED` gains `DOM.describeNode` in the fix round, below). Each
  takes the agent's input only as an argument (the click point) and answers a fixed word, or for `clickTarget` an array
  of strings; anything else is refused (fails closed).
  - `inTopDocument()`: `top` when the item's document is the top window's and the item is in it; `gone` when it has
    left the document (not visible); else another frame. Every ref act calls it first (AC8), before any scroll or event.
  - `hitTest(x, y)`: `elementFromPoint` at the box's centre, through open shadow roots. `ok` only when that is the item
    or inside it (a text item: its parent); a frame, or anything else, is "something else covers that item".
  - `clickTarget(x, y)`: from the element at the point (a click) or where focus is (Enter, `type` with `submit`), the
    nearest `a` or `area` with an `href`, a submit button of a form (its `formaction`, else the form's
    `action`), or a label's control. In focus mode an `input` in a form is implicit submission: the form's action and
    every submit button of that form are checked. It answers the raw `href`s, the targets and
    `document.baseURI`; the extension resolves each with `new URL` itself and checks its origin against the folder's
    list (`ctx.allowed`). Off the list, or not http or https (javascript:, data:, mailto:): "that link leaves the
    allowed sites". A target that is not this tab: "that link opens another tab".
  - `focusKind()` (replaces BX6's `isPassword`, which is removed): after `DOM.focus`, where focus went, through open
    shadow roots. A frame: another frame. A password input (by `type` property or attribute), autocomplete
    `current-password`/`new-password`: "the person types passwords". `-webkit-text-security` other than `none`, or
    autocomplete `one-time-code`, `cc-number`, `cc-csc`, `cc-exp`, `cc-exp-month`, `cc-exp-year`: "that field takes a
    secret; the person types it". Focus not on the item or inside it: "the focus moved away from that item; take a new
    snapshot". `ok` only for an `input`, a `textarea` (by `localName`) or a contenteditable item. A custom element (a
    `-` in its name) whose `shadowRoot` is null may hold focus in a closed shadow root: a secret field. Anything else:
    "the field could not be checked".
  - Each function reads the DOM (attributes, `form`, `activeElement`, `shadowRoot`, `elementFromPoint`) only through
    the prototype chain, with a helper that skips an object's own properties: a document's or a form's named items
    (DOM clobbering) can't stand in for what it reads. The window's own `top` and `getComputedStyle` are read as is.
- Order of calls (before the fix round, which adds to it, below): click: `DOM.resolveNode`, `inTopDocument`, scroll,
  box, `hitTest`, `clickTarget`, then the three mouse events. type: `DOM.resolveNode`, `inTopDocument`, `DOM.focus`, `focusKind`, `clickTarget` (only with
  `submit`), then `Input.insertText` and Enter. press_key Enter: `Accessibility.getFullAXTree` `{depth: 1}`
  (its root names the document's node), `DOM.resolveNode`, `clickTarget`, then the key. select_option:
  `DOM.resolveNode`, `inTopDocument`, `selectOption`.
- Recheck (AC6): once an act's checks have passed it calls `ctx.checked()`. From then on, a main-frame navigation
  since the command started (`gen`) refuses each later call: "the page changed; take a new snapshot", before BX6's
  stale check. Before the checks pass, a navigation still gives BX6's stale ref.
- Fixed text (AC7): Chrome's own error on any call an act sends answers "the browser refused that act; take a new
  snapshot" (background.js maps it in the act's CDP door, after the policy and the site checks). The guard's refusals
  (dialog, late, stale, changed page, site not allowed) are not Chrome's and still win, as before. A check whose
  answer is not one of its words: "where the act lands could not be checked".
- Defaults:
  - A link or form whose target is not empty, `_self`, `_top` or `_parent` (in the main frame these stay in the tab),
    and a `<base target>` that says otherwise, is refused: "that link opens another tab". BX6a's mouse door refuses
    the clicks that open a tab for the same reason.
  - Only Enter is checked. Other keys and printable characters are not (BX6's key table test keeps them as plain key
    events); see the limits.
- Fix round, after an independent review in Chrome for Testing:
  - The checks walk the flat tree (what is slotted into a shadow root, to its slot, to the root's host), as a click does.
    For a bare text slotted into a root Chrome answers the host: `hitTest` then looks for the text whose own box holds
    the point, and `clickTarget` checks where each text slotted into that host leads.
  - Closed shadow roots: `DOM.describeNode` (`pierce`, read-only) from the document finds them, and `hitTest`,
    `clickTarget` and `focusKind` take them as arguments. The trade-off: each click reads the whole tree twice (`type`
    and Enter once), so that a custom element with a closed root is refused only for what is in it, not for having one.
    A tree that can't be read in 50 reads, or more than 100 closed roots: "where the act lands could not be checked".
    Typing where focus is in a closed root stays refused.
  - A click runs `hitTest` and `clickTarget` again between the move and the press: a `:hover` style may show something.
  - An empty `target` or `formtarget` is the page's `<base target>`, as Chrome has it.
  - Order now: `getFullAXTree` `{depth: 1}` and `DOM.describeNode` come before `hitTest` (click) and `focusKind` (type),
    `DOM.describeNode` before Enter's `clickTarget`, and a click repeats `DOM.describeNode`, `hitTest`, `clickTarget`
    after `mouseMoved`.
- Known limits (follow-ups; since story BX12 the browser blocks what the first, third and Space limits let through, see BX12.md):
  - An `href` or form action can change between the last check and the press, or the press and the release, and a page's script can navigate on any
    click or key; BX2's guard still checks the page before the act's next call.
  - The fixed functions run in the page's own world, so the page's scripts can change what they see (`getAttribute`,
    `elementFromPoint`, `getComputedStyle`), and could reach the closed shadow roots passed to them.
  - An SVG link whose `href` is animated is checked by its attribute, not by the animated address the click follows.
  - A `press_key` of one printable character goes where focus is, unchecked; a secret typed one key at a time escapes
    the hub's check. The ask-first rule is the backstop.
  - An `area` is seen only when `elementFromPoint` gives it; `DOM.resolveNode` objects are not released.
  - Space on a focused submit button submits its form, unchecked, like a printable character.
  - BX2's "not on the list" refusal still names the origin, JSON-quoted (for `navigate_back`, a history entry's).

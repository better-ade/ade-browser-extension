# BX6a, the extension repo's half: acts fail safe

Story BX6a in ade-brain (ACs 1 to 6 here, AC1's hub half, 7 and 8 in the hub's bin/browser_mcp.py and contract), risk high.

- Never late (`late_command_not_run`): `dispatch` notes when a command arrives on a monotonic clock
  (`performance.now()`). `run` refuses a command more than 30,000 ms old with "the command waited too long and was not
  run", before the dialog check and the guard, so with no CDP call at all. An act's calls go through the same check
  before each is sent, after the guard's reads for that call, so a call Chrome held past 30 s sends nothing more. Reads
  are checked only when they start. 30 s is exactly 30 s: such a command still runs.
  - The clock starts when the extension receives the command, a little after the host sent it; the host answers "did not
    answer" at 30 s from its own send. So an act can still start a few milliseconds after the host gave up. That is why
    the hub's answer for a timed-out act says "the act may still happen".
  - An act refused between calls may have done part of its work: `type` with `submit` may have typed and not pressed
    Enter; a click may have moved the mouse and not pressed.
- Mouse door (`mouse_door_only_left_clicks`): `checkCdp` passes `Input.dispatchMouseEvent` only with `type`
  `mouseMoved`, `mousePressed` or `mouseReleased`, `button` `none` or `left` (a missing button is refused too), and
  `modifiers` absent or 0. `buttons` and `clickCount` are not checked (follow-up, if a review wants them).
- Dialog at share (`dialog_at_share_refused`): after `Page.enable` the share makes one read through the door,
  `Accessibility.getFullAXTree` with `depth: 1`. Why this one:
  - it is already in the allowlist and reads only;
  - it needs no node id;
  - the page's renderer builds the tree on its main thread, which a JavaScript dialog blocks;
  - `depth: 1` keeps the answer small.

  If no answer comes within 2 s, the tab is not shared: "the page shows a dialog; close it and share again", and it is
  detached. A failed read is not shared either ("the tab was not shared: ..."). Real Chrome confirms the method in BX8.
  - Default: the 2 s covers `Page.enable` too, not only the read after it. Chrome's renderer also answers
    `Page.enable`, so on a blocked page that call can be the one that hangs. Covering it means a share never waits
    forever. A call Chrome answers after the share was refused sends nothing more: the door finds the share gone.
  - The timer is `setTimeout` (the tests pass their own). A very large page that takes more than 2 s to give its first
    accessibility tree would also be refused; the person can share again. BX8 measures it.
- Same-document navigation (`same_document_navigation_clears_refs`): a `Page.navigatedWithinDocument` clears every ref
  and bumps the navigation count, as `Page.frameNavigated` does. The share learns the main frame's id from each
  `Page.getFrameTree` read (the guard's, before each command and each call, so before any snapshot's refs). An event
  that names another frame is left alone. One that names no frame, or comes before the main frame is known, clears the
  refs (fail safe).
  Pages that call `history.replaceState` often make refs stale often; the agent takes a new snapshot.
- Refs across a restart (`refs_go_on_after_restart`): each share reads `lastRef` from `chrome.storage.session` before it
  attaches. Numbering goes on from the larger of that and the worker's own count; a value that is not a safe whole
  number is ignored. A share that can't read it is not shared ("the tab was not shared: the refs could not be read"),
  with nothing attached. After a command that handed out refs, `run` writes the new number before it posts the answer; a
  command that handed out none writes nothing. If the write fails, the answer is "the refs could not be kept" and that
  snapshot's refs are dropped. The `storage` permission covers `storage.session`, so the manifest is unchanged. Session
  storage is not readable by pages or content scripts (the extension has none).
- Fixed functions on an item (`fixed_function_needs_an_item`): `checkCdp` refuses `Runtime.callFunctionOn` without a
  non-empty string `objectId`, or with an `executionContextId`, or (a default) with a `uniqueContextId`, the newer way
  to name a context.
- Test fixtures: the fake chrome answers the share's read at once (or never: `w.dialogAtShare`), can hold the share's
  `Page.enable`, and has `storage.session`. guard.test.mjs's test-only `act` sends `button: "none"` to pass the new
  mouse door. The allowlist is unchanged (15 methods).
- From BX6's follow-ups, BX6a closes:
  - mouse modifiers;
  - `Page.navigatedWithinDocument`;
  - a dialog open at share;
  - refs starting again after a restart.

  Still open: the fixed functions run in the page's own world (BX9), and `DOM.resolveNode` objects are not released.

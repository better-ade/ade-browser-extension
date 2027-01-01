# Changelog

## Unreleased

## 0.3.0
- While a tab is shared, the page shows a blue border, a label with the ADE logo and the agent's pointer. Tabs the agent or
  ADE Browser opened are kept in a tab group, named ADE if you allow the new optional permission (story BX23).
- The agent can click in a tab you are not looking at (story BX16).
- A per-folder "Always allow" switch in the popup, off by default: while on, a waiting agent session of that folder gets a
  new background tab on the folder's first allowed site, shared with no click. The tab is checked before it is shared and
  closed when the share ends. Stop, Cancel or closing the tab holds the folder until Resume (story BX16).

## 0.2.0
- The icon is the ADE logo (it was a placeholder folder), in the toolbar, the store listing and its pictures.
- Automation mode, a per-folder switch in the popup, off by default: the agent opens, switches and closes its own tabs
  on any site without asking per act, and lock or idle doesn't end the share; passwords are still never typed (story BX19).
- A per-folder "any site" switch in the popup, off by default: while on, the site list and the browser block rules don't
  limit that folder's shared tab; the share code, Stop, idle, password and new-tab refusals are unchanged (story BX17).

## 0.1.0
- The extension shares one tab you pick with an ADE agent; Stop, a closed tab, the debugger bar, idle or a locked screen
  ends the share (story BX1, moved from ade-brain).
- Each folder of each hub has its own list of allowed sites; every command, and every navigate's target, is checked
  against it when it runs, and a tab that lands off the list pauses (story BX2).
- The agent can read the shared tab: `snapshot` (an outline of the main frame's accessibility tree, a fresh ref on each
  item, the url and title on top, cut at 200,000 characters) and `screenshot` (the viewport as PNG; frames from other
  sites show in it, nothing is masked). Both go through the CDP policy and the site guard (story BX5).
- The agent can act in the shared tab: `click`, `type` (never into a password field), `press_key` (a fixed table or one
  character, no modifiers), `select_option`, `navigate` and `navigate_back`, each under the site guard and Stop. A
  main-frame navigation makes every ref stale, and refs count on across shares, so an earlier share's are stale too;
  while the page shows a dialog every command is refused at once (story BX6).
- A snapshot sends the url and the title up to 4,000 characters; the hub masks them, then cuts them to 2,000, so a
  key across the cut is still masked (story BX5a).
- Acts fail safe: a command that waited more than 30 s is not run, nor is an act's next call; a mouse event is only a
  plain left click's move, press or release; a tab whose page shows a dialog when shared is not shared; a same-page
  navigation makes refs stale; refs count on across a service-worker restart; the fixed functions run on an item only
  (story BX6a).
- An act checks where it lands: a click checks that nothing covers the item and that its link or form goes to an
  allowed site in this tab; `type` checks where focus went (no password or secret field) and, with submit, where the
  form goes; Enter checks the form; every ref act refuses an item in another frame; a navigation after the checks
  refuses the act; Chrome's own errors answer fixed text (story BX9).
- Those checks follow content slotted into shadow roots and see into closed ones, run again between the mouse's move and
  the press, and read an empty link or form target as the page's `<base target>` (story BX9).
- The browser itself now holds a shared tab to the folder's list: session rules block any other site, also through a
  redirect or a page that moves later. From an act until 6 s after it, new tabs are held too, and one the shared page
  opens is closed. A blocked tab goes back one page and the agent is told "that would have left the allowed sites". One
  new permission, `declarativeNetRequest`; the tests run in a real Chrome (story BX12).
- `bin/pack` writes the Chrome Web Store zip (Brave installs from the same store). The listing, the privacy policy, the
  icons and the store pictures are in the repo (story BX11).
- On a site a folder may not use yet, one press allows it and shares the tab; the button shows the site, the folder, the
  hub and the code (story BX15).

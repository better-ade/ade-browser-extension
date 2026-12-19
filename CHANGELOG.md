# Changelog

## Unreleased
- The extension shares one tab you pick with an ADE agent; Stop, a closed tab, the debugger bar, idle or a locked screen
  ends the share (story BX1, moved from ade-brain).
- Each folder of each hub has its own list of allowed sites; every command, and every navigate's target, is checked
  against it when it runs, and a tab that lands off the list pauses (story BX2).
- The agent can read the shared tab: `snapshot` (an outline of the main frame's accessibility tree, a fresh ref on each
  item, the url and title on top, cut at 200,000 characters) and `screenshot` (the viewport as PNG; frames from other
  sites show in it, nothing is masked). Both go through the CDP policy and the site guard (story BX5).
- `bin/pack` writes the Chrome Web Store zip (Brave installs from the same store). The listing, the privacy policy, the
  icons and the store pictures are in the repo (story BX11).

# Changelog

## Unreleased
- The extension shares one tab you pick with an ADE agent; Stop, a closed tab, the debugger bar, idle or a locked screen
  ends the share (story BX1, moved from ade-brain).
- Each folder of each hub has its own list of allowed sites; every command, and every navigate's target, is checked
  against it when it runs, and a tab that lands off the list pauses (story BX2).
- `bin/pack` writes the Chrome Web Store zip (Brave installs from the same store). The listing, the privacy policy, the
  icons and the store pictures are in the repo (story BX11).

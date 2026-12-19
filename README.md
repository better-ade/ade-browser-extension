# ade-browser-extension

ADE Browser: a Manifest V3 extension for your own Chrome or Brave. It lets an ADE agent use **one tab you share**, and
only while you share it: you start it from the extension's popup, the badge shows when an agent is driving, and Stop, a
closed tab, the browser's debugger bar, idle or a locked screen ends it at once.

The hub side (the native messaging host, the socket and the MCP server agents call) lives in
[ade-brain](https://github.com/better-ade/ade-brain); the wire contract both sides follow is ade-brain's
`.ade/context/browser-extension.md`, and the stories are ade-brain's `docs/stories/BX*.md` (epic BX).

- `extension/`: the extension Chrome loads (`chrome://extensions`, Developer mode, Load unpacked). `extension/test/`:
  its tests, under `node:test` with a fake chrome API, one test per acceptance criterion.
- The manifest's `key` is a public key, so the extension id stays the same everywhere; the private key is never in this
  repo.

Verification: `bash tests/run.sh` (Node.js 20 or newer; gitleaks, when installed, also scans the history).

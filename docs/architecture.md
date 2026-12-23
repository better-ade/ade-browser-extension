# Architecture

- `extension/` is the whole extension: plain ES modules, no build step, no dependencies, no remote code.
- It talks only to the ADE native messaging host (`connectNative`), never to a web page or a server.
- The contract with the hub (messages, the pairing code, the CDP allowlist) is ade-brain's
  `.ade/context/browser-extension.md`; a change to it lands in ade-brain first.

## Verification command

`bash tests/run.sh`: the extension's node tests (each acceptance criterion by name, none skipped), then a gitleaks scan
of the history when gitleaks is installed. CI runs it on Ubuntu and macOS.
Approved by the owner on 2026-12-19; changing it needs their approval again.
Changed on 2026-12-23, approved by the owner that day (story BX12): the tests also run the extension in a real Google
Chrome (`extension/test/gate-chrome.test.mjs`), headless, with a fresh profile and local servers only. The command fails
when Chrome is missing; `ADE_TEST_CHROME` names another one.

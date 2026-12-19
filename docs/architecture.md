# Architecture

- `extension/` is the whole extension: plain ES modules, no build step, no dependencies, no remote code.
- It talks only to the ADE native messaging host (`connectNative`), never to a web page or a server.
- The contract with the hub (messages, the pairing code, the CDP allowlist) is ade-brain's
  `.ade/context/browser-extension.md`; a change to it lands in ade-brain first.

## Verification command

`bash tests/run.sh`: the extension's node tests (each acceptance criterion by name, none skipped), then a gitleaks scan
of the history when gitleaks is installed. CI runs it on Ubuntu and macOS.
Approved by the owner on 2026-12-19; changing it needs their approval again.

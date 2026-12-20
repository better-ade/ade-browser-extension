# BX5a, the extension repo's half: the title and url go up whole to 4,000

Story BX5a in ade-brain (AC2's extension half here; the rest is in the hub's bin/browser_mcp.py and bin/events.py), risk
high.

- `MAX_LINE` in `extension/read.js` is 4,000 (it was 2,000): the snapshot sends the url and the title whole up to
  4,000 characters, and cuts past that with `truncated: true`. The hub masks them, then cuts them to 2,000, so a key
  that starts near the 2,000th character reaches the hub whole and is masked there. Before, the extension cut first and
  a key across the cut lost its end, so the hub's patterns missed it and its first characters showed.
- The outline's own cap (200,000, cut at a whole line) is unchanged; the hub masks the outline before it cuts too.
- Test: `title_and_url_masked_before_cut` (a key at character 1,990 of each, sent whole; 4,000 and 4,001 at the edge).
  The hub half of AC2 is the same name in ade-brain's `tests/test_browser_mcp.sh`.
- The hub's half, for the record:
  - The URL pattern is `(?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*://...`. That is the story's lookbehind plus an
    optional `[0-9+.-]*` before the first letter. With the story's pattern as written, `1https://user:pass@host` would
    no longer be masked; the old pattern masked it. The prefix keeps that case masked. The run still has one start, so
    the time stays linear. The same texts are refused as before. One redact output changes: when a scheme follows
    digits or `+ . -`, those characters are now redacted too (`[redacted]host`, where it was `1[redacted]host`).
  - Format characters (Cf) shown as U+FFFD include the zero-width joiners (emoji sequences, Persian, Indic scripts), the
    soft hyphen and the byte order mark.
  - The screenshot folder's path must have no link in it. On macOS `/tmp` and `/var` are links, so bin/browser (BX7)
    must pass a physical path (`pwd -P`).

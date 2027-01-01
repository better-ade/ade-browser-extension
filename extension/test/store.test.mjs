// story BX11, AC1 to AC6: bin/pack writes the Chrome Web Store zip (Brave installs from the same store); the listing,
// the privacy policy and the store pictures are complete and checked against the manifest.
// The private key words below are built from parts, so this file holds none of the text bin/pack refuses.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
  symlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

const EXT = fileURLToPath(new URL("..", import.meta.url));
const REPO = path.resolve(EXT, "..");
const MANIFEST = JSON.parse(readFileSync(path.join(EXT, "manifest.json"), "utf8"));
const PRIVACY_URL = "https://github.com/better-ade/ade-browser-extension/blob/main/docs/privacy.md";
const ISSUES_URL = "https://github.com/better-ade/ade-browser-extension/issues";
const PEM_WORDS = "PRIVATE" + " KEY";
const PKCS8_RSA = "kiG9w0BAQEFAA" + "SC";
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

// the files the extension runs, in the zip's fixed order: a new file is a reviewed change to this list
const SHIPS = ["act.js", "background.js", "cdp-policy.js", "gate.js", "icons/icon128.png", "icons/icon16.png", "icons/icon48.png",
  "manifest.json", "popup.html", "popup.js", "read.js", "show.js", "sites.js"];

// git here, and bin/pack under test, read no one's own git config: a global ignore list, hook or signing setting
// changes nothing. The names are only labels for the scratch commits.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "pack test", GIT_AUTHOR_EMAIL: "pack-test", GIT_COMMITTER_NAME: "pack test", GIT_COMMITTER_EMAIL: "pack-test" };
function git(cwd, ...args) {
  const r = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  assert.equal(r.status, 0, "git " + args.join(" ") + ": " + r.stderr);
  return r.stdout;
}

// what is under the repo's extension/ for git: the files it tracks and new files it does not ignore
function workingFiles() {
  const out = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "extension/"],
    { cwd: REPO, encoding: "utf8" });
  assert.equal(out.status, 0, "the repo is a git checkout: " + out.stderr);
  return out.stdout.split("\0").filter((f) => f && existsSync(path.join(REPO, f)));
}

// a copy of the repo's bin/pack, .gitignore and extension/ in a fresh folder, removed when the test ends; by default a
// git checkout with everything committed, as bin/pack wants it
function scratch(t, { git: withGit = true } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "ade-pack-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, "bin"));
  for (const f of ["pack", "pack.mjs"]) cpSync(path.join(REPO, "bin", f), path.join(root, "bin", f));
  chmodSync(path.join(root, "bin", "pack"), 0o755);
  cpSync(path.join(REPO, ".gitignore"), path.join(root, ".gitignore"));
  for (const f of workingFiles()) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    cpSync(path.join(REPO, f), path.join(root, f));
  }
  if (withGit) {
    git(root, "-c", "init.defaultBranch=main", "init", "-q");
    commit(root);
  }
  return root;
}

// commits everything under the copy, ignored files too: a planted file is then tracked and the tree is clean, so
// bin/pack's own checks are what is tested
function commit(root) {
  git(root, "add", "-A", "-f", "--", ".gitignore", "bin", "extension");
  git(root, "commit", "-q", "--no-verify", "--allow-empty", "-m", "scratch");
}

// runs the copy's bin/pack from another folder: it finds its repo from where it lives
function pack(root) {
  return spawnSync(path.join(root, "bin", "pack"), [], { cwd: tmpdir(), env: GIT_ENV, encoding: "utf8" });
}

function zipName(version = MANIFEST.version) { return `ade-browser-${version}.zip`; }
function distOf(root) { const d = path.join(root, "dist"); return existsSync(d) ? readdirSync(d).sort() : []; }

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c >>> 0; }
  return (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
})();

// a strict reader: the central directory and each local header must agree, and each entry's CRC must hold
function readZip(buf) {
  const end = buf.length - 22;
  assert.equal(buf.readUInt32LE(end), 0x06054b50, "the zip ends with its directory record and no comment");
  const count = buf.readUInt16LE(end + 10);
  assert.equal(buf.readUInt16LE(end + 8), count);
  const cdSize = buf.readUInt32LE(end + 12);
  const cdOff = buf.readUInt32LE(end + 16);
  assert.equal(cdOff + cdSize, end, "the directory sits just before its end record");
  const entries = [];
  let p = cdOff;
  let next = 0;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, "a central directory entry");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    p += 46 + nlen + xlen + clen;
    assert.equal(flags & 0x0008, 0, "no data descriptor");
    assert.equal(local, next, "local headers follow one another");
    assert.equal(buf.readUInt32LE(local), 0x04034b50, "a local header for " + name);
    assert.equal(buf.readUInt16LE(local + 8), method);
    assert.equal(buf.readUInt32LE(local + 14), crc);
    assert.equal(buf.readUInt32LE(local + 18), csize);
    assert.equal(buf.readUInt32LE(local + 22), usize);
    const lnlen = buf.readUInt16LE(local + 26);
    const lxlen = buf.readUInt16LE(local + 28);
    assert.equal(buf.toString("utf8", local + 30, local + 30 + lnlen), name);
    const start = local + 30 + lnlen + lxlen;
    const raw = buf.subarray(start, start + csize);
    assert.ok(method === 0 || method === 8, "stored or deflated: " + name);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    assert.equal(data.length, usize, "the size of " + name);
    assert.equal(CRC(data), crc, "the CRC of " + name);
    entries.push({ name, data, time: buf.readUInt16LE(local + 10), date: buf.readUInt16LE(local + 12) });
    next = start + csize;
  }
  assert.equal(next, cdOff, "nothing between the last file and the directory");
  assert.equal(p, end, "the directory holds exactly its entries");
  return entries;
}

// "## Name" sections (or "### Name" with level "### ") of a markdown text, name -> trimmed body
function sections(md, level = "## ") {
  const out = new Map();
  let name = null;
  let body = [];
  const flush = () => { if (name !== null) out.set(name, body.join("\n").trim()); };
  for (const line of md.split("\n")) {
    if (line.startsWith(level)) { flush(); name = line.slice(level.length).trim(); body = []; }
    else if (level === "### " && line.startsWith("## ")) { flush(); name = null; body = []; }
    else if (name !== null) body.push(line);
  }
  flush();
  return out;
}

function png(file) {
  const b = readFileSync(file);
  assert.ok(b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), file + " is a PNG");
  assert.equal(b.readUInt32BE(8), 13, file + ": the IHDR chunk comes first");
  assert.equal(b.toString("latin1", 12, 16), "IHDR", file + ": the IHDR chunk comes first");
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), depth: b[24], color: b[25] };
}

test("pack_builds_zip", async (t) => {
  await t.test("the zip is named after the manifest's version and holds exactly the files the extension runs", (st) => {
    const root = scratch(st);
    const x = path.join(root, "extension");
    // none of these may ship: a dotfile, a dot-folder, a dotfile beside the icons; test/, store/ and package.json are there
    writeFileSync(path.join(x, ".DS_Store"), "x");
    mkdirSync(path.join(x, ".cache"));
    writeFileSync(path.join(x, ".cache", "a.js"), "x");
    writeFileSync(path.join(x, "icons", ".hidden.png"), "x");
    assert.ok(existsSync(path.join(x, "test")) && existsSync(path.join(x, "store")) && existsSync(path.join(x, "package.json")));
    commit(root);
    const r = pack(root);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(distOf(root), [zipName()]);
    assert.ok(r.stdout.includes("dist/" + zipName()), r.stdout);
    const entries = readZip(readFileSync(path.join(root, "dist", zipName())));
    assert.deepEqual(entries.map((e) => e.name), SHIPS);
    for (const e of entries) {
      if (e.name !== "manifest.json") assert.ok(e.data.equals(readFileSync(path.join(EXT, e.name))), e.name + " as it is in the repo");
    }
    // every file the manifest names is in the zip
    const named = [MANIFEST.background.service_worker, MANIFEST.action.default_popup,
      ...Object.values(MANIFEST.icons), ...Object.values(MANIFEST.action.default_icon)];
    for (const f of named) assert.ok(SHIPS.includes(f), f + " is named by the manifest and shipped");
  });
  await t.test("the order is fixed and no time leaks in: a second run, after the files' times change, writes the same bytes", (st) => {
    const root = scratch(st);
    assert.equal(pack(root).status, 0);
    const first = readFileSync(path.join(root, "dist", zipName()));
    for (const f of SHIPS) utimesSync(path.join(root, "extension", f), new Date(2031, 4, 6), new Date(2031, 4, 6));
    assert.equal(pack(root).status, 0);
    const second = readFileSync(path.join(root, "dist", zipName()));
    assert.ok(first.equals(second), "the same bytes");
    for (const e of readZip(second)) assert.deepEqual([e.time, e.date], [0, 0x21], "1980-01-01 00:00 for " + e.name);
  });
  await t.test("another version in the manifest gives another name", (st) => {
    const root = scratch(st);
    const file = path.join(root, "extension", "manifest.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version: "2.10.0.7" }, null, 2) + "\n");
    commit(root);
    const r = pack(root);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(distOf(root), [zipName("2.10.0.7")]);
  });
  await t.test("a version that is not a Chrome version is refused and writes no zip", async (st) => {
    for (const version of ["../x", "1.0-beta", "", "01.2", "1.2.3.4.5", "70000", "1..2", 1, null]) {
      await st.test(JSON.stringify(version), (sst) => {
        const root = scratch(sst);
        const file = path.join(root, "extension", "manifest.json");
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), version }, null, 2) + "\n");
        commit(root);
        const r = pack(root);
        assert.notEqual(r.status, 0);
        assert.ok(!existsSync(path.join(root, "dist")), "no dist/ at all");
        assert.ok(/version/.test(r.stderr), r.stderr);
      });
    }
  });
  await t.test("bin/pack is executable in the repo", () => {
    assert.ok(statSync(path.join(REPO, "bin", "pack")).mode & 0o100, "bin/pack has its exec bit");
  });
  await t.test("dist/ is ignored by git", () => {
    const r = spawnSync("git", ["check-ignore", "-q", "dist/" + zipName()], { cwd: REPO });
    assert.equal(r.status, 0, "git ignores dist/");
    assert.ok(/^\/?dist\/$/m.test(readFileSync(path.join(REPO, ".gitignore"), "utf8")), ".gitignore names dist/");
  });
});

test("pack_strips_key", async (t) => {
  await t.test("the zip's manifest has no key; the repo's manifest is unchanged, byte for byte", (st) => {
    const repoBytes = readFileSync(path.join(EXT, "manifest.json"));
    const root = scratch(st);
    const file = path.join(root, "extension", "manifest.json");
    const before = readFileSync(file);
    assert.ok(before.equals(repoBytes));
    const m = JSON.parse(before.toString("utf8"));
    assert.equal(typeof m.key, "string", "the repo's manifest carries a key to strip");
    const r = pack(root);
    assert.equal(r.status, 0, r.stderr);
    const entries = readZip(readFileSync(path.join(root, "dist", zipName())));
    const zm = JSON.parse(entries.find((e) => e.name === "manifest.json").data.toString("utf8"));
    assert.ok(!Object.prototype.hasOwnProperty.call(zm, "key"), "no key in the zip's manifest");
    const { key, ...rest } = m;
    assert.deepEqual(zm, rest, "everything else as it is");
    assert.deepEqual(Object.keys(zm), Object.keys(rest), "in the same order");
    for (const e of entries) assert.ok(!e.data.includes(key), "the key is not in " + e.name);
    assert.ok(readFileSync(file).equals(before), "the manifest bin/pack read is unchanged");
    assert.ok(readFileSync(path.join(EXT, "manifest.json")).equals(repoBytes), "the repo's manifest is unchanged");
  });
  await t.test("a manifest with no key packs as it is", (st) => {
    const root = scratch(st);
    const file = path.join(root, "extension", "manifest.json");
    const { key, ...rest } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(rest, null, 2) + "\n");
    commit(root);
    assert.equal(pack(root).status, 0);
    const zm = readZip(readFileSync(path.join(root, "dist", zipName()))).find((e) => e.name === "manifest.json");
    assert.deepEqual(JSON.parse(zm.data.toString("utf8")), rest);
  });
});

test("pack_refuses_secrets", async (t) => {
  const MARK = "do-not-echo-7f3a";
  const cases = [
    ["a .pem file", (x) => writeFileSync(path.join(x, "key.pem"), MARK), "extension/key.pem"],
    ["a .PEM file in the store folder", (x) => writeFileSync(path.join(x, "store", "old.PEM"), MARK), "extension/store/old.PEM"],
    ["private key text in a shipped file", (x) => appendFileSync(path.join(x, "popup.js"), "\n// -----BEGIN " + PEM_WORDS + "----- " + MARK + "\n"),
      "extension/popup.js"],
    ["private key text in the tests", (x) => writeFileSync(path.join(x, "test", "notes.txt"), "a " + PEM_WORDS + " " + MARK), "extension/test/notes.txt"],
    ["private key text in a dotfile", (x) => writeFileSync(path.join(x, ".env"), PEM_WORDS + " " + MARK), "extension/.env"],
    ["a base64 RSA private key with no PEM lines", (x) => writeFileSync(path.join(x, "icons", "k.txt"), "MIIEvQIBADANBgkqh" + PKCS8_RSA + MARK),
      "extension/icons/k.txt"],
    ["a link, which could point anywhere", (x) => {
      const outside = path.join(path.dirname(x), "outside.txt");   // a real file outside extension/, so the link resolves
      writeFileSync(outside, MARK);
      symlinkSync(outside, path.join(x, "readme.md"));
    }, "extension/readme.md"],
  ];
  for (const [what, plant, named] of cases) {
    await t.test(what + ", committed: exits non-zero, writes no zip and names the file", (st) => {
      const root = scratch(st);
      plant(path.join(root, "extension"));
      commit(root);
      const r = pack(root);
      assert.notEqual(r.status, 0);
      assert.ok(!existsSync(path.join(root, "dist")), "no dist/ at all: nothing is written before the checks pass");
      assert.ok(r.stderr.includes(named), r.stderr);
      assert.ok(!r.stderr.includes(MARK) && !r.stdout.includes(MARK), "the file's content is not printed");
    });
  }
  // only files git tracks are zipped, and only from a clean tree: anything else under extension/ could be a secret
  const strays = [
    ["a file git does not track", (x) => writeFileSync(path.join(x, "local-config.json"), MARK), "?? extension/local-config.json"],
    ["a binary key git does not track", (x) => writeFileSync(path.join(x, "signing.der"), Buffer.from([0x30, 0x82, 0x04, 0xbd, 0x02, 0x01, 0x00, ...Buffer.from(MARK)])),
      "?? extension/signing.der"],
    ["a backup copy git does not track", (x) => writeFileSync(path.join(x, "popup.js.orig"), MARK), "?? extension/popup.js.orig"],
    ["a file git ignores", (x) => {
      mkdirSync(path.join(x, "node_modules", "x"), { recursive: true });
      writeFileSync(path.join(x, "node_modules", "x", "index.js"), MARK);
    }, "!! extension/node_modules/"],
    ["a tracked file changed and not committed", (x) => appendFileSync(path.join(x, "popup.js"), "\n// " + MARK + "\n"), " M extension/popup.js"],
  ];
  for (const [what, plant, named] of strays) {
    await t.test(what + ": exits non-zero, writes nothing and names it", (st) => {
      const root = scratch(st);
      plant(path.join(root, "extension"));
      const r = pack(root);
      assert.notEqual(r.status, 0);
      assert.ok(!existsSync(path.join(root, "dist")), "no dist/ at all");
      assert.ok(r.stderr.includes(named), r.stderr);
      assert.ok(!r.stderr.includes(MARK) && !r.stdout.includes(MARK), "the file's content is not printed");
    });
  }
  await t.test("outside a git checkout: exits non-zero and writes nothing", (st) => {
    const root = scratch(st, { git: false });
    const r = pack(root);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(path.join(root, "dist")), "no dist/ at all");
    assert.match(r.stderr, /git checkout/);
  });
  await t.test("an earlier zip is left as it was, not rewritten", (st) => {
    const root = scratch(st);
    assert.equal(pack(root).status, 0);
    const before = readFileSync(path.join(root, "dist", zipName()));
    writeFileSync(path.join(root, "extension", "key.pem"), MARK);
    appendFileSync(path.join(root, "extension", "popup.js"), "\n// changed\n");
    assert.notEqual(pack(root).status, 0);
    assert.deepEqual(distOf(root), [zipName()]);
    assert.ok(readFileSync(path.join(root, "dist", zipName())).equals(before));
  });
});

test("listing_complete", async (t) => {
  const md = readFileSync(path.join(EXT, "store", "listing.md"), "utf8");
  const s = sections(md);
  await t.test("it has each part the dashboard asks for", () => {
    for (const k of ["Summary", "Description", "Single purpose", "Permission justifications", "Remote code",
      "Privacy practices", "Privacy policy"]) {
      assert.ok(s.has(k) && s.get(k).length > 0, "a section " + k);
    }
  });
  await t.test("the owner's note: a draft first for the store id, then bin/pack again on main before Submit", () => {
    const note = md.slice(0, md.indexOf("\n## "));
    for (const re of [/draft/i, /store id/i, /BX5/, /BX6/, /item 5/, /bin\/pack/, /\bmain\b/, /\bSubmit\b/]) assert.match(note, re);
    assert.ok(note.indexOf("bin/pack on main") < note.lastIndexOf("Submit"), "pack again, then Submit");
  });
  await t.test("test instructions for the store's reviewers: ADE on the same computer, where to get it, how to share", () => {
    const ti = s.get("Test instructions") || "";
    for (const re of [/same computer/i, /https:\/\/github\.com\/better-ade\/ade-cli\b/, /bin\/browser extension install/,
      /Allow /, /Share this tab/, /code/i, /Stop/]) {
      assert.match(ti, re);
    }
  });
  await t.test("the summary is one line of at most 132 characters", () => {
    const lines = s.get("Summary").split("\n").filter((l) => l.trim());
    assert.equal(lines.length, 1, "one line");
    assert.ok([...lines[0]].length <= 132, `${[...lines[0]].length} characters: ${lines[0]}`);
    assert.ok([...lines[0]].length >= 40, "says something");
  });
  await t.test("the manifest's description is the summary, word for word", () => {
    const summary = s.get("Summary").trim();
    assert.equal(typeof MANIFEST.description, "string", "the manifest has a description");
    assert.equal(MANIFEST.description, summary, "the store shows the manifest's description as the summary");
    assert.ok([...MANIFEST.description].length <= 132, "at most 132 characters");
  });
  await t.test("one justification for each permission in the manifest, checked both ways", () => {
    const j = sections(s.get("Permission justifications"), "### ");
    assert.deepEqual([...j.keys()].sort(), [...MANIFEST.permissions, ...MANIFEST.optional_permissions].sort());
    for (const [k, v] of j) assert.ok(v.length >= 60, "a justification for " + k);
    for (const k of ["host_permissions", "optional_host_permissions", "content_scripts"]) {
      assert.ok(!Object.prototype.hasOwnProperty.call(MANIFEST, k), "the manifest asks for no " + k + " to justify");
    }
  });
  await t.test("it says plainly it does nothing without ADE on the same computer, and works only in a tab the person shares", () => {
    for (const k of ["Description", "Single purpose"]) {
      assert.match(s.get(k), /does nothing without ADE[^.]*same computer/i, k);
      assert.match(s.get(k), /only in (a|one|the) tab you share/i, k);
    }
  });
  await t.test("the single purpose is one short paragraph", () => {
    assert.ok(!s.get("Single purpose").includes("\n\n"));
    assert.ok(s.get("Single purpose").length <= 1000);
  });
  await t.test("no remote code", () => assert.match(s.get("Remote code"), /^No\b/));
  await t.test("the privacy answers match the privacy policy", () => {
    const p = s.get("Privacy practices");
    assert.match(p, /Website content: Yes\b/);
    assert.match(p, /Web history: Yes\b/, "the shared tab's address is read to check its site, so web history is declared");
    for (const k of ["Web history", "User activity", "Personally identifiable information", "Health information",
      "Financial and payment information", "Authentication information", "Personal communications", "Location"]) {
      assert.match(p, new RegExp(k + ": "), "an answer for " + k);
    }
    assert.match(p, /native messaging/i);
    assert.match(p, /same computer/i);
    assert.match(p, /AI model service/);
    assert.match(p, /server of ours/i);
    // the three certifications the dashboard asks for
    assert.match(p, /do not sell or transfer user data to third parties/i);
    assert.match(p, /purposes that are unrelated to (its|the item's|my item's) single purpose/i);
    assert.match(p, /creditworthiness or for lending purposes/i);
  });
  await t.test("plain words: no superlatives, no email address", () => {
    assert.ok(!/\b(best|fastest|easiest|simplest|ultimate|revolutionary|powerful|seamless(ly)?|blazing|world-class|cutting-edge|leading|the most|number one)\b|#1/i.test(md),
      md.match(/\b(best|fastest|easiest|simplest|ultimate|revolutionary|powerful|seamless(ly)?|blazing|world-class|cutting-edge|leading|the most|number one)\b|#1/i)?.[0]);
    assert.ok(!EMAIL.test(md), "no email address");
  });
});

test("privacy_policy_present", async (t) => {
  const md = readFileSync(path.join(REPO, "docs", "privacy.md"), "utf8");
  const s = sections(md);
  await t.test("it names what is read", () => {
    const r = s.get("What it reads") || "";
    for (const re of [/text/, /structure/, /screenshot/i, /only (a|one|the) tab you share/i, /sites you allowed/i, /debugger bar/i,
      /address/, /web history/i, /frames[^.]*from other sites/i]) {
      assert.match(r, re);
    }
  });
  await t.test("it names where it goes: the ADE hub on the same computer, then the AI model service the person set up", () => {
    const w = s.get("Where it goes") || "";
    for (const re of [/only to the ADE hub/i, /same computer/i, /native messaging/i, /AI model service/, /your own account/i, /terms/]) {
      assert.match(w, re);
    }
  });
  await t.test("it names what is never sent or kept", () => {
    const n = s.get("What it never does") || "";
    for (const re of [/server of ours/i, /browsing history/i, /sell/i, /share/i]) assert.match(n, re);
    assert.doesNotMatch(n, /site you did not allow/i, "a shared page's screenshot shows the frames it embeds from other sites");
  });
  await t.test("it says what it keeps, and how to reach us", () => {
    assert.match(s.get("What it keeps") || "", /sites you allowed/i);
    assert.ok((s.get("Contact") || "").includes(ISSUES_URL), "the repo's GitHub issues");
    assert.ok(!EMAIL.test(md), "no email address");
  });
  await t.test("listing.md links to it at its GitHub address on main", () => {
    const listing = sections(readFileSync(path.join(EXT, "store", "listing.md"), "utf8"));
    assert.equal(listing.get("Privacy policy"), PRIVACY_URL);
  });
});

test("store_assets_sized", async (t) => {
  await t.test("the icons are 16, 48 and 128 px, and the manifest names them", () => {
    const want = { 16: "icons/icon16.png", 48: "icons/icon48.png", 128: "icons/icon128.png" };
    assert.deepEqual(MANIFEST.icons, want);
    assert.deepEqual(MANIFEST.action.default_icon, want);
    for (const [size, f] of Object.entries(want)) {
      const p = png(path.join(EXT, f));
      assert.deepEqual([p.width, p.height], [Number(size), Number(size)], f);
    }
    assert.deepEqual(readdirSync(path.join(EXT, "icons")).sort(), ["icon128.png", "icon16.png", "icon48.png"]);
  });
  await t.test("one to five screenshots at 1280x800, 24-bit PNG with no alpha", () => {
    const shots = readdirSync(path.join(EXT, "store")).filter((f) => /^screenshot-\d+\.png$/.test(f));
    assert.ok(shots.length >= 1 && shots.length <= 5, shots.length + " screenshots");
    for (const f of shots) {
      const p = png(path.join(EXT, "store", f));
      assert.deepEqual([p.width, p.height, p.depth, p.color], [1280, 800, 8, 2], f);
    }
  });
  await t.test("the promo tile is 440x280, 24-bit PNG with no alpha", () => {
    const p = png(path.join(EXT, "store", "promo-tile.png"));
    assert.deepEqual([p.width, p.height, p.depth, p.color], [440, 280, 8, 2]);
  });
  await t.test("the store folder holds only the listing, the screenshots and the promo tile", () => {
    const extra = readdirSync(path.join(EXT, "store")).filter((f) => f !== "listing.md" && f !== "promo-tile.png" && !/^screenshot-\d+\.png$/.test(f));
    assert.deepEqual(extra, []);
  });
});

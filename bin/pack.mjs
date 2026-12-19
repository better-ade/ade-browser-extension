// bin/pack's work (story BX11): the zip the owner uploads to the Chrome Web Store, dist/ade-browser-<version>.zip.
// - It packs only a clean git checkout: anything under extension/ that git does not track, ignores, or sees changed stops
//   it, so a stray local file (a config, a backup, node_modules, a key) cannot ship.
// - It holds only the files the extension runs: what git tracks under extension/ but test/, store/, package.json (there
//   for node's tests) and any dotfile or dot-folder.
// - Its manifest.json leaves out `key`, because the store keeps its own. The repo's manifest is only read.
// - Before anything is written, every file git tracks under extension/ is checked: a *.pem file, private key text, or
//   anything that is not a plain file (a link could point anywhere) stops it, and no zip is written.
// - The order (sorted by path) and the times inside (1980-01-01 00:00) are fixed, so the same files give the same zip.
// Only node's own modules: it runs wherever tests/run.sh does (macOS, the Ubuntu CI runner).
import { spawnSync } from "node:child_process";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXT = path.join(REPO, "extension");
const DIST = path.join(REPO, "dist");
const LEFT_OUT_FOLDERS = ["test", "store"];   // top-level folders of extension/
const LEFT_OUT_FILES = ["package.json"];      // top-level files of extension/
// built from parts, so this file holds none of the text it looks for
const PEM_WORDS = "PRIVATE" + " KEY";
const PKCS8_RSA = "kiG9w0BAQEFAA" + "SC";      // base64 of an RSA private key's PKCS#8 header (a .pem body without its lines)

function fail(lines) {
  for (const l of [].concat(lines)) process.stderr.write("pack: " + l + "\n");
  process.exit(1);
}

// git, run in the repo; null when git is missing or fails
function git(...args) {
  const r = spawnSync("git", args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.error || r.status !== 0 ? null : r.stdout;
}

// every file git tracks under extension/, relative to it, with whether it is a plain file; links are not followed
function tracked() {
  const out = git("ls-files", "-z", "--", "extension/");
  if (out === null) fail("git ls-files failed");
  return out.split("\0").filter(Boolean).map((f) => {
    const rel = f.slice("extension/".length);
    let file = false;
    try { file = lstatSync(path.join(EXT, rel)).isFile(); } catch {}
    return { rel, file };
  });
}

// Chrome's rule for a version: one to four dot-separated integers, 0 to 65535, with no leading zero
function chromeVersion(v) {
  if (typeof v !== "string" || !/^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){0,3}$/.test(v)) return false;
  return v.split(".").every((n) => Number(n) <= 65535);
}

function ships(rel) {
  const parts = rel.split("/");
  if (parts.some((p) => p.startsWith("."))) return false;
  if (parts.length > 1 && LEFT_OUT_FOLDERS.includes(parts[0])) return false;
  if (parts.length === 1 && LEFT_OUT_FILES.includes(parts[0])) return false;
  return true;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// a plain zip: deflated (or stored when that is no smaller), UTF-8 names, no extra fields, no comment, fixed times
function zip(files) {
  const DOS_TIME = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1;   // 1980-01-01
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, "utf8");
    const deflated = deflateRawSync(data, { level: 9 });
    const [method, body] = deflated.length < data.length ? [8, deflated] : [0, data];
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed: 2.0
    local.writeUInt16LE(0x0800, 6);      // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE((3 << 8) | 20, 4);   // made by: Unix, 2.0
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt16LE(DOS_TIME, 12);
    entry.writeUInt16LE(DOS_DATE, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE((0o100644 << 16) >>> 0, 38);   // a plain file, rw-r--r--
    entry.writeUInt32LE(offset, 42);
    parts.push(local, nameBuf, body);
    central.push(entry, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

// 0. a git checkout of this repo, with nothing under extension/ untracked, ignored or changed
const top = git("rev-parse", "--show-toplevel");
let atTop = false;
try { atTop = top !== null && realpathSync(top.trim()) === realpathSync(REPO); } catch {}
if (!atTop) fail("pack needs git and a git checkout of this repo, and packs only what git tracks: no zip written");
const status = git("status", "--porcelain=v1", "--ignored", "--", "extension/");
if (status === null) fail("git status failed: no zip written");
const stray = status.split("\n").filter(Boolean);
if (stray.length) {
  fail(["not committed or ignored under extension/ (?? untracked, !! ignored, else changed):",
    ...stray.slice(0, 20).map((l) => "  " + l), ...(stray.length > 20 ? [`  and ${stray.length - 20} more`] : []),
    "no zip written: commit them, or take them out of extension/ first"]);
}

// 1. the manifest and its version, which names the zip
let manifest;
try { manifest = JSON.parse(readFileSync(path.join(EXT, "manifest.json"), "utf8")); } catch (e) {
  fail("extension/manifest.json is missing or is not JSON");
}
if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("extension/manifest.json is not a JSON object");
if (!chromeVersion(manifest.version)) {
  fail("extension/manifest.json's version " + JSON.stringify(manifest.version) + " is not a Chrome version (1 to 4 numbers, 0 to 65535)");
}

// 2. every file git tracks under extension/ is checked before anything is written; a file's content is never printed
const entries = tracked();
const refused = [];
for (const { rel, file } of entries) {
  const where = "extension/" + rel;
  if (!file) { refused.push(where + " is not a plain file (a link or a special file)"); continue; }
  if (/\.pem$/i.test(rel)) { refused.push(where + " is a .pem file"); continue; }
  const text = readFileSync(path.join(EXT, rel), "latin1");
  if (text.includes(PEM_WORDS) || text.includes(PKCS8_RSA)) refused.push(where + " holds private key text");
}
if (refused.length) fail([...refused, "no zip written: take these out of extension/ first"]);

// 3. the files the extension runs, sorted; the manifest without its key
const files = entries.map((e) => e.rel).filter(ships).sort().map((rel) => {
  if (rel !== "manifest.json") return { name: rel, data: readFileSync(path.join(EXT, rel)) };
  const { key, ...rest } = manifest;
  return { name: rel, data: Buffer.from(JSON.stringify(rest, null, 2) + "\n", "utf8") };
});
if (!files.some((f) => f.name === "manifest.json")) fail("extension/manifest.json would not be in the zip");

// 4. written beside its final name, then renamed, so a zip under that name is always whole
const name = `ade-browser-${manifest.version}.zip`;
const out = path.join(DIST, name);
const tmp = path.join(DIST, `.${name}.${process.pid}.part`);
mkdirSync(DIST, { recursive: true });
try {
  const fd = openSync(tmp, "wx", 0o644);
  try { writeSync(fd, zip(files)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, out);
} catch (e) {
  rmSync(tmp, { force: true });
  fail("could not write dist/" + name + ": " + (e && e.message));
}
process.stdout.write(`pack: wrote dist/${name} (${files.length} files)\n`);
for (const f of files) process.stdout.write("  " + f.name + "\n");

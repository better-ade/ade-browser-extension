// story BX1, AC1 and AC8: the manifest is minimal and carries only a public key; no private key anywhere
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXT = fileURLToPath(new URL("..", import.meta.url));
const REPO = path.resolve(EXT, "..");

function walk(dir, rel = "") {
  const out = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? rel + "/" + e.name : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r)); else out.push(r);
  }
  return out;
}

test("manifest_is_minimal", () => {
  const m = JSON.parse(readFileSync(path.join(EXT, "manifest.json"), "utf8"));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.name, "ADE Browser");
  assert.equal(m.permissions.length, 6, "exactly six permissions");
  assert.deepEqual([...m.permissions].sort(), ["activeTab", "debugger", "declarativeNetRequest", "idle", "nativeMessaging", "storage"]);
  for (const k of ["host_permissions", "content_scripts", "externally_connectable", "update_url",
    "optional_host_permissions", "web_accessible_resources", "content_security_policy"]) {
    assert.ok(!Object.prototype.hasOwnProperty.call(m, k), "the manifest has no " + k);
  }
  // nothing else at the top level: a new key is a reviewed change to this list (story BX11 adds icons and description)
  const known = ["manifest_version", "name", "version", "description", "key", "permissions", "optional_permissions", "background", "action", "icons"];
  assert.deepEqual(Object.keys(m).filter((k) => !known.includes(k)), []);
  assert.deepEqual(m.optional_permissions, ["tabGroups"]);   // story BX23: the name of the agent's tab group, if the person allows it
  assert.deepEqual(m.background, { service_worker: "background.js", type: "module" });
  assert.equal(m.action.default_popup, "popup.html");
  // the key: base64 of a public key (SubjectPublicKeyInfo DER), never a private one
  assert.equal(typeof m.key, "string");
  const der = Buffer.from(m.key, "base64");
  assert.equal(der.toString("base64"), m.key, "the key is plain base64");
  const pub = createPublicKey({ key: der, format: "der", type: "spki" });
  assert.equal(pub.type, "public");
  assert.equal(pub.asymmetricKeyType, "rsa");
  assert.throws(() => createPrivateKey({ key: der, format: "der", type: "pkcs8" }));
  assert.throws(() => createPrivateKey({ key: der, format: "der", type: "pkcs1" }));
});

test("no_private_key", () => {
  // built from parts, so this file holds none of the text it looks for
  const pemWords = "PRIVATE" + " KEY";
  const pkcs8Rsa = "kiG9w0BAQEFAA" + "SC";   // base64 of an RSA private key's PKCS#8 header (a .pem body without its lines)
  const pemBlock = new RegExp("-----BEGIN [A-Z0-9 ]*" + pemWords + "-----\\s*[A-Za-z0-9+/=]{40,}");
  // everything under extension/, tracked or not
  for (const f of walk(EXT)) {
    assert.ok(!/\.pem$/i.test(f), "a .pem file under extension/: " + f);
    const text = readFileSync(path.join(EXT, f), "latin1");
    assert.ok(!text.includes(pemWords), "private key text in extension/" + f);
    assert.ok(!text.includes(pkcs8Rsa), "a base64 private key in extension/" + f);
  }
  // the repo's own files, tracked or about to be
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: REPO }).toString().split("\0").filter(Boolean);
  assert.ok(files.includes("extension/manifest.json"), "git ls-files sees the extension");
  assert.deepEqual(files.filter((f) => /\.pem$/i.test(f)), [], "no .pem file in git ls-files");
  for (const f of files) {
    const p = path.join(REPO, f);
    let st; try { st = lstatSync(p); } catch { continue; }
    if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;
    const text = readFileSync(p, "latin1");
    assert.ok(!pemBlock.test(text), "a private key block in " + f);
    assert.ok(!text.includes(pkcs8Rsa), "a base64 private key in " + f);
  }
});

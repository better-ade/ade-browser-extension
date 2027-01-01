// Story BX12, test only: a real Chrome, headless, in a fresh profile, with a copy of the extension whose worker is
// driver.js; and local web servers that record every request. Chrome must be installed: findChrome throws when it is
// not, so the tests fail, never skip. ADE_TEST_CHROME names another Chrome or Chromium.
import { execFileSync, spawn } from "node:child_process";
import { accessSync, constants, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, "..", "..");
const PLACES = {
  darwin: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"],
};
const runs = (f) => { try { accessSync(f, constants.X_OK); return true; } catch (e) { return false; } };
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome(env = process.env, places = PLACES[process.platform] || []) {
  const named = env.ADE_TEST_CHROME;
  const found = named ? (runs(named) ? named : undefined) : places.find(runs);
  if (found) return found;
  throw new Error("Google Chrome is needed for the gate's tests and was not found (looked for "
    + (named ? "ADE_TEST_CHROME=" + named : places.join(", ") || "no known place on " + process.platform)
    + "). Install Google Chrome, or set ADE_TEST_CHROME to a Chrome or Chromium program.");
}

const SERVICE_WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(new URL(e.request.url).pathname === "/synth"
    ? new Response("<title>from the worker</title>", { headers: { "content-type": "text/html" } }) : fetch(e.request));
});`;
const REGISTER = `<script>navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready)
  .then(() => { document.title = "ready"; }, (e) => { document.title = "ERR " + e.message; })</script>`;

// a web server for every *.test name; `hits` gets "METHOD host:port/path" for each request, with https:// before
// the host for an https one, which comes in on the same port
async function serve(hits, pages, cert) {
  const handler = (q, r) => {
    const u = new URL(q.url, "http://any.test");
    if (u.pathname !== "/favicon.ico") hits.push(q.method + " " + (q.socket.encrypted ? "https://" : "") + q.headers.host + u.pathname);
    r.setHeader("cache-control", "no-store");
    if (u.pathname === "/redir" || u.pathname === "/redir307") {
      r.writeHead(u.pathname === "/redir" ? 302 : 307, { location: u.searchParams.get("to") });
      return r.end();
    }
    if (u.pathname === "/sw.js") { r.setHeader("content-type", "text/javascript"); return r.end(SERVICE_WORKER); }
    const page = u.pathname === "/register" ? { html: REGISTER } : pages[u.pathname];
    r.setHeader("content-type", (page && page.type) || "text/html");
    return r.end(page ? page.html : "<title>landed</title><p>landed</p>");
  };
  const plain = http.createServer(handler), secure = https.createServer(cert, handler);
  for (const s of [plain, secure]) s.on("clientError", (e, socket) => socket.destroy());
  const srv = net.createServer((socket) => {   // a TLS connection starts with byte 22
    socket.on("error", () => {});
    socket.once("data", (first) => {
      socket.pause();
      socket.unshift(first);
      (first[0] === 22 ? secure : plain).emit("connection", socket);
      process.nextTick(() => socket.resume());
    });
  });
  await new Promise((r) => { srv.listen(0, "127.0.0.1", r); });
  const open = new Set();
  srv.on("connection", (socket) => { open.add(socket); socket.on("close", () => open.delete(socket)); });
  srv.end = () => new Promise((r) => { srv.close(r); for (const socket of open) socket.destroy(); });
  return srv;
}

// named: the copy has the tabGroups permission from the start (story BX23: the person's yes in the browser's own question)
export async function startChrome({ named = false } = {}) {
  const bin = findChrome();
  const dir = mkdtempSync(path.join(tmpdir(), "ade-gate-"));
  const hits = [], pages = {};
  // a key for this run only: Chrome is told to take any certificate
  const key = path.join(dir, "key.pem"), crt = path.join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=ok.test", "-keyout", key, "-out", crt], { stdio: "ignore" });
  const cert = { key: readFileSync(key), cert: readFileSync(crt) };
  const servers = [await serve(hits, pages, cert), await serve(hits, pages, cert)];
  const [p, p2] = servers.map((s) => s.address().port);
  const at = { ok: `http://ok.test:${p}`, evil: `http://evil.test:${p}`, worker: `http://worker.test:${p}`,
    otherPort: `http://ok.test:${p2}`, otherScheme: `https://ok.test:${p}`, subdomain: `http://sub.ok.test:${p}` };
  // the extension as it ships, but for its worker's file name
  const copy = path.join(dir, "extension");
  cpSync(EXT, copy, { recursive: true, filter: (f) => path.relative(EXT, f).split(path.sep)[0] !== "test" });
  for (const f of ["driver.js", "no-host.js"]) cpSync(path.join(HERE, f), path.join(copy, f));
  const manifest = JSON.parse(readFileSync(path.join(copy, "manifest.json"), "utf8"));
  manifest.background.service_worker = "driver.js";
  if (named) { manifest.permissions.push(...manifest.optional_permissions); delete manifest.optional_permissions; }
  writeFileSync(path.join(copy, "manifest.json"), JSON.stringify(manifest));

  const child = spawn(bin, ["--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--user-data-dir=" + path.join(dir, "profile"), "--host-resolver-rules=MAP *.test 127.0.0.1",
    "--unsafely-treat-insecure-origin-as-secure=" + Object.values(at).join(","),
    "--ignore-certificate-errors", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  let errors = "", buf = "", n = 0, gone = null;
  const calls = new Map();
  const exited = new Promise((r) => {
    const end = (why) => { gone = new Error("Chrome " + why + "; its last words: " + errors.slice(-800));
      for (const [, [, no]] of calls) no(gone); calls.clear(); r(); };
    child.on("exit", (code, signal) => end("ended (" + (signal || code) + ")"));
    child.on("error", (e) => end("did not start: " + e.message));
  });
  child.stderr.on("data", (d) => { errors = (errors + d).slice(-4000); });
  child.stdio[3].on("error", () => {});
  child.stdio[4].setEncoding("utf8");
  child.stdio[4].on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\0"); i >= 0; i = buf.indexOf("\0")) {
      const m = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (!m.id || !calls.has(m.id)) continue;
      const [yes, no] = calls.get(m.id);
      calls.delete(m.id);
      if (m.error) no(new Error(m.error.message)); else yes(m.result);
    }
  });
  const browser = (method, params = {}, sessionId = undefined) => new Promise((yes, no) => {
    if (gone) { no(gone); return; }
    const id = ++n;
    const timer = setTimeout(() => { calls.delete(id); no(new Error("Chrome did not answer " + method + " in 30 s")); }, 30000);
    const done = (f) => (v) => { clearTimeout(timer); f(v); };
    calls.set(id, [done(yes), done(no)]);
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
  });
  async function end() {
    child.kill();
    child.stderr.destroy();   // a helper process of Chrome can hold it open, and node would wait for it
    await Promise.race([exited, wait(3000)]);
    if (!gone) { child.kill("SIGKILL"); await exited; }
    for (const s of servers) await s.end();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  try {
    const { product } = await browser("Browser.getVersion");
    const { id } = await browser("Extensions.loadUnpacked", { path: copy });
    let session;
    async function attach() {   // the extension's worker, as it is now
      for (let i = 0; i < 150; i++) {
        const worker = (await browser("Target.getTargets")).targetInfos.find((x) => x.type === "service_worker" && x.url.includes(id));
        if (worker) {
          session = (await browser("Target.attachToTarget", { targetId: worker.targetId, flatten: true })).sessionId;
          return worker.targetId;
        }
        await wait(100);
      }
      throw new Error("the extension's worker did not start");
    }
    await attach();
    // runs an expression in the extension's worker and gives its value
    async function run(expression) {
      const r = await browser("Runtime.evaluate", { expression: `(async () => (${expression}))()`, awaitPromise: true, returnByValue: true }, session);
      if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
      return r.result.value;
    }
    for (let i = 0; i < 100 && !(await run("typeof t === 'object'")); i++) await wait(50);
    // t.<name>(...args) in the worker
    const t = new Proxy({}, { get: (_, name) => (...args) => run(`t.${String(name)}(${args.map((a) => JSON.stringify(a)).join(",")})`) });
    // ends the extension's worker as Chrome may at any time, and starts another
    async function restart() {
      const targets = async () => (await browser("Target.getTargets")).targetInfos;
      const old = (await targets()).find((x) => x.type === "service_worker" && x.url.includes(id));
      await browser("Target.detachFromTarget", { sessionId: session });   // attached, it would be kept alive
      await browser("Target.closeTarget", { targetId: old.targetId });
      for (let i = 0; i < 100 && (await targets()).some((x) => x.targetId === old.targetId); i++) await wait(50);
      await browser("Target.createTarget", { url: "about:blank" });   // the new tab's event wakes the extension
      if ((await attach()) === old.targetId) throw new Error("the extension's worker did not end");
      for (let i = 0; i < 100 && !(await run("typeof t === 'object'")); i++) await wait(50);
    }
    return { product, restart, hits, pages, at, browser, attach, run, t, end, pid: child.pid };
  } catch (e) { await end(); throw e; }
}

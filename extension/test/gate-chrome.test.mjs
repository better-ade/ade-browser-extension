// story BX12, AC1 to AC6 and AC8 in a real Chrome (chrome/chrome.mjs), with the page check of act.js left out: what
// stops the request is the gate. Each case first runs with no share and must reach the site off the list, so a case
// that stopped working can't pass. Chrome must be installed: without it these tests fail, never skip.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { findChrome, startChrome, wait } from "./chrome/chrome.mjs";

const LEFT = "that would have left the allowed sites";
let starting = null;
const chrome = () => (starting ||= startChrome());
after(async () => { if (starting) { const c = await starting.catch(() => null); if (c) await c.end(); } });

async function until(f, ms = 8000) {
  for (const end = Date.now() + ms; ;) {
    const v = await f();
    if (v || Date.now() > end) return v;
    await wait(25);
  }
}
const nested = (html, n) => "<div><template shadowrootmode=\"open\">".repeat(n) + html + "</template></div>".repeat(n);
const script = (code) => `<button id="t" type="button">Go</button><script>document.getElementById("t").onclick = () => { ${code} };</script>`;
// the requests off the list; /sw.js is Chrome's own update check of the worker gate_service_worker_same_tab registers
const offList = (c) => c.hits.filter((h) => h.split(" ")[1].split("/")[0] !== new URL(c.at.ok).host && !h.endsWith("/sw.js"));

async function open(c, markup, type) {
  c.pages["/page"] = { type, html: type ? markup : `<!doctype html><title>shared</title><body>${markup}` };
  return c.t.open(c.at.ok + "/page");
}
async function closeAll(c, before) {
  for (const id of await c.t.tabs()) if (!before.includes(id)) await c.run(`chrome.tabs.remove(${id}).catch(() => {})`);
}
// clicks (or presses Space on) #t: with no share, until `reached`; then in a shared tab, where nothing may leave the
// list in `ms`. Gives the shared tab as it was left, and the act's answer; `then` looks further before it is closed
async function stopped(t, c, { name, markup, type, sel = "#t", space = false, ms = 700, reached = () => offList(c).length > 0, first, then }) {
  await t.test(name, async () => {
    const before = await c.t.tabs();
    try {
      c.hits.length = 0;
      const free = await open(c, markup, type);
      await c.t.ungated(free, sel, space);
      assert.ok(await until(() => reached(free)), "with no gate, the act must reach the site off the list");
      await closeAll(c, before);
      const tab = await open(c, markup, type);
      assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
      if (first) assert.equal((await first()).ok, true);
      c.hits.length = 0;
      const answer = await c.t.act(tab, sel, space);
      await wait(ms);
      assert.deepEqual(offList(c), []);
      if (then) await then({ tab, answer, before });
    } finally {
      await c.t.stop();
      await closeAll(c, before);
    }
  });
}

test("gate_same_tab", async (t) => {
  const c = await chrome();
  const E = c.at.evil;
  const label = (control) => `<a href="${E}/x">${control}</a><br><br><label id="t" for="c">Agree</label>`;
  const cases = [
    { name: "a plain link", markup: `<a id="t" href="${E}/x">Go</a>` },
    { name: "finding 1: a link around 70 nested shadow roots", markup: `<a id="t" href="${E}/x">${nested("<span>Go</span>", 70)}</a>` },
    { name: "finding 2: a link drawn through SVG use", markup: `<svg width="200" height="60"><defs><g id="g"><a href="${E}/x"><rect width="200" height="60"/></a></g></defs><use id="t" href="#g"/></svg>` },
    { name: "finding 3: a label for a text input inside a link", markup: label('<input id="c">') },
    { name: "finding 3: a label for a button inside a link", markup: label('<button type="button" id="c">b</button>') },
    { name: "finding 3: a label for a meter inside a link", markup: label('<meter id="c"></meter>') },
    { name: "finding 4: an xlink link under another prefix", type: "application/xhtml+xml",
      markup: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>shared</title></head><body><svg xmlns="http://www.w3.org/2000/svg" xmlns:q="http://www.w3.org/1999/xlink" width="200" height="60"><a q:href="${E}/x"><rect id="t" width="200" height="60"/></a></svg></body></html>` },
    { name: "finding 6: a listed link that pings", markup: `<a id="t" href="${c.at.ok}/x" ping="${E}/ping">Go</a>` },
    { name: "Space on a submit button", space: true, markup: `<form action="${E}/x"><button id="t">Send</button></form>` },
    { name: "an SVG link whose address is animated", markup: `<svg width="200" height="60"><a href="${c.at.ok}/x"><animate attributeName="href" to="${E}/x" dur="0.01s" fill="freeze"/><rect id="t" width="200" height="60"/></a></svg>` },
    { name: "a form post", markup: `<form method="post" action="${E}/x"><input name="a" value="v"><button id="t">Send</button></form>` },
    { name: "a script that moves the page", markup: script(`location = "${E}/x"`) },
    { name: "a script that moves the page 3 s later", ms: 3700, markup: script(`setTimeout(() => { location = "${E}/x"; }, 3000)`) },
  ];
  for (const x of cases) await stopped(t, c, x);
});

test("gate_redirects", async (t) => {
  const c = await chrome();
  const to = "?to=" + encodeURIComponent(c.at.evil + "/x");
  await stopped(t, c, { name: "a 302 through a listed site", markup: `<a id="t" href="${c.at.ok}/redir${to}">Go</a>`,
    then: () => assert.ok(c.hits.some((h) => h.endsWith("/redir")), "the listed step itself is sent") });
  await stopped(t, c, { name: "a 307 of a post through a listed site", markup: `<form method="post" action="${c.at.ok}/redir307${to}"><input name="a" value="v"><button id="t">Send</button></form>`,
    then: () => assert.ok(c.hits.some((h) => h.endsWith("/redir307"))) });
});

test("gate_new_tabs", async (t) => {
  const c = await chrome();
  const E = c.at.evil, O = c.at.ok;
  // the tab the page opened is closed, and the shared tab is where it was
  const then = async ({ tab, before }) => {
    const left = await until(async () => { const now = (await c.t.tabs()).filter((id) => !before.includes(id)); return now.length === 1 && now; });
    assert.deepEqual(left, [tab]);
    assert.equal((await c.t.at(tab)).history, O + "/page");
  };
  const cases = [
    { name: "finding 5: a base inside SVG hides the real base target", markup: `<svg><base target="_self"/></svg><base target="_blank"><a id="t" href="${E}/x">Go</a>` },
    { name: "target=_blank", markup: `<a id="t" target="_blank" href="${E}/x">Go</a>` },
    { name: "window.open", markup: script(`open("${E}/x")`) },
    { name: "window.open with noopener", markup: script(`open("${E}/x", "_blank", "noopener")`) },
    { name: "a popup window", markup: script(`open("${E}/x", "_blank", "width=300,height=300")`) },
    { name: "window.open 3 s later", ms: 3700, markup: script(`setTimeout(() => open("${E}/x"), 3000)`) },
    { name: "window.open 4.5 s later", ms: 5300, markup: script(`setTimeout(() => open("${E}/x"), 4500)`) },
    { name: "a blank popup that moves on", ms: 1200, markup: script(`const w = open("about:blank"); setTimeout(() => { w.location = "${E}/x"; }, 300)`) },
    { name: "a listed popup that moves on", ms: 1500, markup: script(`const w = open("${O}/x"); setTimeout(() => { w.location = "${E}/x"; }, 800)`) },
    { name: "a listed popup that redirects", markup: `<a id="t" target="_blank" href="${O}/redir?to=${encodeURIComponent(E + "/x")}">Go</a>` },
  ];
  for (const x of cases) await stopped(t, c, { ...x, then });
});

test("gate_service_worker_same_tab", async (t) => {
  const c = await chrome();
  const W = c.at.worker;
  const tab = await c.t.open(W + "/register");
  await c.t.ungated(tab, "html");
  assert.equal(await until(async () => { const v = await c.t.value(tab, "document.title"); return /^(ready|ERR)/.test(v) && v; }), "ready");
  await c.run(`chrome.tabs.remove(${tab})`);
  const title = (id) => c.t.value(id, "document.title").catch(() => "");
  const then = async ({ tab: id }) => assert.equal(await title(id), "shared");
  await stopped(t, c, { name: "a worker that passes the request on", ms: 1200, markup: `<a id="t" href="${W}/net">Go</a>`, then });
  await stopped(t, c, { name: "a worker that passes the request on, after another listed page", ms: 1200, markup: `<a id="t" href="${W}/net">Go</a>`, then,
    first: () => c.t.command("navigate", { url: c.at.ok + "/page?again" }) });
  await stopped(t, c, { name: "a worker that answers by itself", ms: 1200, markup: `<a id="t" href="${W}/synth">Go</a>`,
    reached: async (id) => (await title(id)) === "from the worker", then });
});

test("gate_exact_origins_in_chrome", async (t) => {
  const c = await chrome();
  for (const [name, url] of [["another port", c.at.otherPort], ["another scheme", c.at.otherScheme], ["a subdomain", c.at.subdomain]]) {
    await stopped(t, c, { name, markup: `<a id="t" href="${url}/x">Go</a>` });
  }
  await t.test("a site allowed during the share opens, and once removed does not", async () => {
    const before = await c.t.tabs();
    const markup = `<a id="t" href="${c.at.evil}/x">Go</a>`;
    try {
      const tab = await open(c, markup);
      assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
      assert.deepEqual(await c.t.popup("allow", c.at.evil), { ok: true });
      c.hits.length = 0;
      await c.t.act(tab, "#t");
      assert.ok(await until(() => c.hits.includes(`GET ${new URL(c.at.evil).host}/x`)), "an allowed site opens");
      await c.t.command("navigate", { url: c.at.ok + "/page" });
      assert.deepEqual(await c.t.popup("remove", c.at.evil), { ok: true });
      c.hits.length = 0;
      await c.t.act(tab, "#t");
      await wait(500);
      assert.deepEqual(offList(c), []);
    } finally { await c.t.stop(); await closeAll(c, before); }
  });
});

test("gate_person_browsing", async (t) => {
  const c = await chrome();
  const E = c.at.evil;
  const before = await c.t.tabs();
  const hit = (p) => until(() => c.hits.includes(`GET ${new URL(E).host}${p}`));
  try {
    const other = await c.t.open(c.at.ok + "/other");
    const tab = await open(c, `<button id="t" type="button">Go</button><img src="${E}/image"><script src="${E}/script"></script><iframe src="${E}/frame"></iframe>`);
    assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
    await t.test("a listed page's own images, scripts and frames load", async () => {
      c.hits.length = 0;
      assert.equal((await c.t.command("navigate", { url: c.at.ok + "/page?again" })).ok, true);
      for (const p of ["/image", "/script", "/frame"]) assert.ok(await hit(p), p);
    });
    assert.equal((await c.t.act(tab, "#t")).ok, true);   // new tabs are held from here
    assert.equal((await c.t.rules()).length, 3);
    await t.test("a tab the person already had opens any site", async () => {
      await c.run(`chrome.tabs.update(${other}, { url: ${JSON.stringify(E + "/other-tab")} })`);
      assert.ok(await hit("/other-tab"));
    });
    await t.test("a blank tab the person opens stays open and opens any site", async () => {
      const id = await c.run(`chrome.tabs.create({ url: "about:blank" }).then((x) => x.id)`);
      await wait(200);
      await c.run(`chrome.tabs.update(${id}, { url: ${JSON.stringify(E + "/blank-tab")} })`);
      assert.ok(await hit("/blank-tab"));
      assert.ok((await c.t.tabs()).includes(id));
    });
  } finally { await c.t.stop(); await closeAll(c, before); }
});

test("gate_recovers_in_chrome", async (t) => {
  const c = await chrome();
  const E = c.at.evil, O = c.at.ok;
  const back = async ({ tab, answer }) => {
    assert.equal(answer.ok, false);
    assert.equal(answer.error, LEFT);
    assert.deepEqual(await c.t.at(tab), { history: O + "/page", frame: O + "/page" });
    const read = await c.t.command("snapshot", {});
    assert.equal(read.ok, true, read.error);
    assert.match(JSON.stringify(read.result), /Go/);
  };
  await stopped(t, c, { name: "after a link", markup: `<a id="t" href="${E}/x">Go</a>`, ms: 0, then: back });
  await stopped(t, c, { name: "after a form post", markup: `<form method="post" action="${E}/x"><button id="t">Go</button></form>`, ms: 0, then: back });
  await stopped(t, c, { name: "after a redirect", markup: `<a id="t" href="${O}/redir?to=${encodeURIComponent(E + "/x")}">Go</a>`, ms: 0, then: back });
  await stopped(t, c, { name: "after a script's move 1 s later, told once", markup: script(`setTimeout(() => { location = "${E}/x"; }, 1000)`), ms: 1600, then: async ({ tab, answer }) => {
    assert.equal(answer.ok, true);
    await back({ tab, answer: await c.t.command("snapshot", {}) });
  } });
});

test("gate_cleared_in_chrome", async () => {
  const c = await chrome();
  const before = await c.t.tabs();
  const ends = { stop: () => c.t.stop(), idle: () => c.t.idle(), host: () => c.t.hostGone(), tab: (id) => c.run(`chrome.tabs.remove(${id})`) };
  try {
    for (const [name, end] of Object.entries(ends)) {
      const tab = await open(c, '<button id="t" type="button">Go</button>');
      assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
      await c.t.act(tab, "#t");
      assert.equal((await c.t.rules()).length, 3, name);
      await end(tab);
      assert.ok(await until(async () => (await c.t.rules()).length === 0, 2000), name + " leaves no rules");
    }
    // the worker is killed during a share; the next one clears what it left
    const tab = await open(c, '<button id="t" type="button">Go</button>');
    assert.deepEqual(await c.t.share(tab, [c.at.ok]), { ok: true });
    await c.restart();
    assert.ok(await until(async () => (await c.t.rules()).length === 0, 2000), "a new worker leaves no rules");
  } finally { await closeAll(c, before); }
});

test("gate_needs_chrome", () => {
  assert.throws(() => findChrome({}, ["/no/such/chrome"]), /Google Chrome is needed for the gate's tests and was not found/);
  assert.throws(() => findChrome({ ADE_TEST_CHROME: "/no/such/chrome" }), /ADE_TEST_CHROME=\/no\/such\/chrome/);
});

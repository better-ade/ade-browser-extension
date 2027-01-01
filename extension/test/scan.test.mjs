// story BX1, AC7: no dynamic code, one door for CDP, and the popup shows page-made text as text
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPopup, popupModel, render } from "../popup.js";
import { fakeDocument, findAll, texts } from "./fakes.mjs";

const EXT = fileURLToPath(new URL("..", import.meta.url));

// the files Chrome loads: everything under extension/ except the tests and (story BX11) the store's listing and pictures
function shipped() {
  const out = [];
  (function walk(rel) {
    for (const e of readdirSync(path.join(EXT, rel), { withFileTypes: true })) {
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) { if (r !== "test" && r !== "store") walk(r); } else out.push(r);
    }
  })("");
  return out.sort();
}

// the body of `function <name>(` in src, found by matching braces (the shipped code keeps braces out of strings)
function bodyOf(src, name) {
  const m = new RegExp("function\\s+" + name + "\\s*\\(").exec(src);
  assert.ok(m, "function " + name + " exists");
  let i = src.indexOf("{", m.index);
  const start = i;
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return [start, i];
  }
  assert.fail("function " + name + " never closes");
}

test("no_dynamic_code_and_one_cdp_door", async (t) => {
  const files = shipped();
  await t.test("the shipped files are the expected ones", () => {
    assert.deepEqual(files, ["background.js", "cdp-policy.js", "gate.js", "icons/icon128.png", "icons/icon16.png", "icons/icon48.png",
      "manifest.json", "package.json", "popup.html", "popup.js", "read.js", "show.js", "sites.js"].concat("act.js").sort());
  });
  await t.test("no dynamic code and no remote script", () => {
    const banned = [
      [/\beval\b/, "eval"], [/\bnew\s+Function\b/, "new Function"], [/\bFunction\s*\(/, "Function("],
      [/innerHTML/, "innerHTML"], [/outerHTML/, "outerHTML"], [/insertAdjacentHTML/, "insertAdjacentHTML"],
      [/document\s*\.\s*write/, "document.write"], [/createContextualFragment/, "createContextualFragment"],
      [/srcdoc/i, "srcdoc"], [/DOMParser/, "DOMParser"], [/importScripts/, "importScripts"],
      [/\bimport\s*\(/, "a dynamic import"], [/https?:\/\//, "a URL"], [/["'`]\/\//, "a protocol-relative URL"],
      [/set(Timeout|Interval)\s*\(\s*["'`]/, "a timer given a string"], [/\bwasm\b|WebAssembly/i, "WebAssembly"],
      [/from\s+["'][^"']*test\//, "an import from test/"],
    ];
    // every file but the icons, which are pictures (story BX11), is read as text
    for (const f of files.filter((x) => !/^icons\/icon[0-9]+\.png$/.test(x))) {
      const src = readFileSync(path.join(EXT, f), "utf8");
      for (const [re, what] of banned) assert.ok(!re.test(src), `${what} in extension/${f}`);
    }
    // the popup page runs one local module and nothing inline
    const html = readFileSync(path.join(EXT, "popup.html"), "utf8");
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    assert.deepEqual(scripts, ['<script type="module" src="popup.js">']);
    assert.ok(/<script type="module" src="popup.js"><\/script>/.test(html), "the script tag is empty");
    assert.ok(!/\son[a-z]+\s*=/i.test(html), "no inline event handler");
    for (const f of files.filter((x) => x.endsWith(".js"))) {
      const src = readFileSync(path.join(EXT, f), "utf8");
      for (const m of src.matchAll(/\bimport\b[^;]*?from\s+["']([^"']+)["']/g)) {
        assert.ok(/^\.\/[a-z-]+\.js$/.test(m[1]), `extension/${f} imports only shipped files: ${m[1]}`);
      }
    }
  });
  await t.test("one door for CDP", () => {
    const js = Object.fromEntries(files.filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(path.join(EXT, f), "utf8")]));
    const count = (re) => Object.values(js).reduce((n, s) => n + (s.match(re) || []).length, 0);
    assert.equal(count(/sendCommand/g), 1, "sendCommand occurs once in extension/");
    assert.equal(count(/\.attach\b/g), 1, ".attach occurs once in extension/");
    // every mention of the debugger API is a plain chrome.debugger.<member>: no alias, no brackets, no debugger statement
    for (const [f, src] of Object.entries(js)) {
      for (const m of src.matchAll(/\bdebugger\b/g)) {
        const around = src.slice(Math.max(0, m.index - 7), m.index + 40);
        assert.ok(/^chrome\.debugger\.(attach|detach|sendCommand|onDetach\.addListener|onEvent\.addListener)\b/.test(around),
          `extension/${f}: a debugger use other than chrome.debugger.<attach|detach|sendCommand|onDetach|onEvent>: ${around}`);
      }
      assert.ok(!/\bchrome\s*\[/.test(src), `extension/${f}: chrome[...]`);
      assert.ok(!/\bReflect\b|\bglobalThis\s*\[|\bself\s*\[/.test(src), `extension/${f}: an indirect lookup`);
    }
    const bg = js["background.js"];
    const send = bg.indexOf("chrome.debugger.sendCommand");
    const [cdpStart, cdpEnd] = bodyOf(bg, "cdp");
    assert.ok(send > cdpStart && send < cdpEnd, "chrome.debugger.sendCommand is in cdp");
    assert.ok(/checkCdp\(/.test(bg.slice(cdpStart, send)), "cdp checks the policy before it sends");
    const attach = bg.indexOf("chrome.debugger.attach");
    const [shareStart, shareEnd] = bodyOf(bg, "share");
    assert.ok(attach > shareStart && attach < shareEnd, "chrome.debugger.attach is in share");
  });
  await t.test("a folder name like <img onerror=x> shows as text in the popup", async () => {
    const hostile = { folder: "<img onerror=x>", hub: "0123456789ab", hubName: "<b>hub</b>", code: '"><script>alert(1)</script>' };
    const model = popupModel({ shared: null, waiting: [hostile] });
    assert.equal(model.items[0].folder, hostile.folder, "the model keeps the text as it is");
    assert.equal(model.items[0].label, "Share this tab with <img onerror=x>");
    const doc = fakeDocument();
    const root = doc.createElement("main");
    render(doc, root, model, { share() {}, stop() {} });
    assert.deepEqual(doc.created.map((e) => e.tagName).filter((n) => !["MAIN", "BUTTON", "SPAN", "P", "DIV", "H1", "UL", "LI"].includes(n)), []);
    const button = findAll(root, "button")[0];
    assert.ok(button.textContent.includes("<img onerror=x>"));
    assert.ok(button.textContent.includes("<b>hub</b>"));
    assert.ok(button.textContent.includes(hostile.code));
    // the shared view too
    const doc2 = fakeDocument();
    const root2 = doc2.createElement("main");
    render(doc2, root2, popupModel({ shared: { folder: hostile.folder, hub: hostile.hub, hubName: hostile.hubName, code: hostile.code }, waiting: [] }), { share() {}, stop() {} });
    assert.ok(texts(root2).some((s) => s.includes("<img onerror=x>")));
    assert.deepEqual(doc2.created.filter((e) => e.tagName === "IMG" || e.tagName === "SCRIPT"), []);
    // and end to end, from a background answer
    const chrome = { runtime: { sendMessage: async () => ({ shared: null, waiting: [hostile] }) }, tabs: { query: async () => [{ id: 7 }] } };
    const doc3 = fakeDocument();
    const root3 = doc3.createElement("main");
    await createPopup({ chrome, document: doc3, root: root3 });
    assert.ok(root3.textContent.includes("<img onerror=x>"));
    assert.deepEqual(doc3.created.filter((e) => e.tagName === "IMG" || e.tagName === "SCRIPT"), []);
  });
});

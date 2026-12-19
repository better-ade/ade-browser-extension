// The sites the person allowed (story BX2): one list of exact origins for each folder of each hub, kept in
// chrome.storage.local under "<hub id>|<folder>". Only the popup changes a list; the service worker checks it.

// the origin of an http or https address, or null for anything else (chrome:, file:, data:, javascript:, about: ...)
export function originOf(url) {
  if (typeof url !== "string") return null;
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  return u.origin;
}

function text(v) { return typeof v === "string" && v.length > 0 && v.length <= 512; }

// a hub id never holds "|", so no two (hub, folder) pairs share a key
function keyOf(hub, folder) {
  if (!text(hub) || !text(folder) || hub.includes("|")) return null;
  return hub + "|" + folder;
}

// an origin exactly as originOf gives it: no path, no other spelling, nothing that reads as a wildcard
function isOrigin(o) { return typeof o === "string" && !o.includes("*") && originOf(o) === o; }

export function createSites(storage) {
  let queue = Promise.resolve();
  // reads and writes run one after another, so two changes at once both land
  function inTurn(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }
  async function read(key) {
    const got = await storage.get(key);
    const list = got && Object.prototype.hasOwnProperty.call(got, key) ? got[key] : null;
    return Array.isArray(list) ? list.filter(isOrigin) : [];
  }
  function list(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve([]);
    return inTurn(() => read(key));
  }
  async function allowed(hub, folder, origin) {
    if (!isOrigin(origin)) return false;
    return (await list(hub, folder)).includes(origin);
  }
  function add(hub, folder, origin) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    if (!isOrigin(origin)) return Promise.reject(new Error("only http and https sites can be allowed"));
    return inTurn(async () => {
      const now = await read(key);
      if (!now.includes(origin)) await storage.set({ [key]: [...now, origin] });
    });
  }
  function remove(hub, folder, origin) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    if (!isOrigin(origin)) return Promise.reject(new Error("only http and https sites can be removed"));
    return inTurn(async () => {
      const now = await read(key);
      const left = now.filter((o) => o !== origin);
      if (left.length === now.length) return;
      if (left.length === 0) await storage.remove(key);
      else await storage.set({ [key]: left });
    });
  }
  return Object.freeze({ list, allowed, add, remove });
}

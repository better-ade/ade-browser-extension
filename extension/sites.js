// The sites the person allowed (story BX2): one list of exact origins for each folder of each hub, kept in
// chrome.storage.local under "<hub id>|<folder>". Only the popup changes a list; the service worker checks it.
// Story BX17: the folder's "any site" switch, under "|any|<hub id>|<folder>" (no list key starts with "|"), off unless it
// holds true; while on, every http and https origin is allowed for that folder, and the list is kept as it is.

// Story BX19: the folder's "automation mode" switch, under "|auto|<hub id>|<folder>", read the same way; while on, any
// http or https origin is allowed too. Switched off, it reads as off even when storage could not remove it.

// Story BX16: "always allow" (trust), under "|trust|<hub id>|<folder>", and the hold that Stop puts on a trusted folder,
// under "|hold|<hub id>|<folder>"; both are on only while they hold true. Trust allows no site. Switched off, or held, a
// folder reads so from that call on, even when storage could not take it.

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
  const stopped = new Set();   // automation keys switched off here, until storage has taken it
  const distrusted = new Set();   // story BX16: trust switched off here, until storage has taken it
  const holding = new Set();      // and folders held here, until then
  // reads and writes run one after another, so two changes at once both land
  function inTurn(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }
  const own = (got, key) => (got && Object.prototype.hasOwnProperty.call(got, key) ? got[key] : null);
  const listIn = (got, key) => { const v = own(got, key); return Array.isArray(v) ? v.filter(isOrigin) : []; };
  const read = async (key) => listIn(await storage.get(key), key);
  const flag = (key) => "|any|" + key;
  const autoFlag = (key) => "|auto|" + key;
  const autoOn = (got, key) => !stopped.has(key) && own(got, autoFlag(key)) === true;
  function list(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve([]);
    return inTurn(() => read(key));
  }
  function anySite(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve(false);
    return inTurn(async () => own(await storage.get(flag(key)), flag(key)) === true);
  }
  function setAnySite(hub, folder, on) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    if (typeof on !== "boolean") return Promise.reject(new Error("any site is switched on or off"));
    return inTurn(() => (on ? storage.set({ [flag(key)]: true }) : storage.remove(flag(key))));
  }
  function automation(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve(false);
    return inTurn(async () => autoOn(await storage.get(autoFlag(key)), key));
  }
  function setAutomation(hub, folder, on) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    if (typeof on !== "boolean") return Promise.reject(new Error("automation mode is switched on or off"));
    if (!on) stopped.add(key);   // at once, ahead of the queue's writes
    return inTurn(async () => {
      if (on) {
        await storage.set({ [autoFlag(key)]: true });
      } else {
        try { await storage.remove(autoFlag(key)); } catch (e) { await storage.set({ [autoFlag(key)]: false }); }
      }
      stopped.delete(key);
    });
  }
  // every folder whose automation switch is on, whether or not a session is waiting for it
  function automating() {
    return inTurn(async () => {
      const got = await storage.get(null);
      return Object.keys(got || {}).filter((k) => k.startsWith("|auto|")).map((k) => k.slice("|auto|".length))
        .filter((k) => k.includes("|") && autoOn(got, k))
        .map((k) => ({ hub: k.slice(0, k.indexOf("|")), folder: k.slice(k.indexOf("|") + 1) }));
    });
  }
  // story BX16: one read for both, so a change can't land between them
  const trustFlag = (key) => "|trust|" + key;
  const holdFlag = (key) => "|hold|" + key;
  const trustIn = (got, key) => ({ trusted: !distrusted.has(key) && own(got, trustFlag(key)) === true,
    held: holding.has(key) || own(got, holdFlag(key)) === true });
  function trust(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve({ trusted: false, held: false });
    return inTurn(async () => trustIn(await storage.get([trustFlag(key), holdFlag(key)]), key));
  }
  // either way the hold ends
  function setTrust(hub, folder, on) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    if (typeof on !== "boolean") return Promise.reject(new Error("always allow is switched on or off"));
    if (!on) distrusted.add(key);   // at once, ahead of the queue's writes
    return inTurn(async () => {
      if (on) {
        await storage.set({ [trustFlag(key)]: true, [holdFlag(key)]: false });
      } else {
        try { await storage.remove([trustFlag(key), holdFlag(key)]); }
        catch (e) { await storage.set({ [trustFlag(key)]: false, [holdFlag(key)]: false }); }
      }
      distrusted.delete(key);
      holding.delete(key);
    });
  }
  // held from this call on; kept only for a trusted folder
  function hold(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.resolve();
    holding.add(key);
    return inTurn(async () => {
      const got = await storage.get(trustFlag(key));
      if (trustIn(got, key).trusted) await storage.set({ [holdFlag(key)]: true });
      holding.delete(key);
    });
  }
  function resume(hub, folder) {
    const key = keyOf(hub, folder);
    if (key === null) return Promise.reject(new Error("no list for that folder"));
    return inTurn(async () => {
      if (own(await storage.get(holdFlag(key)), holdFlag(key)) !== null) {
        try { await storage.remove(holdFlag(key)); } catch (e) { await storage.set({ [holdFlag(key)]: false }); }
      }
      holding.delete(key);
    });
  }
  // every trusted folder, whether or not a session is waiting for it
  function trusting() {
    return inTurn(async () => {
      const got = await storage.get(null);
      return Object.keys(got || {}).filter((k) => k.startsWith("|trust|")).map((k) => k.slice("|trust|".length))
        .filter((k) => k.includes("|") && trustIn(got, k).trusted)
        .map((k) => ({ hub: k.slice(0, k.indexOf("|")), folder: k.slice(k.indexOf("|") + 1), held: trustIn(got, k).held }));
    });
  }
  // any http or https site, by either switch: the gate then has no rules
  async function open(hub, folder) {
    return (await anySite(hub, folder)) || automation(hub, folder);
  }
  // one read for the switches and the list, so a change can't land between them
  async function allowed(hub, folder, origin) {
    const key = keyOf(hub, folder);
    if (key === null || !isOrigin(origin)) return false;
    return inTurn(async () => {
      const got = await storage.get([flag(key), autoFlag(key), key]);
      return own(got, flag(key)) === true || autoOn(got, key) || listIn(got, key).includes(origin);
    });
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
  return Object.freeze({ list, allowed, add, remove, anySite, setAnySite, automation, setAutomation, automating, open,
    trust, setTrust, hold, resume, trusting });
}

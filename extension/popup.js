// ADE Browser's popup (story BX1): one button per folder whose agent session is waiting, or the shared folder and Stop.
// Folder and hub names come from the host: they go in through textContent only, never as markup.
// Story BX2: a folder shares only a site on its list; the popup offers Allow for the tab's site, lists the shared folder's
// sites each with Remove, says that the tab can open only those (story BX12), and says when the shared tab is paused off its list.
// Story BX15: on a site not on the list yet, one press allows it and shares the tab.
// Story BX17: each folder's "any site" switch, off unless the person turned it on, said plainly while it is on.
// Story BX16: each folder's "always allow" switch, off unless the person turned it on; Resume while Stop holds the folder.
// Story BX23: a button that lets the group the agent's own tabs are in have its name, an optional permission.
import { originOf } from "./sites.js";

const NAMING = Object.freeze({ permissions: ["tabGroups"] });

function str(v) { return typeof v === "string" ? v : ""; }
function origins(v) { return Array.isArray(v) ? v.filter((o) => typeof o === "string") : []; }

// story BX19
function autoLabel(on, folder) { return (on ? "Turn off" : "Turn on") + " automation mode for " + folder; }
function autoWarning(folder) {
  return "Automation mode is on for " + folder + ": the agent opens and uses its own tabs on any website, signed in as you, "
    + "without asking. It does not stop when you are away. Stop ends it.";
}

// story BX16
function trustView(e) {
  return { trusted: e.trusted === true, held: e.trusted === true && e.held === true,
    trustLabel: (e.trusted === true ? "Stop always allowing " : "Always allow ") + e.folder, resume: "Resume " + e.folder };
}
function trustWarning(e) {
  return e.folder + " is always allowed: any agent session of that folder gets its own tab, with no click and no code to check, "
    + "signed in as you on its sites." + (e.automation === true ? " With automation mode on too, it also does while you are away." : "") + (e.held ? " You stopped it: no tab opens until you press Resume." : "");
}

// tabOrigin: the origin of the tab the person clicked from (activeTab), or null
export function popupModel(state, tabOrigin = null) {
  const s = state && typeof state === "object" ? state : {};
  const sh = s.shared && typeof s.shared === "object" && typeof s.shared.folder === "string" ? s.shared : null;
  let shared = null;
  if (sh) {
    const origin = typeof sh.origin === "string" ? sh.origin : null;
    const paused = sh.paused === true;
    shared = {
      folder: sh.folder, hub: str(sh.hub), hubName: str(sh.hubName) || str(sh.hub), code: str(sh.code),
      line: "Shared with " + sh.folder,
      origin, paused, pausedLine: paused ? "Paused: " + (origin || "this page") + " is not on the list for " + sh.folder : "",
      anySite: sh.anySite === true,
      automation: sh.automation === true,
      autoLabel: autoLabel(sh.automation === true, sh.folder),
      ...trustView(sh),
      anyLabel: (sh.anySite === true ? "Turn off any site for " : "Allow any site for ") + sh.folder,
      only: sh.anySite === true || sh.automation === true ? "" : "This tab can open only these sites. Stop to go elsewhere.",
      allow: paused && origin ? "Allow " + origin + " for " + sh.folder : "",
      sites: origins(sh.sites).map((o) => ({ origin: o, label: "Remove " + o })),
    };
  }
  const here = typeof tabOrigin === "string" ? tabOrigin : null;
  const list = !shared && Array.isArray(s.waiting) ? s.waiting : [];
  const items = list.filter((e) => e && typeof e.folder === "string" && typeof e.hub === "string" && typeof e.code === "string")
    .map((e) => {
      const anySite = e.anySite === true;
      // story BX19: while automating, a share adds no site to the list
      const allowed = here !== null && (anySite || e.automation === true || origins(e.sites).includes(here));
      return { folder: e.folder, hub: e.hub, hubName: str(e.hubName) || str(e.hub), code: e.code,
        label: "Share this tab with " + e.folder,
        automation: e.automation === true, autoLabel: autoLabel(e.automation === true, e.folder),
        ...trustView(e),
        anySite, anyLabel: (anySite ? "Turn off any site for " : "Allow any site for ") + e.folder,
        allowed, allow: here !== null && !allowed ? "Allow " + here + " for " + e.folder + " and share this tab" : "" };
    });
  // on for a folder with no button above: it can still be switched off
  const shown = (e) => (shared && shared.hub === e.hub && shared.folder === e.folder)
    || items.some((i) => i.hub === e.hub && i.folder === e.folder);
  const others = (Array.isArray(s.automating) ? s.automating : [])
    .filter((e) => e && typeof e.folder === "string" && typeof e.hub === "string" && !shown(e))
    .map((e) => ({ folder: e.folder, hub: e.hub, label: autoLabel(true, e.folder) }));
  const trusting = (Array.isArray(s.trusting) ? s.trusting : [])
    .filter((e) => e && typeof e.folder === "string" && typeof e.hub === "string" && !shown(e))
    .map((e) => ({ folder: e.folder, hub: e.hub, ...trustView({ ...e, trusted: true }) }));
  // story BX16: the tab being opened for a folder that is always allowed, and why the last one was not shared
  const named = (e) => (e && typeof e === "object" && typeof e.folder === "string"
    ? e.folder + " (" + (str(e.hubName) || str(e.hub)) + ")" : "");
  const opening = !shared && named(s.opening) ? "Opening a tab for " + named(s.opening) + "." : "";
  const failed = named(s.failed) ? "No tab was shared with " + named(s.failed) + ": " + str(s.failed.error) + "." : "";
  const openingOf = opening ? { hub: str(s.opening.hub), folder: s.opening.folder } : null;
  // story BX23: only where a folder may open tabs of its own, and the name is not allowed yet
  const opens = [...(shared ? [shared] : []), ...items, ...trusting].some((e) => e.trusted || e.automation) || others.length > 0;
  const nameGroup = s.canName === true && opens ? "Name the agent's tab group ADE" : "";
  return { shared, items, others, trusting, opening, openingOf, failed, nameGroup, origin: here, error: str(s.error) };
}

export function render(doc, root, model, actions) {
  const el = (tag, value) => { const e = doc.createElement(tag); if (value !== undefined) e.textContent = value; return e; };
  const parts = [el("h1", "ADE Browser")];
  // story BX16: the switch, under its warning while it is on, and Resume while Stop holds the folder (a share by hand of a
  // held folder has ended the hold)
  function trustSwitch(e, hubName) {
    const button = (label, press) => {
      const b = el("button");
      b.append(el("span", label), ...(hubName ? [el("span", "Hub: " + hubName)] : []));
      b.addEventListener("click", press);
      return b;
    };
    return [...(e.trusted ? [el("p", trustWarning(e))] : []),
      ...(e.held && hubName ? [button(e.resume, () => actions.resume(e.hub, e.folder))] : []),
      button(e.trustLabel, () => actions.trust(e.hub, e.folder, !e.trusted))];
  }
  // it names the folder it was drawn for: by the press that opening or share may have ended (story BX16)
  const stopButton = (of) => {
    const stop = el("button", "Stop");
    stop.addEventListener("click", () => actions.stop(of.hub, of.folder));
    return stop;
  };
  if (model.opening) parts.push(el("p", model.opening), stopButton(model.openingOf));
  if (model.failed) parts.push(el("p", model.failed));
  if (model.shared) {
    const sh = model.shared;
    parts.push(el("p", sh.line));
    if (sh.hubName) parts.push(el("p", "Hub: " + sh.hubName));
    if (sh.origin) parts.push(el("p", "Site: " + sh.origin));
    if (sh.paused) parts.push(el("p", sh.pausedLine));
    if (sh.allow) {
      const allow = el("button", sh.allow);
      allow.addEventListener("click", () => actions.allow(sh.hub, sh.folder, sh.origin));
      parts.push(allow);
    }
    if (sh.anySite) parts.push(el("p", "Any site is on: this tab can open any website, including ones you are signed in to."));
    if (sh.sites.length) {
      const ul = el("ul");
      for (const site of sh.sites) {
        const remove = el("button", site.label);
        remove.addEventListener("click", () => actions.remove(sh.hub, sh.folder, site.origin));
        const li = el("li");
        li.append(remove);
        ul.append(li);
      }
      parts.push(el("p", "Sites allowed for " + sh.folder + ":"), ul);
      if (sh.only) parts.push(el("p", sh.only));
    }
    const any = el("button", sh.anyLabel);
    any.addEventListener("click", () => actions.anySite(sh.hub, sh.folder, !sh.anySite));
    parts.push(any);
    if (sh.automation) parts.push(el("p", autoWarning(sh.folder)));
    const auto = el("button", sh.autoLabel);
    auto.addEventListener("click", () => actions.automation(sh.hub, sh.folder, !sh.automation));
    parts.push(auto, ...trustSwitch(sh, ""));
    parts.push(stopButton(sh));
  } else if (model.items.length) {
    parts.push(el("p", model.origin ? "This tab: " + model.origin : "Only http and https sites can be shared."));
    for (const item of model.items) {
      const b = el("button");
      if (item.allowed) {
        b.append(el("span", item.label), el("span", "Hub: " + item.hubName), el("span", "Code: " + item.code));
        b.addEventListener("click", () => actions.share(item));
      } else if (item.allow) {
        b.append(el("span", item.allow), el("span", "Hub: " + item.hubName), el("span", "Code: " + item.code));
        b.addEventListener("click", () => actions.allowAndShare(item, model.origin));
      } else {   // not a site that can be allowed: shown, but it does nothing
        b.append(el("span", item.label), el("span", "Hub: " + item.hubName), el("span", "Code: " + item.code));
        b.setAttribute("disabled", "");
      }
      parts.push(b);
    }
    parts.push(el("p", "Check that the code matches the one in the agent's message."));
    // story BX17: after the share buttons, one switch for each folder; on a tab that can't be shared, only to turn it off
    const switches = model.items.filter((item) => model.origin || item.anySite);
    for (const item of switches) {
      const b = el("button");
      b.append(el("span", item.anyLabel), el("span", "Hub: " + item.hubName));
      b.addEventListener("click", () => actions.anySite(item.hub, item.folder, !item.anySite));
      if (item.anySite) parts.push(el("p", "Any site is on for " + item.folder + " (" + item.hubName + ")."));
      parts.push(b);
    }
    if (switches.length) parts.push(el("p", "Any site lets that agent open and act on every website in the shared tab, including ones you are signed in to. It stays on until you turn it off."));
    // story BX19: the automation switch, shown like the any-site one
    for (const item of model.items) {
      const b = el("button");
      b.append(el("span", item.autoLabel), el("span", "Hub: " + item.hubName));
      b.addEventListener("click", () => actions.automation(item.hub, item.folder, !item.automation));
      if (item.automation) parts.push(el("p", autoWarning(item.folder)));
      parts.push(b);
    }
    // like "any site", not offered on a page that can't be shared, except to turn off or resume one that is on
    for (const item of model.items) if (model.origin || item.trusted) parts.push(...trustSwitch(item, item.hubName));
  } else {
    parts.push(el("p", "No agent session is waiting for a tab."));
  }
  for (const other of model.others || []) {
    const b = el("button");
    b.append(el("span", other.label), el("span", "Hub: " + other.hub));
    b.addEventListener("click", () => actions.automation(other.hub, other.folder, false));
    parts.push(el("p", autoWarning(other.folder)), b);
  }
  for (const e of model.trusting || []) parts.push(...trustSwitch(e, e.hub));
  if (model.nameGroup) {
    const b = el("button", model.nameGroup);
    b.addEventListener("click", () => actions.nameGroup());
    parts.push(el("p", "Tabs the agent opens are in a tab group. To give it a name and a colour, your browser asks you first."), b);
  }
  if (model.error) parts.push(el("p", model.error));
  root.replaceChildren(...parts);
}

export async function createPopup({ chrome, document, root }) {
  let error = "";
  async function ask(msg) { try { return await chrome.runtime.sendMessage(msg); } catch (e) { return undefined; } }
  // the tab the person clicked from; activeTab, granted by the click, gives its url
  async function activeTab() {
    try { const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); return tab; } catch (e) { return undefined; }
  }
  // story BX23: a browser that can name a tab group and has not been allowed to yet
  async function canName() {
    try { return !(await chrome.permissions.contains(NAMING)); } catch (e) { return false; }
  }
  async function refresh() {
    const [state, tab, name] = await Promise.all([ask({ type: "state" }), activeTab(), canName()]);
    const model = popupModel({ ...(state && typeof state === "object" ? state : {}), canName: name, error }, originOf(tab && tab.url));
    render(document, root, model, { share: onShare, stop: onStop, allow: onAllow, allowAndShare: onAllowAndShare, remove: onRemove, anySite: onAnySite, automation: onAutomation,
      trust: onTrust, resume: onResume, nameGroup: onNameGroup });
  }
  // shown: the origin the pressed button named (story BX15); a tab that has left it is not shared
  async function onShare(item, shown = null) {
    error = "";
    const tab = await activeTab();
    if (shown !== null && originOf(tab && tab.url) !== shown) {
      error = "the tab moved to another site; it was not shared";
      return refresh();
    }
    const r = await ask({ type: "share", tabId: tab && tab.id, folder: item.folder, hub: item.hub, code: item.code });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "the tab was not shared";
    await refresh();
  }
  // story BX2: the origin sent is the one the person saw on the button
  async function onAllow(hub, folder, origin) {
    error = "";
    const r = await ask({ type: "allow", hub, folder, origin });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "the site was not allowed";
    await refresh();
  }
  // story BX15: a site that was not allowed shares nothing; the share is checked again by the background, as any share is
  async function onAllowAndShare(item, origin) {
    error = "";
    const r = await ask({ type: "allow", hub: item.hub, folder: item.folder, origin });
    if (r && r.ok) return onShare(item, origin);
    error = (r && typeof r.error === "string" && r.error) || "the site was not allowed";
    await refresh();
  }
  async function onRemove(hub, folder, origin) {
    error = "";
    const r = await ask({ type: "remove", hub, folder, origin });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "the site was not removed";
    await refresh();
  }
  // story BX17: `on` is what the pressed button said
  async function onAnySite(hub, folder, on) {
    error = "";
    const r = await ask({ type: "any_site", hub, folder, on });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "any site was not changed";
    await refresh();
  }
  // story BX19: `on` is what the pressed button said
  async function onAutomation(hub, folder, on) {
    error = "";
    const r = await ask({ type: "automation", hub, folder, on });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "automation mode was not changed";
    await refresh();
  }
  // story BX16: `on` is what the pressed button said
  async function onTrust(hub, folder, on) {
    error = "";
    const r = await ask({ type: "trust", hub, folder, on });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "always allow was not changed";
    await refresh();
  }
  async function onResume(hub, folder) {
    error = "";
    const r = await ask({ type: "resume", hub, folder });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "the folder was not resumed";
    await refresh();
  }
  // the press itself must ask; the background hears of the answer from the browser
  async function onNameGroup() {
    error = "";
    try { await chrome.permissions.request(NAMING); } catch (e) { error = "the browser did not allow the group's name"; }
    await refresh();
  }
  async function onStop(hub, folder) {
    error = "";
    await ask({ type: "stop", hub, folder });
    await refresh();
  }
  await refresh();
  return { refresh };
}

// in the popup page; under node (the tests) there is no document
if (typeof document === "object" && document && typeof chrome === "object" && chrome && chrome.runtime) {
  const root = document.getElementById("app");
  if (root) createPopup({ chrome, document, root });
}

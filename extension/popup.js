// ADE Browser's popup (story BX1): one button per folder whose agent session is waiting, or the shared folder and Stop.
// Folder and hub names come from the host: they go in through textContent only, never as markup.
function str(v) { return typeof v === "string" ? v : ""; }

export function popupModel(state) {
  const s = state && typeof state === "object" ? state : {};
  const sh = s.shared && typeof s.shared === "object" && typeof s.shared.folder === "string" ? s.shared : null;
  const shared = sh ? { folder: sh.folder, hubName: str(sh.hubName), code: str(sh.code), line: "Shared with " + sh.folder } : null;
  const list = !shared && Array.isArray(s.waiting) ? s.waiting : [];
  const items = list.filter((e) => e && typeof e.folder === "string" && typeof e.hub === "string" && typeof e.code === "string")
    .map((e) => ({ folder: e.folder, hub: e.hub, hubName: str(e.hubName), code: e.code, label: "Share this tab with " + e.folder }));
  return { shared, items, error: str(s.error) };
}

export function render(doc, root, model, actions) {
  const el = (tag, value) => { const e = doc.createElement(tag); if (value !== undefined) e.textContent = value; return e; };
  const parts = [el("h1", "ADE Browser")];
  if (model.shared) {
    parts.push(el("p", model.shared.line));
    if (model.shared.hubName) parts.push(el("p", "Hub: " + model.shared.hubName));
    const stop = el("button", "Stop");
    stop.addEventListener("click", () => actions.stop());
    parts.push(stop);
  } else if (model.items.length) {
    for (const item of model.items) {
      const b = el("button");
      b.append(el("span", item.label), el("span", "Hub: " + item.hubName), el("span", "Code: " + item.code));
      b.addEventListener("click", () => actions.share(item));
      parts.push(b);
    }
    parts.push(el("p", "Check that the code matches the one in the agent's message."));
  } else {
    parts.push(el("p", "No agent session is waiting for a tab."));
  }
  if (model.error) parts.push(el("p", model.error));
  root.replaceChildren(...parts);
}

export async function createPopup({ chrome, document, root }) {
  let error = "";
  async function ask(msg) { try { return await chrome.runtime.sendMessage(msg); } catch (e) { return undefined; } }
  async function refresh() {
    const state = await ask({ type: "state" });
    render(document, root, popupModel({ ...(state && typeof state === "object" ? state : {}), error }), { share: onShare, stop: onStop });
  }
  async function onShare(item) {
    error = "";
    let tab;
    try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (e) { tab = undefined; }
    const r = await ask({ type: "share", tabId: tab && tab.id, folder: item.folder, hub: item.hub, code: item.code });
    if (!r || !r.ok) error = (r && typeof r.error === "string" && r.error) || "the tab was not shared";
    await refresh();
  }
  async function onStop() {
    error = "";
    await ask({ type: "stop" });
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

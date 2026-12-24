// Read only the active chat header and route. Draft IDs are local to this client.
function readChatContext(root = document, url = location) {
  const project = root.querySelector('button[aria-label^="New thread in "]');
  const title = project?.closest("ol")?.querySelector("h2")?.textContent.trim();
  const route = url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname;
  const parts = route.split(/[?#]/)[0].split("/").slice(1);
  if (!title || parts.length !== 2 || !parts[1]) return null;
  let environment, id;
  try { [environment, id] = parts.map(decodeURIComponent); }
  catch { return null; }
  return {
    project: project.ariaLabel.slice("New thread in ".length),
    title,
    environmentId: environment === "draft" ? null : environment,
    threadId: environment === "draft" ? null : id,
    draftId: environment === "draft" ? id : null,
  };
}

// Virtualized rows can reappear on scroll. This event describes rendering, not delivery.
let context;
let visibleRows = new Set();
function updateChat() {
  const next = readChatContext();
  if (JSON.stringify(next) !== JSON.stringify(context)) {
    context = next;
    window.dispatchEvent(new CustomEvent("t3:context", {detail: context}));
  }
  const rows = new Set(document.querySelectorAll("[data-message-id][data-message-role]"));
  for (const row of rows) {
    if (!context || visibleRows.has(row)) continue;
    const {messageId, messageRole} = row.dataset;
    window.dispatchEvent(new CustomEvent("t3:message-rendered", {
      detail: {context, messageId, role: messageRole},
    }));
  }
  visibleRows = rows;
}

let pending = false;
function scheduleChatUpdate() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    updateChat();
  });
}

window.addEventListener("hashchange", scheduleChatUpdate);
const chatMarkers = 'ol, h2, [data-message-role], button[aria-label^="New thread in "]';
new MutationObserver(records => {
  for (const record of records) {
    if (record.type === "attributes" || record.target.parentElement?.closest("h2") ||
        record.target.matches?.("h2")) return scheduleChatUpdate();
    for (const node of [...record.addedNodes, ...record.removedNodes]) {
      if (node.matches?.(chatMarkers) || node.querySelector?.(chatMarkers)) return scheduleChatUpdate();
    }
  }
}).observe(document.body, {
  childList: true, subtree: true, characterData: true, attributes: true,
  attributeFilter: ["data-message-role", "data-message-id", "aria-label"],
});
scheduleChatUpdate();

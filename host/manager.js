// This host owns all privileged controls. No installed source runs in the renderer.
async function request(action, args = {}) {
  const response = await fetch("http://" + address + "/", {
    method:"POST", credentials:"omit", redirect:"error",
    headers:{"X-Plugin-Host":key, "Content-Type":"application/json"},
    body:JSON.stringify({action,...args}),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}

const puzzle = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h5V4a2.5 2.5 0 0 1 5 0v2h5v5h1a2.5 2.5 0 0 1 0 5h-1v5h-5v-1a2.5 2.5 0 0 0-5 0v1H4v-5h1a2.5 2.5 0 1 0 0-5H4Z"/></svg>`;
const dialog = document.createElement("section");
dialog.id = "plugin-manager";
dialog.innerHTML = `<style>
#plugin-manager{align-self:center;width:min(100%,760px);padding:24px;overflow:auto;min-height:0;font-size:13px;line-height:1.55}
[data-plugins-open]>header+div,[data-plugins-open]>header>nav{display:none!important}
[data-plugins-open]>header>div:last-child>button:not(:last-child){display:none}
[data-plugins-open]>header::before{content:"Settings  /  Plugins";font-weight:500}
[data-plugin-link] button[aria-current=page]{background:var(--secondary)}
#plugin-manager :is(header,form,footer){display:flex;gap:10px;align-items:center}
#plugin-manager header{font-size:19px;font-weight:600}
#plugin-manager button{cursor:pointer;border-radius:8px;padding:6px 11px;background:var(--secondary);color:var(--secondary-foreground)}
#plugin-manager button:hover{filter:brightness(.89)}
#plugin-manager button:disabled{opacity:.5;cursor:wait}
#plugin-manager .primary{background:#107665;color:white}
#plugin-manager .remove{color:var(--destructive);margin-left:auto}
#plugin-manager input[type=url]{border:1px solid var(--border);border-radius:8px;padding:7px 10px;min-width:0;flex:1}
#plugin-manager label{display:flex;align-items:center;justify-content:space-between;padding:14px 0;border-block:1px solid var(--border);margin:16px 0;cursor:pointer}
#plugin-manager input[type=checkbox]{accent-color:#107665;width:17px;height:17px}
#plugin-manager :is(p,small){display:block;color:var(--muted-foreground);margin:6px 0 12px;overflow-wrap:anywhere}
#plugin-manager article{border-top:1px solid var(--border);padding-top:16px;margin-top:16px}
#plugin-manager details{margin:12px 0;overflow-wrap:anywhere}
#plugin-manager summary{cursor:pointer;font-weight:550}
#plugin-manager strong{font-size:15px;overflow-wrap:anywhere}
#plugin-manager em{float:right;font-style:normal;font-size:12px;background:var(--secondary);border-radius:20px;padding:2px 10px}
#plugin-manager em.active{color:#0d9477;background:#14b89321}
#plugin-manager output{display:block;margin-top:10px;color:var(--muted-foreground)}
#plugin-manager .warn{color:var(--destructive)}
</style>
<header>${puzzle} Plugins</header>
<p>Experimental window · New plugins stay off until you approve their access.</p>
<label>Show Plugins beside Usage<input type="checkbox" id="show-plugins-icon"></label>
<form><input type="url" required placeholder="GitHub repository or direct HTTPS .zip URL" aria-label="Plugin URL"><button class="primary">Install</button></form>
<output aria-live="polite"></output><section></section>
<footer style="margin-top:20px"><button id="refresh-plugins">Refresh</button><button id="disable-plugins">Disable all</button></footer>`;
const showIcon = dialog.querySelector("#show-plugins-icon");
showIcon.checked = localStorage.getItem("t3.plugins.showIcon") !== "false";
showIcon.onchange = () => {
  localStorage.setItem("t3.plugins.showIcon",String(showIcon.checked));
  mountPlugins();
};
const list = dialog.querySelector("section");
const status = dialog.querySelector("output");
const form = dialog.querySelector("form");
let active = "";
let busy = false;
let pendingCount = 0;
let installed = [];
const seenKey = "t3.plugins.reviewed.v1";
let reviewed;
try {
  const saved = JSON.parse(localStorage.getItem(seenKey) ?? "[]");
  reviewed = new Set(Array.isArray(saved) ? saved.filter(item => typeof item === "string") : []);
} catch {
  reviewed = new Set();
}

function updateBadge(button) {
  const number = button.querySelector("[data-plugin-count]");
  const text = pendingCount ? String(pendingCount) : "";
  if (number.textContent !== text) number.textContent = text;
  number.hidden = !pendingCount;
  button.title = pendingCount ? `Plugins · ${pendingCount} awaiting review` : "Plugins";
  button.setAttribute("aria-label",button.title);
}

function updatePending(items) {
  installed = items;
  const hashes = new Set(items.map(item=>item.hash).filter(Boolean));
  for (const hash of reviewed) if (!hashes.has(hash)) reviewed.delete(hash);
  for (const item of items) if (item.running) reviewed.add(item.hash);
  localStorage.setItem(seenKey,JSON.stringify([...reviewed]));
  pendingCount = items.filter(item=>item.hash && !reviewed.has(item.hash)).length;
  document.querySelectorAll("[data-plugin-link] button").forEach(updateBadge);
}
const layoutStyle = document.createElement("style");
document.head.append(layoutStyle);

function element(parent, tag, text, className = "") {
  const child = document.createElement(tag);
  child.textContent = text;
  child.className = className;
  parent.append(child);
  return child;
}

function review(card, item) {
  const panel = element(card,"details","");
  element(panel,"summary","Permissions and file integrity");
  for (const [scope,reasons] of Object.entries(item.manifest.permissions)) {
    element(panel,"b",scope+" — "+descriptions[scope]);
    for (const reason of reasons) element(panel,"div","Author’s reason: " + reason);
  }
  if (!item.manifest.permissions["native.execute"])
    element(panel,"small","No message text, titles, settings, files, network or direct UI access.");
  element(panel,"small","SHA-256 · "+item.hash);
  return panel;
}

function renderCard(item) {
  const card = element(list,"article","");
  const {id,hash,running,manifest} = item;
  const badge = element(card,"em",running ? "Running" : hash && !reviewed.has(hash) ? "New · Off" : "Off",running ? "active" : "");
  element(card,"strong",manifest?.name ?? id);
  if (manifest) element(card,"small","Package ID · "+id);
  if (item.error) element(card,"p",item.error,"warn");
  if (!manifest) return;
  const native = !!manifest.permissions["native.execute"];
  if (native) {
    element(card,"p","UNRESTRICTED · "+descriptions["native.execute"],"warn");
    element(card,"p","One launch only. Start with ./start.sh --native "+id+". Disabling cannot undo changes or guarantee all processes stop.");
  }
  element(card,"p",manifest.version+" · "+manifest.description);
  const panel = review(card,item);
  panel.ontoggle = () => {
    if (!panel.open || reviewed.has(hash)) return;
    reviewed.add(hash);
    badge.textContent = "Off";
    updatePending(installed);
  };
  const actions = element(card,"footer","");
  const toggle = element(actions,"button",running ? "Disable" : "Review & enable","primary");
  toggle.onclick = () => {
    if (running) return refresh("disable",{id,hash});
    const confirm = native ? "Run unrestricted code" : "Approve & enable";
    if (toggle.textContent === confirm && panel.open) return refresh(native?"enableNative":"enable",{id,hash});
    panel.open = true;
    toggle.textContent = confirm;
    toggle.scrollIntoView({block:"nearest"});
  };
  const remove = element(actions,"button","Uninstall","remove");
  remove.onclick = () => {
    if (remove.textContent === "Confirm uninstall") return refresh("remove",{id,hash});
    remove.textContent = "Confirm uninstall";
    element(card,"small","Stops this plugin and moves its folder to a hidden recovery folder.");
  };
}

function setActive(items) {
  updatePending(items);
  const css = items.filter(item=>item.running && item.css).map(item=>item.css).join("\n");
  if (layoutStyle.textContent !== css) layoutStyle.textContent = css;
  setSidebarViews(items.flatMap(item=>(item.views??[]).map(view=>({hash:item.hash,running:item.running,view}))));
  applyPlaceholderIfChanged(items.find(item=>item.placeholder)?.placeholder);
  const signature = items.filter(item=>item.running && item.manifest.permissions["usage.read"]).map(item=>item.hash).join(",");
  if (signature === active) return;
  active = signature;
  resetPrices();
}

async function refresh(action="list", args={}) {
  if (busy) return;
  busy = true;
  status.textContent = action === "install" ? "Downloading and validating…" : "Checking plugins…";
  form.querySelector("button").disabled = true;
  try {
    const items = await request(action,args);
    setActive(items);
    if (action === "install") form.reset();
    status.textContent = items.filter(p=>p.running).length+" running · "+items.length+" installed";
    list.replaceChildren();
    items.forEach(renderCard);
  } catch (error) {
    status.textContent = error.message === "Failed to fetch" ? "Local companion offline." : error.message;
  } finally {
    busy = false;
    form.querySelector("button").disabled = false;
  }
}

form.onsubmit = event => {
  event.preventDefault();
  refresh("install",{url:form.querySelector("input").value.trim()});
};
dialog.querySelector("#refresh-plugins").onclick = () => refresh();
dialog.querySelector("#disable-plugins").onclick = () => refresh("disableAll");
let opening = false;
function openPlugins() {
  opening = true;
  if (!document.querySelector('[data-settings-section="/settings/maintenance"]')) {
    document.querySelector('button[aria-label="Settings"]')?.click();
  }
  mountPlugins();
}

function closePlugins() {
  opening = false;
  dialog.parentElement?.removeAttribute("data-plugins-open");
  dialog.remove();
  document.querySelector('[data-plugin-link="settings"] button')?.removeAttribute("aria-current");
}
document.addEventListener("click",event=>{
  if (event.target.closest?.("[data-settings-section]")) closePlugins();
},true);
window.addEventListener("hashchange",()=>{
  if (!location.hash.includes("/settings")) closePlugins();
});

function mountPlugins() {
  if (!showIcon.checked) document.querySelector('[data-plugin-link="main"]')?.remove();
  for (const [selector,settings] of [['button[aria-label="Usage"]',false],['[data-settings-section="/settings/maintenance"]',true]]) {
    if (!settings && !showIcon.checked) continue;
    const anchor = document.querySelector(selector);
    const row = anchor?.closest("li");
    if (!row || row.nextElementSibling?.hasAttribute("data-plugin-link")) continue;
    const entry = row.cloneNode(false);
    entry.removeAttribute("id");
    entry.setAttribute("data-plugin-link",settings ? "settings" : "main");
    const button = document.createElement("button");
    button.className = anchor.className;
    button.title = "Plugins";
    button.setAttribute("aria-label","Plugins");
    button.innerHTML = puzzle + (settings ? "<span>Plugins</span>" : "");
    button.style.position = "relative";
    const count = element(button,"span","");
    count.setAttribute("data-plugin-count","");
    count.setAttribute("aria-hidden","true");
    count.style.cssText = "position:absolute;top:1px;right:1px;min-width:15px;height:15px;padding:0 3px;border-radius:99px;background:#dc2626;color:white;font:700 10px/15px system-ui;text-align:center;pointer-events:none;box-shadow:0 0 0 1px var(--background)";
    updateBadge(button);
    button.onclick = openPlugins;
    entry.append(button);
    row.after(entry);
  }
  if (!opening) return;
  const nav = document.querySelector('[data-plugin-link="settings"] button');
  const area = document.querySelector('[aria-label="Settings content"]') ??
    document.querySelector('[aria-label="Settings breadcrumb"]')?.closest("header")?.parentElement;
  if (!area || !nav) return;
  opening = false;
  area.setAttribute("data-plugins-open","");
  area.append(dialog);
  nav.setAttribute("aria-current","page");
  refresh();
}

let pendingMount;
new MutationObserver(() => {
  pendingMount ??= requestAnimationFrame(()=>{pendingMount=null;mountPlugins();});
}).observe(document.body,{subtree:true,childList:true});
mountPlugins();
async function syncRegistry() {
  if (busy) return;
  try {
    const items = await request("list");
    const previous = installed.map(p=>p.hash+String(p.running)).join(",");
    setActive(items);
    if (dialog.isConnected && previous !== items.map(p=>p.hash+String(p.running)).join(",")) await refresh();
  } catch {
    layoutStyle.textContent = "";
    setSidebarViews([]);
    applyPlaceholderIfChanged();
    if (active) { active = ""; resetPrices(); }
  }
}
setInterval(syncRegistry,5000);
queueMicrotask(syncRegistry);

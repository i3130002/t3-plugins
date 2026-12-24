// The host owns the DOM. Only validated colors and metric names come from guests.
const sidebarStyle = document.createElement("style");
sidebarStyle.textContent = `
[data-t3-view]{--teal:#14b89a;--amber:#ec9e31;--rose:#eb6473;--slate:#8796ac;
  font:500 11px/1.45 system-ui;font-variant-numeric:tabular-nums;letter-spacing:0;box-sizing:border-box}
[data-t3-view] .t3-dot{background:var(--tone);width:7px;height:7px;border-radius:50%;flex:none;display:inline-block}
[data-t3-view=pulse]{display:flex;gap:10px;align-items:center;padding:2px 8px 5px 22px;
  color:var(--muted-foreground);white-space:nowrap;overflow:hidden}
[data-t3-view=pulse] b{color:var(--foreground);font-weight:650}
[data-t3-view=pulse] span:last-child{color:inherit}
[data-t3-view=badge]{position:absolute;top:50%;right:7px;transform:translateY(-50%);display:flex;
  align-items:center;gap:5px;padding:2px 7px;border-radius:30px;z-index:2;white-space:nowrap;
  background:color-mix(in srgb,var(--tone) 13%,transparent);color:var(--foreground)}
[data-t3-status]:has(>[data-t3-view=badge]){position:relative;padding-right:var(--badge-space,32px)}
[data-t3-view=dashboard]{margin:9px 10px 12px;padding:13px;color:var(--foreground);border-radius:14px;
  background:linear-gradient(135deg,color-mix(in srgb,var(--tone) 10%,transparent),transparent);
  border:1px solid color-mix(in srgb,var(--tone) 28%,transparent)}
[data-t3-view=dashboard] header,[data-t3-view=dashboard] div{display:flex;align-items:center;justify-content:space-between;gap:5px}
[data-t3-view=dashboard] header{font-weight:650;font-size:13px;margin-bottom:8px}
[data-t3-view=dashboard] strong{font-size:23px;font-weight:620;letter-spacing:-.6px}
[data-t3-view=dashboard] div{margin-top:7px}
[data-t3-view=dashboard] span{color:var(--muted-foreground)}
[data-t3-view=dashboard] aside{background:color-mix(in srgb,currentColor 10%,transparent);border-radius:5px;height:5px;overflow:hidden;margin:6px 0 12px}
[data-t3-view=dashboard] i{display:block;height:100%;background:var(--tone);border-radius:5px;transition:width .55s ease}
@media(prefers-reduced-motion:no-preference){
  [data-t3-view=dashboard],[data-t3-view=pulse]{animation:t3-reveal .35s ease-out}
  @keyframes t3-reveal{from{opacity:0;translate:0 -4px}to{opacity:1;translate:0 0}}
}
`;
document.head.append(sidebarStyle);

const views = new Map();
function setSidebarViews(items) {
  const next = items.filter(item=>item.running && item.view);
  const signature = next.map(item=>item.hash).join(",");
  if (signature === sidebarStyle.dataset.signature) return;
  sidebarStyle.dataset.signature = signature;
  views.clear();
  for (const {view} of next) if (!views.has(view.scope)) views.set(view.scope,view);
  document.querySelectorAll("[data-t3-view]").forEach(node=>node.remove());
  schedulePrices();
}

function activity(row) {
  const state = row.dataset.t3Status;
  if (["working","preparing","running"].includes(state)) return "running";
  if (["approval","input","action","request","waiting","limited"].includes(state)) return "attention";
  if (["failed","error"].includes(state)) return "failed";
  return "idle";
}

function slot(parent, name, color) {
  let box = parent.querySelector(`:scope > [data-t3-view="${name}"]`);
  if (!box) {
    box = document.createElement("div");
    box.dataset.t3View = name;
    if (name === "dashboard") parent.prepend(box);
    else parent.append(box);
  }
  box.style.setProperty("--tone", "var(--"+color+")");
  return box;
}

function renderPulse(view, header, rows) {
  const parent = header.parentElement;
  if (!rows?.length || header.ariaExpanded === "false") {
    parent.querySelector(':scope > [data-t3-view="pulse"]')?.remove();
    return;
  }
  const running = rows.filter(row=>activity(row)==="running").length;
  const agents = running + rows.reduce((n,row)=>n+Number(row.dataset.t3Agents || 0),0);
  const attention = rows.filter(row=>["attention","failed"].includes(activity(row))).length;
  const box = slot(parent,"pulse",running ? view.accent : "slate");
  const summary = {running:[running,"running"],agents:[agents,agents===1?"agent":"agents"],attention:[attention,"waiting"]};
  const key = [running,agents,attention].join(":");
  if (box.dataset.counts === key) return;
  box.dataset.counts = key;
  box.title = "Visible threads · Agents include running subagents";
  box.replaceChildren();
  element(box,"i","","t3-dot");
  for (const metric of view.metrics) {
    const [value,label] = summary[metric];
    const cell = element(box,"span","");
    element(cell,"b",String(value));
    cell.append(" "+label);
  }
}

function renderBadge(view, row) {
  const state = activity(row);
  const cost = threadCosts.get(row.dataset.sidebarRow)?.["ui.sidebar.thread"];
  const box = slot(row,"badge",view.colors[state]);
  const text = cost?.priced ? (cost.missing ? "~" : "")+"$"+cost.usd.toFixed(cost.usd<0.1?3:2) : "";
  if (box.dataset.price !== text) {
    box.dataset.price = text;
    box.replaceChildren();
    element(box,"i","","t3-dot");
    if (text) box.append(text);
    row.style.setProperty("--badge-space",box.offsetWidth+14+"px");
  }
  box.title = state+" · "+(text ? (cost.missing?"Partial estimate":"Estimated cost") : "No loaded cost");
}

function renderDashboard(view, viewport, cost) {
  const box = slot(viewport,"dashboard",view.accent);
  const key = JSON.stringify(cost) ?? "empty";
  if (box.dataset.snapshot === key) return;
  box.dataset.snapshot = key;
  box.replaceChildren();
  element(box,"header","Usage Dashboard");
  if (!cost?.priced) return element(box,"span","Waiting for priced turns");
  const input = cost.input + cost.read + cost.write;
  const hit = input && cost.cacheKnown ? cost.read/input*100 : null;
  const line = (label,value) => {
    const row = element(box,"div","");
    element(row,"span",label);
    element(row,"b",value);
  };
  element(box,"strong","$"+cost.usd.toFixed(4));
  element(box,"span",cost.missing?"  partial":"  estimated");
  line("Cache hits",hit == null ? "Unknown" : hit.toFixed(1)+"%");
  const bar = element(element(box,"aside",""),"i","");
  bar.style.width = (hit ?? 0)+"%";
  const metrics = {input:["Input tokens",input.toLocaleString()],output:["Output tokens",cost.output.toLocaleString()],
    savings:[cost.savings<0?"Cache premium":"Cache savings","$"+Math.abs(cost.savings).toFixed(4)]};
  for (const name of view.metrics) line(...metrics[name]);
  box.title = "OpenRouter base rates · "+catalog.date+" · "+cost.priced+" priced turns";
}

function updateSidebars(costs) {
  if (!views.size) return;
  const pulse = views.get("ui.sidebar.project");
  const badges = views.get("ui.sidebar.thread");
  const dashboard = views.get("ui.sidebar.right");
  const groups = new Map();
  for (const row of document.querySelectorAll("[data-sidebar-row][data-t3-status]")) {
    if (badges) renderBadge(badges,row);
    const key = row.dataset.sidebarParent;
    if (!key) continue;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(row);
  }
  if (pulse) for (const header of document.querySelectorAll("[data-project-folder]")) {
    renderPulse(pulse,header,groups.get(header.dataset.sidebarRow));
  }
  if (dashboard) for (const card of document.querySelectorAll("[data-thread-details-card]")) {
    const viewport = card.querySelector('[data-slot="scroll-area-viewport"]');
    if (viewport) renderDashboard(dashboard,viewport,costs?.["ui.sidebar.right"]);
  }
}

const sidebarTargets = "[data-t3-status],[data-project-folder],[data-thread-details-card],[data-slot=scroll-area-viewport]";
new MutationObserver(records=>{
  if (!views.size) return;
  for (const change of records) {
    if (change.type==="attributes") return schedulePrices();
    for (const node of [...change.addedNodes,...change.removedNodes]) {
      if (node.matches?.(sidebarTargets) || node.querySelector?.(sidebarTargets)) return schedulePrices();
    }
  }
}).observe(document.body,{subtree:true,childList:true,attributes:true,
  attributeFilter:["data-t3-status","data-t3-agents","data-sidebar-parent","data-sidebar-row","aria-expanded"]});

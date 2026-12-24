// TurnCost · per-response and thread estimates for T3 Code.
// OpenRouter quotes USD per token. Only use unambiguous model matches.
let catalog = {date: "", prices: Object.create(null)};
fetch("/prices.json", {credentials: "omit", redirect: "error"})
  .then(response => response.ok ? response.json() : null)
  .then(data => {
    if (!data || typeof data !== "object" || !data.prices || typeof data.prices !== "object") return;
    const prices = Object.create(null);
    for (const [id, rates] of Object.entries(data.prices)) {
      if (id !== "__proto__" && rates && typeof rates === "object") prices[id] = rates;
    }
    catalog = {date: typeof data.date === "string" ? data.date : "", prices};
    resetPrices();
  })
  .catch(() => console.warn("Price catalog unavailable"));

function safeDecode(part) {
  try { return decodeURIComponent(part ?? ""); }
  catch { return part ?? ""; }
}

function ratesFor(model, prices) {
  if (!model) return null;
  if (Object.hasOwn(prices, model)) return prices[model];
  const matches = Object.keys(prices).filter(id => id.endsWith("/" + model));
  return matches.length === 1 ? prices[matches[0]] : null;
}

function pricingRow(turn) {
    const usage = turn.turnTokenUsage;
    if (usage?.usageStatus !== "complete" || usage.localCommand || turn.promptDropped) return null;
    const models = usage?.models ?? [];
    const rates = ratesFor(models[0] ?? turn.model, catalog.prices);
    const {inputTokens, outputTokens, cachedInputTokens: read = 0, cacheCreationTokens: write = 0} = usage ?? {};
    const counts = [inputTokens - read - write, read, write, outputTokens];
    const keys = ["prompt", "input_cache_read", "input_cache_write", "completion"];
    if (models.length > 1 || !rates || counts.some(n=>!Number.isSafeInteger(n)||n<0)) return null;
    const values = keys.map((k,i)=>Number(rates[k] ?? (counts[i] ? NaN : 0)));
    if (values.some(n=>!Number.isFinite(n)||n<0)) return null;
    return {counts,rates:values};
}

function estimate(turns, priced) {
  const total = {usd: 0, priced: 0, missing: 0, incomplete: 0, input: 0, read: 0, write: 0,
    output: 0, reasoning: 0, reported: 0, cacheKnown: true,
    inputUsd: 0, readUsd: 0, writeUsd: 0, outputUsd: 0, reasoningUsd: 0, savings: 0};
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (usage?.localCommand || turn.promptDropped) continue;
    if (usage?.usageStatus !== "complete") {
      total.incomplete++;
      total.missing++;
      continue;
    }
    const models = usage?.models ?? [];
    const rates = ratesFor(models[0] ?? turn.model, catalog.prices);
    const {inputTokens, outputTokens, cachedInputTokens: read = 0, cacheCreationTokens: write = 0} = usage ?? {};
    const counts = [inputTokens - read - write, read, write, outputTokens];
    const amounts = priced.get(turn.id);
    if (!amounts || models.length > 1 || !rates ||
        counts.some(n => !Number.isSafeInteger(n) || n < 0) ||
        amounts.some(n => !Number.isFinite(n) || n < 0)) {
      total.missing++;
      continue;
    }
    total.usd += amounts.reduce((sum, amount) => sum + amount, 0);
    total.inputUsd += amounts[0];
    total.readUsd += amounts[1];
    total.writeUsd += amounts[2];
    total.outputUsd += amounts[3];
    // Compare with billing the same reads and writes as fresh input.
    if (read + write) total.savings += (read + write) * Number(rates.prompt) - amounts[1] - amounts[2];
    total.priced++;
    total.input += counts[0];
    total.read += read;
    total.write += write;
    total.output += outputTokens;
    if (usage.cachedInputTokens == null) total.cacheKnown = false;
    if (usage.reasoningTokens != null) {
      total.reasoning += usage.reasoningTokens;
      if (outputTokens) total.reasoningUsd += amounts[3] * usage.reasoningTokens / outputTokens;
      total.reported++;
    }
  }
  return total;
}

// A turn may stream several progress messages. Charge it only at its last response.
function responseGroups({messages, nodes, attempts, providerTurns}) {
  const byNode = new Map(nodes.map(node => [node.id, node.providerTurnId]));
  const runs = new Map(attempts.map(attempt => [attempt.id, attempt.runId]));
  const byTurn = new Map();
  const byRun = new Map();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    const turnId = byNode.get(message.nodeId);
    if (turnId) byTurn.set(turnId, message.id);
    if (message.runId) byRun.set(message.runId, message.id);
  }
  const groups = new Map();
  for (const turn of providerTurns) {
    const id = byTurn.get(turn.id) ?? byRun.get(runs.get(turn.runAttemptId));
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(turn);
  }
  return groups;
}

function details(cost, scope) {
  tip.replaceChildren();
  if (!cost.priced) {
    tip.textContent = scope + " · Waiting for usage or a matching rate";
    return;
  }
  const money = value => "$" + value.toFixed(6);
  const row = (kind, ...cells) => {
    const line = document.createElement("div");
    line.className = kind;
    for (const value of cells) {
      const cell = document.createElement("span");
      cell.textContent = value.toLocaleString();
      line.append(cell);
    }
    tip.append(line);
  };
  const input = cost.input + cost.read + cost.write;
  const hit = input && cost.cacheKnown ? (100 * cost.read / input).toFixed(1) + "%" : "unknown";
  row("heading", cost.plugin + " · " + scope, "Tokens", "Est. USD");
  row("item", "Uncached input", cost.input, money(cost.inputUsd));
  row("item", "Cache reads", cost.read, money(cost.readUsd));
  row("item", "Cache writes", cost.write, money(cost.writeUsd));
  row("item", "Output", cost.output, money(cost.outputUsd));
  const partial = cost.reported < cost.priced ? " (partial)" : "";
  if (cost.reported) row("subset", "↳ Reasoning" + partial, cost.reasoning, money(cost.reasoningUsd));
  else row("note", "Reasoning split unavailable");
  row("total", cost.missing ? "Partial total" : "Total", input + cost.output, money(cost.usd));
  if (Number.isFinite(cost.savings) && (cost.read || cost.write)) {
    row("compare", "Without caching", "", money(cost.usd + cost.savings));
    row(cost.savings >= 0 ? "saved" : "extra", "Cache impact", hit + " hit",
      (cost.savings >= 0 ? "−" : "+") + money(Math.abs(cost.savings)));
  }
  row("note", `${cost.priced} priced · ${cost.incomplete} incomplete · ${cost.missing - cost.incomplete} unpriced`);
  row("note", "Input spans all model calls, including context and tool results.");
  row("note", `OpenRouter base rates · ${catalog.date} · No tool fees or tiers`);
  row("note", "Missing cache counts assumed zero. Output includes reasoning.");
}

const modelSelector = "[data-chat-provider-model-picker-label]";
const replySelector = '[data-message-role="assistant"],[data-timeline-row-kind="assistant-meta"]';
const timestampSelector = "div.flex.tabular-nums > p.tabular-nums:last-child";
const costStyle = document.createElement("style");
costStyle.textContent = `
  .t3-price {display:block;width:fit-content;max-width:100%;white-space:nowrap;
    font:500 11px/15px system-ui;font-variant-numeric:tabular-nums;cursor:help;
    color:color-mix(in srgb,currentColor 70%,#14b8a6);letter-spacing:.01em}
  .t3-price:hover {color:#0d9488}
  ${modelSelector}:has(.t3-price) {padding-block:0!important;line-height:14px;text-box:normal}
  ${modelSelector} .t3-price {margin:0;font-size:10px;line-height:12px}
  #t3-cost-tip {position:fixed;z-index:2147483647;pointer-events:none;white-space:pre-line;
    width:min(370px,97vw);padding:12px 15px;border:1px solid #ffffff24;
    background:#14242a;color:#dcf5ef;border-radius:12px;box-shadow:0 6px 24px #0003;
    font:12px/1.6 system-ui;font-variant-numeric:tabular-nums}
  #t3-cost-tip>div {display:grid;grid-template-columns:1fr auto 92px;text-align:right;padding:2px 0}
  #t3-cost-tip span:first-child {text-align:left}
  #t3-cost-tip .heading,#t3-cost-tip .total {font-weight:650;color:#91ead7}
  #t3-cost-tip .heading {border-bottom:1px solid #ffffff25;padding-bottom:6px;margin-bottom:4px}
  #t3-cost-tip .total {border-top:1px solid #ffffff25;padding-top:6px;margin-top:4px;font-size:13px}
  #t3-cost-tip .subset,#t3-cost-tip .compare {color:#aec4c9;font-size:11px}
  #t3-cost-tip .saved {color:#79e5b4;margin-bottom:6px}
  #t3-cost-tip .extra {color:#ffbf88;margin-bottom:6px}
  #t3-cost-tip .note {display:block;text-align:left;color:#adc1c6;font-size:10px;line-height:1.35}
`;
document.head.append(costStyle);
const tip = document.createElement("div");
tip.id = "t3-cost-tip";
tip.hidden = true;
document.body.append(tip);

function showDetails(event) {
  const label = event.currentTarget;
  const rect = label.getBoundingClientRect();
  details(label.cost, label.scope);
  for (const extra of label.others) element(tip,"small",extra.plugin + " · " + (extra.priced ? "$"+extra.usd.toFixed(4) : "—"),"note");
  tip.hidden = false;
  tip.style.left = Math.max(4, Math.min(rect.left, innerWidth - tip.offsetWidth - 8)) + "px";
  const top = rect.top > tip.offsetHeight + 8 ? rect.top - tip.offsetHeight - 6 : rect.bottom + 6;
  tip.style.top = Math.max(4, Math.min(top, innerHeight - tip.offsetHeight - 6)) + "px";
}

function labelCost(parent, estimates, scope, before = null) {
  const cost = estimates?.[0];
  let label = parent.querySelector(":scope > .t3-price");
  if (!cost) return label?.remove();
  if (!label) {
    label = document.createElement("span");
    label.className = "t3-price";
    label.addEventListener("mouseenter", showDetails);
    label.addEventListener("mouseleave", () => { tip.hidden = true; });
    parent.insertBefore(label, before);
  }
  const value = cost.priced ? "≈ $" + cost.usd.toFixed(4) + (cost.missing ? " · partial" : "") : "—";
  const text = (scope === "Thread" ? "Total " : "") + value;
  if (label.textContent !== text) label.textContent = text;
  label.cost = cost;
  label.others = estimates.slice(1,4);
  label.scope = scope;
}

const threadCosts = new Map();
function displayCost() {
  const path = location.hash.startsWith("#/") ? location.hash.slice(1) : location.pathname;
  const [, rawEnv, rawId] = path.split(/[?#]/)[0].split("/");
  const costs = threadCosts.get(safeDecode(rawEnv) + ":" + safeDecode(rawId));
  updateSidebars(costs);
  for (const model of document.querySelectorAll(modelSelector)) labelCost(model, costs?.total, "Thread");
  for (const row of document.querySelectorAll(replySelector)) {
    const time = row.querySelector(timestampSelector);
    if (time) labelCost(time.parentElement, costs?.responses.get(row.dataset.messageId), "Response", time);
  }
}

let frame;
function schedulePrices() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = null;
    displayCost();
  });
}

const pendingCosts = new Map();
async function calculateCosts(thread, snapshot) {
  const {turns, groups} = snapshot;
  const rows = turns.map(pricingRow);
  const results = new Map();
  const signature = active;
  for (let i=0; i<rows.length || i===0; i+=512) {
    const batch = rows.slice(i,i+512);
    const output = await request("calculate",{rows:batch.filter(Boolean)});
    if (signature !== active || pendingCosts.get(thread) !== snapshot) return;
    for (const plugin of output) {
      if (!results.has(plugin.id)) results.set(plugin.id,{...plugin,priced:new Map()});
      const priced = results.get(plugin.id).priced;
      let cursor = 0;
      batch.forEach((row,j)=>{if(row) priced.set(turns[i+j].id,plugin.amounts[cursor++]);});
    }
  }
  // One compact slot per area. Keep additional estimates in the same hover card.
  const costs = {responses:new Map()};
  for (const {id,scopes,priced} of results.values()) {
    const cost = group => ({...estimate(group,priced),plugin:id==="turncost"?"TurnCost":id});
    for (const slot of ["ui.sidebar.right","ui.sidebar.thread"]) {
      if (scopes.includes(slot) && !costs[slot]) costs[slot] = cost(turns);
    }
    if (scopes.includes("ui.composer")) (costs.total ??= []).push(cost(turns));
    if (scopes.includes("ui.message.footer")) for (const [message,group] of groups) {
      if (!costs.responses.has(message)) costs.responses.set(message,[]);
      costs.responses.get(message).push(cost(group));
    }
  }
  threadCosts.set(thread,costs);
  schedulePrices();
}

function resetPrices() {
  tip.hidden = true;
  threadCosts.clear();
  schedulePrices();
  if (active) for (const [thread, snapshot] of pendingCosts) {
    calculateCosts(thread,snapshot).catch(()=>console.warn("Pricing unavailable"));
  }
}

// Only numeric counts and public rates leave this renderer.
globalThis.onT3Usage = (environment, projection) => {
  try {
    const thread = environment + ":" + projection.thread.id;
    const previous = pendingCosts.get(thread);
    if (previous?.ref.deref() === projection.providerTurns && previous.length === projection.messages.length) return;
    const turns = projection.providerTurns.map(({id,runAttemptId,turnTokenUsage,model,promptDropped}) =>
      ({id,runAttemptId,turnTokenUsage,model,promptDropped}));
    const snapshot = {ref:new WeakRef(projection.providerTurns),length:projection.messages.length,
      turns,groups:responseGroups({...projection,providerTurns:turns})};
    pendingCosts.set(thread,snapshot);
    if (active) calculateCosts(thread,snapshot).catch(()=>console.warn("Pricing unavailable"));
  } catch { console.warn("Thread usage unavailable"); }
};
window.addEventListener("t3:context", schedulePrices);
window.addEventListener("t3:message-rendered", schedulePrices);
window.addEventListener("hashchange", schedulePrices);
window.addEventListener("scroll", () => { tip.hidden = true; }, true);
new MutationObserver(records => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      const targets = modelSelector + "," + timestampSelector;
      if (node.matches?.(targets) || node.querySelector?.(targets)) return schedulePrices();
    }
  }
}).observe(document.body, {childList: true, subtree: true});

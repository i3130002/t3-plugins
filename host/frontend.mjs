import fs from "node:fs";
import path from "node:path";

const MAX_CATALOG_BYTES = 16 * 1024 * 1024;
const RATE_KEYS = ["prompt", "input_cache_read", "input_cache_write", "completion"];
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

function singleAsset(assets, pattern, label) {
  const matches = fs.readdirSync(assets).filter(name => pattern.test(name));
  if (matches.length !== 1) throw Error("Expected exactly one " + label + " bundle.");
  return path.join(assets, matches[0]);
}

// Expose status without parsing translated row labels or reading conversation titles.
function attachSidebar(assets) {
  const file = singleAsset(assets, /^main-.*\.js$/, "sidebar");
  const source = fs.readFileSync(file, "utf8");
  const row = '"data-sidebar-parent":e.navigationParent,';
  if (source.split(row).length !== 3 || !source.includes("status:we,isWoke:Te,topStatus:Ee}=OJ(C,") ||
      !source.includes("C.runningSubagentCount")) throw Error("Unsupported sidebar build.");
  fs.writeFileSync(file, source.replaceAll(row, row +
    '"data-t3-status":we??"idle","data-t3-agents":C.runningSubagentCount??0,'));
}

function parseRate(value) {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

export function parseCatalog(raw, date = new Date().toISOString().slice(0, 10)) {
  if (typeof raw !== "string" || Buffer.byteLength(raw, "utf8") > MAX_CATALOG_BYTES) {
    throw Error("Pricing catalog too large.");
  }
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.data)) throw Error("Invalid pricing catalog.");
  const prices = Object.create(null);
  for (const entry of parsed.data) {
    if (!entry || typeof entry !== "object") continue;
    const {id, pricing} = entry;
    if (typeof id !== "string" || !id || id.length > 200 || FORBIDDEN_IDS.has(id)) continue;
    if (!pricing || typeof pricing !== "object" || Array.isArray(pricing)) continue;
    const rates = Object.create(null);
    let valid = false;
    for (const key of RATE_KEYS) {
      if (!Object.hasOwn(pricing, key) || pricing[key] == null) continue;
      const rate = parseRate(pricing[key]);
      if (rate === null) { valid = false; break; }
      rates[key] = rate;
      valid = true;
    }
    if (valid && Object.hasOwn(rates, "prompt") && Object.hasOwn(rates, "completion")) {
      prices[id] = rates;
    }
  }
  return {date, prices};
}

async function readBoundedText(response, maxBytes) {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw Error("Pricing catalog too large.");
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw Error("Pricing catalog too large.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Attach the trusted host to a freshly extracted Nightly client. */
export async function install(frontend, {fetcher = fetch} = {}) {
  // Observe the decoded thread projection in this Nightly's environment selector.
  // Refuse ambiguous matches when a future build changes the selector.
  const assets = path.join(frontend, "assets");
  attachSidebar(assets);
  const file = singleAsset(assets, /^ownerWindow-.*\.js$/, "thread selector");
  const source = fs.readFileSync(file, "utf8");
  const marker = /\{environmentId:(\w+),projection:(\w+)\}/g;
  if ([...source.matchAll(marker)].length !== 1) throw Error("Unsupported thread selector");
  const patched = source.replace(marker, "(globalThis.onT3Usage?.($1,$2),$&)");
  fs.writeFileSync(file, patched);

  // Only fetch public rates as data-only JSON. No thread identifiers or usage leave the machine.
  const response = await fetcher("https://openrouter.ai/api/v1/models", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("Pricing request failed " + response.status);
  const catalog = parseCatalog(await readBoundedText(response, MAX_CATALOG_BYTES));
  fs.writeFileSync(path.join(frontend, "prices.json"), JSON.stringify(catalog), {mode: 0o600});
  const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");
  if (!html.includes("</body>")) throw Error("Unknown frontend layout");

  fs.writeFileSync(path.join(frontend, "index.html"), html.replace("</body>", '<script src="/plugin-host.js"></script></body>'));
}

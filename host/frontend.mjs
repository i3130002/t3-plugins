import fs from "node:fs";
import path from "node:path";
import {attachHooks} from "./hooks.mjs";

const MAX_CATALOG_BYTES = 16 * 1024 * 1024;
const RATE_KEYS = ["prompt", "input_cache_read", "input_cache_write", "completion"];
const FORBIDDEN_IDS = new Set(["__proto__", "constructor", "prototype"]);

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

/** A pricing outage must not prevent the desktop or unrelated plugins from loading. */
export async function refreshPrices(frontend, fetcher = fetch) {
  const file = path.join(frontend, "prices.json");
  let catalog;
  try {
    const response = await fetcher("https://openrouter.ai/api/v1/models", {
      redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error("Pricing request failed " + response.status);
    catalog = parseCatalog(await readBoundedText(response, MAX_CATALOG_BYTES));
  } catch {
    console.warn("Pricing unavailable. Continuing without new cost estimates.");
    if (fs.existsSync(file)) return;
    catalog = {date: "", prices: {}};
  }
  fs.writeFileSync(file, JSON.stringify(catalog), {mode: 0o600});
}

/** Attach the trusted host to a freshly extracted desktop client. */
export async function install(frontend, {fetcher = fetch} = {}) {
  attachHooks(path.join(frontend, "assets"));
  await refreshPrices(frontend, fetcher);
  const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");
  if (!html.includes("</body>")) throw Error("Unknown frontend layout");

  fs.writeFileSync(path.join(frontend, "index.html"), html.replace("</body>", '<script src="/plugin-host.js"></script></body>'));
}

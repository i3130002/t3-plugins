import fs from "node:fs";
import path from "node:path";

// Expose status without parsing translated row labels or reading conversation titles.
function attachSidebar(assets) {
  const file = path.join(assets, fs.readdirSync(assets).find(name=>/^main-.*\.js$/.test(name)));
  const source = fs.readFileSync(file,"utf8");
  const row = '"data-sidebar-parent":e.navigationParent,';
  if (source.split(row).length !== 3 || !source.includes("status:we,isWoke:Te,topStatus:Ee}=OJ(C,") ||
      !source.includes("C.runningSubagentCount")) throw Error("Unsupported sidebar build.");
  fs.writeFileSync(file,source.replaceAll(row,row +
    '"data-t3-status":we??"idle","data-t3-agents":C.runningSubagentCount??0,'));
}

/** Attach the trusted host to a freshly extracted Nightly client. */
export async function install(frontend) {
  // Observe the decoded thread projection in this Nightly's environment selector.
  // Refuse ambiguous matches when a future build changes the selector.
  const assets = path.join(frontend, "assets");
  attachSidebar(assets);
  const bundle = fs.readdirSync(assets).find(name => /^ownerWindow-.*\.js$/.test(name));
  const file = path.join(assets, bundle);
  const source = fs.readFileSync(file, "utf8");
  const marker = /\{environmentId:(\w+),projection:(\w+)\}/g;
  if ([...source.matchAll(marker)].length !== 1) throw Error("Unsupported thread selector");
  const patched = source.replace(marker, "(globalThis.onT3Usage?.($1,$2),$&)");
  fs.writeFileSync(file, patched);

  // Only fetch public rates. No thread identifiers or usage leave the machine.
  const response = await fetch("https://openrouter.ai/api/v1/models", {signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw Error("Pricing request failed " + response.status);
  const {data} = await response.json();
  const prices = Object.fromEntries(data.map(({id, pricing}) => [id, pricing]));
  const catalog = {date: new Date().toISOString().slice(0, 10), prices};
  fs.writeFileSync(path.join(frontend, "prices.js"), "const catalog = " + JSON.stringify(catalog) + ";");
  const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");
  if (!html.includes("</body>")) throw Error("Unknown frontend layout");

  const scripts = ["prices", "plugin-host"].map(name => `<script src="/${name}.js"></script>`);
  fs.writeFileSync(path.join(frontend, "index.html"), html.replace("</body>", scripts.join("") + "</body>"));
}

import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {randomBytes, timingSafeEqual} from "node:crypto";
import {registry, download} from "./registry.mjs";
import {descriptions} from "./permissions.mjs";

process.chdir(import.meta.dirname + "/..");
const runtime = process.argv[3];
const frontend = runtime ? path.join(runtime, "preparing") : "frontend";
if (runtime) {
  // The IPC pipe closes even if the launcher is killed on Windows.
  process.once("disconnect", () => process.exit(0));
  process.on("exit", () => {
    const live = path.join(runtime, "frontend");
    if (fs.existsSync(live)) fs.renameSync(live, frontend);
  });
}
const plugins = registry(path.join(os.homedir(), ".t3/plugins"), ".plugin-state", process.argv[2]);
process.on("exit", () => plugins.close());
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(0));
const key = randomBytes(32).toString("hex");
const keyBuffer = Buffer.from(key, "utf8");
const origin = "t3code://app";
const MAX_BODY_BYTES = 131072;
let installing = false;

function authorized(header) {
  if (typeof header !== "string") return false;
  const candidate = Buffer.from(header, "utf8");
  return candidate.length === keyBuffer.length && timingSafeEqual(candidate, keyBuffer);
}

async function handle({action, id, hash, url, rows}) {
  if (action === "ping") return true;
  if (action === "calculate") return await plugins.calculate(rows);
  if (action === "disableAll") {
    plugins.disableAll();
    return await plugins.list();
  }
  if (action === "install") {
    if (installing) throw Error("An installation is already in progress.");
    installing = true;
    try { plugins.install(await download(url)); }
    finally { installing = false; }
  } else if (action !== "list") {
    await plugins.change(action, id, hash);
  }
  return await plugins.list();
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json");
  if (req.url !== "/" || req.headers.host !== address || (req.headers.origin && req.headers.origin !== origin)) {
    return res.writeHead(403).end();
  }
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Access-Control-Allow-Headers", "x-plugin-host,content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method !== "POST" || !authorized(req.headers["x-plugin-host"])) return res.writeHead(403).end();
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        res.writeHead(413).end(JSON.stringify({error: "Request too large."}));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    res.end(JSON.stringify(await handle(JSON.parse(body))));
  } catch (error) {
    if (!res.headersSent) {
      res.writeHead(400).end(JSON.stringify({error: error.code ? "Unable to access plugin files." : error.message}));
    }
  }
});

let address;
server.listen(0, "127.0.0.1", () => {
  address = "127.0.0.1:" + server.address().port;
  const scripts = ["manager.js", "prices-ui.js", "placeholder.js", "events.js", "sidebar.js"]
    .map(name => fs.readFileSync("host/" + name, "utf8"));
  // A whole-session crash can leave the approved directory behind until logout.
  // Only the installed desktop should clear that stale selection on its next boot.
  if (runtime) scripts.unshift(`
    request("ping").catch(() => window.desktopBridge?.restoreBundledFrontend?.());
  `);
  const bundle = `(()=>{const address="${address}",key="${key}",descriptions=${JSON.stringify(descriptions)};\n${scripts.join("\n")}\n})();`;
  const script = path.join(frontend, "plugin-host.js");
  fs.writeFileSync(script + ".tmp", bundle, {mode: 0o600});
  fs.renameSync(script + ".tmp", script);
  const now = new Date();
  fs.utimesSync(path.join(frontend, "index.html"), now, now);
  if (process.send) process.send("ready");
  else fs.writeFileSync(".plugin-state/ready-" + process.pid, "", {mode: 0o600});
  console.info("Plugin companion online");
});

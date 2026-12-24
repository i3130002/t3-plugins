import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {randomBytes} from "node:crypto";
import {registry,download} from "./registry.mjs";
import {descriptions} from "./permissions.mjs";

process.chdir(import.meta.dirname + "/..");
const plugins = registry(path.join(os.homedir(),".t3/plugins"),".plugin-state",process.argv[2]);
process.on("exit",()=>plugins.close());
for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,()=>process.exit(0));
const key = randomBytes(32).toString("hex");
const origin = "t3code://app";
let installing = false;

async function handle({action,id,hash,url,rows}) {
  if (action === "calculate") return plugins.calculate(rows);
  if (action === "disableAll") {
    for (const item of plugins.list()) if (item.running) plugins.change("disable",item.id);
    return plugins.list();
  }
  if (action === "install") {
    if (installing) throw Error("An installation is already in progress.");
    installing = true;
    try { plugins.install(await download(url)); }
    finally { installing = false; }
  } else if (action !== "list") plugins.change(action,id,hash);
  return plugins.list();
}

const server = http.createServer(async (req,res) => {
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Content-Type","application/json");
  if (req.url !== "/" || req.headers.host !== address || (req.headers.origin && req.headers.origin !== origin))
    return res.writeHead(403).end();
  res.setHeader("Access-Control-Allow-Origin",origin);
  res.setHeader("Access-Control-Allow-Headers","x-plugin-host,content-type");
  res.setHeader("Access-Control-Allow-Methods","POST");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  if (req.method !== "POST" || req.headers["x-plugin-host"] !== key) return res.writeHead(403).end();
  try {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) {
      body += chunk;
      if (body.length > 131072) throw Error("Request too large.");
    }
    res.end(JSON.stringify(await handle(JSON.parse(body))));
  } catch (error) {
    res.writeHead(400).end(JSON.stringify({error:error.code ? "Unable to access plugin files." : error.message}));
  }
});
let address;
server.listen(0,"127.0.0.1",()=>{
  address = "127.0.0.1:"+server.address().port;
  const scripts = ["manager.js","prices-ui.js","placeholder.js","events.js","sidebar.js"].map(name=>fs.readFileSync("host/"+name,"utf8"));
  const bundle = `(()=>{const address="${address}",key="${key}",descriptions=${JSON.stringify(descriptions)};\n${scripts.join("\n")}\n})();`;
  fs.writeFileSync("frontend/plugin-host.js.tmp",bundle,{mode:0o600});
  fs.renameSync("frontend/plugin-host.js.tmp","frontend/plugin-host.js");
  const now = new Date();
  fs.utimesSync("frontend/index.html",now,now);
  fs.writeFileSync(".plugin-state/ready-"+process.pid,"",{mode:0o600});
  console.info("Plugin companion online");
});

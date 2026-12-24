import fs from "node:fs";
import path from "node:path";
import {createHash, randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {getQuickJS} from "quickjs-emscripten";

const engine = await getQuickJS();
const files = ["manifest.json", "plugin.js"];
const capabilities = ["usage.read", "ui.message.footer", "ui.composer"];
const placeholderScope = "ui.composer.placeholder";
const validId = /^[a-z][a-z0-9-]{0,47}$/;

function validate(id, contents) {
  const manifest = JSON.parse(contents["manifest.json"]);
  if (!validId.test(id) || manifest.id !== id || manifest.entry !== "plugin.js")
    throw Error("Expected a matching package ID and plugin.js entry.");
  for (const key of ["name", "version", "description"]) {
    if (typeof manifest[key] !== "string" || !manifest[key].trim() || manifest[key].length > 180)
      throw Error("Invalid " + key);
  }
  const scopes = Object.keys(manifest.permissions ?? {});
  const placeholder = scopes.length === 1 && scopes[0] === placeholderScope;
  if (!placeholder && (!scopes.includes("usage.read") || scopes.length < 2)) throw Error("Expected usage and display scopes.");
  for (const scope of scopes) {
    const reasons = manifest.permissions[scope];
    if ((!placeholder && !capabilities.includes(scope)) || !Array.isArray(reasons) || !reasons.length ||
        reasons.length > 8 || reasons.some(r => typeof r !== "string" || !r.trim() || r.length > 240))
      throw Error("Unsupported permission or missing justification.");
  }
  const hash = createHash("sha256").update(JSON.stringify(files.map(k => [k, contents[k]]))).digest("hex");
  return {manifest, hash, source: contents["plugin.js"]};
}

function inspect(root, id) {
  if (typeof id !== "string" || !validId.test(id)) throw Error("Invalid folder name.");
  const dir = path.join(root, id);
  if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length !== files.length)
    throw Error("Expected only manifest.json and plugin.js in a regular directory.");
  const entries = files.map(name => {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 262144) throw Error("Invalid package file.");
    return [name, new TextDecoder("utf-8", {fatal:true, ignoreBOM:true}).decode(fs.readFileSync(file))];
  });
  return validate(id, Object.fromEntries(entries));
}

// Zero host bindings. Only bounded numeric inputs and outputs cross the VM boundary.
function sandbox(source, manifest) {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(4 * 1024 * 1024);
  runtime.setMaxStackSize(128 * 1024);
  let deadline = Infinity;
  runtime.setInterruptHandler(() => performance.now() >= deadline);
  const vm = runtime.newContext();
  function execute(code) {
    deadline = performance.now() + 40;
    const result = vm.evalCode(code);
    if (result.error) {
      result.error.dispose();
      throw Error("Plugin failed or exceeded its execution budget.");
    }
    try {
      if (vm.typeof(result.value) !== "string") throw Error("Expected pricing results.");
      return vm.getString(result.value);
    } finally { result.value.dispose(); }
  }
  function close() { vm.dispose(); runtime.dispose(); }
  try {
    if (manifest.permissions[placeholderScope]) {
      const {underline,accent} = JSON.parse(execute(source + '\n;JSON.stringify(placeholder())'));
      if (typeof underline !== "boolean" || !["black","inherit"].includes(accent)) throw Error("Invalid placeholder style.");
      return {close, placeholder:{underline,accent}};
    }
    execute(source + '\n;if(typeof price!=="function")throw Error(); "ready"');
  } catch (error) { close(); throw error; }
  return {close, calculate(rows) {
    const output = JSON.parse(execute("JSON.stringify(" + JSON.stringify(rows) + ".map(entry=>price(entry)))"));
    if (!Array.isArray(output) || output.length !== rows.length || !output.every(row =>
      Array.isArray(row) && row.length === 4 && row.every(n => Number.isFinite(n) && n >= 0 && n < 1e9)))
      throw Error("Invalid plugin output.");
    return output;
  }};
}

export function download(url) {
  if (typeof url !== "string" || /[\r\n]/.test(url) || url.length > 2048) throw Error("Invalid link.");
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-I", "host/download.py"], {timeout:60000, stdio:["pipe","pipe","ignore"]});
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("close", () => {
      try { resolve(JSON.parse(output)); }
      catch { reject(Error("Download failed. Use a public GitHub repository or direct HTTPS ZIP containing manifest.json and plugin.js.")); }
    });
    child.stdin.end(url);
  });
}

export function registry(root, state) {
  for (const dir of [root, state]) fs.mkdirSync(dir, {recursive:true, mode:0o700});
  const approvals = path.join(state, "enabled.json");
  const enabled = new Map(fs.existsSync(approvals) ? JSON.parse(fs.readFileSync(approvals)) : []);
  const running = new Map();
  const errors = new Map();
  function save() {
    fs.writeFileSync(approvals+".tmp", JSON.stringify([...enabled]), {mode:0o600});
    fs.renameSync(approvals+".tmp", approvals);
  }
  function stop(id) {
    running.get(id)?.close();
    running.delete(id);
    if (enabled.delete(id)) save();
  }
  function list() {
    const ids = fs.readdirSync(root).filter(id => !id.startsWith("."));
    for (const id of enabled.keys()) if (!ids.includes(id)) stop(id);
    return ids.map(id => {
      try {
        const {manifest, hash, source} = inspect(root,id);
        if (enabled.has(id) && enabled.get(id) !== hash) {
          stop(id);
          errors.set(id,"Files changed. Review permissions again.");
        }
        if (enabled.has(id) && !running.has(id)) running.set(id,sandbox(source,manifest));
        return {id, manifest, hash, running:running.has(id), placeholder:running.get(id)?.placeholder, error:errors.get(id)};
      } catch {
        stop(id);
        return {id, error:"Invalid or unsupported package. Disabled."};
      }
    });
  }
  function install(contents) {
    const id = JSON.parse(contents["manifest.json"]).id;
    if (typeof id !== "string") throw Error("Missing package ID.");
    validate(id,contents);
    const target = path.join(root,id);
    if (fs.existsSync(target)) throw Error("Already installed. Existing folder preserved.");
    const dir = fs.mkdtempSync(path.join(root,".install-"));
    try {
      for (const name of files) fs.writeFileSync(path.join(dir,name),contents[name],{flag:"wx",mode:0o600});
      stop(id);
      fs.renameSync(dir,target);
    } catch (error) {
      fs.rmSync(dir,{recursive:true});
      throw error;
    }
  }
  function change(action,id,hash) {
    if (action === "disable") return stop(id);
    const pkg = inspect(root,id);
    if (pkg.hash !== hash) throw Error("Files changed. Refresh before approving.");
    stop(id);
    errors.delete(id);
    if (action === "enable") {
      const vm = sandbox(pkg.source,pkg.manifest);
      running.set(id,vm);
      enabled.set(id,hash);
      save();
    } else if (action === "remove") {
      fs.renameSync(path.join(root,id),path.join(root,".removed-"+id+"-"+randomUUID()));
    } else throw Error("Unknown action.");
  }
  function calculate(rows) {
    if (!Array.isArray(rows) || rows.length > 512) throw Error("Invalid batch.");
    const clean = rows.map(({counts,rates}) => {
      for (const values of [counts,rates]) if (!Array.isArray(values) || values.length !== 4 ||
          !values.every(n=>Number.isFinite(n) && n>=0)) throw Error("Invalid pricing data.");
      return {counts,rates};
    });
    const result = [];
    for (const item of list().filter(p => p.running)) {
      try {
        const scopes = Object.keys(item.manifest.permissions);
        if (scopes.includes("usage.read")) result.push({id:item.id, scopes, amounts:running.get(item.id).calculate(clean)});
      } catch {
        stop(item.id);
        errors.set(item.id,"Plugin stopped after a runtime or output error.");
      }
    }
    return result;
  }
  return {list,install,change,calculate};
}

import fs from "node:fs";
import path from "node:path";
import {createHash, randomUUID} from "node:crypto";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  descriptions,
  expandPermissions,
  layouts,
  layoutRules,
  placeholderScope,
  slots,
  unsafeText,
  validateAmounts,
  validatePlaceholder,
  validateView,
} from "./permissions.mjs";

const files = ["manifest.json", "plugin.js"];
const validId = /^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$)[a-z][a-z0-9-]{0,47}$/;
const windows = process.platform === "win32";

/** POSIX starts owned process groups. Windows only accepts a positive process ID. */
function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (windows) child.kill("SIGKILL");
    else process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}
const MAX_FILE_BYTES = 262144;
const MAX_IPC_BYTES = 262144;
const DEFAULT_WORKER = fileURLToPath(new URL("./sandbox-worker.mjs", import.meta.url));
const DEFAULT_DOWNLOADER = fileURLToPath(new URL("./download.py", import.meta.url));

function isPlainObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validate(id, contents) {
  const raw = JSON.parse(contents["manifest.json"]);
  if (!isPlainObject(raw) || !validId.test(id) || raw.id !== id || raw.entry !== "plugin.js") {
    throw Error("Expected a matching package ID and plugin.js entry.");
  }
  for (const key of ["name", "version", "description"]) {
    if (typeof raw[key] !== "string" || !raw[key].trim() || raw[key].length > 180 || unsafeText.test(raw[key])) {
      throw Error("Invalid " + key);
    }
  }
  if (!isPlainObject(raw.permissions)) throw Error("Unsupported permission or missing justification.");
  const requested = Object.keys(raw.permissions);
  const permissions = expandPermissions(raw.permissions);
  const scopes = Object.keys(permissions);
  if (!scopes.length || (scopes.includes("native.execute") && scopes.length !== 1)) {
    throw Error("Native permission must be requested alone.");
  }
  const pricing = ["ui.message.footer", "ui.composer", "ui.sidebar.right", "ui.sidebar.thread"];
  if (scopes.includes("usage.read") !== pricing.some(s => scopes.includes(s))) {
    throw Error("Pricing requires usage and display permissions.");
  }
  const cleanPermissions = {};
  for (const scope of scopes) {
    const reasons = permissions[scope];
    if (!Object.hasOwn(descriptions, scope) || !Array.isArray(reasons) || !reasons.length ||
        reasons.length > 8 || reasons.some(r => typeof r !== "string" || !r.trim() || r.length > 240 || unsafeText.test(r))) {
      throw Error("Unsupported permission or missing justification.");
    }
    cleanPermissions[scope] = [...reasons];
  }
  // Return only validated manifest fields while hashing exact raw package files.
  const manifest = {
    id: raw.id,
    name: raw.name,
    version: raw.version,
    description: raw.description,
    entry: raw.entry,
    permissions: cleanPermissions,
  };
  const digest = createHash("sha256").update(JSON.stringify(files.map(k => [k, contents[k]])));
  if (requested.some(key => key.endsWith(".*"))) digest.update(JSON.stringify(scopes.sort()));
  const hash = digest.digest("hex");
  return {manifest, hash, source: contents["plugin.js"]};
}

function readPackageFile(file) {
  if (!fs.lstatSync(file).isFile()) throw Error("Invalid package file.");
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  const fd = fs.openSync(file, flags);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE_BYTES) {
      throw Error("Invalid package file.");
    }
    const buf = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < buf.length) {
      const read = fs.readSync(fd, buf, offset, buf.length - offset, offset);
      if (read === 0) break;
      offset += read;
    }
    if (offset > MAX_FILE_BYTES) throw Error("Invalid package file.");
    return new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(buf.subarray(0, offset));
  } finally {
    fs.closeSync(fd);
  }
}

function inspect(root, id) {
  if (typeof id !== "string" || !validId.test(id)) throw Error("Invalid folder name.");
  const dir = path.join(root, id);
  if (!fs.lstatSync(dir).isDirectory() || fs.readdirSync(dir).length !== files.length) {
    throw Error("Expected only manifest.json and plugin.js in a regular directory.");
  }
  const entries = files.map(name => [name, readPackageFile(path.join(dir, name))]);
  return validate(id, Object.fromEntries(entries));
}

function validateFeatures(raw, manifest) {
  if (!isPlainObject(raw)) throw Error("Invalid plugin output.");
  const features = {views: []};
  if (Object.keys(layouts).some(scope => Object.hasOwn(manifest.permissions, scope))) {
    features.css = layoutRules(raw.layout, manifest.permissions);
  }
  if (Object.hasOwn(manifest.permissions, placeholderScope)) {
    features.placeholder = validatePlaceholder(raw.placeholder);
  }
  const expectedSlots = Object.keys(slots).filter(slot => Object.hasOwn(manifest.permissions, slot));
  if (!Array.isArray(raw.views) || raw.views.length !== expectedSlots.length) throw Error("Invalid views.");
  for (let i = 0; i < expectedSlots.length; i++) {
    const slot = expectedSlots[i];
    const item = raw.views[i];
    if (!isPlainObject(item) || item.scope !== slot) throw Error("Invalid view.");
    const candidate = slot === "ui.sidebar.thread" ? item.colors : item;
    features.views.push(validateView(slot, candidate));
  }
  return features;
}

// Each active plugin gets a dedicated child process and independent QuickJS WASM module.
function spawnSandbox(source, manifest, options = {}) {
  const workerPath = options.workerPath ?? DEFAULT_WORKER;
  const initTimeoutMs = options.initTimeoutMs ?? 5000;
  const callTimeoutMs = options.callTimeoutMs ?? 500;
  const child = spawn(process.execPath, [workerPath], {
    detached: !windows, windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
    env: {},
  });
  let closed = false;
  let exited = false;
  let buffer = "";
  let pending = null;
  let callQueue = Promise.resolve();

  function kill() {
    if (closed) return;
    closed = true;
    if (child.pid && !exited) {
      terminate(child);
    }
  }

  function failPending(error) {
    if (!pending) return;
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    current.reject(error);
  }

  child.stdin.on("error", () => {});
  child.on("error", () => {
    exited = true;
    failPending(Error("Plugin process failed."));
  });
  child.on("exit", () => {
    exited = true;
    failPending(Error("Plugin process exited unexpectedly."));
  });
  child.stdout.on("data", chunk => {
    if (closed) return;
    buffer += chunk.toString("utf8");
    if (Buffer.byteLength(buffer, "utf8") > MAX_IPC_BYTES) {
      kill();
      failPending(Error("Plugin output too large."));
      return;
    }
    const newline = buffer.indexOf("\n");
    if (newline === -1) return;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (!pending) return;
    const current = pending;
    pending = null;
    clearTimeout(current.timer);
    try {
      const response = JSON.parse(line);
      if (!isPlainObject(response) || !response.ok) {
        current.reject(Error(typeof response?.error === "string" ? response.error : "Plugin failed."));
      } else {
        current.resolve(response);
      }
    } catch {
      kill();
      current.reject(Error("Invalid plugin response."));
    }
  });

  function sendRequest(payload, timeoutMs) {
    if (closed || exited) return Promise.reject(Error("Plugin process is not running."));
    if (pending) return Promise.reject(Error("Plugin busy."));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        kill();
        failPending(Error("Plugin failed or exceeded its execution budget."));
      }, timeoutMs);
      pending = {resolve, reject, timer};
      child.stdin.write(JSON.stringify(payload) + "\n");
    });
  }

  function call(payload, timeoutMs) {
    const run = () => sendRequest(payload, timeoutMs);
    const result = callQueue.then(run, run);
    callQueue = result.catch(() => {});
    return result;
  }

  const ready = call({type: "init", source, permissions: manifest.permissions}, initTimeoutMs)
    .then(response => {
      const features = validateFeatures(response.features, manifest);
      if (!Object.hasOwn(manifest.permissions, "usage.read")) {
        kill();
        return {...features, static: true, alive: () => true, close() {}};
      }
      return {
        ...features,
        pid: child.pid,
        alive: () => !closed && !exited,
        close: kill,
        async calculate(rows) {
          const res = await call({type: "calculate", rows}, callTimeoutMs);
          return validateAmounts(res.amounts, rows.length);
        },
      };
    })
    .catch(error => {
      kill();
      throw error;
    });

  return {ready, cancel: kill};
}

export function download(url, options = {}) {
  if (typeof url !== "string" || /[\r\n\0]/.test(url) || url.length > 2048) throw Error("Invalid link.");
  const script = options.script ?? DEFAULT_DOWNLOADER;
  const timeoutMs = options.timeoutMs ?? 60000;
  const maxOutputBytes = options.maxOutputBytes ?? 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(windows ? "python" : "python3", ["-I", "-X", "utf8", script], {
      detached: !windows, windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let settled = false;
    let exited = false;
    let output = "";
    let bytes = 0;

    function kill() {
      if (child.pid && !exited) {
        terminate(child);
      }
    }

    function fail(message = "Download failed. Use a public GitHub repository or direct HTTPS ZIP containing manifest.json and plugin.js.") {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      kill();
      reject(Error(message));
    }

    const timer = setTimeout(() => fail("Download timed out."), timeoutMs);
    child.stdin.on("error", () => {});
    child.stdout.on("data", chunk => {
      bytes += chunk.length;
      if (bytes > maxOutputBytes) return fail("Download response too large.");
      output += chunk.toString("utf8");
    });
    child.on("error", () => fail());
    child.on("close", (code, signal) => {
      exited = true;
      clearTimeout(timer);
      if (settled) return;
      if (code !== 0 || signal !== null) return fail();
      try {
        const parsed = JSON.parse(output);
        settled = true;
        resolve(parsed);
      } catch {
        fail();
      }
    });
    child.stdin.end(url);
  });
}

// The launcher passes a one-use digest after interactive terminal confirmation.
export function registry(root, state, nativeGrant = null, options = {}) {
  for (const dir of [root, state]) fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  const approvals = path.join(state, "enabled.json");
  const enabled = new Map(fs.existsSync(approvals) ? JSON.parse(fs.readFileSync(approvals, "utf8")) : []);
  const running = new Map();
  const starting = new Map();
  const errors = new Map();
  let generation = 0;
  let dirty = false;

  function save(next = enabled) {
    const tmp = approvals + ".tmp";
    try {
      fs.writeFileSync(tmp, JSON.stringify([...next]), {mode: 0o600});
      fs.renameSync(tmp, approvals);
      dirty = false;
    } catch (error) {
      try { fs.rmSync(tmp, {force: true}); } catch {}
      throw error;
    }
  }

  function flushDirty() {
    if (!dirty) return;
    try { save(enabled); } catch {}
  }

  function stopRuntime(id) {
    starting.get(id)?.cancel();
    starting.delete(id);
    running.get(id)?.close();
    running.delete(id);
  }

  function stop(id) {
    stopRuntime(id);
    if (enabled.delete(id)) {
      try {
        save(enabled);
      } catch (error) {
        dirty = true;
        errors.set(id, "Plugin stopped, but failed to save disabled state.");
        throw error;
      }
    }
  }

  function stopQuietly(id, fallbackMessage) {
    try {
      stop(id);
    } catch {
      errors.set(id, fallbackMessage ?? "Plugin stopped, but failed to save disabled state.");
    }
  }

  async function ensureSandbox(id, hash, source, manifest) {
    const existing = starting.get(id);
    if (existing) return existing.ready;
    const gen = generation;
    const pending = spawnSandbox(source, manifest, options);
    const ready = pending.ready.then(vm => {
      if (gen === generation && enabled.get(id) === hash && !running.has(id)) {
        running.set(id, vm);
        return vm;
      }
      vm.close();
      return running.get(id) ?? null;
    }).finally(() => {
      if (starting.get(id) === entry) starting.delete(id);
    });
    const entry = {ready, cancel: pending.cancel};
    starting.set(id, entry);
    return ready;
  }

  function disableAll() {
    generation++;
    for (const pending of starting.values()) pending.cancel();
    starting.clear();
    for (const vm of running.values()) vm.close();
    running.clear();
    errors.clear();
    if (enabled.size || dirty) {
      enabled.clear();
      try {
        save(enabled);
      } catch (error) {
        dirty = true;
        throw error;
      }
    }
  }

  async function list() {
    flushDirty();
    const ids = fs.readdirSync(root).filter(id => !id.startsWith(".")).sort();
    for (const id of [...enabled.keys()]) {
      if (!ids.includes(id)) stopQuietly(id);
    }
    const items = [];
    for (const id of ids) {
      try {
        const {manifest, hash, source} = inspect(root, id);
        if (enabled.has(id) && enabled.get(id) !== hash) {
          stopQuietly(id);
          errors.set(id, "Files changed. Review permissions again.");
        }
        if (manifest.permissions["native.execute"]) {
          if (enabled.has(id) || (running.has(id) && running.get(id).hash !== hash)) stopQuietly(id);
        } else {
          const current = running.get(id);
          if (current?.native) {
            stopQuietly(id);
          } else if (current && current.alive && !current.alive()) {
            stopQuietly(id);
            errors.set(id, "Plugin stopped after a runtime or output error.");
          }
          if (enabled.has(id) && !running.has(id)) {
            await ensureSandbox(id, hash, source, manifest);
          }
        }
        const vm = running.get(id);
        items.push({
          id,
          manifest,
          hash,
          running: !!vm,
          views: vm?.views,
          view: vm?.views?.[0],
          css: vm?.css,
          placeholder: vm?.placeholder,
          error: errors.get(id),
        });
      } catch {
        stopQuietly(id);
        items.push({id, error: "Invalid or unsupported package. Disabled."});
      }
    }
    return items;
  }

  function install(contents) {
    if (!isPlainObject(contents) || typeof contents["manifest.json"] !== "string" || typeof contents["plugin.js"] !== "string") {
      throw Error("Invalid package contents.");
    }
    const id = JSON.parse(contents["manifest.json"]).id;
    if (typeof id !== "string") throw Error("Missing package ID.");
    validate(id, contents);
    const target = path.join(root, id);
    try {
      fs.lstatSync(target);
      throw Error("Already installed. Existing folder preserved.");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const dir = fs.mkdtempSync(path.join(root, ".install-"));
    try {
      for (const name of files) fs.writeFileSync(path.join(dir, name), contents[name], {flag: "wx", mode: 0o600});
      stop(id);
      fs.renameSync(dir, target);
    } catch (error) {
      fs.rmSync(dir, {recursive: true, force: true});
      throw error;
    }
  }

  async function change(action, id, hash) {
    if (action === "disable") return stop(id);
    const pkg = inspect(root, id);
    if (pkg.hash !== hash) throw Error("Files changed. Refresh before approving.");
    stop(id);
    errors.delete(id);
    if (action === "enable") {
      if (pkg.manifest.permissions["native.execute"]) throw Error("Separate native approval required.");
      const gen = generation;
      const pending = spawnSandbox(pkg.source, pkg.manifest, options);
      const entry = {ready: pending.ready, cancel: pending.cancel};
      starting.set(id, entry);
      let vm;
      try {
        vm = await pending.ready;
      } finally {
        if (starting.get(id) === entry) starting.delete(id);
      }
      if (!vm || gen !== generation || running.has(id)) {
        vm?.close();
        return;
      }
      const next = new Map(enabled);
      next.set(id, hash);
      try {
        save(next);
      } catch (error) {
        vm.close();
        throw error;
      }
      enabled.set(id, hash);
      running.set(id, vm);
    } else if (action === "enableNative") {
      if (!pkg.manifest.permissions["native.execute"] || nativeGrant !== pkg.hash) {
        throw Error("Restart with node desktop.mjs --native " + id + " and approve in the terminal first.");
      }
      nativeGrant = null;
      const child = spawn(process.execPath, ["--input-type=module", "-"], {
        cwd: path.join(root, id),
        detached: !windows, windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      let closed = false;
      const session = {
        native: true,
        hash,
        close() {
          if (closed) return;
          closed = true;
          if (child.pid) {
            terminate(child);
          }
        },
      };
      running.set(id, session);
      function finished() {
        if (running.get(id) !== session) return;
        stopQuietly(id);
        errors.set(id, "Native process exited. Restart and approve again to run it.");
      }
      child.once("error", finished);
      child.once("exit", finished);
      child.stdin.on("error", finished);
      child.stdin.end(pkg.source);
    } else if (action === "remove") {
      fs.renameSync(path.join(root, id), path.join(root, ".removed-" + id + "-" + randomUUID()));
    } else {
      throw Error("Unknown action.");
    }
  }

  async function calculate(rows) {
    if (!Array.isArray(rows) || rows.length > 512) throw Error("Invalid batch.");
    const clean = rows.map(row => {
      if (!isPlainObject(row)) throw Error("Invalid pricing data.");
      const {counts, rates} = row;
      for (const values of [counts, rates]) {
        if (!Array.isArray(values) || values.length !== 4 || !values.every(n => Number.isFinite(n) && n >= 0)) {
          throw Error("Invalid pricing data.");
        }
      }
      return {counts, rates};
    });
    const result = [];
    for (const item of (await list()).filter(p => p.running)) {
      const scopes = Object.keys(item.manifest.permissions);
      if (!scopes.includes("usage.read")) continue;
      const vm = running.get(item.id);
      if (!vm) continue;
      try {
        result.push({id: item.id, scopes, amounts: await vm.calculate(clean)});
      } catch {
        if (running.get(item.id) === vm) {
          stopQuietly(item.id);
          errors.set(item.id, "Plugin stopped after a runtime or output error.");
        }
      }
    }
    return result;
  }

  return {
    list,
    install,
    change,
    disableAll,
    calculate,
    close() {
      generation++;
      for (const pending of starting.values()) pending.cancel();
      starting.clear();
      for (const vm of running.values()) vm.close();
      running.clear();
    },
  };
}

export function nativeDigest(root, id) {
  const pkg = inspect(root, id);
  if (!pkg.manifest.permissions["native.execute"]) throw Error("Not a native plugin.");
  return pkg.hash;
}

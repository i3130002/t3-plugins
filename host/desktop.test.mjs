import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {setTimeout as sleep} from "node:timers/promises";
import {pathToFileURL} from "node:url";

/** Build an ASAR with renamed chunks, reordered properties and renamed locals. */
function writeArchive(root, version, compatible = true) {
  const tree = {files: {}};
  let data = "";
  function add(name, source) {
    const parts = name.split("/");
    const leaf = parts.pop();
    let dir = tree;
    for (const part of parts) dir = dir.files[part] ??= {files: {}};
    dir.files[leaf] = {size: source.length, offset: String(data.length)};
    data += source;
  }
  const base = "apps/server/dist/client/";
  add("package.json", JSON.stringify({version}));
  add(base + "index.html", `<body>${version}</body>`);
  add(base + "assets/navigation.js", 'let {isWoke:Y, status:st,topStatus:Z}=f(obj,obj.runningSubagentCount);' +
    'const rows=[{"data-sidebar-parent":d.navigationParent,},{"data-sidebar-parent":d.navigationParent,}];');
  add(base + "assets/store.js", compatible ? "const x={ projection:p, environmentId:$a };" : "");
  const assets = tree.files.apps.files.server.files.dist.files.client.files.assets;
  const wasm = Buffer.from([0, 97, 115, 109]);
  assets.files["sample.wasm"] = {size: wasm.length, unpacked: true,
    integrity: {algorithm: "SHA256", hash: createHash("sha256").update(wasm).digest("hex")}};
  const header = JSON.stringify(tree);
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(header.length + 8, 4);
  prefix.writeUInt32LE(header.length, 12);
  const resources = process.platform === "darwin" ? "Resources" : "bin/resources";
  const archive = path.join(root, resources, process.platform === "win32" ? "server.asar" : "app.asar");
  const asset = path.join(archive + ".unpacked", base, "assets/sample.wasm");
  fs.mkdirSync(path.dirname(asset), {recursive: true});
  fs.writeFileSync(asset, wasm);
  if (process.platform === "win32") fs.writeFileSync(path.join(root, resources, "app.asar"), "desktop only");
  fs.writeFileSync(archive, Buffer.concat([prefix, Buffer.from(header + data)]));
  return asset;
}

/** Run a copy of Node as the desktop to inspect the actual launcher environment and publication. */
function fakeDesktop(cwd) {
  const executable = path.join(cwd, "bin", path.basename(process.execPath));
  fs.mkdirSync(path.dirname(executable));
  fs.copyFileSync(process.execPath, executable);
  fs.writeFileSync(path.join(cwd, "mock.mjs"), `
    import fs from 'node:fs';
    import path from 'node:path';
    global.fetch = async () => {
      fs.appendFileSync('builds', 'x');
      if (process.env.OFFLINE) throw Error('offline');
      return new Response('{"data":[]}');
    };
    if (process.execPath === process.env.FAKE_DESKTOP) {
      for (const [key, suffix] of Object.entries({HOME:'home', T3CODE_HOME:'custom', XDG_CONFIG_HOME:'config'})) {
        if (process.env[key] !== path.join(process.cwd(), suffix)) process.exit(42);
      }
      const session = process.platform === 'linux' ? path.join('runtime', fs.readdirSync('runtime')[0]) : '.local/session';
      const dir = path.join(session, 'frontend');
      const active = fs.existsSync(path.join(dir, 'plugin-host.js'));
      fs.writeFileSync('opened', active ? fs.readFileSync(path.join(dir, 'index.html')) : 'stock');
      for (let i = 0; process.env.HOLD && i < 200 && fs.existsSync(dir); i++) {
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      process.exit(0);
    }`);
  return executable;
}

/** Exercise the real installer offline, resolving already-installed dependencies from a parent directory. */
function fixture(t, channel) {
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "T3 Plugins ")));
  t.after(() => fs.rmSync(cwd, {recursive: true, force: true, maxRetries: 4}));
  for (const dir of ["home", "runtime", "host"]) fs.mkdirSync(path.join(cwd, dir));
  for (const name of ["extract.mjs", "desktop.mjs"]) fs.copyFileSync(new URL("../" + name, import.meta.url), path.join(cwd, name));
  for (const name of fs.readdirSync(import.meta.dirname).filter(n => /\.(mjs|js)$/.test(n))) {
    fs.copyFileSync(path.join(import.meta.dirname, name), path.join(cwd, "host", name));
  }
  fs.symlinkSync(path.join(import.meta.dirname, "node_modules"), path.join(cwd, "node_modules"), "junction");
  fs.writeFileSync(path.join(cwd, "host/package.json"), '{"private":true}');
  fs.writeFileSync(path.join(cwd, "host/package-lock.json"), '{"lockfileVersion":3,"packages":{"":{}}}');
  fs.cpSync(path.resolve(import.meta.dirname, "../plugins"), path.join(cwd, "plugins"), {recursive: true});
  const env = {...process.env, HOME: path.join(cwd, "home"), USERPROFILE: path.join(cwd, "home"),
    T3CODE_HOME: path.join(cwd, "custom"), APPDATA: path.join(cwd, "data"), XDG_CONFIG_HOME: path.join(cwd, "config"),
    XDG_DATA_HOME: path.join(cwd, "data"), XDG_RUNTIME_DIR: path.join(cwd, "runtime"), FAKE_DESKTOP: fakeDesktop(cwd),
    NODE_OPTIONS: `--import=${pathToFileURL(path.join(cwd, "mock.mjs"))}`, npm_config_offline: "true"};
  function run(...args) {
    const result = spawnSync(process.execPath, ["desktop.mjs", ...args], {cwd, env, encoding: "utf8", timeout: 30000});
    assert.equal(result.status, 0, result.stderr);
  }
  const read = name => fs.readFileSync(path.join(cwd, name), "utf8").trim();
  writeArchive(cwd, channel === "stable" ? "1.0.0" : "1.1.0-nightly.1");
  run("install", channel, env.FAKE_DESKTOP);
  return {cwd, env, run, read};
}

test("installed desktop reuses cache, repairs damage, upgrades and falls back on incompatible updates", t => {
  const {cwd, run, read} = fixture(t, "stable");
  const shortcut = {linux: "data/applications/t3-plugins.desktop", darwin: "home/Applications/T3 Plugins.app",
    win32: "data/Microsoft/Windows/Start Menu/Programs/T3 Plugins.lnk"};
  assert.ok(fs.existsSync(path.join(cwd, shortcut[process.platform])));
  run();
  assert.match(read("opened"), /1\.0\.0.*plugin-host/);
  run();
  assert.equal(read("builds"), "x");
  fs.unlinkSync(path.join(cwd, ".local/client-stable/assets/navigation.js"));
  run();
  assert.equal(read("builds"), "xx");
  const asset = writeArchive(cwd, "1.1.0");
  const original = fs.readFileSync(asset);
  fs.writeFileSync(asset, Buffer.alloc(original.length));
  run();
  assert.equal(read("opened"), "stock");
  fs.writeFileSync(asset, original);
  run();
  assert.deepEqual(fs.readFileSync(path.join(cwd, ".local/client-stable/assets/sample.wasm")), original);
  assert.match(read("opened"), /1\.1\.0.*plugin-host/);
  // A rebuild can change the bundle without changing the version string.
  writeArchive(cwd, "1.1.0", false);
  run();
  assert.equal(read("opened"), "stock");
  assert.equal(fs.existsSync(path.join(cwd, "custom")), false);
  assert.equal(fs.existsSync(path.join(cwd, ".local/profile")), false);
});

test("wrong channel preserves the previous selection and offline mode still loads plugins", t => {
  const {cwd, env, run, read} = fixture(t, "stable");
  const prior = read(".local/installed");
  const result = spawnSync(process.execPath, ["desktop.mjs", "install", "nightly", env.FAKE_DESKTOP], {
    cwd, env, encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Expected nightly/);
  assert.equal(read(".local/installed"), prior);
  env.OFFLINE = "1";
  run();
  assert.match(read("opened"), /plugin-host/);
  assert.deepEqual(JSON.parse(read(".local/client-stable/prices.json")).prices, {});
});

test("nightly detaches after launcher SIGKILL and opens again", async t => {
  const {cwd, env, run, read} = fixture(t, "nightly");
  const child = spawn(process.execPath, ["desktop.mjs"], {cwd, env: {...env, HOLD: "1"}, stdio: "ignore"});
  t.after(() => child.kill());
  for (let i = 0; i < 150 && !fs.existsSync(path.join(cwd, "opened")); i++) await sleep(50);
  assert.match(read("opened"), /nightly.*plugin-host/);
  const runtime = path.join(cwd, "runtime");
  const session = process.platform === "linux" ? path.join(runtime, fs.readdirSync(runtime)[0]) : path.join(cwd, ".local/session");
  const active = path.join(session, "frontend");
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  for (let i = 0; i < 60 && fs.existsSync(active); i++) await sleep(50);
  assert.equal(fs.existsSync(active), false);
  run();
  assert.match(read("opened"), /nightly.*plugin-host/);
  assert.equal(fs.existsSync(active), false);
});

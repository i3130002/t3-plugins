import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {download, registry} from "./registry.mjs";
import {install as installFrontend, parseCatalog} from "./frontend.mjs";

const pkg = Object.fromEntries(["manifest.json", "plugin.js"].map(name =>
  [name, fs.readFileSync(new URL("../plugins/turncost/" + name, import.meta.url), "utf8")]));
const rows = [{counts: [300, 600, 100, 200], rates: [8, 0.4, 10, 40]}];

function setup(t, options = {}) {
  const state = fs.mkdtempSync(path.join(import.meta.dirname, "test-"));
  // Wait for open handles from workers to close on Windows before removing the fixture.
  const root = path.join(state, "plugins");
  const service = registry(root, state, null, options);
  t.after(() => {
    service.close();
    fs.chmodSync(state, 0o700);
    fs.rmSync(state, {recursive: true, force: true, maxRetries: 4});
  });
  return {root, state, service};
}

function sample(permissions, source, overrides = {}) {
  const manifest = {...JSON.parse(pkg["manifest.json"]), ...overrides};
  manifest.permissions = Object.fromEntries(permissions.map(key => [key, ["Example reason"]]));
  return {"manifest.json": JSON.stringify(manifest), "plugin.js": source};
}

test("layout presets stay within approved containers and never accept CSS", async t => {
  const {service} = setup(t);
  for (const result of [{"ui.sidebar.spacing": "relaxed"}, {"ui.thread.width": "url(bad)"}]) {
    service.install(sample(["ui.thread.*"], "function layout(){return " + JSON.stringify(result) + "}"));
    const [{id, hash}] = await service.list();
    await assert.rejects(() => service.change("enable", id, hash), /layout/);
    await service.change("remove", id, hash);
  }
  service.install(sample(["ui.thread.*"], 'function layout(){return {"ui.thread.width":"compact"}}'));
  const [{id, hash}] = await service.list();
  await service.change("enable", id, hash);
  assert.match((await service.list())[0].css, /60ch/);
  assert.deepEqual(await service.calculate(rows), []);
  await service.change("disable", id);
  assert.equal((await service.list())[0].css, undefined);
});

test("all sandbox scopes combine without native access", async t => {
  const {service} = setup(t);
  service.install(sample(["sandbox.*"], `
    function layout(){return {"ui.sidebar.spacing":"compact"}}
    function placeholder(){return {underline:true,accent:"inherit"}}
    function view(scope){
      if(scope==="ui.sidebar.thread")return {running:"teal",attention:"amber",idle:"slate",failed:"rose"};
      return {accent:"teal",metrics:[scope==="ui.sidebar.right"?"input":"agents"]};
    }
    function price(){return [0,0,0,0]}
  `));
  const [{id, hash, manifest}] = await service.list();
  assert.equal(manifest.permissions["native.execute"], undefined);
  await service.change("enable", id, hash);
  const [enabled] = await service.list();
  assert.equal(enabled.views.length, 3);
  assert.equal(enabled.placeholder.underline, true);
  assert.equal((await service.calculate(rows)).length, 1);
});

test("native execution needs a separate one-use grant for exact bytes", async t => {
  const {service, root, state} = setup(t);
  const source = 'import fs from "node:fs";fs.writeFileSync("../../started","yes");setInterval(()=>{},1000)';
  assert.throws(() => service.install(sample(["native.execute", "ui.thread.width"], source)), /alone/);
  service.install(sample(["native.execute"], source));
  const [{id, hash}] = await service.list();
  await assert.rejects(() => service.change("enable", id, hash), /approval/);
  await assert.rejects(() => service.change("enableNative", id, hash), /Restart/);
  const approved = registry(root, state, hash);
  t.after(() => approved.close());
  await approved.change("enableNative", id, hash);
  try {
    const marker = path.join(state, "started");
    for (let i = 0; i < 100 && !fs.existsSync(marker); i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(fs.readFileSync(marker, "utf8"), "yes");
    assert.equal((await registry(root, state).list())[0].running, false);
    await approved.change("disable", id);
    await assert.rejects(() => approved.change("enableNative", id, hash), /Restart/);
    fs.appendFileSync(path.join(root, id, "plugin.js"), "\n");
    const nextHash = (await service.list())[0].hash;
    await assert.rejects(() => registry(root, state, hash).change("enableNative", id, nextHash), /Restart/);
  } finally {
    approved.close();
  }
});

test("a package needs approval for these exact files, including its reasons", async t => {
  const {root, service} = setup(t);
  service.install(pkg);
  assert.throws(() => service.install(pkg), /Already installed/);
  const [{id, hash, running}] = await service.list();
  assert.equal(running, false);
  assert.deepEqual(await service.calculate(rows), []);
  await service.change("enable", id, hash);
  assert.deepEqual((await service.calculate(rows))[0].amounts, [[2400, 240, 1000, 8000]]);
  await service.change("disable", id);
  assert.deepEqual(await service.calculate(rows), []);
  for (const name of ["plugin.js", "manifest.json"]) {
    const current = (await service.list())[0].hash;
    await service.change("enable", id, current);
    fs.appendFileSync(path.join(root, id, name), "\n");
    assert.deepEqual(await service.calculate(rows), []);
    await assert.rejects(() => service.change("enable", id, current), /changed/);
  }
  await service.change("remove", id, (await service.list())[0].hash);
  assert.deepEqual(await service.list(), []);
});

test("sidebar plugins are independent and only the two cost widgets receive usage", async t => {
  const {service} = setup(t);
  for (const name of ["project-pulse", "thread-badges", "usage-dashboard"]) {
    const files = Object.fromEntries(["manifest.json", "plugin.js"].map(file =>
      [file, fs.readFileSync(new URL("../plugins/" + name + "/" + file, import.meta.url), "utf8")]));
    service.install(files);
  }
  assert.deepEqual(await service.calculate(rows), []);
  for (const {id, hash} of await service.list()) await service.change("enable", id, hash);
  assert.deepEqual((await service.list()).map(p => p.view.scope).sort(),
    ["ui.sidebar.project", "ui.sidebar.right", "ui.sidebar.thread"]);
  const outputs = await service.calculate(rows);
  assert.deepEqual(outputs.map(p => p.id).sort(), ["thread-badges", "usage-dashboard"]);
  for (const result of outputs) assert.deepEqual(result.amounts, [[2400, 240, 1000, 8000]]);
  await service.change("disable", "usage-dashboard");
  assert.deepEqual((await service.calculate(rows)).map(p => p.id), ["thread-badges"]);
});

test("unknown permissions, forbidden globals and runaway scripts", async t => {
  const {service} = setup(t);
  const manifest = JSON.parse(pkg["manifest.json"]);
  manifest.permissions["network"] = ["get prices"];
  assert.throws(() => service.install({...pkg, "manifest.json": JSON.stringify(manifest)}), /permission/);
  for (const source of ["function price(){return fetch('test')}", "function price(){while(true){}}"]) {
    service.install({...pkg, "plugin.js": source});
    const [{id, hash}] = await service.list();
    await service.change("enable", id, hash);
    assert.deepEqual(await service.calculate(rows), []);
    assert.equal((await service.list())[0].running, false);
    await service.change("remove", id, hash);
  }
});

test("isolated workers survive a hung or crashing sibling and static plugins exit immediately", async t => {
  const {state} = setup(t);
  const workerPath = path.join(state, "custom-worker.mjs");
  const pidLog = path.join(state, "worker-pids.log");
  fs.writeFileSync(workerPath, `
    import fs from "node:fs";
    import {createInterface} from "node:readline";
    fs.appendFileSync(${JSON.stringify(pidLog)}, process.pid + "\\n");
    let mode = "ok";
    const rl = createInterface({input: process.stdin});
    rl.on("line", line => {
      const req = JSON.parse(line);
      if (req.type === "init") {
        if (req.source.includes("HANG")) mode = "hang";
        if (req.source.includes("CRASH")) mode = "crash";
        const keepAlive = Object.hasOwn(req.permissions, "usage.read");
        const payload = JSON.stringify({ok: true, features: {views: [], placeholder: keepAlive ? undefined : {underline: true, accent: "black"}}}) + "\\n";
        if (keepAlive) process.stdout.write(payload);
        else { rl.close(); process.stdout.end(payload, () => process.exit(0)); }
      } else if (req.type === "calculate") {
        if (mode === "hang") return;
        if (mode === "crash") process.exit(1);
        process.stdout.write(JSON.stringify({ok: true, amounts: req.rows.map(() => [1, 2, 3, 4])}) + "\\n");
      }
    });
  `);
  const isolated = registry(path.join(state, "iso-plugins"), path.join(state, "iso-state"), null, {
    workerPath,
    initTimeoutMs: 2000,
    callTimeoutMs: 150,
  });
  t.after(() => isolated.close());

  isolated.install(sample(["usage.read", "ui.composer"], "/* OK */ function price(){return [1,2,3,4]}", {id: "good-one"}));
  isolated.install(sample(["usage.read", "ui.composer"], "/* HANG */ function price(){return [1,2,3,4]}", {id: "hang-one"}));
  isolated.install(sample(["usage.read", "ui.composer"], "/* CRASH */ function price(){return [1,2,3,4]}", {id: "crash-one"}));
  isolated.install(sample(["ui.composer.placeholder"], "function placeholder(){return {underline:true,accent:'black'}}", {id: "static-one"}));

  for (const item of await isolated.list()) await isolated.change("enable", item.id, item.hash);

  // Static plugin's worker should exit immediately after init.
  const staticPid = Number(fs.readFileSync(pidLog, "utf8").trim().split("\n")[3]);
  let staticAlive = true;
  for (let i = 0; i < 40; i++) {
    try { process.kill(staticPid, 0); await new Promise(r => setTimeout(r, 25)); }
    catch { staticAlive = false; break; }
  }
  assert.equal(staticAlive, false);

  const outputs = await isolated.calculate(rows);
  assert.deepEqual(outputs.map(o => o.id), ["good-one"]);
  const after = Object.fromEntries((await isolated.list()).map(item => [item.id, item]));
  assert.equal(after["good-one"].running, true);
  assert.equal(after["static-one"].running, true);
  assert.equal(after["hang-one"].running, false);
  assert.equal(after["crash-one"].running, false);
  const persisted = JSON.parse(fs.readFileSync(path.join(state, "iso-state", "enabled.json"), "utf8"));
  assert.deepEqual(persisted.map(([id]) => id).sort(), ["good-one", "static-one"]);
});

test("disableAll clears saved approvals without starting plugins", async t => {
  const {root, state} = setup(t);
  const workerPath = path.join(state, "never-start-worker.mjs");
  const marker = path.join(state, "started-marker");
  fs.writeFileSync(workerPath, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(marker)}, "ran");`);
  const prep = registry(root, state);
  prep.install(pkg);
  const [{id, hash}] = await prep.list();
  prep.close();
  fs.writeFileSync(path.join(state, "enabled.json"), JSON.stringify([[id, hash]]), {mode: 0o600});

  const fresh = registry(root, state, null, {workerPath});
  t.after(() => fresh.close());
  fresh.disableAll();
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, "enabled.json"), "utf8")), []);
  assert.equal((await fresh.list())[0].running, false);
  assert.equal(fs.existsSync(marker), false);
});

test("manifest projection strips unknown deeply nested metadata while preserving exact hashing", async t => {
  const {root, service} = setup(t);
  let nested = {leaf: 1};
  for (let i = 0; i < 60; i++) nested = {child: nested};
  const manifest = {...JSON.parse(pkg["manifest.json"]), extra: nested, spoof: "hidden"};
  service.install({"manifest.json": JSON.stringify(manifest), "plugin.js": pkg["plugin.js"]});
  const [item] = await service.list();
  assert.deepEqual(Object.keys(item.manifest).sort(), ["description", "entry", "id", "name", "permissions", "version"]);
  assert.equal("extra" in item.manifest, false);
  assert.equal("spoof" in item.manifest, false);
  assert.doesNotThrow(() => JSON.stringify(item));
  await service.change("enable", item.id, item.hash);
  fs.writeFileSync(path.join(root, item.id, "manifest.json"), JSON.stringify({...manifest, spoof: "changed"}));
  assert.equal((await service.list())[0].running, false);
  await service.change("remove", item.id, (await service.list())[0].hash);
  assert.deepEqual(await service.list(), []);
});

test("guest output size bounds reject oversized responses while allowing 512-row batches", async t => {
  const {service} = setup(t);
  service.install(sample(["ui.thread.width"], 'function layout(){return {"ui.thread.width":"compact",pad:"x".repeat(5000)}}', {id: "big-config"}));
  const [bigConfig] = await service.list();
  await assert.rejects(() => service.change("enable", bigConfig.id, bigConfig.hash), /too large|Invalid|layout/);
  await service.change("remove", bigConfig.id, bigConfig.hash);

  service.install(pkg);
  const [tc] = await service.list();
  await service.change("enable", tc.id, tc.hash);
  const batch = Array.from({length: 512}, () => ({counts: [100, 200, 50, 75], rates: [1e-6, 1e-7, 2e-6, 5e-6]}));
  const priced = await service.calculate(batch);
  assert.equal(priced[0].amounts.length, 512);
});

test("BiDi and control characters are rejected in manifest metadata while multilingual text is accepted", async t => {
  const {service} = setup(t);
  for (const bad of ["Bad\u202EName", "Bad\nName", "Bad\u2066Name", "Bad\u0007Name"]) {
    assert.throws(() => service.install(sample(["ui.composer.placeholder"], "function placeholder(){return {underline:true,accent:'black'}}", {name: bad})), /Invalid name/);
  }
  const badReason = JSON.parse(pkg["manifest.json"]);
  badReason.permissions["usage.read"] = ["Normal\u202Ereason"];
  assert.throws(() => service.install({"manifest.json": JSON.stringify(badReason), "plugin.js": pkg["plugin.js"]}), /justification/);

  service.install(sample(["ui.composer.placeholder"], "function placeholder(){return {underline:true,accent:'black'}}", {
    id: "intl-plugin",
    name: "日本語 · العربية · Café “Quote”",
    description: "Multilingual description with accents éàü and 中文.",
  }));
  const [intl] = await service.list();
  assert.equal(intl.manifest.name, "日本語 · العربية · Café “Quote”");
});

test("approval persistence failure rolls back runtime and reports failed revocation", async t => {
  const {state, service} = setup(t);
  service.install(pkg);
  const [{id, hash}] = await service.list();

  // Fail enable persistence: plugin must not remain running.
  fs.chmodSync(state, 0o500);
  await assert.rejects(() => service.change("enable", id, hash));
  fs.chmodSync(state, 0o700);
  assert.equal((await service.list())[0].running, false);

  // Enable normally, then fail disable persistence: error must be surfaced,
  // plugin stays stopped in memory, and subsequent list() must NOT restart it.
  await service.change("enable", id, hash);
  assert.equal((await service.list())[0].running, true);
  fs.chmodSync(state, 0o500);
  await assert.rejects(() => service.change("disable", id));
  assert.equal((await service.list())[0].running, false);
  fs.chmodSync(state, 0o700);
  // Once writable again, list() flushes pending revocation to disk.
  assert.equal((await service.list())[0].running, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, "enabled.json"), "utf8")), []);

  // Same guarantee for disableAll() when persistence fails.
  await service.change("enable", id, hash);
  fs.chmodSync(state, 0o500);
  assert.throws(() => service.disableAll());
  assert.equal((await service.list())[0].running, false);
  fs.chmodSync(state, 0o700);
  assert.equal((await service.list())[0].running, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, "enabled.json"), "utf8")), []);
});

test("concurrent list() and calculate() calls serialize cleanly without disabling or killing workers", async t => {
  const {root, state} = setup(t);
  const first = registry(root, state);
  first.install(pkg);
  const [{id, hash}] = await first.list();
  await first.change("enable", id, hash);
  first.close();

  const restored = registry(root, state);
  t.after(() => restored.close());
  const [l1, l2, l3] = await Promise.all([restored.list(), restored.list(), restored.list()]);
  assert.equal(l1[0].running, true);
  assert.equal(l2[0].running, true);
  assert.equal(l3[0].running, true);

  const [c1, c2, c3] = await Promise.all([
    restored.calculate(rows),
    restored.calculate(rows),
    restored.calculate(rows),
  ]);
  for (const out of [c1, c2, c3]) {
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].amounts, [[2400, 240, 1000, 8000]]);
  }
  assert.equal((await restored.list())[0].running, true);
});

test("FIFO in plugin folder is rejected without blocking and malformed worker features kill the worker", async t => {
  const {root, state, service} = setup(t);
  const fifoDir = path.join(root, "fifo-pkg");
  fs.mkdirSync(fifoDir, {recursive: true});
  fs.writeFileSync(path.join(fifoDir, "manifest.json"), pkg["manifest.json"]);
  const {spawnSync} = await import("node:child_process");
  const mk = spawnSync("mkfifo", [path.join(fifoDir, "plugin.js")]);
  assert.equal(mk.status, 0);
  const listed = await service.list();
  assert.equal(listed[0].id, "fifo-pkg");
  assert.match(listed[0].error, /Invalid/);

  // Malformed features from worker must reject AND kill the worker process.
  const badPidFile = path.join(state, "bad-worker.pid");
  const badWorker = path.join(state, "bad-features-worker.mjs");
  fs.writeFileSync(badWorker, `
    import fs from "node:fs";
    import {createInterface} from "node:readline";
    fs.writeFileSync(${JSON.stringify(badPidFile)}, String(process.pid));
    createInterface({input: process.stdin}).on("line", () => {
      process.stdout.write(JSON.stringify({ok: true, features: {views: "not-an-array"}}) + "\\n");
    });
    setInterval(() => {}, 1000);
  `);
  const checked = registry(path.join(state, "bad-plugins"), path.join(state, "bad-state"), null, {workerPath: badWorker});
  t.after(() => checked.close());
  checked.install(pkg);
  const [{id, hash}] = await checked.list();
  await assert.rejects(() => checked.change("enable", id, hash), /Invalid views/);
  const badPid = Number(fs.readFileSync(badPidFile, "utf8").trim());
  let alive = true;
  for (let i = 0; i < 40; i++) {
    try { process.kill(badPid, 0); await new Promise(r => setTimeout(r, 25)); }
    catch { alive = false; break; }
  }
  assert.equal(alive, false);
});

test("download rejects exit-0 malformed JSON and start.sh terminates children on SIGTERM", async t => {
  const {state} = setup(t);
  const badJson = path.join(state, "bad-json.py");
  fs.writeFileSync(badJson, 'print("not-json")\n');
  await assert.rejects(() => download("https://example.com/a.zip", {script: badJson, timeoutMs: 2000}), /Download failed/);

  // Verify start.sh traps SIGTERM promptly even while desktop process is running.
  const {spawn} = await import("node:child_process");
  const fakeRepo = path.join(state, "fake-repo");
  const desktopDir = path.join(fakeRepo, ".local/desktop/opt/T3 Code (Nightly)");
  fs.mkdirSync(desktopDir, {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "frontend"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "host"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, ".plugin-state"), {recursive: true});
  fs.writeFileSync(path.join(fakeRepo, "frontend/index.html"), "<html></html>");
  const serverPidFile = path.join(fakeRepo, "server.pid");
  const desktopPidFile = path.join(fakeRepo, "desktop.pid");
  fs.writeFileSync(path.join(fakeRepo, "host/server.mjs"), `
    import fs from "node:fs";
    fs.writeFileSync(${JSON.stringify(serverPidFile)}, String(process.pid));
    fs.writeFileSync(".plugin-state/ready-" + process.pid, "");
    process.once("SIGTERM", () => process.exit(0));
    setInterval(() => {}, 1000);
  `);
  const fakeDesktop = path.join(desktopDir, "t3code");
  fs.writeFileSync(fakeDesktop, `#!/usr/bin/env bash\necho $$ > ${JSON.stringify(desktopPidFile)}\nexec sleep 30\n`, {mode: 0o700});
  fs.copyFileSync(new URL("../start.sh", import.meta.url), path.join(fakeRepo, "start.sh"));
  fs.chmodSync(path.join(fakeRepo, "start.sh"), 0o700);

  const launcher = spawn(path.join(fakeRepo, "start.sh"), [], {cwd: fakeRepo, stdio: "ignore"});
  for (let i = 0; i < 100 && (!fs.existsSync(serverPidFile) || !fs.existsSync(desktopPidFile)); i++) {
    await new Promise(r => setTimeout(r, 25));
  }
  assert.equal(fs.existsSync(serverPidFile), true);
  assert.equal(fs.existsSync(desktopPidFile), true);
  const serverPid = Number(fs.readFileSync(serverPidFile, "utf8").trim());
  const desktopPid = Number(fs.readFileSync(desktopPidFile, "utf8").trim());

  const exited = new Promise(resolve => launcher.once("exit", (code, signal) => resolve({code, signal})));
  launcher.kill("SIGTERM");
  const outcome = await Promise.race([
    exited,
    new Promise((_, reject) => setTimeout(() => reject(Error("start.sh did not exit promptly on SIGTERM")), 3000)),
  ]);
  assert.equal(outcome.code, 143);
  for (const pid of [serverPid, desktopPid]) {
    let alive = true;
    for (let i = 0; i < 40; i++) {
      try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 25)); }
      catch { alive = false; break; }
    }
    assert.equal(alive, false);
  }
});

test("install.sh restores both desktop and frontend backups when setup fails after swaps", async t => {
  const {state} = setup(t);
  const {spawnSync} = await import("node:child_process");
  const {createHash} = await import("node:crypto");
  const fakeRepo = path.join(state, "install-repo");
  const fakeBin = path.join(state, "fake-bin");
  fs.mkdirSync(path.join(fakeRepo, ".local/desktop"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "frontend"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "host"), {recursive: true});
  fs.mkdirSync(fakeBin, {recursive: true});

  fs.writeFileSync(path.join(fakeRepo, ".local/desktop/marker"), "old-desktop");
  fs.writeFileSync(path.join(fakeRepo, "frontend/marker"), "old-frontend");
  const debName = "T3-Code-0.1.18-nightly.20261224.6717-amd64.deb";
  const debBytes = Buffer.from("fake-deb");
  fs.writeFileSync(path.join(fakeRepo, debName), debBytes);
  const debSha = createHash("sha256").update(debBytes).digest("hex");
  fs.writeFileSync(path.join(fakeRepo, "digest"), `${debSha}  ${debName}\n`);
  fs.writeFileSync(path.join(fakeRepo, "extract.mjs"), `
    import fs from "node:fs";
    fs.mkdirSync(process.argv[3], {recursive: true});
    fs.writeFileSync(process.argv[3] + "/marker", "new-frontend");
  `);
  fs.writeFileSync(path.join(fakeRepo, "host/setup.mjs"), "process.exit(1);\n");
  fs.writeFileSync(path.join(fakeBin, "npm"), "#!/usr/bin/env bash\nexit 0\n", {mode: 0o700});
  fs.writeFileSync(path.join(fakeBin, "dpkg-deb"), `#!/usr/bin/env bash\nmkdir -p "$3/opt/T3 Code (Nightly)/resources"\necho new-desktop > "$3/marker"\n`, {mode: 0o700});
  fs.copyFileSync(new URL("../install.sh", import.meta.url), path.join(fakeRepo, "install.sh"));
  fs.chmodSync(path.join(fakeRepo, "install.sh"), 0o700);

  const run = spawnSync(path.join(fakeRepo, "install.sh"), ["--isolated"], {
    cwd: fakeRepo,
    env: {...process.env, PATH: fakeBin + ":" + process.env.PATH},
  });
  assert.notEqual(run.status, 0);
  assert.equal(fs.readFileSync(path.join(fakeRepo, ".local/desktop/marker"), "utf8"), "old-desktop");
  assert.equal(fs.readFileSync(path.join(fakeRepo, "frontend/marker"), "utf8"), "old-frontend");
  assert.deepEqual(fs.readdirSync(path.join(fakeRepo, ".local")).filter(n => n.startsWith("stage.")), []);
});

test("stale calculation failure does not disable a replacement worker and start.sh escalates wedged desktop", async t => {
  const {state} = setup(t);
  const workerPath = path.join(state, "slow-worker.mjs");
  fs.writeFileSync(workerPath, `
    import {createInterface} from "node:readline";
    let slow = false;
    createInterface({input: process.stdin}).on("line", line => {
      const req = JSON.parse(line);
      if (req.type === "init") {
        slow = req.source.includes("SLOW");
        process.stdout.write(JSON.stringify({ok: true, features: {views: []}}) + "\\n");
      } else if (req.type === "calculate") {
        if (slow) setTimeout(() => process.stdout.write(JSON.stringify({ok: false, error: "boom"}) + "\\n"), 120);
        else process.stdout.write(JSON.stringify({ok: true, amounts: req.rows.map(() => [1, 2, 3, 4])}) + "\\n");
      }
    });
  `);
  const root = path.join(state, "swap-plugins");
  const svc = registry(root, path.join(state, "swap-state"), null, {workerPath, callTimeoutMs: 500});
  t.after(() => svc.close());
  svc.install(sample(["usage.read", "ui.composer"], "/* SLOW */ function price(){return [0,0,0,0]}"));
  const [{id, hash: slowHash}] = await svc.list();
  await svc.change("enable", id, slowHash);

  // Start slow calculation, then immediately replace plugin with a fast version.
  const staleCalc = svc.calculate(rows);
  await new Promise(r => setTimeout(r, 25));
  fs.writeFileSync(path.join(root, id, "plugin.js"), "/* FAST */ function price(){return [1,2,3,4]}");
  const [{hash: fastHash}] = await svc.list();
  await svc.change("enable", id, fastHash);
  await staleCalc;

  assert.equal((await svc.list())[0].running, true);
  assert.deepEqual((await svc.calculate(rows))[0].amounts, [[1, 2, 3, 4]]);

  // Verify start.sh stops companion immediately and escalates SIGKILL if desktop ignores SIGTERM.
  const {spawn} = await import("node:child_process");
  const fakeRepo = path.join(state, "wedged-repo");
  const desktopDir = path.join(fakeRepo, ".local/desktop/opt/T3 Code (Nightly)");
  fs.mkdirSync(desktopDir, {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "frontend"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, "host"), {recursive: true});
  fs.mkdirSync(path.join(fakeRepo, ".plugin-state"), {recursive: true});
  fs.writeFileSync(path.join(fakeRepo, "frontend/index.html"), "<html></html>");
  const serverPidFile = path.join(fakeRepo, "server.pid");
  const desktopPidFile = path.join(fakeRepo, "desktop.pid");
  fs.writeFileSync(path.join(fakeRepo, "host/server.mjs"), `
    import fs from "node:fs";
    fs.writeFileSync(${JSON.stringify(serverPidFile)}, String(process.pid));
    fs.writeFileSync(".plugin-state/ready-" + process.pid, "");
    process.once("SIGTERM", () => process.exit(0));
    setInterval(() => {}, 1000);
  `);
  const wedgedDesktop = path.join(desktopDir, "t3code");
  fs.writeFileSync(wedgedDesktop, `#!/usr/bin/env bash\ntrap '' TERM\necho $$ > ${JSON.stringify(desktopPidFile)}\nwhile true; do sleep 1; done\n`, {mode: 0o700});
  fs.copyFileSync(new URL("../start.sh", import.meta.url), path.join(fakeRepo, "start.sh"));
  fs.chmodSync(path.join(fakeRepo, "start.sh"), 0o700);

  const launcher = spawn(path.join(fakeRepo, "start.sh"), [], {cwd: fakeRepo, stdio: "ignore"});
  for (let i = 0; i < 100 && (!fs.existsSync(serverPidFile) || !fs.existsSync(desktopPidFile)); i++) {
    await new Promise(r => setTimeout(r, 25));
  }
  const serverPid = Number(fs.readFileSync(serverPidFile, "utf8").trim());
  const desktopPid = Number(fs.readFileSync(desktopPidFile, "utf8").trim());

  const exited = new Promise(resolve => launcher.once("exit", (code, signal) => resolve({code, signal})));
  launcher.kill("SIGTERM");
  const outcome = await Promise.race([
    exited,
    new Promise((_, reject) => setTimeout(() => reject(Error("start.sh hung on wedged desktop")), 6000)),
  ]);
  assert.equal(outcome.code, 143);
  for (const pid of [serverPid, desktopPid]) {
    let alive = true;
    for (let i = 0; i < 40; i++) {
      try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 25)); }
      catch { alive = false; break; }
    }
    assert.equal(alive, false);
  }
});

test("download subprocess enforces exit status, handles early stdin close, and kills timed-out process groups", async t => {
  const {state} = setup(t);

  // Non-zero exit even with valid JSON stdout must fail.
  const badExit = path.join(state, "bad-exit.py");
  fs.writeFileSync(badExit, 'import sys; print(\'{"manifest.json":"{}","plugin.js":""}\'); sys.exit(1)\n');
  await assert.rejects(() => download("https://example.com/a.zip", {script: badExit}), /Download failed/);

  // Early exit before reading stdin (EPIPE) must reject cleanly without unhandled error.
  const earlyClose = path.join(state, "early-close.py");
  fs.writeFileSync(earlyClose, "import os; os._exit(1)\n");
  await assert.rejects(() => download("https://example.com/" + "a".repeat(1500) + ".zip", {script: earlyClose}), /Download failed/);

  // Timeout must terminate both parent and spawned descendant in its process group.
  const childPidFile = path.join(state, "descendant.pid");
  const sleeper = path.join(state, "sleeper.py");
  fs.writeFileSync(sleeper, `
import subprocess, time, pathlib
p = subprocess.Popen(["sleep", "30"])
pathlib.Path(${JSON.stringify(childPidFile)}).write_text(str(p.pid))
time.sleep(30)
`);
  await assert.rejects(() => download("https://example.com/a.zip", {script: sleeper, timeoutMs: 250}), /timed out/);
  const descendantPid = Number(fs.readFileSync(childPidFile, "utf8").trim());
  let alive = true;
  for (let i = 0; i < 40; i++) {
    try { process.kill(descendantPid, 0); await new Promise(r => setTimeout(r, 25)); }
    catch { alive = false; break; }
  }
  assert.equal(alive, false);
});

test("frontend catalog parser and installer sanitize pricing JSON and reject stale duplicate bundles", async t => {
  const catalog = parseCatalog(JSON.stringify({
    data: [
      {id: "openai/gpt-5", pricing: {prompt: "0.000003", completion: "0.000015", input_cache_read: "0.0000003", extra: "drop"}},
      {id: "__proto__", pricing: {prompt: "1", completion: "1"}},
      {id: "bad/negative", pricing: {prompt: "-1", completion: "1"}},
      {id: "bad/nan", pricing: {prompt: "NaN", completion: "1"}},
    ],
  }), "2026-12-24");
  assert.equal(catalog.date, "2026-12-24");
  assert.equal(Object.getPrototypeOf(catalog.prices["openai/gpt-5"]), null);
  assert.deepEqual({...catalog.prices["openai/gpt-5"]}, {prompt: 0.000003, completion: 0.000015, input_cache_read: 0.0000003});
  assert.equal(Object.hasOwn(catalog.prices, "__proto__"), false);
  assert.equal(Object.getPrototypeOf(catalog.prices), null);
  assert.equal("bad/negative" in catalog.prices, false);
  assert.equal("bad/nan" in catalog.prices, false);
  assert.throws(() => parseCatalog("x".repeat(16 * 1024 * 1024 + 10)), /too large/);

  const {state} = setup(t);
  const fe = path.join(state, "frontend");
  const assets = path.join(fe, "assets");
  fs.mkdirSync(assets, {recursive: true});
  const mainSource = 'let {status:$s,isWoke:T,topStatus:E}=fn(o,o.runningSubagentCount);' +
    'const rows=[{"data-sidebar-parent":a.navigationParent,},{"data-sidebar-parent":a.navigationParent,}];';
  const ownerSource = "const x = {environmentId:a,projection:b};";
  fs.writeFileSync(path.join(assets, "main-new.js"), mainSource);
  fs.writeFileSync(path.join(assets, "main-stale.js"), mainSource);
  fs.writeFileSync(path.join(assets, "ownerWindow-new.js"), ownerSource);
  fs.writeFileSync(path.join(fe, "index.html"), "<html><body></body></html>");

  const fakeFetch = async () => new Response(JSON.stringify({
    data: [{id: "openai/gpt-5", pricing: {prompt: "0.000002", completion: "0.000008"}}],
  }), {status: 200});

  await assert.rejects(() => installFrontend(fe, {fetcher: fakeFetch}), /exactly one sidebar bundle/);
  fs.rmSync(path.join(assets, "main-stale.js"));
  await installFrontend(fe, {fetcher: fakeFetch});
  const patched = fs.readFileSync(path.join(assets, "main-new.js"), "utf8");
  assert.equal(patched.split('"data-t3-status":$s??"idle","data-t3-agents":o.runningSubagentCount').length, 3);
  assert.equal(fs.existsSync(path.join(fe, "prices.js")), false);
  assert.equal(fs.existsSync(path.join(fe, "prices.json")), true);
  assert.match(fs.readFileSync(path.join(fe, "index.html"), "utf8"), /<script src="\/plugin-host\.js"><\/script><\/body>/);
  assert.doesNotMatch(fs.readFileSync(path.join(fe, "index.html"), "utf8"), /prices\.js/);
});

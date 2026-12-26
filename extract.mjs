import {createHash} from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {desktopArchive} from "./host/archive.mjs";
import {install, refreshPrices} from "./host/frontend.mjs";

const [, , archive, destination, channel] = process.argv;
if (channel && !["stable", "nightly"].includes(channel)) throw Error("Unknown desktop channel");
const output = channel ? path.join(import.meta.dirname, ".local", `client-${channel}`) : destination ?? "frontend";
const fd = fs.openSync(archive, "r");
const {version, contents, client} = desktopArchive(fd, channel);

/** Accept external assets only when they match the archive's size and SHA-256 digest. */
function unpackedAsset(relative, file) {
  const root = fs.realpathSync(path.dirname(archive));
  const source = path.join(root, path.basename(archive) + ".unpacked", "apps/server/dist/client", relative);
  const stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.size !== file.size || stat.size > 128 * 1024 * 1024 ||
      file.integrity?.algorithm !== "SHA256" || fs.realpathSync(source) !== source) {
    throw Error(`Invalid unpacked asset: ${relative}`);
  }
  const bytes = fs.readFileSync(source);
  if (createHash("sha256").update(bytes).digest("hex") !== file.integrity.hash) {
    throw Error(`Corrupt unpacked asset: ${relative}`);
  }
  return bytes;
}

/** Only extract regular web assets, and never follow links or traverse out of staging. */
function extract(directory, destination, relative = "") {
  fs.mkdirSync(destination, {recursive: true});
  for (const [name, file] of Object.entries(directory.files)) {
    if (!name || /[\\/:\0]/.test(name) || name === "." || name === ".." || file.link) {
      throw Error("Unsupported desktop archive entry");
    }
    const target = path.join(destination, name);
    const asset = path.join(relative, name);
    if (file.files) extract(file, target, asset);
    else fs.writeFileSync(target, file.unpacked ? unpackedAsset(asset, file) : contents(file), {flag: "wx"});
  }
}

/** Verify every cached asset so a partial or modified build is never activated. */
function fingerprint(directory) {
  const hash = createHash("sha256");
  for (const file of fs.readdirSync(directory, {recursive: true}).sort()) {
    const name = path.join(directory, file);
    const stat = fs.lstatSync(name);
    if (stat.isDirectory()) continue;
    if (!stat.isFile()) throw Error("Unexpected cached client entry");
    hash.update(JSON.stringify([file, stat.size])).update(fs.readFileSync(name));
  }
  return hash.digest("hex");
}

/** Stream the archive to detect same-version rebuilds without retaining it in memory. */
async function buildKey() {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(archive, {fd, autoClose: false, start: 0})) hash.update(chunk);
  for (const file of ["extract.mjs", "host/archive.mjs", "host/frontend.mjs", "host/hooks.mjs"]) {
    hash.update(fs.readFileSync(new URL(file, import.meta.url)));
  }
  return hash.digest("hex");
}

/** Rebuild in isolation when either the desktop or our transformation changes. */
async function prepareCache(channel) {
  const key = await buildKey();
  const stamp = output + ".stamp";
  try {
    const [previous, digest] = fs.readFileSync(stamp, "utf8").split(" ");
    if (key === previous && fingerprint(output) === digest) {
      if (Date.now() - fs.statSync(stamp).mtimeMs > 86400000) {
        await refreshPrices(output);
        fs.writeFileSync(stamp, `${key} ${fingerprint(output)}`);
      }
      return;
    }
  } catch { /* New installation or incomplete cache. */ }

  console.info(`Preparing ${channel} T3 Code ${version} for plugins`);
  const stage = output + ".staging";
  fs.rmSync(stage, {recursive: true, force: true});
  try {
    extract(client, stage);
    await install(stage);
    const digest = fingerprint(stage);
    fs.rmSync(output, {recursive: true, force: true});
    fs.renameSync(stage, output);
    fs.writeFileSync(stamp, `${key} ${digest}`);
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}

try {
  if (channel) await prepareCache(channel);
  else {
    extract(client, output);
    await install(output);
  }
} finally {
  fs.closeSync(fd);
}

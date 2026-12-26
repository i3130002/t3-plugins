import {execFileSync, execSync, fork, spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {archivePath, desktopPath} from "./host/platform.mjs";
import {desktopArchive} from "./host/archive.mjs";

const root = import.meta.dirname;
const id = createHash("sha256").update(root).digest("hex");
const runtime = process.platform === "linux" && process.env.XDG_RUNTIME_DIR
  ? path.join(process.env.XDG_RUNTIME_DIR, `t3-plugins-${id.slice(0, 16)}`)
  : path.join(root, ".local/session");
const live = path.join(runtime, "frontend");
const staging = path.join(runtime, "preparing");
const [command, value, override, ...extra] = process.argv.slice(2);
const usage = "Usage: node desktop.mjs install stable|nightly [desktop-path] or node desktop.mjs [--native plugin-id]";

/** Check prerequisites before touching the user's shortcut or selected channel. */
function install() {
  if (!["stable", "nightly"].includes(value) || extra.length) throw Error(usage);
  const executable = desktopPath(value, override);
  if (/[\r\n]/.test(executable)) throw Error("Invalid desktop path");
  const fd = fs.openSync(archivePath(executable), "r");
  try { desktopArchive(fd, value); } finally { fs.closeSync(fd); }
  execSync("npm ci --prefix host --ignore-scripts --no-fund --no-audit", {stdio: "inherit"});
  execFileSync(process.execPath, ["host/setup.mjs", value, executable], {stdio: "inherit"});
  console.log(`Installed T3 Plugins for ${value}. Quit T3 Code, then open T3 Plugins.\n` +
    `First launch: View → Use Custom Frontend… → Trust and Use this directory:\n${live}`);
}

/** Never publish a partial copy. A failed update must leave the approved path absent. */
function prepare(channel, executable) {
  const archive = archivePath(executable);
  const before = fs.statSync(archive);
  execFileSync(process.execPath, ["extract.mjs", archive, "--cache", channel], {stdio: "inherit", timeout: 120000});
  fs.cpSync(`.local/client-${channel}`, staging, {recursive: true, errorOnExist: true, force: false});
  const after = fs.statSync(archive);
  if (before.ino !== after.ino || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
    throw Error("Desktop updated during startup. Relaunch T3 Plugins.");
  }
}

/** Use IPC to observe readiness and let the companion detect unexpected parent exit. */
async function attach(grant) {
  // On Windows the companion must survive forced launcher exit to handle IPC disconnect.
  const child = fork("host/server.mjs", [grant, runtime], {
    windowsHide: true, detached: process.platform === "win32",
  });
  const timer = setTimeout(() => child.kill(), 15000);
  try {
    const [message] = await Promise.race([once(child, "message"), once(child, "exit")]);
    if (message !== "ready") throw Error("Companion did not start");
    fs.renameSync(staging, live);
    return child;
  } catch (error) {
    if (child.connected) child.disconnect();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Wait for the real desktop process, keeping its normal home and server settings. */
async function openDesktop(executable) {
  delete process.env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [], {stdio: "inherit"});
  const stop = () => {
    child.kill();
    setTimeout(() => child.kill("SIGKILL"), 4000).unref();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
}

/** A missing custom frontend makes T3 use the original UI without changing its preferences. */
async function launch() {
  if (command && (command !== "--native" || !value || override)) throw Error(usage);
  const [channel, executable] = fs.readFileSync(".local/installed", "utf8").split("\n");
  if (!["stable", "nightly"].includes(channel) || !path.isAbsolute(executable)) throw Error(usage);
  fs.mkdirSync(runtime, {recursive: true, mode: 0o700});
  if (!fs.lstatSync(runtime).isDirectory()) throw Error("Invalid runtime directory");
  const remove = dir => fs.rmSync(dir, {recursive: true, force: true, maxRetries: 4});
  remove(live);
  remove(staging);
  const grant = value ? execFileSync(process.execPath, ["host/approve.mjs", value], {
    stdio: ["inherit", "pipe", "inherit"], encoding: "utf8",
  }).trim() : "";
  let companion;
  try {
    prepare(channel, executable);
    companion = await attach(grant);
    console.log(`View → Use Custom Frontend… → ${live}`);
  } catch (error) {
    console.warn(`T3 Plugins unavailable. Opening the original desktop. ${error.message}`);
  }
  try {
    await openDesktop(executable);
  } finally {
    if (companion?.connected) {
      const stopped = once(companion, "exit");
      companion.disconnect();
      const timer = setTimeout(() => companion.kill("SIGKILL"), 3000);
      await stopped;
      clearTimeout(timer);
    }
    remove(live);
    remove(staging);
  }
}

/** A checkout-specific loopback bind releases on crashes and avoids stale PID files. */
async function main() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw Error("Install Node.js 22 or newer.");
  if (!["linux", "darwin", "win32"].includes(process.platform) || !["x64", "arm64"].includes(process.arch)) {
    throw Error("Use x64 or ARM64 Node.js on Linux, Windows or macOS.");
  }
  process.umask(0o077);
  process.chdir(root);
  fs.mkdirSync(".local", {recursive: true});
  const lock = net.createServer(socket => socket.destroy());
  lock.listen({host: "127.0.0.1", port: 20000 + parseInt(id.slice(0, 4), 16) % 20000, exclusive: true});
  await once(lock, "listening");
  try {
    if (command === "install") install();
    else await launch();
  } finally {
    lock.close();
  }
}

main().catch(error => {
  console.error(error.code === "EADDRINUSE" ? "T3 Plugins is already running or its lock port is busy." : error.message);
  process.exitCode = 1;
});

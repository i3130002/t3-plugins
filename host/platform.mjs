import {execFileSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Resolve the channel's desktop binary, including custom installs and macOS app bundles. */
export function desktopPath(channel, override) {
  const products = channel === "nightly" ? ["T3 Code (Nightly)"] : ["T3 Code (Beta)", "T3 Code"];
  let candidates;
  if (override) {
    candidates = [override];
  } else if (process.platform === "darwin") {
    candidates = ["/Applications", path.join(os.homedir(), "Applications")]
      .flatMap(dir => products.map(name => path.join(dir, name + ".app")));
  } else if (process.platform === "win32") {
    const roots = [path.join(process.env.LOCALAPPDATA, "Programs"), process.env.ProgramFiles].filter(Boolean);
    candidates = roots.flatMap(dir => products.flatMap(name =>
      [name, "t3code"].map(folder => path.join(dir, folder, name + ".exe"))));
  } else {
    candidates = products.flatMap(name => [`/opt/${name}/t3code`, `/usr/lib/${name}/t3code`]);
    candidates.push("/usr/lib/t3code/t3code");
  }
  const binaries = candidates.flatMap(file => file.endsWith(".app")
    ? products.map(name => path.join(file, "Contents", "MacOS", name)) : [file]);
  for (const candidate of binaries) {
    if (!fs.statSync(candidate, {throwIfNoEntry: false})?.isFile()) continue;
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.realpathSync(candidate);
  }
  throw Error(`Cannot find T3 Code (${channel}). Pass its full executable path after ${channel}.`);
}

/** Resolve the original app resources without changing the installed distribution. */
export function archivePath(executable) {
  const bin = path.dirname(executable);
  if (process.platform === "darwin") return path.join(bin, "..", "Resources", "app.asar");
  if (process.platform === "linux" && /\.appimage$/i.test(executable)) {
    const dir = path.resolve(".local/appimage");
    const archive = path.join(dir, "squashfs-root/resources/app.asar");
    const stamp = path.join(dir, "version");
    const {mtimeMs, size, ino} = fs.statSync(executable);
    const version = JSON.stringify([executable, mtimeMs, size, ino]);
    if (!fs.existsSync(archive) || !fs.existsSync(stamp) || fs.readFileSync(stamp, "utf8") !== version) {
      fs.rmSync(dir, {recursive: true, force: true});
      fs.mkdirSync(dir, {recursive: true});
      execFileSync(executable, ["--appimage-extract", "resources/app.asar"], {cwd: dir, timeout: 60000});
      fs.accessSync(archive, fs.constants.R_OK);
      fs.writeFileSync(stamp, version);
    }
    return archive;
  }
  // Windows installers can ship the server and its web client separately from Electron.
  const server = path.join(bin, "resources", "server.asar");
  if (process.platform === "win32" && fs.existsSync(server)) return server;
  return path.join(bin, "resources", "app.asar");
}

/** Create a Start Menu shortcut using values passed as data, including paths with spaces. */
function windowsShortcut(script) {
  const command = String.raw`
    $ErrorActionPreference = 'Stop'
    $dir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'
    [System.IO.Directory]::CreateDirectory($dir) | Out-Null
    $file = Join-Path $dir 'T3 Plugins.lnk'
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
    $link.TargetPath = $env:T3_PLUGIN_NODE
    $link.Arguments = '"' + $env:T3_PLUGIN_SCRIPT + '"'
    $link.WorkingDirectory = Split-Path $env:T3_PLUGIN_SCRIPT
    $link.WindowStyle = 7
    $link.Save()`;
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true, env: {...process.env, T3_PLUGIN_NODE: process.execPath, T3_PLUGIN_SCRIPT: script},
  });
}

/** Register one per-user launcher, leaving the original desktop shortcut intact. */
export function createShortcut() {
  const script = path.resolve("desktop.mjs");
  if (/[\r\n]/.test(script + process.execPath)) throw Error("Invalid launcher path");
  if (process.platform === "win32") return windowsShortcut(script);
  if (process.platform === "darwin") {
    const dir = path.join(os.homedir(), "Applications");
    fs.mkdirSync(dir, {recursive: true});
    const args = [process.execPath, script].map(s => `quoted form of ${JSON.stringify(s)}`);
    const command = `do shell script (${args.join(' & " " & ')} & " </dev/null >/dev/null 2>&1 &")`;
    execFileSync("/usr/bin/osacompile", ["-o", path.join(dir, "T3 Plugins.app"), "-e", command]);
    return;
  }
  const apps = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local/share"), "applications");
  fs.mkdirSync(apps, {recursive: true});
  const quoted = [process.execPath, script].map(s => '"' + s.replace(/["`$\\]/g, "\\$&")
    .replaceAll("\\", "\\\\").replaceAll("%", "%%") + '"');
  const entry = `[Desktop Entry]\nType=Application\nName=T3 Plugins\nExec=${quoted.join(" ")}\nIcon=t3code\nTerminal=false\n`;
  fs.writeFileSync(path.join(apps, "t3-plugins.desktop"), entry, {mode: 0o644});
}

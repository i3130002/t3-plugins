import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {createShortcut} from "./platform.mjs";

/** Keep the optional Linux side-by-side profile separate from the installed desktop. */
function setupIsolatedProfile() {
  const profile = path.resolve(".local/profile/userdata");
  fs.mkdirSync(profile, {recursive: true, mode: 0o700});
  const file = path.join(profile, "desktop-settings.json");
  const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  settings.localEnvironmentEnabled = false;
  settings.customFrontend = {directory: path.resolve("frontend")};
  fs.writeFileSync(file, JSON.stringify(settings), {mode: 0o600});
}

/** Preserve user edits and avoid leaving a half-written example after a failed install. */
function installExamples() {
  const root = path.join(os.homedir(), ".t3/plugins");
  fs.mkdirSync(root, {recursive: true, mode: 0o700});
  for (const name of ["turncost", "prompt-ink", "project-pulse", "usage-dashboard", "thread-badges"]) {
    const target = path.join(root, name);
    if (fs.existsSync(target)) continue;
    const stage = fs.mkdtempSync(path.join(root, ".example-"));
    try {
      for (const file of ["manifest.json", "plugin.js"]) {
        fs.copyFileSync(path.join("plugins", name, file), path.join(stage, file));
      }
      fs.renameSync(stage, target);
    } finally {
      fs.rmSync(stage, {recursive: true, force: true});
    }
  }
}

installExamples();
const [, , channel, executable] = process.argv;
if (channel) {
  createShortcut();
  fs.writeFileSync(".local/installed.tmp", `${channel}\n${executable}\n`, {mode: 0o600});
  fs.renameSync(".local/installed.tmp", ".local/installed");
} else setupIsolatedProfile();

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Keep the stock desktop profile and its backend untouched.
const profile = path.resolve(".local/profile/userdata");
fs.mkdirSync(profile, {recursive:true,mode:0o700});
const file = path.join(profile,"desktop-settings.json");
const settings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,"utf8")) : {};
settings.localEnvironmentEnabled = false;
settings.customFrontend = {directory:path.resolve("frontend")};
fs.writeFileSync(file,JSON.stringify(settings),{mode:0o600});

const root = path.join(os.homedir(),".t3/plugins");
fs.mkdirSync(root,{recursive:true,mode:0o700});
for (const name of ["turncost","prompt-ink","project-pulse","usage-dashboard","thread-badges"]) {
  const target = path.join(root,name);
  if (fs.existsSync(target)) continue;
  fs.mkdirSync(target,{mode:0o700});
  for (const entry of ["manifest.json","plugin.js"]) {
    fs.copyFileSync(path.join("plugins",name,entry),path.join(target,entry),fs.constants.COPYFILE_EXCL);
  }
}

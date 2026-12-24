import {createInterface} from "node:readline/promises";
import os from "node:os";
import path from "node:path";
import {nativeDigest} from "./registry.mjs";

const id = process.argv[2];
if (!process.stdin.isTTY || !process.stderr.isTTY) throw Error("Interactive terminal required.");
const root = path.join(os.homedir(),".t3/plugins");
const digest = nativeDigest(root,id);
const terminal = createInterface({input:process.stdin,output:process.stderr});
try {
  console.error("UNRESTRICTED native code:",path.join(root,id),"SHA-256",digest);
  console.error("Can read credentials and chats, send data, change files, and persist after shutdown.");
  const answer = await terminal.question("Type RUN "+id+" to authorize one launch in Settings: ");
  if (answer !== "RUN "+id) process.exitCode = 1;
  else console.log(digest);
} finally { terminal.close(); }

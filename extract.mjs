import fs from "node:fs";
import path from "node:path";
import {install} from "./host/frontend.mjs";

// Read only the bundled web client from the verified Nightly archive.
const archive = fs.readFileSync(process.argv[2]);
const output = process.argv[3] ?? "frontend";
const header = JSON.parse(archive.toString("utf8", 16, 16 + archive.readUInt32LE(12)));
const start = 8 + archive.readUInt32LE(4);
const client = header.files.apps.files.server.files.dist.files.client;

function extract(directory, destination) {
  fs.mkdirSync(destination, {recursive: true});
  for (const [name, file] of Object.entries(directory.files)) {
    if (!name || path.basename(name) !== name || name === "." || name === "..") throw Error(name);
    const target = path.join(destination, name);
    if (file.files) extract(file, target);
    else {
      if (file.offset == null) throw Error(target);
      const offset = start + Number(file.offset);
      fs.writeFileSync(target, archive.subarray(offset, offset + file.size));
    }
  }
}

extract(client, output);
await install(output);

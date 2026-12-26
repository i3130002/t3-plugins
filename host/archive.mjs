import fs from "node:fs";

/** Read a bounded byte range and reject archives truncated during an update. */
function read(fd, offset, size) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) ||
      size < 0 || size > 128 * 1024 * 1024) throw Error("Invalid desktop archive entry");
  const bytes = Buffer.alloc(size);
  let count = 0;
  while (count < size) {
    const n = fs.readSync(fd, bytes, count, size - count, offset + count);
    if (!n) throw Error("Incomplete desktop archive");
    count += n;
  }
  return bytes;
}

/** Inspect metadata without loading Electron's full archive into memory. */
export function desktopArchive(fd, channel) {
  const prefix = read(fd, 0, 16);
  const start = 8 + prefix.readUInt32LE(4);
  const length = prefix.readUInt32LE(12);
  if (start < 16 + length) throw Error("Invalid desktop archive header");
  const {files} = JSON.parse(read(fd, 16, length).toString("utf8"));
  function contents(file) {
    if (file?.offset == null || file.link || file.unpacked || !/^\d+$/.test(file.offset)) {
      throw Error("Unsupported desktop archive entry");
    }
    return read(fd, start + Number(file.offset), file.size);
  }
  const {version} = JSON.parse(contents(files["package.json"]).toString("utf8"));
  const actual = version.includes("-nightly") ? "nightly" : "stable";
  if (channel && actual !== channel) throw Error(`Expected ${channel}, found ${version}`);
  return {version, contents, client: files.apps.files.server.files.dist.files.client};
}

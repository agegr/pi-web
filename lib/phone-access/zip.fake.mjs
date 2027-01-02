import { deflateRawSync } from "node:zlib";

/** A zip of [path, contents] pairs, packed as EasyTier's are. */
export function zip(...files) {
  const parts = [], directory = [];
  let at = 0;
  for (const [path, contents] of files) {
    const name = Buffer.from(path), body = deflateRawSync(contents);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(contents.length, 24);
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, name, Buffer.alloc(4), body);
    directory.push(entry, name);
    at += 34 + name.length + body.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...directory, end]);
}

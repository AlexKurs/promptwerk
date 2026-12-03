import { readFileSync, lstatSync } from "node:fs";
import { resolve, sep } from "node:path";
import { deflateRawSync } from "node:zlib";
import { sha256 } from "@promptwerk/prompt-core";
function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function evidenceZip(directory: string) {
  const meta = JSON.parse(
    readFileSync(resolve(directory, "manifest.json"), "utf8"),
  );
  const entries = [...meta.files, { path: "manifest.json" }] as {
    path: string;
    sha256?: string;
    bytes?: number;
  }[];
  const local: Buffer[] = [],
    central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (
      typeof entry.path !== "string" ||
      entry.path.includes("..") ||
      /[:\\\x00]/.test(entry.path)
    )
      throw new Error("Unsafe archive entry");
    const path = resolve(directory, entry.path);
    if (
      !path.startsWith(resolve(directory) + sep) ||
      lstatSync(path).isSymbolicLink()
    )
      throw new Error("Unsafe archive path");
    const body = readFileSync(path),
      name = Buffer.from(entry.path, "utf8");
    if (
      entry.sha256 &&
      (sha256(body) !== entry.sha256 || body.length !== entry.bytes)
    )
      throw new Error("Export checksum mismatch");
    const compressed = deflateRawSync(body),
      crc = crc32(body);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(body.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(compressed.length, 20);
    c.writeUInt32LE(body.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += header.length + name.length + compressed.length;
  }
  const index = Buffer.concat(central),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, index, end]);
}

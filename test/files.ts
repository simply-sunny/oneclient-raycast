import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

export const folder = mkdtempSync(join(tmpdir(), "oneclient test "));

export function zip(files: Record<string, string>, encoding: BufferEncoding = "utf8") {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const [path, data] = [Buffer.from(name), Buffer.from(text, encoding)];
    const sizes = Buffer.alloc(16);
    sizes.writeUInt32LE(crc32(data), 0);
    sizes.writeUInt32LE(data.length, 4);
    sizes.writeUInt32LE(data.length, 8);
    sizes.writeUInt16LE(path.length, 12);
    const local = Buffer.concat([
      Buffer.from("504b03040a00000000000000 0000".replace(" ", ""), "hex"),
      sizes,
      path,
      data,
    ]);
    const central = Buffer.concat([
      Buffer.from("504b01020a000a000000000000000000", "hex"),
      sizes,
      Buffer.alloc(14),
      path,
    ]);
    central.writeUInt32LE(offset, 42);
    parts.push(local);
    list.push(central);
    offset += local.length;
  }
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(list.length, 8);
  end.writeUInt16LE(list.length, 10);
  end.writeUInt32LE(Buffer.concat(list).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...list, end]);
}

export function save(name: string, content: Buffer | string) {
  const path = join(folder, name);
  writeFileSync(path, content);
  return path;
}

export const fabric = (id: string | string[], version = "1.0.0", minecraft = "~1.21.5") =>
  zip({ "fabric.mod.json": JSON.stringify({ id, name: `Mod ${id}`, version, depends: { minecraft } }) });

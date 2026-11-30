import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { promisify } from 'node:util';
import { inflate } from 'node:zlib';

const descriptorTag = 0xff22ff33;
const packageTag = 0x9e2a83c1n;
const defaultChunkBytes = 128 * 1024;
const maxChunkBytes = 8 * 1024 * 1024;
const inflateBlock = promisify(inflate);

class UnrealReader {
  offset = 0;
  constructor(private readonly bytes: Buffer) {}

  take(length: number) {
    const end = this.offset + length;
    if (end > this.bytes.length) throw new Error('模组描述文件不完整。');
    const value = this.bytes.subarray(this.offset, end);
    this.offset = end;
    return value;
  }

  count(itemBytes: number) {
    const count = this.take(4).readInt32LE();
    if (count < 0 || count * itemBytes > this.bytes.length - this.offset)
      throw new Error('模组描述文件的记录数量无效。');
    return count;
  }

  string() {
    const count = this.take(4).readInt32LE();
    if (!count) return '';
    const characterBytes = count < 0 ? 2 : 1;
    const bytes = this.take(Math.abs(count) * characterBytes);
    const end = bytes.length - characterBytes;
    if (bytes.subarray(end).some((byte) => byte !== 0))
      throw new Error('模组描述文件的字符串无效。');
    return bytes.toString(count < 0 ? 'utf16le' : 'utf8', 0, end);
  }

  maps() {
    const start = this.offset;
    const count = this.count(4);
    for (let index = 0; index < count; index += 1) this.string();
    return this.bytes.subarray(start, this.offset);
  }

  metadata() {
    const metadata = new Map<string, string>();
    const count = this.count(8);
    for (let index = 0; index < count; index += 1) metadata.set(this.string(), this.string());
    return metadata;
  }
}

function uint32(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

function unrealString(value: string) {
  const wide = Buffer.byteLength(value, 'utf8') !== value.length;
  const text = Buffer.from(value + '\0', wide ? 'utf16le' : 'utf8');
  const length = Buffer.alloc(4);
  length.writeInt32LE(wide ? -text.length / 2 : text.length);
  return Buffer.concat([length, text]);
}

// ASE's descriptor combines Workshop's mod.info map list and modmeta.info attributes.
export function workshopDescriptor(
  id: string,
  modInfo: Buffer,
  modMeta: Buffer,
  hasPrimal: boolean,
) {
  const info = new UnrealReader(modInfo);
  info.string();
  const maps = info.maps();
  const metadata = modMeta.length
    ? new UnrealReader(modMeta).metadata()
    : new Map<string, string>();
  if (hasPrimal && !metadata.size) metadata.set('ModType', '1');
  const workshopId = Buffer.alloc(8);
  workshopId.writeBigUInt64LE(BigInt(id));
  return Buffer.concat([
    workshopId,
    uint32(0),
    unrealString(`../../../ShooterGame/Content/Mods/${id}`),
    maps,
    uint32(descriptorTag),
    uint32(2),
    Buffer.from([metadata.has('ModType') ? 1 : 0]),
    uint32(metadata.size),
    ...Array.from(metadata, ([key, value]) => [unrealString(key), unrealString(value)]).flat(),
  ]);
}

export function hasWorkshopDescriptor(id: string, bytes: Buffer) {
  try {
    const reader = new UnrealReader(bytes);
    if (reader.take(8).readBigUInt64LE() !== BigInt(id)) return false;
    reader.string();
    reader.string();
    reader.maps();
    if (reader.take(4).readUInt32LE() !== descriptorTag) return false;
    const version = reader.take(4).readInt32LE();
    if (version < 2) return version === 1;
    reader.take(1);
    reader.metadata();
    return true;
  } catch {
    return false;
  }
}

async function readExactly(file: FileHandle, length: number, position: number) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
    if (!bytesRead) throw new Error('模组压缩文件不完整。');
    offset += bytesRead;
  }
  return buffer;
}

// UE4's .z files contain a table of zlib blocks, followed by the block payloads.
export async function unpackWorkshopFile(source: string, target: string, signal?: AbortSignal) {
  const input = await open(source, 'r');
  try {
    const header = await readExactly(input, 32, 0);
    const chunkField = header.readBigUInt64LE(8);
    const chunkBytes = chunkField === packageTag ? defaultChunkBytes : Number(chunkField);
    const totalCompressed = Number(header.readBigUInt64LE(16));
    const totalUnpacked = Number(header.readBigUInt64LE(24));
    const fileSize = (await input.stat()).size;
    const payload = 32 + 16 * Math.ceil(totalUnpacked / chunkBytes);
    if (
      header.readBigUInt64LE() !== packageTag ||
      chunkBytes <= 0 ||
      chunkBytes > maxChunkBytes ||
      !Number.isSafeInteger(totalUnpacked) ||
      !Number.isSafeInteger(payload) ||
      totalCompressed !== fileSize - payload ||
      totalCompressed < 0
    )
      throw new Error('模组压缩文件头无效。');

    const output = await open(target, 'wx');
    try {
      let position = payload;
      let remaining = totalUnpacked;
      for (let entry = 32; entry < payload; entry += 16) {
        signal?.throwIfAborted();
        const sizes = await readExactly(input, 16, entry);
        const compressed = Number(sizes.readBigUInt64LE());
        const unpacked = Number(sizes.readBigUInt64LE(8));
        if (
          unpacked !== Math.min(remaining, chunkBytes) ||
          compressed < 1 ||
          compressed > maxChunkBytes * 2 ||
          compressed > fileSize - position
        )
          throw new Error('模组压缩数据块长度无效。');
        const block = await inflateBlock(await readExactly(input, compressed, position), {
          maxOutputLength: unpacked,
        });
        if (block.length !== unpacked) throw new Error('模组数据解包后的长度不符。');
        await output.writeFile(block);
        position += compressed;
        remaining -= unpacked;
      }
      if (position !== fileSize || remaining !== 0) throw new Error('模组压缩数据不完整。');
    } finally {
      await output.close();
    }
  } finally {
    await input.close();
  }
}

import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

export async function temporaryFiles() {
  const directory = await mkdtemp(join(tmpdir(), 'revogrid-output-test-'));
  const files = new Set();
  const stats = { writes: 0, largestWrite: 0 };
  let serial = 0;
  return {
    stats,
    files,
    async createSink(prefix) {
      const path = join(directory, `${prefix}-${serial++}`);
      files.add(path);
      const handle = await open(path, 'w');
      let closed = false;
      return {
        async write(bytes) {
          stats.writes++;
          stats.largestWrite = Math.max(stats.largestWrite, bytes.length);
          await handle.write(bytes);
        },
        async finish() {
          if (!closed) {
            await handle.close();
            closed = true;
          }
          return new Blob([await readFile(path)]);
        },
        async dispose() {
          if (!closed) {
            await handle.close();
            closed = true;
          }
          await rm(path);
          files.delete(path);
        },
      };
    },
    async dispose() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** Read the central directory, then decode entries through Node's independent zlib. */
export function readZip(bytes) {
  const archive = Buffer.from(bytes);
  let end = archive.length - 22;
  while (end >= 0 && archive.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }
  if (end < 0) {
    throw new Error('Missing ZIP end record.');
  }
  let offset = archive.readUInt32LE(end + 16);
  const count = archive.readUInt16LE(end + 10);
  const result = new Map();
  for (let entry = 0; entry < count; entry++) {
    if (archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory.');
    }
    const length = archive.readUInt16LE(offset + 28);
    const name = archive
      .subarray(offset + 46, offset + 46 + length)
      .toString('utf8');
    const local = archive.readUInt32LE(offset + 42);
    const start =
      local +
      30 +
      archive.readUInt16LE(local + 26) +
      archive.readUInt16LE(local + 28);
    const packed = archive.subarray(
      start,
      start + archive.readUInt32LE(offset + 20),
    );
    const method = archive.readUInt16LE(offset + 10);
    const data = method === 8 ? inflateRawSync(packed) : packed;
    if (data.length !== archive.readUInt32LE(offset + 24)) {
      throw new Error('Uncompressed ZIP size mismatch.');
    }
    result.set(name, data.toString('utf8'));
    offset +=
      46 +
      length +
      archive.readUInt16LE(offset + 30) +
      archive.readUInt16LE(offset + 32);
  }
  return result;
}

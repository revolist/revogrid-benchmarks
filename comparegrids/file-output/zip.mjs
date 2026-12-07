const encoder = new TextEncoder();
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function crcUpdate(crc, bytes) {
  for (const byte of bytes) {
    crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  }
  return crc;
}
function record(length, signature) {
  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, view };
}
function uint32(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) {
    throw new Error(
      `${label} exceeds the supported ZIP32 size. No incomplete workbook was returned.`,
    );
  }
}

function compressionStream() {
  try {
    return new CompressionStream('deflate-raw');
  } catch {
    return undefined;
  } // STORE remains a valid ZIP fallback.
}
function localRecord(entry) {
  const local = record(30, 0x04034b50),
    view = local.view;
  view.setUint16(4, 20, true);
  view.setUint16(6, entry.flags, true);
  view.setUint16(8, entry.method, true);
  view.setUint16(12, 33, true); // January 1, 1980.
  view.setUint16(26, entry.filename.length, true);
  return local.bytes;
}
function descriptorRecord(entry) {
  const descriptor = record(16, 0x08074b50),
    view = descriptor.view;
  view.setUint32(4, entry.crc, true);
  view.setUint32(8, entry.packedSize, true);
  view.setUint32(12, entry.rawSize, true);
  return descriptor.bytes;
}
function centralRecord(entry) {
  const central = record(46, 0x02014b50),
    view = central.view;
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, entry.flags, true);
  view.setUint16(10, entry.method, true);
  view.setUint16(14, 33, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, entry.packedSize, true);
  view.setUint32(24, entry.rawSize, true);
  view.setUint16(28, entry.filename.length, true);
  view.setUint32(42, entry.start, true);
  return central.bytes;
}
function endRecord(count, start, length) {
  const end = record(22, 0x06054b50),
    view = end.view;
  view.setUint16(8, count, true);
  view.setUint16(10, count, true);
  view.setUint32(12, length, true);
  view.setUint32(16, start, true);
  return end.bytes;
}
async function drain(compression, entry, write) {
  if (!compression) {
    return;
  }
  for await (const bytes of compression.readable) {
    entry.packedSize += bytes.length;
    await write(bytes);
  }
}
async function writeBody(entry, produce, compression, write) {
  const destination = compression?.writable.getWriter();
  // Drain concurrently so CompressionStream backpressure cannot deadlock.
  const draining = drain(compression, entry, write);
  draining.catch(() => {}); // Observe failure while the producer is still running.
  try {
    await produce(async (chunk) => {
      const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
      entry.rawSize += bytes.length;
      uint32(entry.rawSize, `Uncompressed entry ${entry.name}`);
      entry.crc = crcUpdate(entry.crc, bytes);
      if (destination) {
        await destination.write(bytes);
      } else {
        entry.packedSize += bytes.length;
        await write(bytes);
      }
    });
    if (destination) {
      await destination.close();
    }
    await draining;
    uint32(entry.packedSize, `Compressed entry ${entry.name}`);
    entry.crc = (entry.crc ^ 0xffffffff) >>> 0;
  } catch (error) {
    if (destination) {
      await destination.abort(error).catch(() => {});
    }
    await draining.catch(() => {});
    throw error;
  }
}

class ZipWriter {
  constructor(sink) {
    this.sink = sink;
    this.entries = [];
    this.offset = 0;
    this.active = false;
  }
  async write(bytes) {
    await this.sink.write(bytes);
    this.offset += bytes.length;
  }
  async add(name, produce) {
    if (this.active) {
      throw new Error('ZIP entries must be written serially.');
    }
    this.active = true;
    try {
      uint32(this.offset, 'ZIP offset');
      const compression = compressionStream();
      const entry = {
        name,
        filename: encoder.encode(name),
        start: this.offset,
        crc: 0xffffffff,
        rawSize: 0,
        packedSize: 0,
        method: compression ? 8 : 0,
        flags: 0x0808,
      }; // UTF-8 and trailing data descriptor.
      await this.write(localRecord(entry));
      await this.write(entry.filename);
      await writeBody(entry, produce, compression, (bytes) =>
        this.write(bytes),
      );
      await this.write(descriptorRecord(entry));
      this.entries.push(entry);
    } finally {
      this.active = false;
    }
  }
  text(name, value) {
    return this.add(name, (writeChunk) => writeChunk(value));
  }
  async finish() {
    if (this.active) {
      throw new Error('Cannot finish an active ZIP entry.');
    }
    if (this.entries.length > 65535) {
      throw new Error('ZIP32 entry limit exceeded.');
    }
    const centralStart = this.offset;
    for (const entry of this.entries) {
      await this.write(centralRecord(entry));
      await this.write(entry.filename);
    }
    const centralLength = this.offset - centralStart;
    uint32(centralStart, 'Central directory offset');
    uint32(centralLength, 'Central directory size');
    uint32(this.offset + 22, 'ZIP archive size');
    await this.write(
      endRecord(this.entries.length, centralStart, centralLength),
    );
    return this.sink.finish();
  }
}

/** Sequential ZIP writer: only compressed chunks and a small central directory. */
export function createZipWriter(sink) {
  return new ZipWriter(sink);
}

/** OPFS keeps completed bytes out of the JavaScript heap. No in-memory fallback. */
export async function createTemporarySink(prefix = 'revogrid-output') {
  if (!globalThis.navigator?.storage?.getDirectory) {
    throw new Error(
      'Large output requires Origin Private File System support on a secure origin.',
    );
  }
  const directory = await navigator.storage.getDirectory();
  const name = `${prefix}-${crypto.randomUUID()}`;
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable().catch(async (error) => {
    await directory.removeEntry(name).catch(() => {});
    throw error;
  });
  let closed = false;
  let size = 0;
  return {
    get size() {
      return size;
    },
    async write(bytes) {
      if (closed) {
        throw new Error('Output is already closed.');
      }
      await writable.write(bytes);
      size += bytes.byteLength;
    },
    async finish() {
      if (!closed) {
        await writable.close();
        closed = true;
      }
      return handle.getFile();
    },
    async dispose() {
      if (!closed) {
        // An errored writer can reject abort even after releasing its lock.
        await writable.abort().catch(() => {});
        closed = true;
      }
      await directory.removeEntry(name);
    },
  };
}

/** Batch small PDF/ZIP records while keeping at most one bounded write pending. */
export function bufferedSink(sink, capacity = 256 * 1024) {
  let buffer = new Uint8Array(capacity);
  let used = 0;
  async function flush() {
    if (!used) {
      return;
    }
    await sink.write(buffer.subarray(0, used));
    used = 0;
  }
  return {
    async write(bytes) {
      if (!(bytes instanceof Uint8Array)) {
        bytes = new Uint8Array(bytes);
      }
      if (bytes.length >= capacity) {
        await flush();
        await sink.write(bytes);
        return;
      }
      if (used + bytes.length > capacity) {
        await flush();
      }
      buffer.set(bytes, used);
      used += bytes.length;
    },
    async finish() {
      await flush();
      buffer = new Uint8Array(0);
      return sink.finish();
    },
    dispose: () => sink.dispose(),
    flush,
  };
}

export function abortIfRequested(signal) {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('Output cancelled', 'AbortError');
  }
}

export function downloadFile(file, name) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The caller owns the file and URL lifetime; a timer cannot prove consumption.
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

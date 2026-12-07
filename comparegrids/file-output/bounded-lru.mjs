/** Exact LRU order without deleting and reinserting hot Map entries. */
export class BoundedLru {
  constructor(maxEntries, maxBytes) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.entries = new Map();
    this.first = undefined;
    this.last = undefined;
    this.stats = {
      entries: 0,
      estimatedBytes: 0,
      peakEstimatedBytes: 0,
      evictions: 0,
    };
  }

  peek(key) {
    return this.entries.get(key)?.value;
  }

  get(key) {
    const last = this.last;
    if (last && last.key === key) {
      return last.value;
    }
    const entry = this.entries.get(key);
    if (entry && entry !== this.last) {
      this.unlink(entry);
      this.append(entry);
    }
    return entry?.value;
  }

  unlink(entry) {
    if (entry.previous) {
      entry.previous.next = entry.next;
    } else {
      this.first = entry.next;
    }
    if (entry.next) {
      entry.next.previous = entry.previous;
    } else {
      this.last = entry.previous;
    }
  }

  append(entry) {
    entry.previous = this.last;
    entry.next = undefined;
    if (this.last) {
      this.last.next = entry;
    } else {
      this.first = entry;
    }
    this.last = entry;
  }

  set(key, value, bytes) {
    if (bytes > this.maxBytes || this.maxEntries < 1) {
      return;
    }
    const existing = this.entries.get(key);
    if (existing) {
      this.unlink(existing);
      this.entries.delete(key);
      this.stats.estimatedBytes -= existing.bytes;
    }
    while (
      this.entries.size >= this.maxEntries ||
      this.stats.estimatedBytes + bytes > this.maxBytes
    ) {
      const oldest = this.first;
      this.unlink(oldest);
      this.entries.delete(oldest.key);
      this.stats.estimatedBytes -= oldest.bytes;
      this.stats.evictions++;
    }
    const entry = { key, value, bytes, previous: undefined, next: undefined };
    this.append(entry);
    this.entries.set(key, entry);
    this.stats.estimatedBytes += bytes;
    this.stats.entries = this.entries.size;
    this.stats.peakEstimatedBytes = Math.max(
      this.stats.peakEstimatedBytes,
      this.stats.estimatedBytes,
    );
  }
}

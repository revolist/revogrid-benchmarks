export function layoutBytes(key, value) {
  return (
    128 +
    String(key).length * 2 +
    (value.glyphs?.length || 0) * 32 +
    (value.positions?.length || 0) * 192
  );
}

/** One synchronous cell may reuse a run without admitting it to the font LRU. */
export class TransientFontCache {
  constructor() {
    this.maxEntries = 1;
    this.maxBytes = 8192;
    this.entry = undefined;
    this.stats = {
      scopes: 0,
      hits: 0,
      misses: 0,
      writes: 0,
      evictions: 0,
      entries: 0,
      estimatedBytes: 0,
      peakEstimatedBytes: 0,
    };
    this.cache = new Proxy(Object.create(null), {
      get: (_target, key) => this.get(key),
      set: (_target, key, value) => this.set(key, value),
    });
  }
  get(key) {
    if (this.entry && this.entry.key === key) {
      this.stats.hits++;
      return this.entry.value;
    }
    this.stats.misses++;
  }
  set(key, value) {
    const bytes = layoutBytes(key, value);
    this.stats.writes++;
    if (bytes <= this.maxBytes) {
      if (this.entry && this.entry.key !== key) {
        this.stats.evictions++;
      }
      this.entry = { key, value };
      this.stats.entries = 1;
      this.stats.estimatedBytes = bytes;
      this.stats.peakEstimatedBytes = Math.max(
        this.stats.peakEstimatedBytes,
        bytes,
      );
    }
    return true;
  }
  clear() {
    this.entry = undefined;
    this.stats.entries = 0;
    this.stats.estimatedBytes = 0;
  }
  snapshot() {
    return {
      ...this.stats,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }
}

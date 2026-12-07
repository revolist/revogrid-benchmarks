import { BoundedLru } from './bounded-lru.mjs';
import { freezeOwnedCoverage } from './pdf-coverage-data.mjs';

const UNKNOWN = -2147483648;

/** Original coverageIndex supplies every cached integer; no shaping is skipped. */
export class CoverageMemo {
  constructor(processor, owner, options = {}) {
    this.processor = processor;
    this.owner = owner;
    this.original = processor.coverageIndex;
    this.maxTables = options.maxTables ?? 32;
    this.maxBytes = options.maxBytes ?? 512 * 1024;
    this.stats = {
      hits: 0,
      misses: 0,
      delegated: 0,
      invalidations: 0,
      frozenTables: 0,
    };
    this.reset();
    const memo = this;
    processor.coverageIndex = function (coverage, glyph) {
      return memo.lookup(this, coverage, glyph);
    };
  }
  reset() {
    const processor = this.processor;
    this.font = processor.font;
    this.table = processor.table;
    this.variation = processor.variationsIndex;
    this.cache = new BoundedLru(this.maxTables, this.maxBytes);
  }
  currentContext() {
    const processor = this.processor;
    if (
      processor.font !== this.font ||
      processor.table !== this.table ||
      processor.variationsIndex !== this.variation
    ) {
      this.stats.invalidations++;
      this.reset();
    }
    return (
      processor.font === this.owner.font && processor.table === this.owner.table
    );
  }
  delegate(receiver, coverage, glyph) {
    this.stats.delegated++;
    return this.original.call(receiver, coverage, glyph);
  }
  admit(coverage) {
    const bytes = 128 + this.owner.numGlyphs * Int32Array.BYTES_PER_ELEMENT;
    if (
      this.maxTables < 1 ||
      bytes > this.maxBytes ||
      !freezeOwnedCoverage(coverage, this.owner.table)
    ) {
      return;
    }
    const values = new Int32Array(this.owner.numGlyphs).fill(UNKNOWN);
    this.cache.set(coverage, values, bytes);
    this.stats.frozenTables++;
    return values;
  }
  lookup(receiver, coverage, glyph) {
    if (receiver !== this.processor || !this.currentContext()) {
      return this.delegate(receiver, coverage, glyph);
    }
    const values = this.cache.get(coverage) || this.admit(coverage);
    if (!values) {
      return this.delegate(receiver, coverage, glyph);
    }
    const id = glyph == null ? receiver.glyphIterator.cur.id : glyph;
    if (!Number.isInteger(id) || id < 0 || id >= this.owner.numGlyphs) {
      return this.delegate(receiver, coverage, id);
    }
    if (values[id] !== UNKNOWN) {
      this.stats.hits++;
      return values[id];
    }
    this.stats.misses++;
    const result = this.original.call(receiver, coverage, id);
    this.remember(values, id, result);
    return result;
  }
  remember(values, id, result) {
    if (Number.isInteger(result) && result >= -1 && result <= 131070) {
      values[id] = result;
    }
  }
  snapshot() {
    return {
      ...this.stats,
      maxTables: this.maxTables,
      maxBytes: this.maxBytes,
      cache: { ...this.cache.stats },
    };
  }
}

const documentCaches = new WeakMap();
const fontCaches = new WeakMap();
import {
  layoutBytes,
  TransientFontCache,
} from './pdf-transient-font-cache.mjs';

/** Count and estimated-byte bounds prevent unique transaction IDs retaining all runs. */
export function boundedLayoutLookup({
  maxEntries = 4096,
  maxBytes = 8 * 1024 * 1024,
} = {}) {
  const entries = new BoundedLru(maxEntries, maxBytes);
  const stats = Object.assign(entries.stats, {
    hits: 0,
    misses: 0,
  });
  const cache = new Proxy(Object.create(null), {
    get(_target, key) {
      const value = entries.get(key);
      if (!value) {
        stats.misses++;
        return undefined;
      }
      stats.hits++;
      return value;
    },
    set(_target, key, value) {
      entries.set(key, value, layoutBytes(key, value));
      return true;
    },
  });
  return { cache, stats, maxEntries, maxBytes };
}

/**
 * PDFKit 0.18.0's EmbeddedFont.layoutCached reads/writes layoutCache[text].
 * This narrow, version-pinned adapter replaces that instance cache only; all
 * glyph shaping, positioning, encoding, embedding and text operators remain
 * PDFKit's own implementation. Build + integration tests guard this dependency.
 */
export function boundFontLayout(document, options) {
  if (options === false) {
    return;
  }
  const font = document._font;
  if (
    !font ||
    typeof font.layoutCached !== 'function' ||
    typeof font.layoutRun !== 'function'
  ) {
    throw new Error(
      'Unsupported PDFKit embedded-font cache contract; use the pinned PDFKit 0.18.0.',
    );
  }
  if (fontCaches.has(font)) {
    return;
  }
  const bounded = boundedLayoutLookup(options);
  bounded.transient = new TransientFontCache();
  font.layoutCache = bounded.cache;
  fontCaches.set(font, bounded);
  let caches = documentCaches.get(document);
  if (!caches) {
    caches = [];
    documentCaches.set(document, caches);
  }
  caches.push(bounded);
}

/** Synchronous scope only: PDFKit still shapes, scales and encodes every value. */
export function withTransientFontLayout(document, callback) {
  const font = document._font;
  const bounded = fontCaches.get(font);
  if (!bounded || font.layoutCache !== bounded.cache) {
    return callback();
  }
  const previous = font.layoutCache;
  const transient = bounded.transient;
  transient.stats.scopes++;
  font.layoutCache = transient.cache;
  try {
    return callback();
  } finally {
    font.layoutCache = previous;
    transient.clear();
  }
}

export function fontCacheStatistics(document) {
  return (documentCaches.get(document) || []).map(
    ({ stats, maxEntries, maxBytes, transient }) => ({
      ...stats,
      maxEntries,
      maxBytes,
      transient: transient.snapshot(),
    }),
  );
}
import { BoundedLru } from './bounded-lru.mjs';

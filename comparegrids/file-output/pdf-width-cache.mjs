import { BoundedLru } from './bounded-lru.mjs';

/** Full-value widths use LRU eviction instead of repeatedly clearing hot values. */
export function createWidthCache(document, painter, enabled = true) {
  if (!enabled) {
    return (text) => document.widthOfString(text);
  }
  const entries = new BoundedLru(8192, 16 * 1024 * 1024);
  return function width(text, bold) {
    const key = `${bold ? 1 : 0}|${text}`;
    const cached = entries.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const value = painter.cachedWidth(text) ?? document.widthOfString(text);
    const size = 96 + key.length * 2;
    entries.set(key, value, size);
    return value;
  };
}

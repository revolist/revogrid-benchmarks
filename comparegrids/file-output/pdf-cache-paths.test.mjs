import test from 'node:test';
import assert from 'node:assert/strict';
import PDFDocument from 'pdfkit';
import { BoundedLru } from './bounded-lru.mjs';
import { PdfPageCommands } from './pdf-page-commands.mjs';

test('bounded LRU preserves touch/peek order, replacement accounting and both limits', () => {
  const cache = new BoundedLru(3, 10);
  cache.set('__proto__', 'prototype', 3);
  cache.set('constructor', 'constructor', 3);
  cache.set('A', 0, 3);
  assert.equal(cache.get('__proto__'), 'prototype');
  cache.set('B', 'B', 3);
  assert.equal(cache.peek('constructor'), undefined);
  assert.equal(cache.peek('A'), 0); // A peek must not promote the entry.
  cache.set('C', 'C', 3);
  assert.equal(cache.get('A'), undefined);
  cache.set('__proto__', 'replacement', 7);
  assert.equal(cache.peek('B'), undefined);
  assert.equal(cache.peek('__proto__'), 'replacement');
  assert.equal(cache.stats.estimatedBytes, 10);
  cache.set('oversized', 'rejected', 11);
  assert.equal(cache.peek('oversized'), undefined);
  cache.set('D', 'D', 4);
  assert.equal(cache.get('C'), undefined);
  assert.equal(cache.get('__proto__'), undefined);
  assert.equal(cache.get('D'), 'D');
  assert.deepEqual(cache.stats, {
    entries: 1,
    estimatedBytes: 4,
    peakEstimatedBytes: 10,
    evictions: 5,
  });
  const disabled = new BoundedLru(0, 100);
  disabled.set('A', 'A', 1);
  assert.equal(disabled.get('A'), undefined);
  assert.equal(disabled.stats.entries, 0);
});

test('MRU reads avoid Map lookups while preserving falsy keys, replacement and eviction', () => {
  const cache = new BoundedLru(2, 100);
  assert.equal(cache.get(undefined), undefined);
  cache.set(undefined, 0, 1);
  const original = cache.entries.get;
  let lookups = 0;
  cache.entries.get = function (key) {
    lookups++;
    return original.call(this, key);
  };
  assert.equal(cache.get(undefined), 0);
  assert.equal(lookups, 0);
  cache.set('other', false, 1);
  lookups = 0;
  assert.equal(cache.get('other'), false);
  assert.equal(lookups, 0);
  assert.equal(cache.get(undefined), 0);
  assert.equal(lookups, 1);
  cache.set('new', null, 1);
  assert.equal(cache.peek('other'), undefined);
  cache.set('new', 'replacement', 2);
  lookups = 0;
  assert.equal(cache.get('new'), 'replacement');
  assert.equal(lookups, 0);
  cache.set(NaN, 'nan', 1);
  assert.equal(cache.get(NaN), 'nan');
  const key = {};
  cache.set(key, 'object', 1);
  assert.equal(cache.get({}), undefined);
  assert.equal(cache.get(key), 'object');
  assert.equal(cache.get(NaN), 'nan');
  cache.set('final', true, 1);
  assert.equal(cache.peek(key), undefined);
  assert.equal(cache.stats.entries, 2);
  assert.ok(cache.stats.estimatedBytes <= 100);
});

test('native page encoding matches PDFKit binary bytes and reference lengths exactly', () => {
  function content(commands, nativeEncoding) {
    const document = new PDFDocument({
      autoFirstPage: false,
      compress: false,
    });
    document.addPage();
    const batch = new PdfPageCommands(document, true, nativeEncoding);
    for (const command of commands) {
      document.addContent(command);
    }
    batch.flush();
    batch.restore();
    const reference = document.page.content;
    const bytes = Buffer.concat(
      reference.buffer.map((part) => Buffer.from(part)),
    );
    assert.equal(reference.data.Length, bytes.length);
    assert.equal(reference.uncompressedLength, bytes.length);
    document.resume();
    document.end();
    return { bytes, stats: batch.stats };
  }
  const ascii = [
    'q',
    '% ASCII including controls:\t\r\n\x00',
    '1 0 0 1 4 5 cm',
    'Q',
  ];
  const encoded = content(ascii, true);
  const original = content(ascii, false);
  assert.deepEqual(encoded.bytes, original.bytes);
  assert.equal(encoded.stats.nativeEncodedPages, 1);
  assert.equal(encoded.stats.binaryFallbackPages, 0);
  assert.equal(original.stats.nativeEncodedPages, 0);
  assert.equal(encoded.bytes.at(-1), 10);
  const nonAscii = ['% Latin1, BMP and surrogate pairs: éÿ € 😀', 'q', 'Q'];
  const fallback = content(nonAscii, true);
  assert.deepEqual(fallback.bytes, content(nonAscii, false).bytes);
  assert.equal(fallback.stats.nativeEncodedPages, 0);
  assert.equal(fallback.stats.binaryFallbackPages, 1);
});

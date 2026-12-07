import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import {
  boundFontLayout,
  fontCacheStatistics,
  withTransientFontLayout,
} from './pdf-font-cache.mjs';
import { createTextPainter } from './pdf-text-cache.mjs';

const require = createRequire(import.meta.url);
const fontVfs = require('pdfmake/build/vfs_fonts.js');

function fixture(t, { bounded = true, page = true } = {}) {
  const document = new PDFDocument({
    autoFirstPage: false,
    fontLayoutCache: false,
    compress: false,
    size: [300, 240],
    margin: 20,
  });
  for (const [name, source] of [
    ['Regular', 'Roboto-Regular.ttf'],
    ['Bold', 'Roboto-Medium.ttf'],
  ]) {
    document.registerFont(name, Buffer.from(fontVfs[source], 'base64'));
  }
  document.font('Regular', 9);
  if (bounded) {
    boundFontLayout(document, { maxEntries: 4, maxBytes: 16384 });
  }
  if (page) {
    document.addPage();
  }
  document.resume();
  t.after(() => document.end());
  return document;
}

function globalFontStats(document) {
  return fontCacheStatistics(document).map((state) => {
    const global = { ...state };
    delete global.transient;
    return global;
  });
}

function templateSnapshot(template) {
  const { parts, font, envelope, advanceWidth, fontId, fontSize, pageHeight } =
    template;
  return { parts, font, envelope, advanceWidth, fontId, fontSize, pageHeight };
}

function commandAdmission(painter) {
  const {
    entries,
    estimatedBytes,
    peakEstimatedBytes,
    evictions,
    hits,
    misses,
  } = painter.stats;
  return {
    entries,
    estimatedBytes,
    peakEstimatedBytes,
    evictions,
    hits,
    misses,
  };
}

const forbiddenMeasure = () =>
  assert.fail('Transient IDs must bypass the shared width cache');

test('transient numeric templates preserve PDFKit operators and avoid global cache admission across pages', (t) => {
  const original = fixture(t);
  const document = fixture(t);
  const reference = createTextPainter(original, {}, true);
  const painter = createTextPainter(document, {}, true);
  for (const [doc, current] of [
    [original, reference],
    [document, painter],
  ]) {
    current.prepare(
      'hot reusable name',
      260,
      (text) => doc.widthOfString(text),
      false,
    );
  }
  const font = document._font;
  const installed = font.layoutCache;
  const before = globalFontStats(document);
  const admission = commandAdmission(painter);
  document.x = 37;
  document.y = 61;
  let template;
  for (const value of ['1', '30000000', '1445569', '9999999999999999']) {
    const expected = reference.prepare(
      value,
      260,
      (text) => original.widthOfString(text),
      false,
    );
    template = painter.prepare(value, 260, forbiddenMeasure, false, false);
    assert.ok(template);
    assert.equal(template.reuseText, false);
    assert.deepEqual(templateSnapshot(template), templateSnapshot(expected));
    assert.equal(template.fontObject, font);
    assert.equal(font.layoutCache, installed);
    assert.deepEqual([document.x, document.y], [37, 61]);
    assert.deepEqual(globalFontStats(document), before);
    assert.deepEqual(commandAdmission(painter), admission);
    assert.equal(painter.cachedWidth(value), undefined);
  }
  const previous = document.page;
  document.addPage();
  assert.notEqual(document.page, previous);
  assert.equal(document.page.fonts[font.id], undefined);
  painter.textPrepared('9999999999999999', template, 20, 30, '#123456');
  assert.equal(document.page.fonts[font.id], font.ref());
  assert.equal(font.layoutCache, installed);
  assert.deepEqual(globalFontStats(document), before);
  assert.deepEqual(commandAdmission(painter), admission);
  assert.equal(painter.stats.transientPrepared, 4);
  assert.equal(painter.stats.transientPageFontRegistrations, 1);
  const transient = fontCacheStatistics(document)[0].transient;
  assert.equal(transient.scopes, 5);
  assert.ok(transient.hits > 0);
  assert.equal(transient.entries, 0);
  assert.equal(transient.estimatedBytes, 0);
  painter.flush();
});

test('a transient scope restores the captured font cache on return, throw and font changes', (t) => {
  const document = fixture(t);
  const regular = document._font;
  const regularCache = regular.layoutCache;
  document.font('Bold', 9);
  boundFontLayout(document);
  const bold = document._font;
  const boldCache = bold.layoutCache;
  document.font('Regular', 9);
  const before = globalFontStats(document);
  const token = {};
  assert.equal(
    withTransientFontLayout(document, () => {
      assert.notEqual(regular.layoutCache, regularCache);
      document.widthOfString('30000000');
      document.widthOfString('30000000');
      return token;
    }),
    token,
  );
  assert.equal(regular.layoutCache, regularCache);
  const failure = new Error('Failure after switching the current font');
  assert.throws(
    () =>
      withTransientFontLayout(document, () => {
        document.widthOfString('30000001');
        document.font('Bold', 9);
        assert.equal(bold.layoutCache, boldCache);
        throw failure;
      }),
    (error) => error === failure,
  );
  assert.equal(document._font, bold);
  assert.equal(regular.layoutCache, regularCache);
  assert.equal(bold.layoutCache, boldCache);
  assert.deepEqual(globalFontStats(document), before);
  for (const { transient } of fontCacheStatistics(document)) {
    assert.equal(transient.entries, 0);
    assert.equal(transient.estimatedBytes, 0);
  }
  document.font('Regular', 9);
  document.widthOfString('reusable');
  document.widthOfString('reusable');
  assert.ok(fontCacheStatistics(document)[0].hits > before[0].hits);
});

test('transient runs obey one-entry and byte caps and do not replace absent or foreign caches', (t) => {
  const document = fixture(t);
  const installed = document._font.layoutCache;
  withTransientFontLayout(document, () => {
    for (const value of ['30000000', '30000001']) {
      document.widthOfString(value);
      const state = fontCacheStatistics(document)[0].transient;
      assert.equal(state.entries, 1);
      assert.ok(state.estimatedBytes > 0 && state.estimatedBytes <= 8192);
    }
    const oversized = '9'.repeat(100);
    document.widthOfString(oversized);
    assert.equal(document._font.layoutCache[oversized], undefined);
    const state = fontCacheStatistics(document)[0].transient;
    assert.equal(state.maxEntries, 1);
    assert.equal(state.maxBytes, 8192);
    assert.ok(state.entries <= 1 && state.peakEstimatedBytes <= 8192);
  });
  assert.equal(document._font.layoutCache, installed);
  assert.equal(fontCacheStatistics(document)[0].transient.entries, 0);
  const foreign = Object.create(null);
  document._font.layoutCache = foreign;
  withTransientFontLayout(document, () =>
    assert.equal(document._font.layoutCache, foreign),
  );
  assert.equal(document._font.layoutCache, foreign);
  document._font.layoutCache = installed;
  const uncached = fixture(t, { bounded: false });
  withTransientFontLayout(uncached, () => {
    assert.equal(uncached._font.layoutCache, undefined);
    uncached.widthOfString('30000000');
  });
  assert.equal(uncached._font.layoutCache, undefined);
  assert.deepEqual(fontCacheStatistics(uncached), []);
});

test('transient preparation restores cache, cursor and capture hook after width or capture errors', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(document, {}, true);
  const installed = document._font.layoutCache;
  const addContent = document.addContent;
  document.x = 41;
  document.y = 63;
  for (const method of ['widthOfString', 'text']) {
    const original = document[method];
    const failure = new Error(`Failure in ${method}`);
    document[method] = function (...args) {
      if (method === 'text') {
        original.apply(this, args);
      }
      this.x = -1;
      this.y = -2;
      throw failure;
    };
    try {
      assert.throws(
        () => painter.prepare('30000001', 260, forbiddenMeasure, false, false),
        (error) => error === failure,
      );
      assert.deepEqual([document.x, document.y], [41, 63]);
      assert.equal(document._font.layoutCache, installed);
      assert.equal(document.addContent, addContent);
      assert.equal(fontCacheStatistics(document)[0].transient.entries, 0);
      assert.equal(painter.stats.entries, 0);
    } finally {
      document[method] = original;
    }
  }
});

test('nondecimal, wrapped and disabled paths retain ordinary preparation behavior', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(document, {}, true);
  let measured = 0;
  const measure = (value) => {
    measured++;
    return document.widthOfString(value);
  };
  for (const value of [
    'office ﬁ 1⁄2 a\u0301',
    '1 234',
    '１２３',
    '12345678901234567',
  ]) {
    const before = measured;
    const template = painter.prepare(value, 260, measure, false, false);
    assert.ok(template);
    assert.notEqual(template.reuseText, false);
    assert.equal(measured, before + 1);
  }
  const wrapped = fixture(t);
  const wrappedPainter = createTextPainter(wrapped, {}, true);
  const glyphs = wrapped._font.subset.glyphs.slice();
  assert.equal(
    wrappedPainter.prepare('30000000', 1, forbiddenMeasure, false, false),
    undefined,
  );
  assert.deepEqual(wrapped._font.subset.glyphs, glyphs);
  assert.equal(wrappedPainter.stats.transientWrapFallbacks, 1);
  for (const value of ['', 'a\rb', 'a\nb', 'a\tb']) {
    assert.equal(
      painter.prepare(value, 260, forbiddenMeasure, false, false),
      undefined,
    );
  }
  const disabled = createTextPainter(document, {}, true, false);
  const before = measured;
  assert.ok(disabled.prepare('30000002', 260, measure, false, false));
  assert.equal(measured, before + 1);
  assert.equal(disabled.stats.transientPrepared, 0);
  assert.equal(
    createTextPainter(document, false, true).prepare(
      '1',
      260,
      forbiddenMeasure,
      false,
      false,
    ),
    undefined,
  );
  assert.equal(
    createTextPainter(document, {}, false).prepare(
      '1',
      260,
      forbiddenMeasure,
      false,
      false,
    ),
    undefined,
  );
  const noPage = fixture(t, { page: false });
  assert.equal(
    createTextPainter(noPage, {}, true).prepare(
      '1',
      260,
      forbiddenMeasure,
      false,
      false,
    ),
    undefined,
  );
});

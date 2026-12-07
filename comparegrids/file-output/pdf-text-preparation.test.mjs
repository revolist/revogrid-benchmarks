import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { createTextPainter } from './pdf-text-cache.mjs';

const require = createRequire(import.meta.url);
const fontVfs = require('pdfmake/build/vfs_fonts.js');

function fixture(t, page = true) {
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
  if (page) {
    document.addPage();
  }
  document.resume();
  t.after(() => document.end());
  return document;
}

function encodingState(document) {
  const font = document._font;
  return {
    glyphs: font.subset.glyphs.slice(),
    mapping: { ...font.subset.mapping },
    unicode: font.unicode.map((points) => points?.slice()),
    widths: font.widths.slice(),
    pageFonts: Object.keys(document.page?.fonts || {}),
  };
}

test('preparation preserves the cursor and measures only uncached values', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(document, {}, true);
  const value = 'office a\u0301 1\u20442 João';
  let measurements = 0;
  const measure = (text, bold) => {
    assert.equal(text, value);
    assert.equal(bold, false);
    measurements++;
    return document.widthOfString(text);
  };
  document.x = 37;
  document.y = 61;
  const template = painter.prepare(value, 260, measure, false);
  assert.ok(template);
  assert.equal(template.advanceWidth, document.widthOfString(value));
  assert.equal(template.fontObject, document._font);
  assert.equal(template.fontId, document._font.id);
  assert.equal(template.fontSize, 9);
  assert.equal(template.pageHeight, 240);
  assert.deepEqual([document.x, document.y], [37, 61]);
  assert.equal(painter.prepare(value, 260, measure, false), template);
  assert.equal(painter.prepare(value, 1, measure, false), undefined);
  assert.equal(measurements, 1);
  assert.deepEqual([document.x, document.y], [37, 61]);

  const originalText = document.text;
  const originalAddContent = document.addContent;
  const failure = new Error('Failure after real PDFKit capture');
  document.text = function (...args) {
    originalText.apply(this, args);
    throw failure;
  };
  try {
    assert.throws(
      () =>
        painter.prepare(
          'uncached affine',
          260,
          (text) => document.widthOfString(text),
          false,
        ),
      (error) => error === failure,
    );
    assert.deepEqual([document.x, document.y], [37, 61]);
    assert.equal(document.addContent, originalAddContent);
  } finally {
    document.text = originalText;
  }
});

test('over-wide and unsupported inputs do not encode glyphs or register resources', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(document, {}, true);
  const before = encodingState(document);
  let measurements = 0;
  const measure = (text) => {
    measurements++;
    return document.widthOfString(text);
  };
  document.x = 43;
  document.y = 67;
  assert.equal(
    painter.prepare('office a\u0301 12\u204434', 1, measure, false),
    undefined,
  );
  assert.equal(measurements, 1);
  assert.deepEqual(encodingState(document), before);
  const forbiddenMeasure = () =>
    assert.fail('This path must not measure or capture');
  for (const value of ['', 'a\rb', 'a\nb', 'a\tb']) {
    assert.equal(
      painter.prepare(value, 260, forbiddenMeasure, false),
      undefined,
    );
  }
  assert.equal(
    createTextPainter(document, false, true).prepare(
      'office',
      260,
      forbiddenMeasure,
      false,
    ),
    undefined,
  );
  assert.equal(
    createTextPainter(document, {}, false).prepare(
      'office',
      260,
      forbiddenMeasure,
      false,
    ),
    undefined,
  );
  const noPage = fixture(t, false);
  assert.equal(
    createTextPainter(noPage, {}, true).prepare(
      'office',
      260,
      forbiddenMeasure,
      false,
    ),
    undefined,
  );
  assert.deepEqual(encodingState(document), before);
  assert.deepEqual([document.x, document.y], [43, 67]);
});

test('a retained template survives eviction and registers its font after a page break', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(
    document,
    { maxEntries: 1, maxBytes: 65536 },
    true,
  );
  const value = 'office a\u0301 1\u20442';
  const measure = (text) => document.widthOfString(text);
  const template = painter.prepare(value, 260, measure, false);
  assert.ok(template);
  assert.ok(painter.prepare('different value', 260, measure, false));
  assert.ok(painter.stats.evictions > 0);
  const previous = document.page;
  assert.ok(previous.fonts[template.fontId]);
  document.addPage();
  assert.notEqual(document.page, previous);
  assert.equal(document.page.fonts[template.fontId], undefined);
  const registrations = painter.stats.pageFontRegistrations;
  painter.textPrepared(value, template, 20, 30, '#123456');
  assert.equal(document.page.fonts[template.fontId], document._font.ref());
  assert.equal(painter.stats.pageFontRegistrations, registrations + 1);
  assert.equal(painter.stats.preparedDraws, 1);
  painter.flush();
  assert.equal(painter.pageStatistics.pages, 1);
});

test('prepared drawing rejects changed font objects, IDs, sizes and page heights', (t) => {
  const document = fixture(t);
  const painter = createTextPainter(document, {}, true);
  const value = 'office a\u0301';
  const template = painter.prepare(
    value,
    260,
    (text) => document.widthOfString(text),
    false,
  );
  const font = document._font;
  const rejected = () =>
    assert.throws(
      () => painter.textPrepared(value, template, 20, 30),
      /Prepared PDF text font, size or page height changed/,
    );
  document._font = Object.create(font);
  try {
    rejected();
  } finally {
    document._font = font;
  }
  const id = font.id;
  font.id = `${id}-changed`;
  try {
    rejected();
  } finally {
    font.id = id;
  }
  document.font('Bold', 9);
  rejected();
  document.font('Regular', 10);
  rejected();
  document.fontSize(9);
  document.addPage({ size: [300, 260], margin: 20 });
  rejected();
  assert.equal(painter.stats.preparedDraws, 0);
  assert.equal(painter.stats.pageFontRegistrations, 0);
});

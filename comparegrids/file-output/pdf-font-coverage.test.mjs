import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import {
  registerOwnedPdfFont,
  boundFontCoverage,
  fontCoverageStatistics,
} from './pdf-font-coverage.mjs';

const require = createRequire(import.meta.url);
const fontVfs = require('pdfmake/build/vfs_fonts.js');
const fonts = {
  Regular: Buffer.from(fontVfs['Roboto-Regular.ttf'], 'base64'),
  Bold: Buffer.from(fontVfs['Roboto-Medium.ttf'], 'base64'),
};

function fixture(t, owned = true) {
  const document = new PDFDocument({
    autoFirstPage: false,
    fontLayoutCache: false,
    compress: false,
  });
  document.addPage();
  for (const [name, bytes] of Object.entries(fonts)) {
    if (owned) {
      registerOwnedPdfFont(document, name, bytes);
    } else {
      document.registerFont(name, bytes);
    }
  }
  document.font('Regular', 9);
  document.resume();
  t.after(() => document.end());
  return document;
}

function engine(document) {
  return document._font.font._layoutEngine.engine;
}

function processor(document) {
  const value = engine(document).GPOSProcessor;
  assert.ok(value, 'Pinned Roboto must expose the GPOS processor');
  return value;
}

function statistics(document) {
  return fontCoverageStatistics(document).flatMap((font) => font.processors);
}

function snapshot(run) {
  return {
    glyphs: run.glyphs.map((glyph) => ({
      id: glyph.id,
      codePoints: [...glyph.codePoints],
    })),
    positions: run.positions.map((position) => ({ ...position })),
    script: Array.isArray(run.script) ? run.script.slice() : run.script,
    language: run.language,
    direction: run.direction,
    features: { ...run.features },
    advanceWidth: run.advanceWidth,
    advanceHeight: run.advanceHeight,
  };
}

function shape(document, text, features, script, language, direction) {
  let requestedFeatures;
  if (Array.isArray(features)) {
    requestedFeatures = features.slice();
  } else if (features !== undefined) {
    requestedFeatures = { ...features };
  }
  return document._font.font.layout(
    text,
    requestedFeatures,
    Array.isArray(script) ? script.slice() : script,
    language,
    direction,
  );
}

// Test-only metadata attached to an already owned parsed table. Production
// admission is established by the private renderer/font registration boundary.
function ownedCoverage(table, value) {
  Object.defineProperty(value, 'parent', { value: table });
  return value;
}

function glyphCoverage(table, glyphs) {
  return ownedCoverage(table, {
    version: 1,
    glyphCount: glyphs.length,
    glyphs,
  });
}

test('owned coverage memo preserves real glyph runs, encoding and subsetting', (t) => {
  const original = fixture(t, false);
  const candidate = fixture(t);
  const requests = [
    ['30000001'],
    ['office affine ffi fi AV'],
    ['João Ω България'],
    ['a\u0301 a\u0323\u0301 x\u0308'],
    ['12\u204434', { frac: true }, 'latn', 'ENG', 'ltr'],
    ['office AV', { liga: false, kern: false }, 'latn', 'TRK', 'ltr'],
    ['office', ['liga', 'kern'], ['missing', 'latn'], undefined, 'rtl'],
    ['30000002', undefined, 'zzzz', null, 'ltr'],
  ];
  for (const name of ['Regular', 'Bold']) {
    original.font(name, 9);
    candidate.font(name, 9);
    const layout = engine(candidate);
    const methods = Object.fromEntries(
      ['setup', 'substitute', 'position', 'cleanup'].map((key) => [
        key,
        layout[key],
      ]),
    );
    const apply = [
      layout.GSUBProcessor.applyFeatures,
      layout.GPOSProcessor.applyFeatures,
    ];
    boundFontCoverage(candidate, name);
    for (const request of requests) {
      for (let repetition = 0; repetition < 2; repetition++) {
        assert.deepEqual(
          snapshot(shape(candidate, ...request)),
          snapshot(shape(original, ...request)),
          `${name}: ${request[0]}`,
        );
      }
      assert.deepEqual(
        candidate._font.encode(request[0]),
        original._font.encode(request[0]),
        `PDFKit encoding: ${name}: ${request[0]}`,
      );
      assert.deepEqual(
        candidate._font.font.getAvailableFeatures('latn', 'ENG'),
        original._font.font.getAvailableFeatures('latn', 'ENG'),
      );
    }
    for (const [key, value] of Object.entries(methods)) {
      assert.equal(layout[key], value);
    }
    assert.equal(layout.GSUBProcessor.applyFeatures, apply[0]);
    assert.equal(layout.GPOSProcessor.applyFeatures, apply[1]);
    const expectedSubset = original._font.subset.encode();
    const actualSubset = candidate._font.subset.encode();
    assert.ok(actualSubset.length > 0);
    assert.deepEqual(Buffer.from(actualSubset), Buffer.from(expectedSubset));
  }
  const stats = statistics(candidate);
  assert.ok(stats.some((item) => item.hits > 0));
  assert.ok(stats.some((item) => item.frozenTables > 0));
  assert.equal(fontCoverageStatistics(candidate).length, 2);
  assert.deepEqual(fontCoverageStatistics(original), []);
});

test('coverage memo retains first matches, cached misses and omitted glyphs', (t) => {
  const document = fixture(t);
  const current = processor(document);
  const original = current.coverageIndex;
  const first = glyphCoverage(current.table, [4, 8, 4, 0]);
  const ranges = ownedCoverage(current.table, {
    version: 2,
    rangeCount: 3,
    rangeRecords: [
      { start: 2, end: 6, startCoverageIndex: 20 },
      { start: 4, end: 10, startCoverageIndex: 200 },
      { start: 0, end: 0, startCoverageIndex: 7 },
    ],
  });
  boundFontCoverage(document, 'Regular');
  current.glyphIterator = { cur: { id: 8 } };
  for (const coverage of [first, ranges]) {
    for (const glyph of [4, 8, 0, 1, 4, 1, null, undefined]) {
      assert.equal(
        current.coverageIndex(coverage, glyph),
        original.call(current, coverage, glyph),
      );
    }
    for (const glyph of ['4', 4.5, -1, 70000, NaN, Infinity]) {
      assert.equal(
        current.coverageIndex(coverage, glyph),
        original.call(current, coverage, glyph),
        `Original unusual-input behavior: ${String(glyph)}`,
      );
    }
    assert.ok(Object.isFrozen(coverage));
  }
  assert.equal(current.coverageIndex(first, 4), 0);
  assert.equal(current.coverageIndex(ranges, 4), 22);
  assert.ok(Object.isFrozen(first.glyphs));
  assert.ok(Object.isFrozen(ranges.rangeRecords));
  assert.ok(ranges.rangeRecords.every(Object.isFrozen));
  assert.throws(() => {
    first.glyphs[0] = 9;
  }, TypeError);
  assert.throws(() => {
    first.glyphs = [9];
  }, TypeError);
  assert.throws(() => {
    ranges.rangeRecords[0].start = 9;
  }, TypeError);
  assert.ok(!Object.isFrozen(current.table));
  assert.ok(statistics(document).some((item) => item.hits > 0));
});

test('foreign, accessor-backed and malformed coverage retains original behavior', (t) => {
  const document = fixture(t);
  const current = processor(document);
  const original = current.coverageIndex;
  boundFontCoverage(document, 'Regular');
  const foreign = { version: 1, glyphCount: 2, glyphs: [1, 3] };
  assert.equal(current.coverageIndex(foreign, 1), 0);
  foreign.glyphs[0] = 2;
  assert.equal(current.coverageIndex(foreign, 1), -1);
  assert.equal(current.coverageIndex(foreign, 2), 0);
  assert.ok(!Object.isFrozen(foreign));
  assert.ok(!Object.isFrozen(foreign.glyphs));

  let reads = 0;
  const accessor = glyphCoverage(current.table, [3, 7]);
  Object.defineProperty(accessor.glyphs, '0', {
    configurable: true,
    enumerable: true,
    get() {
      reads++;
      return 3;
    },
  });
  assert.equal(current.coverageIndex(accessor, 3), 0);
  assert.equal(reads, 1, 'Admission must not evaluate the element getter');
  assert.ok(!Object.isFrozen(accessor));
  assert.ok(!Object.isFrozen(accessor.glyphs));

  let parentReads = 0;
  const foreignParent = { version: 1, glyphCount: 1, glyphs: [3] };
  Object.defineProperty(foreignParent, 'parent', {
    get() {
      parentReads++;
      return current.table;
    },
  });
  assert.equal(current.coverageIndex(foreignParent, 3), 0);
  assert.equal(parentReads, 0, 'Ancestry admission must not invoke accessors');
  assert.ok(!Object.isFrozen(foreignParent));

  const malformed = ownedCoverage(current.table, { version: 1, glyphs: null });
  assert.throws(() => original.call(current, malformed, 3), TypeError);
  assert.throws(() => current.coverageIndex(malformed, 3), TypeError);
  assert.ok(!Object.isFrozen(malformed));
  const unknown = ownedCoverage(current.table, { version: 99 });
  assert.equal(current.coverageIndex(unknown, 3), -1);
  assert.ok(!Object.isFrozen(unknown));
  assert.ok(statistics(document).some((item) => item.delegated > 0));
});

test('coverage storage is bounded and context changes do not reuse old entries', (t) => {
  const document = fixture(t);
  const current = processor(document);
  const other = fixture(t);
  const original = current.coverageIndex;
  const options = {
    maxTables: 2,
    maxBytes: current.font.numGlyphs * 8 + 4096,
  };
  boundFontCoverage(document, 'Regular', options);
  const coverages = [1, 2, 3, 4, 5].map((glyph) =>
    glyphCoverage(current.table, [glyph]),
  );
  for (const coverage of coverages) {
    assert.equal(current.coverageIndex(coverage, coverage.glyphs[0]), 0);
  }
  const stats = statistics(document).find(
    (item) => item.name === 'GPOSProcessor',
  );
  assert.ok(stats.cache.entries <= 2);
  assert.ok(stats.cache.estimatedBytes <= options.maxBytes);
  assert.ok(stats.cache.peakEstimatedBytes <= options.maxBytes);
  assert.ok(stats.cache.evictions > 0);
  const saved = {
    font: current.font,
    table: current.table,
    variationsIndex: current.variationsIndex,
  };
  for (const [key, value] of [
    ['font', processor(other).font],
    ['table', processor(other).table],
    ['variationsIndex', saved.variationsIndex + 1],
  ]) {
    try {
      current[key] = value;
      assert.equal(
        current.coverageIndex(coverages[4], 5),
        original.call(current, coverages[4], 5),
      );
    } finally {
      current[key] = saved[key];
    }
    assert.equal(current.coverageIndex(coverages[4], 5), 0);
  }
  assert.ok(statistics(document).some((item) => item.invalidations > 0));
  assert.deepEqual(fontCoverageStatistics(other), []);
  assert.equal(
    current.coverageIndex.call(processor(other), coverages[0], 1),
    original.call(processor(other), coverages[0], 1),
  );

  const tiny = fixture(t);
  const tinyProcessor = processor(tiny);
  boundFontCoverage(tiny, 'Regular', { maxTables: 1, maxBytes: 1 });
  const tooLarge = glyphCoverage(tinyProcessor.table, [3]);
  assert.equal(tinyProcessor.coverageIndex(tooLarge, 3), 0);
  const tinyStats = statistics(tiny);
  assert.ok(tinyStats.every((item) => item.cache.entries === 0));
  assert.ok(tinyStats.every((item) => item.cache.estimatedBytes <= 1));
});

test('disabled and preexisting fonts are not admitted as newly owned metadata', (t) => {
  const disabled = fixture(t);
  const disabledProcessor = processor(disabled);
  const unchanged = disabledProcessor.coverageIndex;
  boundFontCoverage(disabled, 'Regular', false);
  assert.equal(disabledProcessor.coverageIndex, unchanged);
  assert.deepEqual(fontCoverageStatistics(disabled), []);

  const preexisting = fixture(t, false);
  const existingProcessor = processor(preexisting);
  const original = existingProcessor.coverageIndex;
  registerOwnedPdfFont(preexisting, 'Regular', fonts.Regular);
  preexisting.font('Regular', 9);
  boundFontCoverage(preexisting, 'Regular');
  assert.equal(processor(preexisting), existingProcessor);
  assert.equal(existingProcessor.coverageIndex, original);
  assert.deepEqual(fontCoverageStatistics(preexisting), []);
});

test('own array method overrides remain on the original mutable fallback', (t) => {
  const document = fixture(t);
  const current = processor(document);
  boundFontCoverage(document, 'Regular');
  const stateful = glyphCoverage(current.table, [3, 7]);
  let answer = 0;
  Object.defineProperty(stateful.glyphs, 'indexOf', {
    value() {
      return answer++;
    },
  });
  assert.equal(current.coverageIndex(stateful, 3), 0);
  assert.equal(current.coverageIndex(stateful, 3), 1);
  assert.ok(!Object.isFrozen(stateful.glyphs));

  const validationMethod = glyphCoverage(current.table, [3]);
  Object.defineProperty(validationMethod.glyphs, 'every', {
    value() {
      throw new Error('Unsupported array methods must not be invoked');
    },
  });
  assert.equal(current.coverageIndex(validationMethod, 3), 0);
  assert.ok(!Object.isFrozen(validationMethod));

  const ranges = ownedCoverage(current.table, {
    version: 2,
    rangeCount: 2,
    rangeRecords: [
      { start: 1, end: 3, startCoverageIndex: 0 },
      { start: 1, end: 3, startCoverageIndex: 10 },
    ],
  });
  let selected = 0;
  Object.defineProperty(ranges.rangeRecords, Symbol.iterator, {
    value: function* () {
      yield this[selected];
    },
  });
  assert.equal(current.coverageIndex(ranges, 3), 2);
  selected = 1;
  assert.equal(current.coverageIndex(ranges, 3), 12);
  assert.ok(!Object.isFrozen(ranges.rangeRecords));
});

test('omitted and null glyphs preserve one original iterator resolution', (t) => {
  const document = fixture(t);
  const current = processor(document);
  const owned = glyphCoverage(current.table, [2, 3]);
  const foreign = { version: 1, glyphCount: 2, glyphs: [2, 3] };
  boundFontCoverage(document, 'Regular');
  let reads = 0;
  current.glyphIterator = {
    get cur() {
      reads++;
      return { id: reads === 1 ? 2 : 3 };
    },
  };
  for (const coverage of [owned, foreign]) {
    for (const glyph of [undefined, null]) {
      reads = 0;
      assert.equal(current.coverageIndex(coverage, glyph), 0);
      assert.equal(reads, 1);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import {
  boundFontSetup,
  fontSetupStatistics,
  memoizeFontProcessor,
} from './pdf-font-setup.mjs';

const require = createRequire(import.meta.url);
const fontVfs = require('pdfmake/build/vfs_fonts.js');
const fonts = {
  Regular: Buffer.from(fontVfs['Roboto-Regular.ttf'], 'base64'),
  Bold: Buffer.from(fontVfs['Roboto-Medium.ttf'], 'base64'),
};

function fixture(t) {
  const document = new PDFDocument({
    autoFirstPage: false,
    fontLayoutCache: false,
    compress: false,
  });
  document.addPage();
  for (const [name, bytes] of Object.entries(fonts)) {
    document.registerFont(name, bytes);
  }
  document.font('Regular', 9);
  document.resume();
  t.after(() => document.end());
  return document;
}

function engine(document) {
  return document._font.font._layoutEngine.engine;
}

function runSnapshot(run) {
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

function freshFeatures(features) {
  if (Array.isArray(features)) {
    return features.slice();
  }
  return features === undefined ? undefined : { ...features };
}

function shape(document, text, features, script, language, direction) {
  return document._font.font.layout(
    text,
    freshFeatures(features),
    Array.isArray(script) ? script.slice() : script,
    language,
    direction,
  );
}

function selection(processor) {
  return {
    scriptTag: processor.scriptTag,
    languageTag: processor.languageTag,
    direction: processor.direction,
    features: Object.fromEntries(
      Object.entries(processor.features).map(([tag, feature]) => [
        tag,
        Array.from(feature.lookupListIndexes),
      ]),
    ),
  };
}

function lookupSignature(lookups) {
  return lookups.map(({ feature, index, lookup }) => ({
    feature,
    index,
    type: lookup.lookupType,
  }));
}

function processorPair(t, name = 'GPOSProcessor') {
  const original = engine(fixture(t))[name];
  const candidate = engine(fixture(t))[name];
  assert.ok(original && candidate, `Pinned Roboto must expose ${name}`);
  const memo = memoizeFontProcessor(candidate);
  function select(script, language, direction) {
    const request = () => (Array.isArray(script) ? script.slice() : script);
    const expected = original.selectScript(request(), language, direction);
    const actual = candidate.selectScript(request(), language, direction);
    assert.equal(actual, expected);
    assert.deepEqual(selection(candidate), selection(original));
    return actual;
  }
  function lookups(features, exclude) {
    const expected = original.lookupsForFeatures(features, exclude);
    const actual = candidate.lookupsForFeatures(features, exclude);
    assert.deepEqual(lookupSignature(actual), lookupSignature(expected));
    return actual;
  }
  return { original, candidate, memo, select, lookups };
}

function tableView(table, properties) {
  const view = Object.create(table);
  for (const [name, value] of Object.entries(properties)) {
    Object.defineProperty(view, name, { value, enumerable: true });
  }
  return view;
}

test('setup memo preserves real glyph runs and PDFKit-scaled positions', (t) => {
  const original = fixture(t);
  const candidate = fixture(t);
  const advanced = engine(candidate);
  const unchanged = {
    setup: advanced.setup,
    substitute: advanced.substitute,
    position: advanced.position,
    cleanup: advanced.cleanup,
    GSUB: advanced.GSUBProcessor.applyFeatures,
    GPOS: advanced.GPOSProcessor.applyFeatures,
  };
  boundFontSetup(candidate);
  const texts = [
    '30000000',
    '-12345.67',
    '10/7/2026',
    'office affine ffi fi AV',
    'a\u0301 a\u0323\u0301 x\u0308',
    '1\u20442 12\u204434',
    'João Ω България',
    'a\u200Db A\u{1f600}B',
  ];
  for (const text of texts) {
    for (let repetition = 0; repetition < 2; repetition++) {
      const expected = shape(original, text);
      const actual = shape(candidate, text);
      assert.deepEqual(runSnapshot(actual), runSnapshot(expected), text);
      if (text === '30000000') {
        assert.equal(actual.script, 'zzzz');
      }
      const scaled = candidate._font.layoutRun(text);
      assert.deepEqual(
        runSnapshot(scaled),
        runSnapshot(original._font.layoutRun(text)),
        `PDFKit scaling: ${text}`,
      );
      const repeated = candidate._font.layoutRun(text);
      assert.notEqual(repeated, scaled);
      assert.notEqual(repeated.positions, scaled.positions);
      assert.deepEqual(runSnapshot(repeated), runSnapshot(scaled));
    }
  }
  for (const name of ['setup', 'substitute', 'position', 'cleanup']) {
    assert.equal(advanced[name], unchanged[name]);
  }
  assert.equal(advanced.GSUBProcessor.applyFeatures, unchanged.GSUB);
  assert.equal(advanced.GPOSProcessor.applyFeatures, unchanged.GPOS);
  const statistics = fontSetupStatistics(candidate)[0].processors;
  assert.ok(statistics.every((item) => item.selectionHits > 0));
  assert.ok(statistics.every((item) => item.lookupHits > 0));
  assert.deepEqual(fontSetupStatistics(original), []);
});

test('language, feature and available-feature changes preserve shaping', (t) => {
  const original = fixture(t);
  const candidate = fixture(t);
  boundFontSetup(candidate, false);
  assert.deepEqual(fontSetupStatistics(candidate), []);
  const requests = [
    [undefined, undefined, undefined, undefined],
    [{ liga: false, kern: false }, 'latn', 'ENG', 'ltr'],
    [{ liga: true, kern: true }, 'latn', 'TRK', 'ltr'],
    [['liga', 'kern'], ['missing', 'latn'], 'ENG ', 'ltr'],
    [{ frac: true }, 'latn', 'ZZZ', 'ltr'],
    [undefined, 'latn', undefined, 'rtl'],
    [undefined, 'zzzz', null, 'ltr'],
  ];
  for (const name of ['Regular', 'Bold', 'Regular']) {
    original.font(name, 9);
    candidate.font(name, 9);
    boundFontSetup(candidate);
    boundFontSetup(candidate);
    for (const request of requests) {
      assert.deepEqual(
        runSnapshot(
          shape(candidate, 'office a\u0301 12\u204434 AV', ...request),
        ),
        runSnapshot(
          shape(original, 'office a\u0301 12\u204434 AV', ...request),
        ),
      );
      assert.deepEqual(
        candidate._font.font.getAvailableFeatures('latn', 'ENG'),
        original._font.font.getAvailableFeatures('latn', 'ENG'),
      );
      assert.deepEqual(
        runSnapshot(shape(candidate, '30000001')),
        runSnapshot(shape(original, '30000001')),
      );
    }
  }
  assert.equal(fontSetupStatistics(candidate).length, 2);
});

test('ordered script requests and unsupported interleaving preserve selector state', (t) => {
  for (const name of ['GSUBProcessor', 'GPOSProcessor']) {
    const pair = processorPair(t, name);
    pair.select('zzzz', null, 'ltr');
    pair.select('zzzz', null, 'ltr');
    const scripts = ['missing', 'latn'];
    pair.select(scripts, undefined, 'ltr');
    pair.select(scripts, undefined, 'ltr');
    scripts.reverse();
    pair.select(scripts, undefined, 'ltr');
    assert.ok(pair.memo.stats.selectionHits > 0);

    // Restrict only the actual parsed script registry. Fontkit's selector and
    // feature tables remain real; neither custom tag has a default fallback.
    for (const processor of [pair.original, pair.candidate]) {
      const script = processor.table.scriptList[0].script;
      processor.table = tableView(processor.table, {
        scriptList: [
          { tag: 'qaaa', script },
          { tag: 'qaab', script },
        ],
      });
      processor.script = null;
      processor.scriptTag = null;
    }
    assert.equal(pair.select('qaaa', null, 'ltr'), 'qaaa');
    assert.equal(pair.select('missing', null, 'rtl'), 'qaaa');
    assert.equal(pair.candidate.direction, 'ltr');
    pair.select('missing', null, 'rtl');
    assert.equal(pair.select('qaab', null, 'rtl'), 'qaab');
    assert.equal(pair.select('missing', null, 'ltr'), 'qaab');
    assert.equal(pair.candidate.direction, 'rtl');
    const delegated = pair.candidate.selectScript.call(
      pair.original,
      'missing',
      null,
      'ltr',
    );
    assert.equal(delegated, 'qaab');
    assert.equal(pair.memo.stats.selectionDelegated, 1);
  }
});

test('lookup memo retains ordering, duplicates, exclusions and bounded entries', (t) => {
  for (const name of ['GSUBProcessor', 'GPOSProcessor']) {
    const pair = processorPair(t, name);
    pair.select('latn', null, 'ltr');
    const tags = Object.keys(pair.original.features).filter(
      (tag) => pair.original.features[tag].lookupListIndexes.length,
    );
    assert.ok(tags.length, `Pinned Roboto has no ${name} feature lookups`);
    const first = tags[0];
    const second = tags[1] || first;
    for (const features of [
      [first],
      [first, second],
      [second, first],
      [first, first],
      ['unknown\u0000tag', first],
    ]) {
      pair.lookups(features);
      pair.lookups(features.slice());
    }
    const single = pair.lookups([first]);
    assert.equal(pair.lookups([first, first]).length, single.length * 2);
    const excluded = single[0].index;
    assert.ok(
      pair
        .lookups([first, first], [excluded])
        .every((item) => item.index !== excluded),
    );
    pair.lookups([first], []);
    pair.lookups(new Set([first]));
    assert.ok(pair.memo.stats.lookupDelegated >= 3);
    for (let index = 0; index < 40; index++) {
      pair.lookups([first, `missing-${index}`]);
    }
    const snapshot = pair.memo.snapshot();
    assert.ok(snapshot.lookupHits > 0);
    assert.ok(snapshot.lookupCache.entries <= snapshot.lookupMaxEntries);
    assert.ok(
      snapshot.lookupCache.peakEstimatedBytes <= snapshot.lookupMaxBytes,
    );
    assert.ok(snapshot.lookupCache.evictions > 0);
  }
});

test('selection and lookup guards observe external state, table, font and variation changes', (t) => {
  const pair = processorPair(t);
  const mutations = [
    (p) => {
      p.features = { ...p.features };
    },
    (p) => {
      p.direction = 'rtl';
    },
    (p) => {
      p.languageTag = 'ZZZ ';
    },
    (p) => {
      p.language = {};
    },
    (p) => {
      p.scriptTag = 'changed';
    },
    (p) => {
      p.script = Object.create(p.script);
    },
    (p) => {
      p.table = tableView(p.table, {});
    },
    (p) => {
      p.font = Object.create(p.font);
    },
    (p) => {
      p.table = tableView(p.table, {
        featureVariations: {
          featureVariationRecords: [
            { featureTableSubstitution: { substitutions: [] } },
          ],
        },
      });
    },
    (p) => {
      p.variationsIndex = 0;
    },
    (p) => {
      p.variationsIndex = -1;
    },
  ];
  for (const mutate of mutations) {
    pair.select('latn', null, 'ltr');
    pair.select('latn', null, 'ltr');
    pair.lookups(['kern']);
    pair.lookups(['kern']);
    const before = pair.memo.snapshot();
    mutate(pair.original);
    mutate(pair.candidate);
    pair.select('latn', null, 'ltr');
    pair.lookups(['kern']);
    assert.equal(pair.memo.stats.selectionMisses, before.selectionMisses + 1);
    assert.equal(pair.memo.stats.lookupMisses, before.lookupMisses + 1);
  }
});

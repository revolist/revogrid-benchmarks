import { BoundedLru } from './bounded-lru.mjs';

const fonts = new WeakMap();
const documents = new WeakMap();

function sameScript(request, saved) {
  if (!Array.isArray(request)) {
    return request === saved;
  }
  return (
    Array.isArray(saved) &&
    request.length === saved.length &&
    request.every((value, index) => value === saved[index])
  );
}

function sameState(processor, saved) {
  return (
    processor.font === saved.font &&
    processor.table === saved.table &&
    processor.variationsIndex === saved.variationsIndex &&
    processor.script === saved.script &&
    processor.scriptTag === saved.scriptTag &&
    processor.language === saved.language &&
    processor.languageTag === saved.languageTag &&
    processor.direction === saved.direction &&
    processor.features === saved.features
  );
}

function selectionState(processor) {
  return {
    font: processor.font,
    table: processor.table,
    variationsIndex: processor.variationsIndex,
    script: processor.script,
    scriptTag: processor.scriptTag,
    language: processor.language,
    languageTag: processor.languageTag,
    direction: processor.direction,
    features: processor.features,
  };
}

function memoizeSelection(processor, stats) {
  const select = processor.selectScript;
  let last;
  processor.selectScript = function (script, language, direction) {
    if (this !== processor) {
      stats.selectionDelegated++;
      return select.call(this, script, language, direction);
    }
    if (
      last &&
      sameScript(script, last.request) &&
      language === last.requestLanguage &&
      direction === last.requestDirection &&
      sameState(this, last.state)
    ) {
      stats.selectionHits++;
      return last.result;
    }
    stats.selectionMisses++;
    const result = select.call(this, script, language, direction);
    last = {
      request: Array.isArray(script) ? script.slice() : script,
      requestLanguage: language,
      requestDirection: direction,
      state: selectionState(this),
      result,
    };
    return result;
  };
}

function memoizeLookups(processor, stats) {
  const lookup = processor.lookupsForFeatures;
  let lookupState, lookups;
  processor.lookupsForFeatures = function (features = [], exclude) {
    if (
      this !== processor ||
      exclude !== undefined ||
      !Array.isArray(features) ||
      !features.every((tag) => typeof tag === 'string')
    ) {
      stats.lookupDelegated++;
      return lookup.call(this, features, exclude);
    }
    if (!lookupState || !sameState(this, lookupState)) {
      lookupState = selectionState(this);
      lookups = new BoundedLru(stats.lookupMaxEntries, stats.lookupMaxBytes);
    }
    // JSON preserves ordered tags, duplicates and separator-like characters.
    const key = JSON.stringify(features);
    const cached = lookups.get(key);
    if (cached) {
      stats.lookupHits++;
      return cached;
    }
    stats.lookupMisses++;
    const result = lookup.call(this, features);
    lookups.set(key, result, 128 + key.length * 2 + result.length * 64);
    return result;
  };
  return () => (lookups ? { ...lookups.stats } : null);
}

/** Pinned Fontkit 2.0.4 processor metadata only; no glyph/run state is cached. */
export function memoizeFontProcessor(processor) {
  if (
    typeof processor.selectScript !== 'function' ||
    typeof processor.lookupsForFeatures !== 'function'
  ) {
    throw new Error('Unsupported PDFKit 0.18.0 / Fontkit processor contract.');
  }
  const stats = {
    selectionHits: 0,
    selectionMisses: 0,
    selectionDelegated: 0,
    lookupHits: 0,
    lookupMisses: 0,
    lookupDelegated: 0,
    lookupMaxEntries: 32,
    lookupMaxBytes: 64 * 1024,
  };
  memoizeSelection(processor, stats);
  const lookupSnapshot = memoizeLookups(processor, stats);
  return {
    stats,
    snapshot() {
      return { ...stats, lookupCache: lookupSnapshot() };
    },
  };
}

/** Per-document font processors; original feature application stays untouched. */
export function boundFontSetup(document, enabled = true) {
  if (!enabled) {
    return;
  }
  const font = document._font;
  if (fonts.has(font)) {
    return;
  }
  const engine = font?.font?._layoutEngine?.engine;
  const processors = [];
  for (const name of ['GSUBProcessor', 'GPOSProcessor']) {
    if (engine?.[name]) {
      processors.push({ name, memo: memoizeFontProcessor(engine[name]) });
    }
  }
  fonts.set(font, processors);
  let collected = documents.get(document);
  if (!collected) {
    collected = [];
    documents.set(document, collected);
  }
  collected.push({ font: font.id, processors });
}

export function fontSetupStatistics(document) {
  return (documents.get(document) || []).map(({ font, processors }) => ({
    font,
    processors: processors.map(({ name, memo }) => ({
      name,
      ...memo.snapshot(),
    })),
  }));
}

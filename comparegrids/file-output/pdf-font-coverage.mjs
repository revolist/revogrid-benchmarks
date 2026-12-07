import { CoverageMemo } from './pdf-coverage-cache.mjs';
import { ownValue } from './pdf-coverage-data.mjs';

const registrations = new WeakMap();
const parsedOwners = new WeakMap();
const fonts = new WeakMap();
const documents = new WeakMap();

/** Internal registration path for fresh fonts in the closed PDF renderer. */
export function registerOwnedPdfFont(document, name, source) {
  let owned = registrations.get(document);
  if (!owned) {
    owned = new Map();
    registrations.set(document, owned);
  }
  const fresh =
    !document._registeredFonts[name] && !document._fontFamilies[name];
  const previous = new Set(Object.values(document._fontFamilies));
  document.registerFont(name, source);
  owned.set(name, { source, previous, fresh });
}

function freshEmbeddedFont(registration, embedded, document) {
  return (
    registration?.fresh &&
    embedded?.font &&
    embedded.document === document &&
    !registration.previous.has(embedded)
  );
}

function sameRegisteredSource(document, name, registration, embedded) {
  const source = registration.source;
  return (
    document._registeredFonts[name]?.src === source &&
    document._fontFamilies[name] === embedded &&
    embedded.font.stream?.buffer === source
  );
}

function ownedGlyphCount(parsed, document) {
  const previous = parsedOwners.get(parsed);
  if (previous && previous !== document) {
    return;
  }
  const numGlyphs = parsed.numGlyphs;
  if (!Number.isInteger(numGlyphs) || numGlyphs < 1 || numGlyphs > 65536) {
    return;
  }
  return numGlyphs;
}

function ownedFont(document, name) {
  const registration = registrations.get(document)?.get(name);
  const embedded = document._font;
  if (
    !freshEmbeddedFont(registration, embedded, document) ||
    !sameRegisteredSource(document, name, registration, embedded)
  ) {
    return;
  }
  const parsed = embedded.font;
  const numGlyphs = ownedGlyphCount(parsed, document);
  if (!numGlyphs) {
    return;
  }
  parsedOwners.set(parsed, document);
  return { embedded, parsed, numGlyphs };
}

function ownedProcessors(owner, options) {
  const engine = owner.parsed._layoutEngine?.engine;
  const processors = [];
  for (const [processorName, tableName] of [
    ['GSUBProcessor', 'GSUB'],
    ['GPOSProcessor', 'GPOS'],
  ]) {
    const processor = engine?.[processorName];
    const table = ownValue(owner.parsed._tables, tableName);
    if (
      processor?.font === owner.parsed &&
      processor.table === table &&
      typeof processor.coverageIndex === 'function'
    ) {
      const memo = new CoverageMemo(
        processor,
        { font: owner.parsed, table, numGlyphs: owner.numGlyphs },
        options,
      );
      processors.push({ name: processorName, memo });
    }
  }
  return processors;
}

/** Foreign or unproven font objects retain the original coverage method. */
export function boundFontCoverage(document, name, options = {}) {
  if (options === false || fonts.has(document._font)) {
    return;
  }
  const owner = ownedFont(document, name);
  if (!owner) {
    return;
  }
  const entry = {
    font: owner.embedded.id,
    processors: ownedProcessors(owner, options),
  };
  fonts.set(owner.embedded, entry);
  let collected = documents.get(document);
  if (!collected) {
    collected = [];
    documents.set(document, collected);
  }
  collected.push(entry);
}

export function fontCoverageStatistics(document) {
  return (documents.get(document) || []).map(({ font, processors }) => ({
    font,
    processors: processors.map(({ name, memo }) => ({
      name,
      ...memo.snapshot(),
    })),
  }));
}

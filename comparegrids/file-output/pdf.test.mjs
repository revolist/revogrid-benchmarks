import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import PDFDocument from 'pdfkit';
import { writePdf } from './pdf.mjs';
import { temporaryFiles } from './output-fixtures.mjs';
import { boundedLayoutLookup } from './pdf-font-cache.mjs';

const require = createRequire(import.meta.url);
const fontVfs = require('pdfmake/build/vfs_fonts.js');
const pdfjs = await import(
  pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'))
);
const fonts = {
  regular: Buffer.from(fontVfs['Roboto-Regular.ttf'], 'base64'),
  bold: Buffer.from(fontVfs['Roboto-Medium.ttf'], 'base64'),
};

test('bounded font lookup evicts unique words and handles object-property-like text safely', () => {
  const bounded = boundedLayoutLookup({ maxEntries: 3, maxBytes: 4096 });
  const run = (value) => ({
    glyphs: [value],
    positions: [{}],
    advanceWidth: value,
  });
  for (const word of ['__proto__', 'constructor', 'A', 'B', 'C', 'D']) {
    bounded.cache[word] = run(word);
  }
  assert.equal(bounded.cache.__proto__, undefined);
  assert.equal(bounded.cache.D.advanceWidth, 'D');
  assert.equal(bounded.stats.entries, 3);
  assert.equal(bounded.stats.evictions, 3);
  assert.ok(bounded.stats.peakEstimatedBytes <= 4096);
});

test('page-flushed PDF contains every row and column, Unicode, group text and footers', async () => {
  const temporary = await temporaryFiles();
  try {
    const columns = [
      { name: '#', size: 70 },
      { name: 'Name', size: 220 },
      { name: 'Amount', size: 110 },
    ];
    function* rows() {
      for (let index = 0; index < 23; index++) {
        yield {
          cells: [
            { value: String(index + 1) },
            {
              value: `João Ω България ${index}`,
              fontWeight: index === 7 ? 'bold' : undefined,
            },
            { value: `${index}.25`, align: 'right' },
          ],
        };
      }
    }
    const result = await writePdf({
      PDFDocument,
      fonts,
      columns,
      rows: rows(),
      rowCount: 23,
      pageHeight: 180,
      fontCacheOptions: { maxEntries: 4, maxBytes: 4096 },
      createSink: temporary.createSink,
    });
    const loading = pdfjs.getDocument({
      data: new Uint8Array(await result.file.arrayBuffer()),
      useSystemFonts: false,
      isEvalSupported: false,
    });
    const document = await loading.promise;
    assert.equal(document.numPages, result.pages);
    assert.equal(result.pageHeight, 180);
    assert.ok(result.pages > 1);
    assert.ok(result.fontCache.some((cache) => cache.evictions > 0));
    assert.ok(
      result.fontCache.every(
        (cache) => cache.entries <= 4 && cache.peakEstimatedBytes <= 4096,
      ),
    );
    const pages = [];
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      const text = (await page.getTextContent()).items
        .map((item) => item.str)
        .join(' ');
      pages.push(text);
      assert.match(text, /Name/);
      assert.match(text, /Amount/);
      assert.match(text, /Projection rows/);
      page.cleanup();
    }
    const allText = pages.join('\n');
    for (let index = 0; index < 23; index++) {
      assert.ok(
        allText.includes(`João Ω България ${index} `),
        `Missing complete Unicode row ${index}.`,
      );
      assert.ok(allText.includes(`${index}.25`), `Missing amount ${index}.`);
    }
    assert.match(pages.at(-1), /23 \/ 23/);
    const metadata = await document.getMetadata();
    assert.match(metadata.info.Keywords, /rows=23; columns=3/);
    assert.ok(temporary.stats.largestWrite <= 256 * 1024);
    await loading.destroy();
    await result.dispose();
    assert.equal(temporary.files.size, 0);
  } finally {
    await temporary.dispose();
  }
});

test('rejects missing printable rows and removes the partial file', async () => {
  const temporary = await temporaryFiles();
  try {
    await assert.rejects(
      writePdf({
        PDFDocument,
        fonts,
        columns: [{ name: 'Value', size: 100 }],
        rows: [],
        rowCount: 1,
        createSink: temporary.createSink,
      }),
      /ended after 0 of 1/,
    );
    assert.equal(temporary.files.size, 0);
  } finally {
    await temporary.dispose();
  }
});

test('cancellation stops complete-file generation and removes the partial file', async () => {
  const temporary = await temporaryFiles();
  const controller = new AbortController();
  let produced = 0;
  function* rows() {
    for (let index = 0; index < 100; index++) {
      produced++;
      yield { cells: [{ value: String(index) }] };
    }
  }
  try {
    await assert.rejects(
      writePdf({
        PDFDocument,
        fonts,
        columns: [{ name: 'Value', size: 100 }],
        rows: rows(),
        rowCount: 100,
        pageHeight: 160,
        signal: controller.signal,
        onProgress: () =>
          controller.abort(new Error('Cancelled after first page.')),
        createSink: temporary.createSink,
      }),
      /Cancelled after first page/,
    );
    assert.ok(produced < 100);
    assert.equal(temporary.files.size, 0);
  } finally {
    await temporary.dispose();
  }
});

async function pdfSnapshot(
  temporary,
  options,
  controlValues,
  rowBlockSize = 1,
  transientIds = false,
) {
  const result = await writePdf({
    PDFDocument,
    fonts,
    createSink: temporary.createSink,
    ...options,
    columns: [
      { prop: '__panel', name: '', size: 85 },
      { name: 'Unicode', size: 220 },
      { name: 'ID', size: 100 },
    ],
    rowCount: 39,
    rowBlockSize,
    rows: Array.from({ length: 39 }, (_, index) => ({
      cells: [
        { value: index % 2 ? 'Yes' : 'No', checked: !!(index % 2) },
        {
          value: controlValues.get(index) ?? `João ǟ Ω България ${index % 3}`,
          fontWeight: index % 2 ? undefined : 'bold',
          textColor: index % 3 ? '#dc2626' : '#1d4ed8',
        },
        {
          value: String(30000000 + index),
          align: 'right',
          reuseText: transientIds ? false : undefined,
        },
      ],
    })),
  });
  const loading = pdfjs.getDocument({
    data: new Uint8Array(await result.file.arrayBuffer()),
    useSystemFonts: false,
    isEvalSupported: false,
  });
  const document = await loading.promise,
    pages = [];
  assert.equal(result.pageWidth, 351.75);
  assert.equal(result.pageHeight, 249);
  for (let index = 1; index <= document.numPages; index++) {
    const page = await document.getPage(index);
    const content = await page.getTextContent();
    assert.ok(!content.items.some((item) => item.str.includes('__panel')));
    const viewport = page.getViewport({ scale: 1 });
    assert.equal(viewport.width, result.pageWidth);
    assert.equal(viewport.height, result.pageHeight);
    const target = document.canvasFactory.create(
      Math.ceil(viewport.width),
      Math.ceil(viewport.height),
    );
    await page.render({ canvasContext: target.context, viewport }).promise;
    const pixels = target.context.getImageData(
      0,
      0,
      target.canvas.width,
      target.canvas.height,
    ).data;
    const raster = createHash('sha256')
      .update(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))
      .digest('hex');
    document.canvasFactory.destroy(target);
    pages.push({
      text: content.items
        .map((item) => item.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
      raster,
    });
    page.cleanup();
  }
  await loading.destroy();
  await result.dispose();
  return {
    pages,
    commandCache: result.commandCache,
    fontCache: result.fontCache,
    fontCoverage: result.fontCoverage,
    compression: result.compression,
    pageCommands: result.pageCommands,
  };
}

test('bounded font caching preserves blank headers, Unicode positions, fonts and colors across pages', async () => {
  const temporary = await temporaryFiles();
  const controlValues = new Map([
    [5, 'Lone\rCR'],
    [6, 'Pair\r\nLF'],
    [7, 'Line\nnext'],
  ]);
  const snapshot = (options) => pdfSnapshot(temporary, options, controlValues);
  try {
    const baseline = await snapshot({
      fontCacheOptions: false,
      fontSetupCache: false,
      coverageCacheOptions: false,
      commandCacheOptions: false,
      batchBorders: false,
      batchText: false,
      batchPageCommands: false,
      nativeCompression: false,
      layoutFastPaths: false,
      widthCache: false,
      prepareText: false,
    });
    const cached = await snapshot({
      fontCacheOptions: { maxEntries: 4, maxBytes: 4096 },
      commandCacheOptions: { maxEntries: 16, maxBytes: 16384 },
      batchBorders: false,
      batchText: true,
      batchPageCommands: true,
      nativeCompression: true,
    });
    const pako = await snapshot({
      fontCacheOptions: { maxEntries: 4, maxBytes: 4096 },
      commandCacheOptions: { maxEntries: 16, maxBytes: 16384 },
      batchBorders: false,
      batchText: true,
      batchPageCommands: true,
      nativeCompression: false,
      prepareText: false,
    });
    assert.deepEqual(pako.pages, baseline.pages, 'unprepared equivalence');
    assert.deepEqual(cached.pages, pako.pages, 'prepared equivalence');
    assert.ok(cached.commandCache.evictions > 0);
    assert.ok(
      cached.commandCache.entries <= 16 &&
        cached.commandCache.peakEstimatedBytes <= 16384,
    );
    assert.ok(cached.commandCache.hits > 40);
    assert.ok(cached.commandCache.preparedDraws > 40);
    assert.equal(
      cached.commandCache.preparedDraws,
      cached.commandCache.prepared,
    );
    assert.equal(baseline.commandCache.preparedDraws, 0);
    assert.deepEqual(baseline.fontCoverage, []);
    assert.ok(
      cached.fontCoverage.some((font) =>
        font.processors.some((processor) => processor.hits > 0),
      ),
    );
    assert.ok(cached.commandCache.pageFontRegistrations > 0);
    assert.equal(cached.compression.pages, cached.pages.length);
    assert.equal(cached.pageCommands.pages, cached.pages.length);
    assert.equal(cached.pageCommands.nativeEncodedPages, cached.pages.length);
    assert.equal(pako.commandCache.preparedDraws, 0);
  } finally {
    await temporary.dispose();
  }
});

test('prepared row blocks preserve every wrapped/control glyph and pixel with unchanged page batching', async () => {
  const temporary = await temporaryFiles();
  const values = new Map([
    [5, 'Lone\rCR'],
    [6, 'Pair\r\nLF'],
    [7, 'Line\nnext'],
    [8, 'Tab\tvalue'],
    [9, 'office ﬁ 1⁄2 ǟ '.repeat(5)],
    [10, 'ﬁ office 3⁄4 ǟ'],
  ]);
  const options = {
    fontCacheOptions: { maxEntries: 4, maxBytes: 4096 },
    commandCacheOptions: { maxEntries: 16, maxBytes: 16384 },
    batchBorders: false,
    batchText: true,
    batchPageCommands: true,
    nativeCompression: true,
  };
  try {
    const original = await pdfSnapshot(
      temporary,
      { ...options, prepareText: false },
      values,
      3,
    );
    const prepared = await pdfSnapshot(
      temporary,
      { ...options, prepareText: true },
      values,
      3,
    );
    assert.deepEqual(prepared.pages, original.pages);
    assert.ok(prepared.pages.length > 1);
    assert.ok(prepared.commandCache.preparedDraws > 40);
    assert.equal(
      prepared.commandCache.preparedDraws,
      prepared.commandCache.prepared,
    );
    assert.equal(original.commandCache.preparedDraws, 0);
    assert.ok(prepared.commandCache.pageFontRegistrations > 0);
  } finally {
    await temporary.dispose();
  }
});

test('transient projected identifiers preserve complete page text and pixels without retaining runs', async () => {
  const temporary = await temporaryFiles();
  const values = new Map([
    [5, 'Lone\rCR'],
    [6, 'Pair\r\nLF'],
    [7, 'Line\nnext'],
    [9, 'office ﬁ 1⁄2 ǟ '.repeat(5)],
  ]);
  const options = {
    fontCacheOptions: { maxEntries: 4, maxBytes: 4096 },
    commandCacheOptions: { maxEntries: 16, maxBytes: 16384 },
    batchBorders: false,
    prepareText: true,
  };
  try {
    const reference = await pdfSnapshot(
      temporary,
      { ...options, transientText: false },
      values,
      3,
      true,
    );
    const transient = await pdfSnapshot(
      temporary,
      { ...options, transientText: true },
      values,
      3,
      true,
    );
    assert.deepEqual(transient.pages, reference.pages);
    assert.equal(reference.commandCache.transientPrepared, 0);
    assert.equal(transient.commandCache.transientPrepared, 39);
    assert.ok(
      transient.fontCache.some((cache) => cache.transient.scopes >= 39),
    );
    for (const cache of transient.fontCache) {
      assert.equal(cache.transient.entries, 0);
      assert.equal(cache.transient.estimatedBytes, 0);
      assert.equal(cache.transient.maxEntries, 1);
      assert.ok(cache.transient.peakEstimatedBytes <= cache.transient.maxBytes);
    }
  } finally {
    await temporary.dispose();
  }
});

test('native page compression closes marked content and unsupported browsers retain the PDFKit fallback', async () => {
  class MarkedDocument extends PDFDocument {
    addPage(options) {
      super.addPage(options);
      this.markContent('Artifact');
      return this;
    }
  }
  const temporary = await temporaryFiles();
  const NativeCompression = globalThis.CompressionStream;
  async function render() {
    const output = await writePdf({
      PDFDocument: MarkedDocument,
      fonts,
      createSink: temporary.createSink,
      columns: [{ name: 'ID', size: 100 }],
      pageHeight: 160,
      rows: Array.from({ length: 19 }, (_, index) => ({
        cells: [{ value: String(30000000 + index) }],
      })),
      rowCount: 19,
    });
    const loading = pdfjs.getDocument({
      data: new Uint8Array(await output.file.arrayBuffer()),
      useSystemFonts: false,
      isEvalSupported: false,
    });
    const document = await loading.promise,
      pages = [];
    for (let index = 1; index <= document.numPages; index++) {
      const page = await document.getPage(index);
      const text = await page.getTextContent({ includeMarkedContent: true });
      assert.equal(
        text.items.filter((item) => item.type === 'beginMarkedContent').length,
        1,
      );
      assert.equal(
        text.items.filter((item) => item.type === 'endMarkedContent').length,
        1,
      );
      const begin = text.items.findIndex(
        (item) => item.type === 'beginMarkedContent',
      );
      const end = text.items.findIndex(
        (item) => item.type === 'endMarkedContent',
      );
      assert.ok(begin < end);
      assert.ok(
        text.items
          .slice(begin + 1, end)
          .some((item) => item.str?.startsWith('300000')),
      );
      pages.push(text.items.map((item) => item.str || '').join(' '));
      page.cleanup();
    }
    await loading.destroy();
    await output.dispose();
    return { pages, compression: output.compression };
  }
  try {
    const native = await render();
    assert.equal(native.compression.available, true);
    assert.equal(native.compression.pages, native.pages.length);
    globalThis.CompressionStream = class {
      constructor() {
        throw new Error('Unsupported CompressionStream');
      }
    };
    const fallback = await render();
    assert.equal(fallback.compression.available, false);
    assert.equal(fallback.compression.pages, 0);
    assert.deepEqual(fallback.pages, native.pages);
  } finally {
    globalThis.CompressionStream = NativeCompression;
    await temporary.dispose();
  }
});

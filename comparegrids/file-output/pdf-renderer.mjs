import { createTextLayout, layoutRows, drawRows } from './pdf-layout.mjs';
import { fontCacheStatistics } from './pdf-font-cache.mjs';
import { fontSetupStatistics } from './pdf-font-setup.mjs';
import {
  registerOwnedPdfFont,
  fontCoverageStatistics,
} from './pdf-font-coverage.mjs';
import { abortIfRequested } from './file-sink.mjs';
import { PdfPageCommands } from './pdf-page-commands.mjs';
import { PdfPageCompression } from './pdf-page-compression.mjs';
import { pdfPageLayout } from './pdf-page-layout.mjs';

/** Flushes page bodies while retaining only PDFKit's page-tree/xref metadata. */
export class PdfRenderer {
  constructor(options) {
    this.geometry = pdfPageLayout(options.columns, options.pageHeight);
    this.options = { ...options, pageHeight: this.geometry.height };
    this.widths = this.geometry.widths;
    this.document = new options.PDFDocument({
      autoFirstPage: false,
      bufferPages: false,
      fontLayoutCache: false,
      compress: true,
      size: [this.geometry.width, this.geometry.height],
      margins: { top: 24, right: 24, bottom: 30, left: 24 },
      info: {
        Title: options.title,
        Creator: 'RevoGrid CompareGrids integration / PDFKit',
        Subject:
          'Complete sorted, filtered and expanded projection; all columns',
      },
    });
    this.document.on('error', (error) => {
      this.error = error;
    });
    this.pageCommands = new PdfPageCommands(
      this.document,
      options.batchPageCommands !== false,
      options.nativePageEncoding !== false,
    );
    this.compression = new PdfPageCompression(
      options.nativeCompression !== false,
    );
    registerOwnedPdfFont(
      this.document,
      'PaymentRegular',
      options.fonts.regular,
    );
    registerOwnedPdfFont(this.document, 'PaymentBold', options.fonts.bold);
    this.layout = createTextLayout(this.document, options);
    this.header = layoutRows(
      [
        {
          cells: options.columns.map((column) => ({
            value: column.name ?? String(column.prop),
            fontWeight: 'bold',
            backgroundColor: '#eff6ff',
          })),
        },
      ],
      this.widths,
      this.layout,
    );
    this.bodyBottom = this.geometry.height - 34;
    this.state = { rows: 0, first: 1, pages: 0 };
    this.y = 0;
  }

  addPage() {
    this.document.addPage();
    this.state.pages++;
    this.state.first = this.state.rows + 1;
    this.layout.resetPage();
    this.y = drawRows(
      this.document,
      this.header,
      { x: 24, y: 24 },
      this.widths,
      this.layout,
    );
  }

  footer() {
    this.layout.useFont(false);
    this.layout.textColor('#475569');
    this.layout.text(
      `Projection rows ${this.state.first}–${this.state.rows} / ${this.options.rowCount} | page ${this.state.pages} | columns ${this.options.columns.length}`,
      24,
      this.options.pageHeight - 22,
    );
    this.layout.painter.flush();
    this.layout.borders.flush();
  }

  closePageContent() {
    this.footer();
    this.pageCommands.flush();
    // PDFKit 0.18 writes EMC through page.write, after buffered BDC/operators.
    this.document.endPageMarkings(this.document.page);
    this.pageCommands.flush();
  }

  async flushPage(sink) {
    this.closePageContent();
    await this.compression.prepare(this.document, this.options.signal);
    this.document.flushPages();
    let bytes;
    while ((bytes = this.document.read()) !== null) {
      await sink.write(bytes);
    }
    this.options.onProgress?.({
      rows: this.state.rows,
      total: this.options.rowCount,
      pages: this.state.pages,
    });
  }

  async append(rawBlock, sink) {
    abortIfRequested(this.options.signal);
    if (this.error) {
      throw this.error;
    }
    if (
      rawBlock.some((row) => row.cells.length !== this.options.columns.length)
    ) {
      throw new Error('Printable row has the wrong column count.');
    }
    const block = layoutRows(rawBlock, this.widths, this.layout);
    const height = block.reduce((sum, row) => sum + row.height, 0);
    if (height > this.bodyBottom - 24 - this.header[0].height) {
      throw new Error(
        'A complete printable row block is taller than the configured page; increase pageHeight.',
      );
    }
    if (this.y + height > this.bodyBottom) {
      await this.flushPage(sink);
      this.addPage();
    }
    this.y = drawRows(
      this.document,
      block,
      { x: 24, y: this.y },
      this.widths,
      this.layout,
    );
    this.state.rows += block.length;
    if (this.state.rows > this.options.rowCount) {
      throw new Error('Printable source exceeded its declared row count.');
    }
  }

  async finish(sink) {
    if (this.state.rows !== this.options.rowCount) {
      throw new Error(
        `Printable source ended after ${this.state.rows} of ${this.options.rowCount} rows.`,
      );
    }
    this.closePageContent();
    this.pageCommands.restore();
    await this.compression.prepare(this.document, this.options.signal);
    this.document.info.Keywords = `revogrid; rows=${this.state.rows}; columns=${this.options.columns.length}; pages=${this.state.pages}`;
    this.document.end();
    for await (const bytes of this.document) {
      await sink.write(bytes);
    }
    if (this.error) {
      throw this.error;
    }
  }

  statistics() {
    return {
      ...this.state,
      columns: this.options.columns.length,
      pageWidth: this.geometry.width,
      pageHeight: this.geometry.height,
      fontCache: fontCacheStatistics(this.document),
      fontSetup: fontSetupStatistics(this.document),
      fontCoverage: fontCoverageStatistics(this.document),
      commandCache: {
        ...this.layout.painter.stats,
        maxEntries: this.layout.painter.maxEntries,
        maxBytes: this.layout.painter.maxBytes,
        enabled: this.layout.painter.enabled,
        batchText: this.layout.painter.batchText,
        pageStatistics: this.layout.painter.pageStatistics,
      },
      borders: this.layout.borders.stats,
      pageCommands: this.pageCommands.stats,
      compression: this.compression.stats,
    };
  }
}

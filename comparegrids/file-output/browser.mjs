import PDFDocument from 'pdfkit/js/pdfkit.standalone.js';
import fontVfs from 'pdfmake/build/vfs_fonts.js';
import { writePdf } from './pdf.mjs';
import { writeXlsx } from './xlsx.mjs';
import { paymentPdfOptions, paymentXlsxOptions } from './payment-rows.mjs';
export { downloadFile } from './file-sink.mjs';
export { previewPdf } from './pdf-preview.mjs';

let fonts;
function getFonts() {
  const decode = (value) =>
    Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  return (fonts ??= {
    regular: decode(fontVfs['Roboto-Regular.ttf']),
    bold: decode(fontVfs['Roboto-Medium.ttf']),
  });
}

export function exportXlsx(context, adapter) {
  if (context.bookType !== 'xlsx') {
    throw new Error('The streaming payment writer supports XLSX only.');
  }
  return writeXlsx({
    ...paymentXlsxOptions(context, adapter),
    signal: adapter.signal,
    onProgress: adapter.onProgress,
  });
}

export function printablePdf(options) {
  return writePdf({
    ...paymentPdfOptions(options),
    PDFDocument,
    fonts: getFonts(),
    title: options.title,
    signal: options.signal,
    onProgress: options.onProgress,
    fontCacheOptions: options.fontCacheOptions,
    fontSetupCache: options.fontSetupCache,
    commandCacheOptions: options.commandCacheOptions,
    batchBorders: options.batchBorders,
    batchText: options.batchText,
    batchPageCommands: options.batchPageCommands,
    nativePageEncoding: options.nativePageEncoding,
    nativeCompression: options.nativeCompression,
    pageHeight: options.pageHeight,
    layoutFastPaths: options.layoutFastPaths,
    widthCache: options.widthCache,
    prepareText: options.prepareText,
    transientText: options.transientText,
    coverageCacheOptions: options.coverageCacheOptions,
  });
}

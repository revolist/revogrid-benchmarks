import { abortIfRequested } from './file-sink.mjs';

function nativeDeflate() {
  try {
    return new CompressionStream('deflate');
  } catch {
    return undefined;
  } // The unchanged PDFKit/Pako path remains available.
}

function validateReference(reference) {
  if (
    !reference ||
    !Array.isArray(reference.buffer) ||
    reference.buffer.some((chunk) => !(chunk instanceof Uint8Array)) ||
    reference.compress !== true ||
    reference.offset !== undefined ||
    (reference.data.Filter && reference.data.Filter !== 'FlateDecode')
  ) {
    throw new Error(
      'PDFKit page-reference contract changed; requalify PDFKit 0.18.0.',
    );
  }
}

/** Prepare only completed page content; PDFKit still owns finalization and xrefs. */
export class PdfPageCompression {
  constructor(enabled = true) {
    this.enabled = enabled;
    this.stats = {
      enabled,
      available: undefined,
      pages: 0,
      rawBytes: 0,
      compressedBytes: 0,
    };
  }
  async prepare(document, signal) {
    if (!this.enabled) {
      return;
    }
    const compression = nativeDeflate();
    this.stats.available = !!compression;
    if (!compression) {
      return;
    }
    abortIfRequested(signal);
    const page = document.page;
    validateReference(page.content);
    // flushPages() otherwise writes EMC after compression, corrupting the stream.
    document.endPageMarkings(page);
    const reference = page.content,
      original = reference.buffer;
    const input = new ReadableStream({
      start(controller) {
        for (const chunk of original) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    });
    const chunks = [];
    for await (const chunk of input.pipeThrough(compression)) {
      abortIfRequested(signal);
      chunks.push(chunk);
    }
    reference.buffer = chunks;
    reference.compress = false;
    reference.data.Filter = 'FlateDecode';
    this.stats.pages++;
    this.stats.rawBytes += original.reduce(
      (sum, chunk) => sum + chunk.length,
      0,
    );
    this.stats.compressedBytes += chunks.reduce(
      (sum, chunk) => sum + chunk.length,
      0,
    );
  }
}

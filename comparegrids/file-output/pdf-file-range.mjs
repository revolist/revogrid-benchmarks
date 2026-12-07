import {
  getDocument,
  GlobalWorkerOptions,
  PDFDataRangeTransport,
} from 'pdfjs-dist/build/pdf.mjs';
import { abortIfRequested } from './file-sink.mjs';

/** Range reads are observed and drained before the owning OPFS file is removed. */
class FileRange extends PDFDataRangeTransport {
  constructor(file, initial, signal) {
    super(file.size, initial, true);
    this.file = file;
    this.signal = signal;
    this.stats = { bytesRead: initial.length, requests: 1 };
    this.pending = new Set();
    this.closed = false;
    this.failure = new Promise((_resolve, reject) => {
      this.rejectFailure = reject;
    });
    this.failure.catch(() => {});
    this.loading = getDocument({
      range: this,
      disableStream: true,
      disableAutoFetch: true,
      rangeChunkSize: 65536,
      isEvalSupported: false,
      useSystemFonts: false,
    });
    this.onAbort = () =>
      this.fail(
        signal.reason || new DOMException('Preview cancelled', 'AbortError'),
      );
    signal?.addEventListener('abort', this.onAbort, { once: true });
    if (signal?.aborted) {
      this.onAbort();
    }
  }
  destroyLoading() {
    this.destruction ??= this.loading.destroy();
    return this.destruction;
  }
  fail(error) {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.rejectFailure(error);
    this.destroyLoading().catch(() => {});
  }
  async requestDataRange(begin, end) {
    if (this.closed) {
      return;
    }
    let reading;
    try {
      reading = this.file.slice(begin, end).arrayBuffer();
      this.pending.add(reading);
      const bytes = new Uint8Array(await reading);
      if (this.closed) {
        return;
      }
      this.stats.bytesRead += bytes.length;
      this.stats.requests++;
      this.onDataRange(begin, bytes);
    } catch (error) {
      this.fail(error); // PDF.js does not observe this method's Promise.
    } finally {
      this.pending.delete(reading);
    }
  }
  abort() {
    this.closed = true;
  }
  async dispose() {
    this.closed = true;
    this.signal?.removeEventListener('abort', this.onAbort);
    this.rejectFailure(new DOMException('Preview closed', 'AbortError'));
    try {
      await this.destroyLoading();
    } finally {
      await Promise.allSettled(this.pending);
    }
  }
}

/** A seekable OPFS Blob source; no application-created full-file ArrayBuffer. */
export async function openPdfFile(file, workerUrl, signal) {
  abortIfRequested(signal);
  GlobalWorkerOptions.workerSrc = workerUrl;
  const initial = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
  const range = new FileRange(file, initial, signal);
  try {
    range.document = await Promise.race([range.loading.promise, range.failure]);
    return range;
  } catch (error) {
    await range.dispose();
    throw error;
  }
}

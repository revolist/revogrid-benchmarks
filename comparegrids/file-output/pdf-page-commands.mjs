/** Preserve every public PDFKit operator while reducing small binary-buffer writes. */
export class PdfPageCommands {
  constructor(document, enabled = true, nativeEncoding = true) {
    this.document = document;
    this.original = document.addContent;
    this.parts = [];
    this.bytes = 0;
    this.enabled = enabled;
    this.encoder =
      nativeEncoding && typeof TextEncoder === 'function'
        ? new TextEncoder()
        : undefined;
    this.stats = {
      enabled,
      pages: 0,
      peakEstimatedBytes: 0,
      nativeEncoding: !!this.encoder,
      nativeEncodedPages: 0,
      binaryFallbackPages: 0,
    };
    if (enabled) {
      const batch = this;
      document.addContent = function (command) {
        if (typeof command !== 'string') {
          throw new Error('Expected PDFKit text/path operators as strings.');
        }
        batch.parts.push(command);
        batch.bytes += (command.length + 1) * 2;
        batch.stats.peakEstimatedBytes = Math.max(
          batch.stats.peakEstimatedBytes,
          batch.bytes,
        );
        return document;
      };
    }
  }
  flush() {
    if (!this.parts.length) {
      return;
    }
    const command = this.parts.join('\n');
    // PDFKit 0.18 adds one newline, then converts strings as Latin1. ASCII
    // UTF-8 bytes are identical; other strings retain PDFKit's binary path.
    // Passing bytes through the original addContent keeps reference accounting.
    if (this.encoder && !/[^\x00-\x7f]/.test(command)) {
      this.original.call(this.document, this.encoder.encode(command + '\n'));
      this.stats.nativeEncodedPages++;
    } else {
      this.original.call(this.document, command);
      this.stats.binaryFallbackPages++;
    }
    this.parts = [];
    this.bytes = 0;
    this.stats.pages++;
  }
  restore() {
    this.document.addContent = this.original;
  }
}

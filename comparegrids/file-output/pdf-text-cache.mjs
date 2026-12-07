import { captureText, placeText, PdfTextPage } from './pdf-text-commands.mjs';
import { BoundedLru } from './bounded-lru.mjs';
import { withTransientFontLayout } from './pdf-font-cache.mjs';

class TextTemplates extends BoundedLru {
  constructor(options) {
    super(options?.maxEntries ?? 8192, options?.maxBytes ?? 16 * 1024 * 1024);
    Object.assign(this.stats, {
      hits: 0,
      misses: 0,
      pageFontRegistrations: 0,
      prepared: 0,
      preparedDraws: 0,
      transientPrepared: 0,
      transientWrapFallbacks: 0,
      transientPageFontRegistrations: 0,
    });
  }
  remember(key, template) {
    this.set(key, template, template.bytes);
  }
}

/** PDFKit retains glyph encoding/shaping; only placement matrices are replayed. */
class PdfTextPainter {
  constructor(document, options, batchText, transientText) {
    this.document = document;
    this.cache = new TextTemplates(options);
    this.stats = this.cache.stats;
    this.maxEntries = this.cache.maxEntries;
    this.maxBytes = this.cache.maxBytes;
    this.enabled = options !== false;
    this.batchText = batchText;
    this.transientText = transientText;
    this.page = batchText ? new PdfTextPage(document) : undefined;
  }
  key(value) {
    return `${this.document._font.id}|${this.document._fontSize}|${value}`;
  }
  cachedWidth(value) {
    return this.cache.peek(this.key(value))?.advanceWidth;
  }
  matches(template) {
    const document = this.document;
    return (
      template.fontObject === document._font &&
      template.fontId === document._font.id &&
      template.fontSize === document._fontSize &&
      template.pageHeight === document.page?.height
    );
  }
  capture(value) {
    const { x, y } = this.document;
    try {
      return captureText(this.document, value, true);
    } finally {
      this.document.x = x;
      this.document.y = y;
    }
  }
  prepareTransient(value, available) {
    const { x, y } = this.document;
    try {
      return withTransientFontLayout(this.document, () => {
        if (this.document.widthOfString(value) > available) {
          this.stats.transientWrapFallbacks++;
          return;
        }
        const template = captureText(this.document, value, true);
        if (template.advanceWidth <= available) {
          template.reuseText = false;
          this.stats.prepared++;
          this.stats.transientPrepared++;
          return template;
        }
      });
    } finally {
      this.document.x = x;
      this.document.y = y;
    }
  }
  canPrepare(value) {
    return (
      this.enabled &&
      this.batchText &&
      this.document.page &&
      value &&
      !/[\r\n\t]/.test(value)
    );
  }
  prepare(value, available, measure, bold, reuseText = true) {
    if (!this.canPrepare(value)) {
      return;
    }
    if (!reuseText && this.transientText && /^\d{1,16}$/.test(value)) {
      return this.prepareTransient(value, available);
    }
    const key = this.key(value);
    let template = this.cache.get(key);
    if (template && this.matches(template)) {
      this.stats.hits++;
    } else {
      // Measure before encoding: rejected wraps must not alter ToUnicode order.
      if (measure(value, bold) > available) {
        return;
      }
      this.stats.misses++;
      template = this.capture(value);
      this.cache.remember(key, template);
    }
    if (template.advanceWidth <= available) {
      this.stats.prepared++;
      return template;
    }
  }
  textPrepared(value, template, x, y, color = '#172033') {
    if (!this.matches(template) || !this.page) {
      throw new Error('Prepared PDF text font, size or page height changed.');
    }
    if (
      template.reuseText === false &&
      !this.document.page.fonts[this.document._font.id]
    ) {
      this.stats.transientPageFontRegistrations++;
      withTransientFontLayout(this.document, () =>
        this.registerFont(value, x, y),
      );
    } else {
      this.registerFont(value, x, y);
    }
    this.page.append(template, x, y, color);
    this.stats.preparedDraws++;
  }
  registerFont(value, x, y) {
    const document = this.document;
    if (document.page.fonts[document._font.id]) {
      return false;
    }
    this.stats.pageFontRegistrations++;
    if (this.batchText) {
      captureText(document, value, true);
      return false;
    }
    document.text(value, x, y, { lineBreak: false });
    return true;
  }
  text(value, x, y, color = '#172033') {
    if (!value) {
      return;
    }
    if (!this.enabled && !this.batchText) {
      this.document.text(value, x, y, { lineBreak: false });
      return;
    }
    const key = this.key(value);
    let template = this.enabled ? this.cache.get(key) : undefined;
    if (template) {
      this.stats.hits++;
      if (this.registerFont(value, x, y)) {
        return;
      }
    } else {
      this.stats.misses++;
      template = captureText(this.document, value, this.batchText);
      if (this.enabled) {
        this.cache.remember(key, template);
      }
    }
    if (this.page) {
      this.page.append(template, x, y, color);
    } else {
      this.document.addContent(placeText(template, x, y));
    }
  }
  flush() {
    this.page?.flush();
  }
  get pageStatistics() {
    return this.page?.stats;
  }
}

/** A bounded, document-local cache of PDFKit-produced text operators. */
export function createTextPainter(
  document,
  options = {},
  batchText = true,
  transientText = true,
) {
  return new PdfTextPainter(document, options, batchText, transientText);
}

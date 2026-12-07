import { openPdfFile } from './pdf-file-range.mjs';

function previewElements(host) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', 'Printable PDF page');
  canvas.style.cssText =
    'display:block;max-width:100%;height:auto;background:white';
  const controls = document.createElement('div');
  const previous = document.createElement('button');
  const next = document.createElement('button');
  const label = document.createElement('span');
  previous.textContent = 'Previous page';
  next.textContent = 'Next page';
  controls.append(previous, label, next);
  host.append(controls, canvas);
  return { canvas, previous, next, label };
}

class PdfPreview {
  constructor(opened, host, width) {
    this.opened = opened;
    this.elements = previewElements(host);
    this.width = width || 1800;
    this.current = 0;
    this.closed = false;
    this.rendering = false;
    this.state = {
      pages: opened.document.numPages,
      pageNumber: 0,
      ready: false,
      range: opened.stats,
    };
    this.elements.previous.onclick = () => this.navigate(this.current - 1);
    this.elements.next.onclick = () => this.navigate(this.current + 1);
  }
  async renderPage(number) {
    if (this.closed || this.rendering) {
      return;
    }
    this.rendering = true;
    const { canvas, previous, next, label } = this.elements;
    const opened = this.opened;
    previous.disabled = true;
    next.disabled = true;
    try {
      this.page?.cleanup();
      this.page = await Promise.race([
        opened.document.getPage(number),
        opened.failure,
      ]);
      const natural = this.page.getViewport({ scale: 1 });
      const viewport = this.page.getViewport({
        scale: Math.min(1, this.width / natural.width),
      });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      this.renderTask = this.page.render({
        canvasContext: canvas.getContext('2d'),
        viewport,
      });
      await Promise.race([this.renderTask.promise, opened.failure]);
      const text = await Promise.race([
        this.page.getTextContent(),
        opened.failure,
      ]);
      this.current = number;
      Object.assign(this.state, {
        pageNumber: number,
        ready: true,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        textItems: text.items.length,
        text: text.items.map((item) => item.str || '').join(' '),
      });
      label.textContent = ` Page ${number} / ${this.state.pages} `;
    } finally {
      this.rendering = false;
      this.renderTask = undefined;
      previous.disabled = this.current <= 1;
      next.disabled = this.current >= this.state.pages;
    }
  }
  navigate(number) {
    return this.renderPage(number).catch((error) => {
      if (!this.closed) {
        this.elements.label.textContent = `Preview failed: ${error.message}`;
      }
    });
  }
  async dispose() {
    this.closed = true;
    this.state.ready = false;
    this.renderTask?.cancel();
    await this.opened.dispose();
  }
}

/** Render and navigate one real page at a time; the complete PDF remains downloadable. */
export async function previewPdf(file, host, options = {}) {
  const workerUrl =
    options.workerUrl ||
    new URL('comparegrids-pdf.worker.mjs', document.baseURI).href;
  const opened = await openPdfFile(file, workerUrl, options.signal);
  const preview = new PdfPreview(opened, host, options.width);
  try {
    await preview.renderPage(1);
    return preview;
  } catch (error) {
    await preview.dispose();
    throw error;
  }
}

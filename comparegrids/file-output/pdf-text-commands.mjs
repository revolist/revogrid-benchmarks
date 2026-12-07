function number(value) {
  if (!Number.isFinite(value) || Math.abs(value) >= 1e21) {
    throw new Error('Invalid PDF text coordinate.');
  }
  return Math.round(value * 1e6) / 1e6; // PDFKit 0.18 PDFObject.number precision.
}

export function captureCommands(document, draw) {
  const chunks = [],
    original = document.addContent;
  document.addContent = function (chunk) {
    chunks.push(String(chunk));
    return document;
  };
  try {
    draw();
  } finally {
    document.addContent = original;
  }
  return chunks.join('\n');
}

function placementParts(commands) {
  const parts = [],
    pattern = /^1 0 0 1 (-?[\d.]+) (-?[\d.]+) Tm$/gm;
  let start = 0;
  for (const match of commands.matchAll(pattern)) {
    parts.push(commands.slice(start, match.index), {
      x: Number(match[1]),
      y: Number(match[2]),
    });
    start = match.index + match[0].length;
  }
  if (!parts.length) {
    throw new Error('PDFKit emitted no supported text placement matrix.');
  }
  parts.push(commands.slice(start));
  return parts;
}

/** Keep PDFKit's glyph operators and every combining-mark placement matrix. */
export function captureText(document, text, batchText) {
  const full = captureCommands(document, () =>
    document.text(text, 0, 0, { lineBreak: false }),
  );
  // PDFKit's unwrapped _line advances x by its own widthOfString result.
  const advanceWidth = document.x;
  const envelope = /^(q\n1 0 0 -1 0 [\d.]+ cm\nBT\n)([\s\S]*)\nET\nQ$/.exec(
    full,
  );
  if (!envelope) {
    throw new Error(
      'PDFKit text-command envelope changed; requalify PDFKit 0.18.0.',
    );
  }
  const fonts = envelope[2].match(/^\/\S+ [-\d.]+ Tf$/gm);
  if (fonts?.length !== 1) {
    throw new Error(
      'PDFKit text-font command changed; requalify PDFKit 0.18.0.',
    );
  }
  if (
    envelope[2]
      .split('\n')
      .some(
        (line) => !/(?: (?:Tm|Tf|TJ|Tj|Tc|Tw|Tz|Tr|Ts|Td|TD)|^T\*)$/.test(line),
      )
  ) {
    throw new Error(
      'PDFKit emitted an unsupported operator inside the text object.',
    );
  }
  const commands = batchText ? envelope[2].replace(fonts[0] + '\n', '') : full;
  const parts = placementParts(commands);
  return {
    parts,
    font: fonts[0],
    envelope: envelope[1],
    bytes: full.length * 2 + text.length * 2 + parts.length * 48 + 48,
    advanceWidth,
    fontObject: document._font,
    fontId: document._font.id,
    fontSize: document._fontSize,
    pageHeight: document.page.height,
  };
}

export function placeText(template, x, y) {
  return template.parts
    .map((part) =>
      typeof part === 'string'
        ? part
        : `1 0 0 1 ${number(x + part.x)} ${number(part.y - y)} Tm`,
    )
    .join('');
}

/** Bounded page text is emitted after paths, in one balanced text object. */
export class PdfTextPage {
  constructor(document) {
    this.document = document;
    this.colors = new Map();
    this.parts = [];
    this.bytes = 0;
    this.stats = {
      pages: 0,
      peakPageBytes: 0,
      fontChanges: 0,
      colorChanges: 0,
    };
  }
  colorCommands(color) {
    if (this.colors.has(color)) {
      return this.colors.get(color);
    }
    const previous = this.document._fillColor;
    let commands;
    try {
      commands = captureCommands(this.document, () =>
        this.document.fillColor(color),
      );
    } finally {
      this.document._fillColor = previous;
    }
    if (this.colors.size >= 64) {
      this.colors.clear();
    }
    this.colors.set(color, commands);
    return commands;
  }
  append(template, x, y, color) {
    if (!this.parts.length) {
      this.parts.push(template.envelope);
      this.envelope = template.envelope;
    }
    if (this.envelope !== template.envelope) {
      throw new Error('PDF text page transform changed unexpectedly.');
    }
    if (this.color !== color) {
      this.parts.push(this.colorCommands(color));
      this.color = color;
      this.stats.colorChanges++;
    }
    if (this.font !== template.font) {
      this.parts.push(template.font);
      this.font = template.font;
      this.stats.fontChanges++;
    }
    const commands = placeText(template, x, y);
    this.parts.push(commands);
    this.bytes += commands.length * 2;
    this.stats.peakPageBytes = Math.max(this.stats.peakPageBytes, this.bytes);
  }
  flush() {
    if (!this.parts.length) {
      return;
    }
    this.document.addContent(this.parts.join('\n') + '\nET\nQ');
    this.parts = [];
    this.bytes = 0;
    this.font = undefined;
    this.color = undefined;
    this.envelope = undefined;
    this.stats.pages++;
  }
}

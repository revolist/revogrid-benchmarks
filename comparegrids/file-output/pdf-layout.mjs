import { boundFontLayout } from './pdf-font-cache.mjs';
import { boundFontSetup } from './pdf-font-setup.mjs';
import { boundFontCoverage } from './pdf-font-coverage.mjs';
import { createTextPainter } from './pdf-text-cache.mjs';
import { createBorderBatch } from './pdf-borders.mjs';
import { createWidthCache } from './pdf-width-cache.mjs';

const FONT_SIZE = 9;
export const LINE_HEIGHT = 11;

function fittedPrefix(characters, available, measure) {
  let low = 1,
    high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(characters.slice(0, middle).join('')) <= available) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  if (measure(characters.slice(0, low).join('')) > available) {
    throw new Error('Printable column is too narrow for a complete character.');
  }
  const space = characters.slice(0, low).lastIndexOf(' ');
  return low < characters.length && space > 0 ? space + 1 : low;
}

function wrapParagraph(paragraph, available, measure) {
  if (!paragraph || measure(paragraph) <= available) {
    return [paragraph];
  }
  const lines = [];
  let remaining = Array.from(paragraph);
  while (remaining.length) {
    const end = fittedPrefix(remaining, available, measure);
    lines.push(remaining.slice(0, end).join(''));
    remaining = remaining.slice(end);
  }
  return lines;
}

function wrapText(text, available, bold, width, fastPaths) {
  const value = String(text ?? '');
  const measure = (paragraph) => width(paragraph, bold);
  if (fastPaths && !value.includes('\n')) {
    return wrapParagraph(value, available, measure);
  }
  return value
    .split(/\r?\n/)
    .flatMap((paragraph) => wrapParagraph(paragraph, available, measure));
}

function fontSelector(document, options) {
  let font;
  return function useFont(bold) {
    const next = bold ? 'PaymentBold' : 'PaymentRegular';
    if (font === next) {
      return;
    }
    document.font(next, FONT_SIZE);
    boundFontLayout(document, options.fontCacheOptions);
    boundFontSetup(document, options.fontSetupCache !== false);
    boundFontCoverage(document, next, options.coverageCacheOptions);
    font = next;
  };
}

function prepareText(painter, measure, useFont, enabled) {
  return function prepare(value, available, bold, reuseText) {
    if (enabled) {
      useFont(bold);
      return painter.prepare(value, available, measure, bold, reuseText);
    }
  };
}

/** Font, width and text caches are document-local and explicitly bounded. */
export function createTextLayout(document, options = {}) {
  const painter = createTextPainter(
    document,
    options.commandCacheOptions,
    options.batchText !== false,
    options.transientText !== false,
  );
  const fastPaths = options.layoutFastPaths !== false;
  const widthCache = options.widthCache !== false;
  const measure = createWidthCache(document, painter, widthCache);
  const borders = createBorderBatch(document, options.batchBorders !== false);
  const useFont = fontSelector(document, options);
  let fill, textFill;
  function fillColor(color) {
    if (fill !== color) {
      document.fillColor(color);
      fill = color;
    }
  }
  function textColor(color) {
    textFill = color;
    if (!painter.batchText) {
      fillColor(color);
    }
  }
  function text(value, x, y, prepared) {
    if (prepared) {
      painter.textPrepared(value, prepared, x, y, textFill);
    } else {
      painter.text(value, x, y, textFill);
    }
  }
  function width(text, bold) {
    useFont(bold);
    return measure(text, bold);
  }
  function wrap(text, available, bold) {
    return wrapText(text, available, bold, width, fastPaths);
  }
  return {
    useFont,
    fillColor,
    textColor,
    text,
    width,
    wrap,
    prepare: prepareText(
      painter,
      measure,
      useFont,
      options.prepareText !== false,
    ),
    painter,
    borders,
    fastPaths,
    resetPage() {
      fill = undefined;
    },
  };
}

function layoutCell(cell, index, widths, layout) {
  const span = cell.columnSpan || 1;
  const width =
    layout.fastPaths && span === 1
      ? widths[index]
      : widths
          .slice(index, index + span)
          .reduce((sum, value) => sum + value, 0);
  const indent = (cell.indent || 0) * 12;
  const available = Math.max(
    1,
    width - 8 - indent - (cell.checked !== undefined ? 14 : 0),
  );
  const value = String(cell.value ?? '');
  const bold = cell.fontWeight === 'bold';
  const prepared = layout.prepare(value, available, bold, cell.reuseText);
  const lines = prepared ? [value] : layout.wrap(value, available, bold);
  return { ...cell, width, indent, lines, prepared };
}

export function layoutRows(block, widths, layout) {
  return block.map((row) => {
    let height = 15;
    const cells = row.cells.map((cell, index) => {
      if (!cell) {
        return null;
      }
      const fitted = layoutCell(cell, index, widths, layout);
      height = Math.max(height, fitted.lines.length * LINE_HEIGHT + 4);
      return fitted;
    });
    return { ...row, cells, height };
  });
}

export function drawRows(document, block, position, widths, layout) {
  let y = position.y;
  for (let rowIndex = 0; rowIndex < block.length; rowIndex++) {
    const row = block[rowIndex];
    let x = position.x;
    for (let index = 0; index < row.cells.length; index++) {
      const cell = row.cells[index];
      if (cell) {
        const height =
          layout.fastPaths && (!cell.rowSpan || cell.rowSpan === 1)
            ? row.height
            : block
                .slice(rowIndex, rowIndex + (cell.rowSpan || 1))
                .reduce((sum, item) => sum + item.height, 0);
        drawCell(document, cell, { x, y, height }, layout);
      }
      x += widths[index];
    }
    y += row.height;
  }
  return y;
}

function textPosition(cell, x, left, measured) {
  if (cell.align === 'right') {
    return x + cell.width - 4 - measured;
  }
  if (cell.align === 'center') {
    return Math.max(left, x + (cell.width - measured) / 2);
  }
  return left;
}

function checkbox(document, checked, { x, y, height }) {
  const top = y + Math.max(3, (height - 8) / 2);
  document
    .lineWidth(0.6)
    .rect(x + 4, top, 8, 8)
    .stroke('#475569');
  if (checked) {
    document
      .moveTo(x + 5.5, top + 4)
      .lineTo(x + 8, top + 6.5)
      .lineTo(x + 11, top + 1.5)
      .stroke('#172033');
  }
}

function drawCell(document, cell, position, layout) {
  const { x, y, height } = position;
  if (cell.backgroundColor) {
    layout.fillColor(cell.backgroundColor);
    document.rect(x, y, cell.width, height).fill();
  }
  layout.borders.rect(x, y, cell.width, height);
  const bold = cell.fontWeight === 'bold';
  layout.useFont(bold);
  layout.textColor(cell.textColor || '#172033');
  let textY = y + 2;
  const left = x + 4 + cell.indent + (cell.checked !== undefined ? 14 : 0);
  for (const line of cell.lines) {
    const needsWidth =
      !layout.fastPaths || cell.align === 'right' || cell.align === 'center';
    const textX = textPosition(
      cell,
      x,
      left,
      cell.prepared?.advanceWidth ??
        (needsWidth ? layout.width(line, bold) : 0),
    );
    layout.text(line, textX, textY, cell.prepared);
    textY += LINE_HEIGHT;
  }
  if (cell.checked !== undefined) {
    checkbox(document, cell.checked, position);
  }
}

export const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
export const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
export const REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const PKG =
  'http://schemas.openxmlformats.org/package/2006/relationships';

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function cellText(value) {
  const text = String(value ?? '');
  if (text.length > 32767) {
    throw new Error('An XLSX cell exceeds Excel’s 32,767-character limit.');
  }
  // Escape literal patterns before encoding XML-illegal text and carriage returns.
  return escapeXml(
    text
      .replace(/_x[\da-f]{4}_/gi, (match) => `_x005F_${match.slice(1)}`)
      .replace(
        /[\x00-\x08\x0b-\x1f\ud800-\udfff\ufffe\uffff]/gu,
        (char) => `_x${char.charCodeAt(0).toString(16).padStart(4, '0')}_`,
      ),
  );
}
export function columnName(index) {
  let name = '';
  for (index++; index; index = Math.floor((index - 1) / 26)) {
    name = String.fromCharCode(65 + ((index - 1) % 26)) + name;
  }
  return name;
}
function color(value) {
  return String(value || '#172033')
    .replace('#', '')
    .padStart(8, 'F')
    .toUpperCase();
}
function unique(values, value) {
  let index = values.indexOf(value);
  if (index < 0) {
    index = values.length;
    values.push(value);
  }
  return index;
}

/** The styles used by the payment adapter; style count is independent of rows. */
export function createStyles() {
  const formats = [],
    fonts = [],
    fills = [
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
    ],
    styles = [],
    cache = new Map();
  function id(cell) {
    const format =
      cell.format || (cell.value instanceof Date ? 'm/d/yyyy' : '');
    const size = Number(cell.fontSize) || 9;
    const indent = Math.min(250, Math.max(0, Number(cell.indent) || 0));
    const key = [
      size,
      cell.fontWeight,
      cell.textColor,
      cell.backgroundColor,
      format,
      cell.align,
      cell.wrap,
      indent,
    ].join('|');
    if (cache.has(key)) {
      return cache.get(key);
    }
    const font = `<font><sz val="${size}"/><name val="Calibri"/>${cell.fontWeight === 'bold' ? '<b/>' : ''}<color rgb="${color(cell.textColor)}"/></font>`;
    const fontId = unique(fonts, font);
    const fillId = cell.backgroundColor
      ? unique(
          fills,
          `<fill><patternFill patternType="solid"><fgColor rgb="${color(cell.backgroundColor)}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const formatId = format ? 164 + unique(formats, format) : 0;
    const style = `<xf numFmtId="${formatId}" fontId="${fontId}" fillId="${fillId}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" horizontal="${cell.align || 'left'}"${cell.wrap ? ' wrapText="1"' : ''}${indent ? ` indent="${indent}"` : ''}/></xf>`;
    const result = styles.length;
    styles.push(style);
    cache.set(key, result);
    return result;
  }
  id({});
  return {
    id,
    xml: () =>
      `${XML}<styleSheet xmlns="${NS}"><numFmts count="${formats.length}">${formats.map((format, index) => `<numFmt numFmtId="${164 + index}" formatCode="${escapeXml(format)}"/>`).join('')}</numFmts><fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${styles.length}">${styles.join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
}

function mergeCell(cell, index, number, names) {
  if (!(cell.columnSpan > 1 || cell.rowSpan > 1)) {
    return undefined;
  }
  const endColumn = index + (cell.columnSpan || 1) - 1;
  if (endColumn >= names.length) {
    throw new Error(
      `Merge exceeds the worksheet columns at ${names[index]}${number}.`,
    );
  }
  return `<mergeCell ref="${names[index]}${number}:${names[endColumn]}${number + (cell.rowSpan || 1) - 1}"/>`;
}
function serializeCell(cell, ref, styles) {
  const prefix = `<c r="${ref}" s="${styles.id(cell)}"`;
  let value = cell.value;
  if (value instanceof Date) {
    value = (value.getTime() - Date.UTC(1899, 11, 30)) / 86400000;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`Invalid numeric/date value at ${ref}.`);
    }
    return `${prefix}><v>${value}</v></c>`;
  }
  if (typeof value === 'boolean') {
    return `${prefix} t="b"><v>${value ? 1 : 0}</v></c>`;
  }
  return `${prefix} t="inlineStr"><is><t xml:space="preserve">${cellText(value)}</t></is></c>`;
}
export function serializeRow(row, number, names, styles) {
  let height = 15;
  const merges = [];
  const cells = row.cells.map((cell, index) => {
    if (cell == null) {
      return '';
    }
    height = Math.max(height, Number(cell.height) || 15);
    const merged = mergeCell(cell, index, number, names);
    if (merged) {
      merges.push(merged);
    }
    return serializeCell(cell, names[index] + number, styles);
  });
  return {
    xml: `<row r="${number}" ht="${height}" customHeight="1" outlineLevel="${Math.min(7, Math.max(0, row.outlineLevel || 0))}">${cells.join('')}</row>`,
    merges,
  };
}

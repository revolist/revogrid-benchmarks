import {
  abortIfRequested,
  bufferedSink,
  createTemporarySink,
} from './file-sink.mjs';
import { createZipWriter } from './zip.mjs';
import {
  XML,
  NS,
  REL,
  PKG,
  columnName,
  createStyles,
  escapeXml,
  serializeRow,
} from './xlsx-xml.mjs';

const EXCEL_ROW_LIMIT = 1048576;
const encoder = new TextEncoder();

function worksheetStart(columns, count, frozenColumns) {
  const widths = columns
    .map(
      (column, index) =>
        `<col min="${index + 1}" max="${index + 1}" width="${Math.max(1, ((Number(column.size) || 100) - 5) / 7).toFixed(3)}" customWidth="1"/>`,
    )
    .join('');
  return `${XML}<worksheet xmlns="${NS}" xmlns:r="${REL}"><sheetPr><outlinePr summaryBelow="0" summaryRight="0" showOutlineSymbols="1"/></sheetPr><dimension ref="A1:${columnName(columns.length - 1)}${count + 1}"/><sheetViews><sheetView workbookViewId="0" showOutlineSymbols="1"><pane xSplit="${frozenColumns}" ySplit="1" topLeftCell="${columnName(frozenColumns)}2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15" outlineLevelRow="7"/><cols>${widths}</cols><sheetData>`;
}

async function appendMerges(merges, spool, options) {
  spool.count += merges.length;
  spool.chunk += merges.join('');
  if (!spool.sink) {
    spool.sink = bufferedSink(await options.createSink('revogrid-merges'));
  }
  if (spool.chunk.length >= 65536) {
    await spool.sink.write(encoder.encode(spool.chunk));
    spool.chunk = '';
  }
}
async function finishMerges(spool, write) {
  if (!spool.sink) {
    return;
  }
  if (spool.chunk) {
    await spool.sink.write(encoder.encode(spool.chunk));
  }
  const file = await spool.sink.finish();
  await write(`<mergeCells count="${spool.count}">`);
  for await (const bytes of file.stream()) {
    await write(bytes);
  }
  await write('</mergeCells>');
}
function nextRow(iterator, state, options) {
  const next = iterator.next();
  if (next.done) {
    throw new Error(
      `Source ended after ${state.rows} of ${options.rowCount} rows.`,
    );
  }
  if (next.value.cells.length !== options.columns.length) {
    throw new Error('Export row has the wrong column count.');
  }
  return next.value;
}
async function writeWorksheet({
  write,
  iterator,
  count,
  options,
  names,
  styles,
  state,
}) {
  await write(
    worksheetStart(options.columns, count, options.frozenColumns || 0),
  );
  await write(
    serializeRow({ cells: options.headerCells }, 1, names, styles).xml,
  );
  const spool = { chunk: '', count: 0, sink: undefined };
  let chunk = '';
  try {
    for (let index = 0; index < count; index++) {
      abortIfRequested(options.signal);
      const row = serializeRow(
        nextRow(iterator, state, options),
        index + 2,
        names,
        styles,
      );
      chunk += row.xml;
      if (row.merges.length) {
        await appendMerges(row.merges, spool, options);
      }
      state.rows++;
      if (chunk.length >= 65536) {
        await write(chunk);
        chunk = '';
      }
      if (state.rows % 4096 === 0) {
        options.onProgress?.({ rows: state.rows, total: options.rowCount });
      }
    }
    if (chunk) {
      await write(chunk);
    }
    await write('</sheetData>');
    await finishMerges(spool, write);
    await write('</worksheet>');
  } catch (error) {
    await spool.sink?.dispose().catch(() => {});
    throw error;
  }
  await spool.sink?.dispose();
}

async function writePackageMetadata(zip, sheets, styles) {
  const entries = sheets
    .map(
      (name, index) =>
        `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
    )
    .join('');
  const relationships = sheets
    .map(
      (_, index) =>
        `<Relationship Id="rId${index + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
    )
    .join('');
  const overrides = sheets
    .map(
      (_, index) =>
        `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  await zip.text('xl/styles.xml', styles.xml());
  await zip.text(
    'xl/workbook.xml',
    `${XML}<workbook xmlns="${NS}" xmlns:r="${REL}"><bookViews><workbookView/></bookViews><sheets>${entries}</sheets></workbook>`,
  );
  await zip.text(
    'xl/_rels/workbook.xml.rels',
    `${XML}<Relationships xmlns="${PKG}">${relationships}<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  await zip.text(
    '_rels/.rels',
    `${XML}<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  await zip.text(
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${overrides}</Types>`,
  );
}

function worksheetCapacity(options) {
  const limit = options.rowLimit ?? EXCEL_ROW_LIMIT; // Small limit is injectable for split regression tests.
  if (!Number.isInteger(limit) || limit < 2 || limit > EXCEL_ROW_LIMIT) {
    throw new Error('Invalid XLSX worksheet row limit.');
  }
  if (!Number.isSafeInteger(options.rowCount) || options.rowCount < 0) {
    throw new Error('Invalid projected row count.');
  }
  if (!options.columns.length || options.columns.length > 16384) {
    throw new Error('Invalid XLSX column count.');
  }
  let capacity = limit - 1;
  capacity -= capacity % options.rowBlockSize;
  if (capacity < 1) {
    throw new Error('Worksheet cannot hold one complete row block.');
  }
  return capacity;
}
async function writeSheets({
  zip,
  iterator,
  options,
  names,
  styles,
  state,
  capacity,
}) {
  const sheets = [];
  const totalSheets = Math.max(1, Math.ceil(options.rowCount / capacity));
  for (let sheet = 0; sheet < totalSheets; sheet++) {
    abortIfRequested(options.signal);
    sheets.push(
      sheet
        ? `${options.sheetName.slice(0, 24)}_${sheet + 1}`
        : options.sheetName.slice(0, 31),
    );
    const count = Math.min(capacity, options.rowCount - state.rows);
    await zip.add(`xl/worksheets/sheet${sheet + 1}.xml`, (write) =>
      writeWorksheet({ write, iterator, count, options, names, styles, state }),
    );
  }
  return sheets;
}

/** Writes every input row once, with repeated headers and Excel-safe worksheet splits. */
export async function writeXlsx(input) {
  const options = {
    createSink: createTemporarySink,
    sheetName: 'Payments',
    rowBlockSize: 1,
    ...input,
  };
  const capacity = worksheetCapacity(options);
  const sink = bufferedSink(await options.createSink('revogrid-xlsx'));
  const iterator = options.rows[Symbol.iterator]();
  const styles = createStyles(),
    names = options.columns.map((_, index) => columnName(index));
  const zip = createZipWriter(sink),
    state = { rows: 0 };
  try {
    const sheets = await writeSheets({
      zip,
      iterator,
      options,
      names,
      styles,
      state,
      capacity,
    });
    if (!iterator.next().done) {
      throw new Error(
        'Source contains more rows than its declared projection.',
      );
    }
    await writePackageMetadata(zip, sheets, styles);
    const file = await zip.finish();
    return {
      file: file.slice(
        0,
        file.size,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
      rows: state.rows,
      columns: options.columns.length,
      sheets: sheets.length,
      dispose: () => sink.dispose(),
    };
  } catch (error) {
    await sink.dispose().catch(() => {});
    throw error;
  } finally {
    iterator.return?.();
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { writeXlsx } from './xlsx.mjs';
import { paymentXlsxOptions, withPaymentSpans } from './payment-rows.mjs';
import { temporaryFiles, readZip } from './output-fixtures.mjs';

test('streams complete XLSX sheets, types, escaped Unicode, outlines and spilled merges', async () => {
  const temporary = await temporaryFiles();
  let consumed = 0;
  function* rows() {
    for (let index = 0; index < 17; index++) {
      consumed++;
      if (index % 4 === 0) {
        yield {
          outlineLevel: 0,
          cells: [
            {
              value: `Group ${index}`,
              columnSpan: 4,
              fontWeight: 'bold',
              indent: 1,
            },
            null,
            null,
            null,
          ],
        };
      } else {
        yield {
          outlineLevel: 1,
          cells: [
            { value: `João & Ω ${index} _x0001_` },
            { value: index + 0.25, format: '#,##0.00' },
            { value: index % 2 === 0 },
            { value: new Date('2026-01-02T00:00:00Z'), format: 'm/d/yyyy' },
          ],
        };
      }
    }
  }
  try {
    const result = await writeXlsx({
      columns: ['Name', 'Amount', 'Paid', 'Date'].map((name) => ({ name })),
      headerCells: ['Name', 'Amount', 'Paid', 'Date'].map((value) => ({
        value,
        fontWeight: 'bold',
      })),
      rows: rows(),
      rowCount: 17,
      rowLimit: 9,
      createSink: temporary.createSink,
    });
    assert.equal(consumed, 17);
    assert.deepEqual([result.rows, result.columns, result.sheets], [17, 4, 3]);
    const zip = readZip(await result.file.arrayBuffer());
    const sheets = [1, 2, 3].map((number) =>
      zip.get(`xl/worksheets/sheet${number}.xml`),
    );
    assert.deepEqual(
      sheets.map((xml) => [...xml.matchAll(/<row /g)].length),
      [9, 9, 2],
    );
    assert.deepEqual(
      sheets.map((xml) => [...xml.matchAll(/<mergeCell /g)].length),
      [2, 2, 1],
    );
    assert.equal(
      sheets.reduce(
        (count, xml) => count + [...xml.matchAll(/outlineLevel="1"/g)].length,
        0,
      ),
      12,
    );
    assert.match(sheets[0], /summaryBelow="0"/);
    assert.match(sheets[0], /João &amp; Ω 1 _x005F_x0001_/);
    assert.match(sheets[0], /<c r="B3" s="\d+"><v>1.25<\/v>/);
    assert.match(sheets[0], /<c r="C3" s="\d+" t="b"><v>0<\/v>/);
    assert.match(sheets[0], /<c r="D3" s="\d+"><v>46024<\/v>/);
    assert.match(zip.get('xl/workbook.xml'), /name="Payments_3"/);
    assert.match(
      zip.get('xl/_rels/workbook.xml.rels'),
      /Target="worksheets\/sheet3.xml"/,
    );
    assert.match(zip.get('xl/styles.xml'), /formatCode="#,##0.00"/);
    assert.equal(
      temporary.files.size,
      1,
      'Merge spools are removed before the workbook returns.',
    );
    assert.ok(temporary.stats.largestWrite <= 256 * 1024);
    await result.dispose();
    assert.equal(temporary.files.size, 0);
  } finally {
    await temporary.dispose();
  }
});

test('rejects short or long projections and removes incomplete output', async () => {
  for (const rowCount of [0, 2]) {
    const temporary = await temporaryFiles();
    try {
      await assert.rejects(
        writeXlsx({
          columns: [{ name: 'Value' }],
          headerCells: [{ value: 'Value' }],
          rows: [{ cells: [{ value: 'one' }] }],
          rowCount,
          createSink: temporary.createSink,
        }),
        /Source/,
      );
      assert.equal(temporary.files.size, 0);
    } finally {
      await temporary.dispose();
    }
  }
});

test('adapter preserves virtual transaction IDs, group labels and lazy native formatting', () => {
  let groupCellsRead = false;
  const group = { group: true, depth: 2, name: 'Year / June' };
  const columns = [
    { prop: '__panel' },
    { prop: '__transactionId' },
    { prop: 'amount' },
  ];
  const context = {
    columns,
    headerCells: columns.map((column) => ({ value: column.prop })),
    rowCount: 2,
    *rows() {
      yield {
        index: 0,
        source: { model: group },
        get cells() {
          groupCellsRead = true;
          return [];
        },
      };
      yield {
        index: 1,
        source: { model: {} },
        cells: [
          { value: '' },
          { value: 'physical' },
          { value: 12.5, format: '#,##0.00' },
        ],
      };
    },
  };
  const options = paymentXlsxOptions(context, {
    action: 3,
    isGroupRow: (row) => row.group,
    isDataRow: (row) => !row.group,
    groupDepth: (row) => row.depth,
    groupLabel: (row) => row.name,
  });
  const rows = [...options.rows];
  assert.equal(groupCellsRead, false);
  assert.equal(options.columns.length, 2);
  assert.equal(rows[0].cells[0].value, 'Year / June');
  assert.equal(rows[0].cells[0].columnSpan, 2);
  assert.equal(rows[1].cells[0].value, '30000001');
  assert.equal(rows[1].cells[1].value, 12.5);
  assert.deepEqual(
    rows.map((row) => row.outlineLevel),
    [2, 3],
  );
});

test('span blocks preserve native three-row merge geometry without retaining the projection', () => {
  const columns = [0, 1, 2, 3].map((spanKind) => ({ spanKind, spanIndex: 0 }));
  const rows = Array.from({ length: 5 }, (_, index) => ({
    cells: columns.map((_, column) => ({ value: `${index},${column}` })),
  }));
  const result = [...withPaymentSpans(rows, columns, true)];
  assert.equal(result.length, 5);
  assert.equal(result[0].cells[0].rowSpan, 2);
  assert.equal(result[0].cells[2].columnSpan, 2);
  assert.equal(result[1].cells[0], null);
  assert.equal(result[1].cells[2], null);
  assert.equal(result[2].cells[0].columnSpan, 3);
  assert.equal(result[3].cells[0].rowSpan, 2);
});

test('escapes XML-illegal cell text and preserves carriage returns', async () => {
  const temporary = await temporaryFiles();
  try {
    const result = await writeXlsx({
      columns: [{ name: 'Value' }],
      headerCells: [{ value: 'Value' }],
      rows: [
        { cells: [{ value: 'first\r\nsecond \uffff \ud800 😀 _x000d_' }] },
      ],
      rowCount: 1,
      createSink: temporary.createSink,
    });
    const sheet = readZip(await result.file.arrayBuffer()).get(
      'xl/worksheets/sheet1.xml',
    );
    assert.match(
      sheet,
      /first_x000d_\nsecond _xffff_ _xd800_ 😀 _x005F_x000d_/,
    );
    await result.dispose();
  } finally {
    await temporary.dispose();
  }
});

test('reports the write failure when cleanup fails too', async () => {
  const writeError = new Error('Disk full');
  await assert.rejects(
    writeXlsx({
      columns: [{ name: 'Value' }],
      headerCells: [{ value: 'Value' }],
      rows: [{ cells: [{ value: 'one' }] }],
      rowCount: 1,
      async createSink() {
        return {
          async write() {
            throw writeError;
          },
          async dispose() {
            throw new Error('Could not remove output');
          },
        };
      },
    }),
    (error) => error === writeError,
  );
});

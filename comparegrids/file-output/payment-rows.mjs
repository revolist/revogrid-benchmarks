/** Three-row span blocks are the largest buffered source unit. */
export function* withPaymentSpans(rows, columns, enabled) {
  if (!enabled) {
    yield* rows;
    return;
  }
  const starts = spanStarts(columns);
  const iterator = rows[Symbol.iterator]();
  try {
    while (true) {
      const block = readSpanBlock(iterator);
      if (!block.length) {
        return;
      }
      applySpanBlocks(block, starts);
      yield* block;
    }
  } finally {
    iterator.return?.();
  }
}
function spanStarts(columns) {
  const starts = [];
  for (let column = 0; column + 3 < columns.length; column++) {
    if (
      columns[column].spanKind === 0 &&
      [1, 2, 3].every(
        (offset) =>
          columns[column + offset].spanKind === offset &&
          columns[column + offset].spanIndex === columns[column].spanIndex,
      )
    ) {
      starts.push(column);
    }
  }
  return starts;
}
function readSpanBlock(iterator) {
  const block = [];
  for (let index = 0; index < 3; index++) {
    const next = iterator.next();
    if (next.done) {
      break;
    }
    block.push(next.value);
  }
  return block;
}
function applySpanBlocks(block, starts) {
  for (const column of starts) {
    merge(block, 0, column, Math.min(2, block.length), 1);
    merge(block, 0, column + 2, Math.min(2, block.length), 2);
    if (block.length === 3) {
      merge(block, 2, column, 1, 3);
    }
  }
}
function merge(block, row, column, rowSpan, columnSpan) {
  block[row].cells[column] = {
    ...block[row].cells[column],
    rowSpan,
    columnSpan,
    align: 'center',
  };
  for (let y = 0; y < rowSpan; y++) {
    for (let x = 0; x < columnSpan; x++) {
      if (x || y) {
        block[row + y].cells[column + x] = null;
      }
    }
  }
}

/** Preserve native ordering and column callbacks, replacing only adapter presentation. */
export function paymentXlsxOptions(context, adapter) {
  const indexes = context.columns
    .map((_, index) => index)
    .filter((index) => String(context.columns[index].prop) !== '__panel');
  const columns = indexes.map((index) => context.columns[index]);
  const transaction = columns.findIndex(
    (column) => String(column.prop) === '__transactionId',
  );
  function* rows() {
    let lastDepth = 0;
    for (const row of context.rows()) {
      const model = row.source.model;
      if (adapter.isGroupRow(model)) {
        lastDepth = adapter.groupDepth(model);
        const cells = new Array(columns.length).fill(null);
        cells[0] = {
          value: adapter.groupLabel(model),
          fontWeight: 'bold',
          backgroundColor: '#eff6ff',
          fontSize: 9,
          height: 18,
          indent: lastDepth,
          columnSpan: columns.length,
        };
        yield { cells, outlineLevel: lastDepth };
      } else if (adapter.isDataRow(model)) {
        const nativeCells = row.cells;
        const cells = indexes.map((index) => nativeCells[index]);
        if (transaction >= 0) {
          cells[transaction] = {
            ...cells[transaction],
            value: String(row.index + 30000000),
            format: '@',
          };
        }
        yield {
          cells,
          outlineLevel: adapter.action === 3 ? Math.min(7, lastDepth + 1) : 0,
        };
      } else {
        throw new Error(
          `Unknown export row model at ${row.index}; output stopped.`,
        );
      }
    }
  }
  return {
    columns,
    headerCells: indexes.map((index) => context.headerCells[index]),
    rowCount: context.rowCount,
    rows: withPaymentSpans(rows(), columns, adapter.action === 5),
    rowBlockSize: adapter.action === 5 ? 3 : 1,
    sheetName: context.sheetName,
    frozenColumns: columns.filter((column) => column.pin === 'colPinStart')
      .length,
  };
}

function amountColor(prop, model, adapter) {
  if (prop !== '5' && prop !== '__amountUsd') {
    return undefined;
  }
  return adapter.signedAmount(model) < 0 ? '#dc2626' : '#1d4ed8';
}
function pdfCell(column, model, index, adapter) {
  const prop = String(column.prop);
  if (prop === '__panel') {
    return {
      value: adapter.isSelected(model) ? 'Yes' : 'No',
      checked: adapter.isSelected(model),
      align: 'center',
    };
  }
  if (prop === '4' || prop === '10' || /^__bool/.test(prop)) {
    return {
      value: model[prop] ? 'Yes' : 'No',
      checked: !!model[prop],
      align: 'center',
    };
  }
  const cell = {
    value: adapter.printableValue(column, model, index),
    align:
      ['1', '3', '5', '6', '__amountUsd', '__feeUsd'].includes(prop) ||
      /^__num/.test(prop)
        ? 'right'
        : 'left',
    textColor: amountColor(prop, model, adapter),
  };
  if (prop === '__transactionId') {
    cell.reuseText = false;
  }
  return cell;
}
function* pdfRows(source, items, columns, adapter) {
  for (let index = 0; index < items.length; index++) {
    const model = source[items[index]];
    const number = {
      value: String(index + 1),
      align: 'right',
      textColor: '#64748b',
      reuseText: false,
    };
    if (adapter.isGroupRow(model)) {
      const cells = new Array(columns.length + 1).fill(null);
      cells[0] = number;
      cells[1] = {
        value: `${model['__rvgr-expanded'] ? '−' : '+'} ${adapter.groupLabel(model)}`,
        fontWeight: 'bold',
        backgroundColor: '#eff6ff',
        indent: adapter.groupDepth(model),
        columnSpan: columns.length,
      };
      yield { cells, group: true };
    } else if (adapter.isDataRow(model)) {
      yield {
        cells: [
          number,
          ...columns.map((column) => pdfCell(column, model, index, adapter)),
        ],
      };
    } else {
      throw new Error(
        `Unknown printable row model at ${index}; output stopped.`,
      );
    }
  }
}

/** Full printable projection, including the row-number and selection columns. */
export function paymentPdfOptions({ source, items, columns, ...adapter }) {
  const outputColumns = [
    { prop: '__printRowNumber', name: '#', size: 70 },
    ...columns,
  ];
  return {
    columns: outputColumns,
    rowCount: items.length,
    rows: withPaymentSpans(
      pdfRows(source, items, columns, adapter),
      outputColumns,
      adapter.action === 5,
    ),
    rowBlockSize: adapter.action === 5 ? 3 : 1,
  };
}

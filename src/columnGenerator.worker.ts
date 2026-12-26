// All adapters receive the same deterministic, distinct numeric cells.
// Handsontable's native array rows and the object-based grids differ only in shape.
self.onmessage = (event) => {
  const { rowsNumber, colsNumber, isRowArray } = event.data;
  const rows = new Array(rowsNumber);
  for (let i = 0; i < rowsNumber; i++) {
    const row: Record<number, number> | number[] = isRowArray ? new Array(colsNumber) : {};
    for (let j = 0; j < colsNumber; j++) {
      row[j] = i * colsNumber + j + 1;
    }
    rows[i] = row;
  }
  self.postMessage(rows);
};

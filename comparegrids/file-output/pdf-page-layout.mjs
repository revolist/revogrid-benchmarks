/** Keep authored column widths and use landscape paper proportions by default. */
export function pdfPageLayout(columns, heightOverride) {
  const widths = columns.map((column) =>
    Math.max(24, (Number(column.size) || 100) * 0.75),
  );
  const width = widths.reduce((sum, value) => sum + value, 48);
  const height =
    heightOverride === undefined
      ? Math.round(width / Math.SQRT2)
      : heightOverride;
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new Error('Printable requires finite positive page dimensions.');
  }
  if (width > 14400 || height > 14400) {
    throw new Error('Printable page exceeds the PDF 200-inch page limit.');
  }
  return { widths, width, height };
}

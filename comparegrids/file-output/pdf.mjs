import { bufferedSink, createTemporarySink } from './file-sink.mjs';
import { PdfRenderer } from './pdf-renderer.mjs';

function* blocks(rows, count) {
  let block = [];
  for (const row of rows) {
    block.push(row);
    if (block.length === count) {
      yield block;
      block = [];
    }
  }
  if (block.length) {
    yield block;
  }
}

/** Complete paginated PDF. Page bodies and file writes are flushed incrementally. */
export async function writePdf(input) {
  const options = {
    createSink: createTemporarySink,
    rowBlockSize: 1,
    title: 'RevoGrid payments',
    ...input,
  };
  if (!Number.isSafeInteger(options.rowCount) || options.rowCount < 0) {
    throw new Error('Invalid printable row count.');
  }
  if (!options.columns.length) {
    throw new Error('Printable requires at least one column.');
  }
  const sink = bufferedSink(await options.createSink('revogrid-pdf'));
  let renderer;
  try {
    renderer = new PdfRenderer(options);
    renderer.addPage();
    for (const block of blocks(options.rows, options.rowBlockSize)) {
      await renderer.append(block, sink);
    }
    await renderer.finish(sink);
    const file = await sink.finish();
    return {
      file: file.slice(0, file.size, 'application/pdf'),
      ...renderer.statistics(),
      dispose: () => sink.dispose(),
    };
  } catch (error) {
    renderer?.document.destroy();
    await sink.dispose().catch(() => {});
    throw error;
  }
}

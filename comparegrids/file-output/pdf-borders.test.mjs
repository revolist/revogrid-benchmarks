import test from 'node:test';
import assert from 'node:assert/strict';
import { createBorderBatch } from './pdf-borders.mjs';

test('shared borders preserve the exact union of merged-header and body cell edges', () => {
  const segments = [];
  let start,
    strokes = 0;
  const document = {
    lineWidth() {
      return this;
    },
    strokeColor() {
      return this;
    },
    moveTo(x, y) {
      start = [x, y];
      return this;
    },
    lineTo(x, y) {
      segments.push([...start, x, y]);
      return this;
    },
    stroke() {
      strokes++;
      return this;
    },
  };
  const batch = createBorderBatch(document);
  batch.rect(0, 0, 20, 10);
  batch.rect(0, 10, 10, 10);
  batch.rect(10, 10, 10, 10);
  batch.flush();
  assert.deepEqual(
    segments.sort(),
    [
      [0, 0, 20, 0],
      [0, 10, 20, 10],
      [0, 20, 20, 20],
      [0, 0, 0, 20],
      [20, 0, 20, 20],
      [10, 10, 10, 20],
    ].sort(),
  );
  assert.equal(strokes, 1);
  assert.equal(batch.stats.rectangles, 3);
  assert.equal(batch.stats.emittedSegments, 6);
  batch.flush();
  assert.equal(
    strokes,
    1,
    'No borders remain buffered after a page is flushed.',
  );
});

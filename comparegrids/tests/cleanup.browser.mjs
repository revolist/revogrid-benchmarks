import assert from 'node:assert/strict';

async function files(page) {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names = [];
    for await (const name of root.keys()) {
      names.push(name);
    }
    return names.sort();
  });
}

async function start(page) {
  await page.evaluate(() => {
    window.__outputCleanupTask = Printable();
  });
}

async function close(page) {
  return page.evaluate(async () => {
    const state = printableState;
    closePrintable();
    await window.__outputCleanupTask;
    await state.cleanup;
    return {
      status: BenchmarkOutput.status,
      previewReady: state.preview?.state.ready,
      gridInert: Grid.inert,
      printableActive: !!printableState,
    };
  });
}

async function completeThenClose(page, timeout) {
  const download = page.waitForEvent('download', { timeout });
  await start(page);
  await page.waitForFunction(
    () => window.BenchmarkOutput?.status === 'complete',
    null,
    { timeout },
  );
  assert.equal(await (await download).failure(), null);
  const rendered = await page.evaluate(() => {
    const canvas = document.querySelector('#PrintableHost canvas');
    const pixels = canvas
      .getContext('2d')
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let ink = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (
        pixels[index + 3] &&
        Math.min(pixels[index], pixels[index + 1], pixels[index + 2]) < 220
      ) {
        ink++;
      }
    }
    return { ink, preview: BenchmarkOutput.preview.ready };
  });
  assert.ok(rendered.preview && rendered.ink > 100);
  const closed = await close(page);
  assert.deepEqual(closed, {
    status: 'complete',
    previewReady: false,
    gridInert: false,
    printableActive: false,
  });
  return rendered;
}

async function cancelGeneration(page, timeout) {
  await start(page);
  await page.waitForFunction(
    () =>
      window.BenchmarkOutput?.status === 'writing' &&
      BenchmarkOutput.progress?.rows > 0,
    null,
    { timeout, polling: 1 },
  );
  const closed = await close(page);
  assert.equal(closed.status, 'cancelled');
  assert.equal(closed.gridInert, false);
  assert.equal(closed.printableActive, false);
  return closed;
}

async function blockPreviewRead(page) {
  await page.evaluate(() => {
    const originalSlice = Blob.prototype.slice;
    const originalRead = Blob.prototype.arrayBuffer;
    const ranges = new WeakMap();
    const state = { blocked: false, released: false, cleanupDone: false };
    Blob.prototype.slice = function (begin, end, type) {
      const slice = originalSlice.call(this, begin, end, type);
      ranges.set(slice, { begin });
      return slice;
    };
    Blob.prototype.arrayBuffer = async function () {
      const bytes = await originalRead.call(this);
      if (
        !state.blocked &&
        BenchmarkOutput?.status === 'file-complete' &&
        ranges.get(this)?.begin > 0
      ) {
        state.blocked = true;
        await new Promise((resolve) => {
          state.release = () => {
            state.released = true;
            resolve();
          };
        });
      }
      return bytes;
    };
    state.restore = () => {
      Blob.prototype.slice = originalSlice;
      Blob.prototype.arrayBuffer = originalRead;
    };
    window.__previewCleanupProbe = state;
  });
}

async function cancelPreview(page, timeout) {
  await blockPreviewRead(page);
  const download = page.waitForEvent('download', { timeout });
  try {
    await start(page);
    await page.waitForFunction(
      () => window.__previewCleanupProbe.blocked,
      null,
      { timeout },
    );
    assert.equal(await (await download).failure(), null);
    const before = await files(page);
    await page.evaluate(() => {
      const state = printableState;
      closePrintable();
      window.__previewCleanupProbe.cleanup = state.cleanup.then(() => {
        window.__previewCleanupProbe.cleanupDone = true;
      });
    });
    const held = await page.evaluate(() => ({
      status: BenchmarkOutput.status,
      cleanupDone: window.__previewCleanupProbe.cleanupDone,
    }));
    assert.equal(held.status, 'cancelled');
    assert.equal(held.cleanupDone, false);
    assert.deepEqual(
      await files(page),
      before,
      'The OPFS file must remain until the outstanding preview read ends.',
    );
    await page.evaluate(async () => {
      const probe = window.__previewCleanupProbe;
      probe.release();
      await window.__outputCleanupTask;
      await probe.cleanup;
    });
    return held;
  } finally {
    await page.evaluate(() => {
      window.__previewCleanupProbe?.release?.();
      window.__previewCleanupProbe?.restore?.();
    });
  }
}

/** Run after creating the maintained 1k payment grid in a real browser. */
export async function verifyOutputCleanup(page, { timeout = 30000 } = {}) {
  const baseline = await files(page),
    errors = [];
  const onError = (error) => errors.push(error.message);
  const onConsole = (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  };
  page.on('pageerror', onError);
  page.on('console', onConsole);
  try {
    const complete = await completeThenClose(page, timeout);
    assert.deepEqual(await files(page), baseline);
    const generationCancellation = await cancelGeneration(page, timeout);
    assert.deepEqual(await files(page), baseline);
    const previewCancellation = await cancelPreview(page, timeout);
    assert.deepEqual(await files(page), baseline);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.deepEqual(
      errors,
      [],
      'Output cleanup must not produce late range-read or rendering errors.',
    );
    return { complete, generationCancellation, previewCancellation, errors };
  } finally {
    page.off('pageerror', onError);
    page.off('console', onConsole);
  }
}

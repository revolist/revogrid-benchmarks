import assert from 'node:assert/strict';
import test from 'node:test';
import { createTemporarySink } from './file-sink.mjs';

function mockStorage(t, createWritable) {
  const entries = new Set();
  const directory = {
    async getFileHandle(name) {
      entries.add(name);
      return { createWritable };
    },
    async removeEntry(name) {
      entries.delete(name);
    },
  };
  t.mock.getter(globalThis, 'navigator', () => ({
    storage: { getDirectory: async () => directory },
  }));
  return entries;
}

test('removes the OPFS entry when the writable cannot be opened', async (t) => {
  const failure = new Error('Could not open writable');
  const entries = mockStorage(t, async () => {
    throw failure;
  });

  await assert.rejects(createTemporarySink(), (error) => error === failure);
  assert.equal(entries.size, 0);
});

test('removes the OPFS entry when an errored writable rejects abort', async (t) => {
  const failure = new Error('Disk full');
  const entries = mockStorage(t, async () => ({
    async write() {
      throw failure;
    },
    async abort() {
      throw failure;
    },
  }));

  const sink = await createTemporarySink();
  await assert.rejects(
    sink.write(new Uint8Array([0])),
    (error) => error === failure,
  );
  await sink.dispose();
  assert.equal(entries.size, 0);
});

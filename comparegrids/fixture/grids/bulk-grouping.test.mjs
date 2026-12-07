import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('bulk grouping restores totals on failure and can retry all ten transitions', async () => {
  const fixture = await readFile(
    new URL('./revogrid.html', import.meta.url),
    'utf8',
  );
  const script = fixture
    .split('// ==== Collapse all ====')[1]
    .split('// ==== Memory info ====')[0];
  const failure = new Error('Missing grouping aftertrimmed event.');
  const errors = [];
  const transitions = [];
  let totalsUpdates = 0;
  let shouldFail = true;
  const state = {
    Grid: {},
    CurrentAction: 3,
    Name: 'Payments',
    dataBusy: false,
    collapseBusy: false,
    exportBusy: false,
    printableBusy: false,
    printableState: null,
    loadBusy: false,
    totalsSuspended: false,
    performance,
    setTimeout,
    info() {},
    errorInfo: (error) => errors.push(error),
    scheduleTotals: () => totalsUpdates++,
    operationBusy: () => state.collapsePos !== null,
    async applyGroupingState(expanded) {
      if (shouldFail) {
        throw failure;
      }
      transitions.push(expanded);
    },
  };
  runInNewContext(script, state);
  await state.CollapseAll(true, 0);
  assert.deepEqual(errors, [failure]);
  assert.equal(state.collapsePos, null);
  assert.equal(state.totalsSuspended, false);
  assert.equal(totalsUpdates, 1);

  shouldFail = false;
  await state.CollapseAll(true, 0);
  assert.deepEqual(
    transitions,
    Array.from({ length: 10 }, (_, n) => n % 2 === 1),
  );
  assert.equal(state.collapsePos, null);
  assert.equal(state.totalsSuspended, false);
  assert.equal(totalsUpdates, 2);
});

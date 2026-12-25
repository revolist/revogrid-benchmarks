import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOptions, buildPlan, percentile, summarize } from './methodology.mjs';

test('validates explicit workload options and rejects malformed/duplicate rows', () => {
  const options = parseOptions(['--rows', '1000,10000', '--columns', '100', '--warmups', '0']);
  assert.deepEqual(options.rows, [1000, 10000]);
  assert.equal(options.warmups, 0);
  for (const args of [['--rows','1,1'], ['--columns','0'], ['--repeats','1.5'], ['--duration-ms','nan'], ['--unknown','100'], ['--rows']]) {
    assert.throws(() => parseOptions(args));
  }
});
test('rotates order and isolates measured repeats from warm-ups', () => {
  const options = parseOptions(['--rows','1000','--repeats','3','--warmups','1']);
  const plan = buildPlan(options);
  assert.equal(plan.length, 12);
  assert.deepEqual(plan.filter(x => x.warmup).map(x => x.id), ['ag','ht','rv']);
  assert.deepEqual(plan.filter(x => !x.warmup && x.round === 1).map(x => x.id), ['ht','rv','ag']);
  for (const id of ['ag','ht','rv']) assert.equal(plan.filter(x => x.id===id && !x.warmup).length, 3);
});
test('median and interpolated percentiles use numeric samples, not strings', () => {
  assert.equal(percentile([100, 2, 10], .5), 10);
  assert.equal(percentile([10, 20], .95), 19.5);
  assert.equal(percentile([], .5), null);
});
test('summary excludes warmups, makes failure/missing repeat explicit, and preserves unavailable memory', () => {
  const options = parseOptions(['--rows','1000','--repeats','2','--warmups','1']);
  const cases = buildPlan(options).map(x => ({ ...x, status:'ok', firstVisibleCellMs: x.warmup ? 10000 : x.round * 10, usedJSHeapBytes: null }));
  cases.find(x => x.id==='ht' && !x.warmup).status='failed';
  const summary = summarize(cases, options);
  assert.deepEqual(summary[0].metrics.firstVisibleCellMs, {median:15,min:10,max:20});
  assert.equal(summary[0].metrics.usedJSHeapBytes, null);
  assert.deepEqual(summary[1], {rows:1000,id:'ht',status:'incomplete',completed:1,expected:2});
  assert.equal(summarize(cases.filter(x => x.id!=='rv'), options)[2].status, 'incomplete');
});

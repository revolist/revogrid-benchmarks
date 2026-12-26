import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { build, preview } from 'vite';
import { chromium } from 'playwright';
import { installViewportOracle } from './viewport-oracle.mjs';
import { platform, arch, cpus } from 'node:os';

// Expected order is calculated independently of the fixture: enumerate
// priority positions from highest to lowest, invert rank's permutation,
// and retain only open orders. IDs/quantities/revisions must all agree.
function reference(count, revision) {
  // 17 is coprime to permitted dataset sizes. Find its modular inverse.
  const inverse = Array.from({length: 17}, (_, i) => (1 + i * count) / 17).find(Number.isInteger);
  assert.ok(inverse, 'dataset size must be coprime to 17');
  const result = [];
  for (let rank = count - 1; rank >= 0; rank--) {
    const id = (((rank - revision * 13) * inverse) % count + count) % count;
    if ((id + revision) % 4 !== 0) continue;
    result.push([id, 'open', id % 50 + revision, rank, revision]);
  }
  return result;
}
const rowCounts = (process.env.BENCH_ROWS || '10000,100000').split(',').map(Number);
const samples = Number(process.env.BENCH_SAMPLES || 7);
assert.ok(rowCounts.every(n => Number.isSafeInteger(n) && n >= 1000 && n <= 200000 && n % 4 === 0 && n % 17 !== 0));
assert.ok(Number.isInteger(samples) && samples >= 3 && samples <= 30);
const require = createRequire(import.meta.url);
const report = {
  node: process.version,
  platform: `${platform()} ${arch()}`,
  cpu: cpus()[0]?.model,
  core: JSON.parse(await readFile(new URL('./node_modules/@revolist/revogrid/package.json', import.meta.url), 'utf8')).version,
  vite: require('vite/package.json').version,
  playwright: require('playwright/package.json').version,
  viewport: { width:1280, height:800 },
  samplesPerWorkload: samples,
  warmupsPerWorkload: 2,
  workloads: [],
};
// Vite's normal production build, not a dev-server timing.
await build({ logLevel:'error' });
const server = await preview({ logLevel:'error', preview:{ host:'127.0.0.1', port:0 } });
let browser;
const startUrl = `http://127.0.0.1:${server.httpServer.address().port}/`;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  report.chromium = browser.version();
  for (const count of rowCounts) {
    const context = await browser.newContext({ viewport:report.viewport });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(`page: ${error.message}`));
    page.on('console', message => { if (message.type() === 'error') errors.push(`console: ${message.text()}`); });
    page.on('requestfailed', request => errors.push(`request: ${request.url()} ${request.failure()?.errorText}`));
    page.on('response', response => { if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`); });
    try {
      // DOM membership is not proof of a paint: buffered rows/columns can be
      // clipped, and hidden cells can retain the correct text. Read actual
      // intersecting cells and native scroll coordinates in both panes.
      await page.addInitScript(installViewportOracle);
      await page.goto(startUrl);
      await page.waitForFunction(() => window.snapshot && window.grid);
      await page.evaluate(async count => {
        window.grid.source = window.snapshot(count, 0);
        await window.grid.updateColumnSorting({ prop:'rank' }, 'desc', false);
      }, count);
      const initial = reference(count, 0);
      await page.waitForFunction(id => window.benchPair(0,id,0,'open'), initial[0][0]);
      const observations = [];
      for (let revision=1;revision<=samples+2;revision++) {
        const expected = reference(count, revision);
        const previous = reference(count, revision-1);
        // Alternate browsing the beginning, deep middle and tail of the order list.
        const rowIndex = [0, Math.floor(expected.length * .63), expected.length - 2][revision % 3];
        // Alternate between the first data column and a virtualised detail column.
        const detail = revision % 2 === 0;
        const previousRow = previous[rowIndex];
        const expectedRow = expected[rowIndex];
        await page.evaluate(async ({rowIndex, detail}) => {
          const grid = window.grid;
          await grid.scrollToRow(rowIndex);
          await grid.scrollToColumnProp(detail?'note9':'status');
        }, {rowIndex,detail});
        const targetColumn = detail ? 13 : 0;
        const oldTarget = detail ? `${previousRow[0]}-9-r${revision-1}` : previousRow[1];
        const newTarget = detail ? `${expectedRow[0]}-9-r${revision}` : expectedRow[1];
        await page.waitForFunction(({rowIndex,id,targetColumn,text}) => window.benchPair(rowIndex,id,targetColumn,text), {rowIndex,id:previousRow[0],targetColumn,text:oldTarget});
        const firstText = detail ? `${expected[0][0]}-9-r${revision}` : expected[0][1];
        const result = await page.evaluate(async ({count, revision,rowIndex,id,targetColumn,text,firstId,firstText}) => {
          const grid = window.grid;
          const next = window.snapshot(count,revision); // fixture generation excluded from timing
          await new Promise(requestAnimationFrame);
          const read = viewport => [...grid.querySelectorAll(`revogr-viewport-scroll.${viewport} revogr-data[type="rgRow"] .rgCell`)].map(cell=>[Number(cell.getAttribute('data-rgrow')),Number(cell.getAttribute('data-rgcol')),cell.textContent.trim()]);
          const preScroll = window.benchScroll();
          const mainPane = grid.querySelector('revogr-viewport-scroll.rgCol');
          const vertical = mainPane.querySelector('.scroll-rgRow');
          const expectedX = targetColumn === 0 ? 0 : mainPane.scrollWidth-mainPane.clientWidth;
          const expectedY = Math.min(rowIndex*24,vertical.scrollHeight-vertical.clientHeight);
          if (preScroll[0] !== expectedX || preScroll[1] !== expectedY || preScroll[2] !== expectedY) {
            throw new Error(`Pre-scroll coordinate mismatch: ${preScroll}; expected ${[expectedX,expectedY,expectedY]}`);
          }
          const sameScroll = expected => window.benchScroll().every((value,i)=>value===expected[i]);
          const target = () => window.benchPair(rowIndex,id,targetColumn,text) && sameScroll(preScroll);
          const origin = () => window.benchPair(0,firstId,targetColumn,firstText) && sameScroll([preScroll[0],0,0]);
          // On Core 4.35.0 large filtered snapshots can mount origin rows
          // while native scroll remains deep. Distinguish the clipped
          // projection (not a paint) from a real origin reset.
          const clippedOrigin = () => rowIndex !== 0 && sameScroll(preScroll) && window.benchPairState(0,firstId,targetColumn,firstText)==='clipped';
          const classify = () => target() ? (rowIndex===0?'at-origin':'retained') : origin() ? 'reset-to-origin' : clippedOrigin() ? 'clipped-origin' : null;
          const waitFor = async (condition, start, message) => {
            while (!condition()) {
              if (performance.now() - start > 10000) throw new Error(message);
              await new Promise(requestAnimationFrame);
            }
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            if (!condition()) throw new Error('First correct paint was transient');
          };
          const start = performance.now();
          grid.source = next; // application receives a complete new immutable snapshot
          await waitFor(classify, start, 'No coherent requested/origin projection after snapshot');
          const elapsedMs = performance.now()-start;
          const view = classify();
          const initialScroll=window.benchScroll();
          const initialPinned=read('colPinStart');
          const initialMain=read('rgCol');
          const initialVisibleCells = [window.benchVisibleCount('colPinStart'), window.benchVisibleCount('rgCol')];
          if (view === 'clipped-origin' && initialVisibleCells.some(Boolean)) throw new Error('Clipped-origin projection unexpectedly includes visible cells');
          let restoreMs = null;
          let readyMs = elapsedMs;
          if (view === 'reset-to-origin' || view === 'clipped-origin') {
            // Explicit application re-anchor measured separately; do not hide the
            // product's viewport reset or fold this extra work into refresh latency.
            const restoreStart = performance.now();
            await grid.scrollToRow(rowIndex);
            await waitFor(target,restoreStart,'Explicit re-anchor did not repaint requested row');
            restoreMs = performance.now() - restoreStart;
            readyMs = performance.now()-start;
          }
          // All full correctness reads happen after timing.
          return {elapsedMs,restoreMs,readyMs,view,preScroll,initialScroll,initialVisibleCells,finalScroll:window.benchScroll(),actual:(await grid.getVisibleSource()).map(r=>[r.id,r.status,r.quantity,r.rank,r.revision]), initialPinned,initialMain, pinned:read('colPinStart'), main:read('rgCol')};
        },{count, revision,rowIndex,id:expectedRow[0],targetColumn,text:newTarget,firstId:expected[0][0],firstText});
        assert.deepEqual(result.actual, expected, `source projection after snapshot ${revision}`);
        const validatePanes = (pinned,main) => {
          assert.ok(main.length > 0 && pinned.length > 0, 'both panes must be rendered');
          for (const [row,col,value] of pinned) {
            assert.equal(col,0); assert.equal(value,String(expected[row][0]),`pinned order at row ${row}`);
          }
          for (const [row,col,value] of main) {
            const [id,status,quantity,rank,rev] = expected[row];
            const referenceCell = [status,quantity,rank,rev][col] ?? `${id}-${col-4}-r${rev}`;
            assert.equal(value,String(referenceCell),`main cell ${row},${col}`);
          }
          // Bound DOM by viewport geometry, not dataset size. Include a generous 8-row buffer.
          assert.ok(main.length+pinned.length <= (Math.ceil(540 / 24) + 8) * 15, 'virtual DOM grew beyond viewport bounds');
        };
        validatePanes(result.initialPinned,result.initialMain);
        validatePanes(result.pinned,result.main);
        const observation = {revision, rowIndex, detail, elapsedMs:result.elapsedMs,restoreMs:result.restoreMs,readyMs:result.readyMs,view:result.view,preScroll:result.preScroll,initialScroll:result.initialScroll,initialVisibleCells:result.initialVisibleCells,finalScroll:result.finalScroll,visibleRows:result.actual.length, verifiedCells:result.main.length+result.pinned.length,initialVerifiedCells:result.initialMain.length+result.initialPinned.length, warmup:revision<=2};
        observations.push(observation);
        process.stderr.write(`${count} rows revision ${revision}: ${result.elapsedMs.toFixed(1)} ms, ${observation.verifiedCells} DOM cells, ${result.view}${result.restoreMs===null?'':` (restore ${result.restoreMs.toFixed(1)} ms)`}\n`);
      }
      assert.deepEqual(errors, [], 'browser errors');
      const measured = observations.filter(o=>!o.warmup).map(o=>o.readyMs).sort((a,b)=>a-b);
      const mid = Math.floor(measured.length/2);
      report.workloads.push({count,observations,medianReadyMs:measured.length%2?measured[mid]:(measured[mid-1]+measured[mid])/2,p95ReadyMs:measured[Math.ceil(measured.length*.95)-1],maxDomCells:Math.max(...observations.map(o=>Math.max(o.verifiedCells,o.initialVerifiedCells))),viewportResets:observations.filter(o=>o.view==='reset-to-origin').length,clippedOriginProjections:observations.filter(o=>o.view==='clipped-origin').length});
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
const output = JSON.stringify(report,null,2)+'\n';
if (process.env.BENCH_OUTPUT) await writeFile(process.env.BENCH_OUTPUT, output);
process.stdout.write(output);

if (process.env.BENCH_REQUIRE_RETAINED_VIEW === '1' && report.workloads.some(w=>w.viewportResets > 0 || w.clippedOriginProjections > 0)) {
  console.error('Retained-viewport requirement failed; see recorded reset/clipped-origin and re-anchor samples.');
  process.exitCode = 1;
}

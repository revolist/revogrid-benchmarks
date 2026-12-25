import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { cpus, totalmem, platform, release, arch } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { parseOptions, buildPlan, percentile, summarize } from './methodology.mjs';

const options = parseOptions(process.argv.slice(2));
const baseUrl = `http://127.0.0.1:${options.port}`;
const viewport = { width: 1280, height: 900 };
const lockBytes = await readFile(new URL('../package-lock.json', import.meta.url));
const lock = JSON.parse(lockBytes);
const versionNames = ['@revolist/revogrid', '@revolist/vue3-datagrid', 'ag-grid-community', 'ag-grid-vue3', 'handsontable', '@handsontable/vue3', 'vue', 'playwright', 'vite'];
const packageVersions = Object.fromEntries(versionNames.map(name => [name, lock.packages[`node_modules/${name}`].version]));
for (const name of versionNames) {
  const installed = JSON.parse(await readFile(new URL(`../node_modules/${name}/package.json`, import.meta.url)));
  if (installed.version !== packageVersions[name]) throw new Error(`${name}: installed ${installed.version}, lock ${packageVersions[name]}; run npm ci`);
}
async function hashDist() {
  const entries = await readdir(new URL('../dist/', import.meta.url), { recursive: true, withFileTypes: true });
  const files = entries.filter(entry => entry.isFile()).map(entry => `${entry.parentPath}/${entry.name}`).sort();
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.split('/dist/').at(-1));
    hash.update('\0');
    hash.update(createHash('sha256').update(await readFile(file)).digest());
  }
  return hash.digest('hex');
}

async function startPreview() {
  // Refuse to benchmark an unknown service already occupying the configured port.
  let occupied = false;
  try { await fetch(baseUrl, { signal: AbortSignal.timeout(1000) }); occupied = true; } catch { /* expected */ }
  if (occupied) throw new Error(`Port ${options.port} is occupied; choose another --port`);
  const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(options.port), '--strictPort'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let diagnostics = '';
  server.stderr.on('data', chunk => diagnostics += chunk);
  let spawnError;
  server.on('error', error => spawnError = error);
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (spawnError) throw spawnError;
      if (server.exitCode !== null) throw new Error(`Preview exited: ${diagnostics}`);
      await delay(100);
      // Give Vite time to bind before accepting health; --strictPort reports collisions.
      if (attempt < 4) continue;
      try { if ((await fetch(baseUrl, { signal: AbortSignal.timeout(1000) })).ok && server.exitCode === null) return server; } catch { /* wait for preview */ }
    }
    throw new Error(`Preview did not become ready: ${diagnostics}`);
  } catch (error) {
    server.kill();
    throw error;
  }
}

async function measureCase(browser, entry) {
  const context = await browser.newContext({ viewport, colorScheme: 'light', deviceScaleFactor: 1 });
  const errors = [], warnings = [];
  try {
    await context.addInitScript(({ rows, columns }) => {
      window.rowsNumber = rows;
      window.colsNumber = columns;
    }, { rows: entry.rows, columns: options.columns });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
      if (message.type() === 'warning') warnings.push(message.text());
    });
    page.setDefaultTimeout(options.timeoutMs);
    await page.goto(new URL('/' + entry.id, baseUrl).href, { waitUntil: 'commit', timeout: options.timeoutMs });
    const ready = await page.waitForFunction(({ cell, rows, columns }) => {
      const first = [...document.querySelectorAll(cell)].filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight;
      }).slice(0, 3).map(element => element.textContent.trim());
      // The exact same distinct row values across all adapters are a prerequisite to timing.
      if (first.length < 3 || first.some((value, i) => value !== String(i * columns + 1))) return false;
      const data = performance.getEntriesByName('benchmark-data-ready').at(-1);
      if (!data || data.detail?.rows !== rows || data.detail?.last !== rows * columns) return false;
      return { firstVisibleCellMs: performance.now(), dataReadyMs: data.startTime, first };
    }, { cell: entry.cell, rows: entry.rows, columns: options.columns });
    const initial = await ready.jsonValue();
    const timeout = new AbortController();
    const scroll = await Promise.race([page.evaluate(async ({ scroller, cell, rows, columns, durationMs, distancePx }) => {
      const viewport = document.querySelector(scroller);
      if (!(viewport instanceof HTMLElement)) throw new Error('Scroll viewport not found');
      const max = viewport.scrollHeight - viewport.clientHeight;
      if (Math.abs(viewport.scrollHeight - rows * 23) > 100) throw new Error(`Scroll extent disagrees with ${rows} rows at 23px: ${viewport.scrollHeight}px`);
      if (max < distancePx) throw new Error(`Cannot sustain requested scroll distance: ${max} < ${distancePx}`);
      viewport.scrollTop = 0;
      const visibleValues = () => {
        const bounds = viewport.getBoundingClientRect();
        return [...document.querySelectorAll(cell)].filter(element => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
        }).map(element => element.textContent.trim());
      };
      const startValues = visibleValues();
      const deltas = [];
      const positions = new Set([0]);
      const firstFrame = await new Promise(resolve => requestAnimationFrame(resolve));
      let previous = firstFrame, actual = 0;
      await new Promise(resolve => {
        const frame = timestamp => {
          actual = timestamp - firstFrame;
          deltas.push(timestamp - previous);
          positions.add(viewport.scrollTop);
          previous = timestamp;
          viewport.scrollTop = Math.round(distancePx * Math.min(1, actual / durationMs));
          if (actual < durationMs) requestAnimationFrame(frame);
          else resolve();
        };
        requestAnimationFrame(frame);
      });
      // The timed request stream ends here. Apply the same final target once more
      // to each adapter after its pending scroll event has had a frame to run.
      // Record timed travel and endpoint settlement separately; idle frames are
      // never counted in rAF throughput. This avoids treating a queued scroll
      // synchronization as a missing gesture while still rejecting stale rows.
      const settleStart = await new Promise(resolve => requestAnimationFrame(resolve));
      const timedTravel = viewport.scrollTop;
      positions.add(timedTravel);
      if (positions.size < 3 || timedTravel < distancePx * .9) {
        throw new Error(`Scrolling stalled during timed motion: ${timedTravel}/${distancePx}px, ${positions.size} observed positions`);
      }
      viewport.scrollTop = distancePx;
      let final = viewport.scrollTop, endValues = [], settleMs = 0, stable = 0;
      const expectedRow = Math.floor(distancePx / 23);
      while (settleMs < 500 && stable < 2) {
        const stamp = await new Promise(resolve => requestAnimationFrame(resolve));
        settleMs = stamp - settleStart;
        final = viewport.scrollTop;
        endValues = visibleValues();
        const renderedTarget = endValues.some(value => {
          const row = (Number(value) - 1) / columns;
          return Number.isInteger(row) && Math.abs(row - expectedRow) <= 2;
        });
        const reached = Math.abs(final - distancePx) <= 1 && renderedTarget && endValues.some(value => !startValues.includes(value));
        stable = reached ? stable + 1 : 0;
      }
      if (stable < 2) throw new Error(`Scroll target or rendered row did not settle: ${final}px, before ${startValues[0]}, after ${endValues[0]}`);
      return { deltas, actual, final, max, timedTravel, settleMs, positions: positions.size, startValues: startValues.slice(0, 3), endValues: endValues.slice(0, 3), viewportHeight: viewport.clientHeight, usedJSHeapBytes: performance.memory?.usedJSHeapSize ?? null };
    }, { scroller: entry.scroller, cell: entry.cell, rows: entry.rows, columns: options.columns, durationMs: options.durationMs, distancePx: options.distancePx }), delay(options.timeoutMs, null, { ref: false, signal: timeout.signal }).then(() => { throw new Error('Scroll measurement timed out'); })]).finally(() => timeout.abort());
    if (errors.length) throw new Error(errors.join('\n'));
    return { ...entry, status: 'ok', ...initial, warnings,
      scrollRafHz: scroll.deltas.length / (scroll.actual / 1000),
      scrollP95FrameMs: percentile(scroll.deltas, .95),
      scroll: { elapsedMs: scroll.actual, timedDistancePx: scroll.timedTravel, observedPositions: scroll.positions, settleMs: scroll.settleMs, distancePx: scroll.final, maxPx: scroll.max, viewportHeight: scroll.viewportHeight, before: scroll.startValues, after: scroll.endValues, frames: scroll.deltas.length },
      usedJSHeapBytes: scroll.usedJSHeapBytes,
    };
  } catch (error) {
    return { ...entry, status: 'failed', error: error.message, errors, warnings };
  } finally {
    await context.close();
  }
}

let server, browser;
try {
  server = await startPreview();
  browser = await chromium.launch({ executablePath: options.executablePath, timeout: options.timeoutMs, headless: true });
  const report = {
    methodology: 'navigation-visible-cell-v2', timestamp: new Date().toISOString(), packageVersions, browser: browser.version(),
    node: process.version, os: { platform: platform(), release: release(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, ramBytes: totalmem() },
    lockSha256: createHash('sha256').update(lockBytes).digest('hex'), distSha256: await hashDist(), viewport, headless: true, deviceScaleFactor: 1, colorScheme: 'light', baseUrl, options,
    caveats: ['Historical locked packages; not a current-version comparison.', 'rAF callback rate is not compositor FPS.', 'Heap is Chromium performance.memory after scroll, not total browser/process memory. No forced GC.', 'Run on an otherwise idle machine for meaningful timings.'], cases: [],
  };
  for (const entry of buildPlan(options)) {
    const result = await measureCase(browser, entry);
    report.cases.push(result);
    console.error(`${entry.id} ${entry.rows} rows round ${entry.round} ${entry.warmup ? 'warm-up' : 'measured'}: ${result.status}${result.error ? ` (${result.error})` : ''}`);
  }
  report.summary = summarize(report.cases, options);
  const json = JSON.stringify(report, null, 2) + '\n';
  if (options.output) await writeFile(options.output, json);
  console.log(json);
  if (report.cases.some(item => item.status !== 'ok') || report.summary.some(item => item.status !== 'ok')) process.exitCode = 1;
} finally {
  await browser?.close();
  server?.kill();
}

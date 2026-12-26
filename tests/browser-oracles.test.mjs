import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { installVisibilityOracle } from './methodology.mjs';

test('cell oracle rejects layout-preserving CSS hiding and cells outside the actual viewport', async () => {
  const browser = await chromium.launch({ executablePath: process.env.BENCHMARK_CHROMIUM_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
    await context.addInitScript(installVisibilityOracle);
    const page = await context.newPage();
    await page.goto('about:blank');
    await page.setContent(`<style>
      #viewport { position: relative; width: 100px; height: 100px; overflow: hidden }
      .cell { position: absolute; width: 30px; height: 20px }
    </style><div id="viewport">
      <div class="cell" style="left:0;top:0">visible</div>
      <div class="cell" style="left:0;top:20px;visibility:hidden">hidden</div>
      <div style="opacity:0"><div class="cell" style="left:0;top:40px">transparent</div></div>
      <div class="cell" style="left:110px;top:0">outside-x</div>
      <div class="cell" style="left:0;top:110px">outside-y</div>
      <div class="cell" style="left:90px;top:60px">part-visible</div>
    </div>`);
    const result = await page.evaluate(() => {
      const viewport = document.querySelector('#viewport');
      return { values: globalThis.benchmarkVisibleValues('.cell', viewport),
        hiddenHasLayout: document.querySelectorAll('.cell')[1].getBoundingClientRect().height > 0 };
    });
    assert.equal(result.hiddenHasLayout, true);
    assert.deepEqual(result.values, ['visible', 'part-visible']);
    await context.close();
  } finally { await browser.close(); }
});

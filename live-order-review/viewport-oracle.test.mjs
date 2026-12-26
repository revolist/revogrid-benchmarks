import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { installViewportOracle } from './viewport-oracle.mjs';

const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
try {
  const page = await browser.newPage({viewport:{width:800,height:600}});
  await page.setContent(`
    <style>
      revogr-viewport-scroll { display:inline-block; width:150px; height:100px; overflow:hidden; }
      .scroll-rgRow { height:100px; overflow:auto; position:relative; }
      revogr-data { display:block; height:200px; width:250px; }
      .rgCell { position:absolute; width:50px; height:20px; }
    </style>
    <revogr-viewport-scroll class="colPinStart"><div class="scroll-rgRow">
      <revogr-data type="rgRow"><div class="rgCell" data-rgrow="0" data-rgcol="0">42</div></revogr-data>
    </div></revogr-viewport-scroll>
    <revogr-viewport-scroll class="rgCol"><div class="scroll-rgRow">
      <revogr-data type="rgRow"><div class="rgCell" data-rgrow="0" data-rgcol="0">open</div></revogr-data>
    </div></revogr-viewport-scroll>
  `);
  await page.evaluate(installViewportOracle);
  const state = () => page.evaluate(() => window.benchPairState(0,42,0,'open'));
  assert.equal(await state(),'visible');
  await page.addStyleTag({content:'revogr-data { visibility:hidden }'});
  assert.equal(await state(),'hidden','matching text in hidden cells must not be a paint');
  await page.addStyleTag({content:'revogr-data { visibility:visible; opacity:0 }'});
  assert.equal(await state(),'hidden','transparent ancestor must not be a paint');
  await page.addStyleTag({content:'revogr-data { opacity:1 } .rgCell { top:110px }'});
  assert.equal(await state(),'clipped','matching cells outside the vertical body viewport must not be a paint');
  await page.addStyleTag({content:'.rgCell { top:0 } .rgCol .rgCell { left:160px }'});
  assert.equal(await state(),'mixed','main pane horizontally clipped while pinned cell is visible must not be a paint');
  await page.addStyleTag({content:'.rgCol .rgCell { left:0 }'});
  assert.equal(await state(),'visible');
  await page.evaluate(() => {document.querySelector('.rgCol .rgCell').textContent='closed';});
  assert.equal(await state(),'mismatch','visible wrong value must not be a paint');
  console.log('Viewport oracle: 7/7 checks passed.');
} finally { await browser.close(); }

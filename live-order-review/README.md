# Live order review: snapshot refresh with a virtualised view

A standalone public-package benchmark for a frequently refreshed order queue. This intentionally does **not** repeat the existing mount/scroll, one-off sort/filter, grouping, paste, or incremental-edit timings. It exercises their interaction when the application replaces a complete immutable source while a user is browsing filtered, sorted results across pinned and horizontally virtualised columns.

## Run

With Node 24, from this directory:

```sh
npm ci
npx playwright install chromium
npm run test:oracle
BENCH_OUTPUT=local-results.json npm run benchmark
```

This builds a production Vite consumer of the exact locked public Core package, then serves it only on local loopback. `CHROMIUM_PATH` optionally selects an existing browser binary. Default workloads are 10,000 and 100,000 records, two warm-ups and seven measurements each. `BENCH_ROWS=10000` or `BENCH_SAMPLES=3` gives a quicker smoke. Row counts must be between 1,000 and 200,000, divisible by four and coprime to 17. To evaluate another Core release, change the exact Core dependency and regenerate the lockfile; keep the harness and all other versions constant.

### Retained-viewport requirement

```sh
BENCH_ROWS=14996,15000 BENCH_SAMPLES=3 BENCH_REQUIRE_RETAINED_VIEW=1 \
  BENCH_OUTPUT=boundary-results.json npm run benchmark
```

The strict option fails **after** saving/printing the observations if any away-from-origin viewport resets or origin projections are clipped. Default mode distinguishes a genuinely visible `reset-to-origin` from `clipped-origin` (origin cells mounted but outside the scrolled viewport) and verifies that the application can explicitly re-anchor at the previous *visual row index*. It does not silently count that reset as successful retention, nor attempt to preserve an order ID that may itself no longer meet the active filter. This is diagnostic performance tooling, not a workflow wired to hosted Actions or a pass/fail latency budget for shared machines.

## Workflow and independent oracle

- Fifteen deterministic order columns, one pinned ID, ten horizontally virtualised detail columns; 540×980 grid in a 1280×800 browser viewport, 24px row height.
- Select open orders (one quarter of source rows) and sort by descending unique priority once. Browse origin, 63% of the projected rows and near the end; alternate the first data column and the final virtualised detail column using public scroll APIs.
- Each incoming immutable snapshot changes status membership, priority, quantity, revision and detail values; odd revisions reverse the incoming source sequence. The filter and sort must continue to apply without reapplying them externally.
- After source assignment, wait for the expected pinned order and data cell with matching text, computed visibility and non-empty intersection with all clipping ancestors and the browser viewport, then wait two animation frames. Require native horizontal and both vertical scroll offsets to match the verified pre-refresh offsets. If the origin is mounted instead, distinguish a visible reset from a completely clipped origin projection, record the offsets and visible cell counts, and separately time explicit re-anchor. `elapsedMs` ends at the coherent projection (not a paint in the clipped case), `restoreMs` measures explicit re-anchor, and `readyMs` ends only when the requested view is actually visible at its original offsets. Neither endpoint asserts GPU presentation timestamps.
- Fixture allocation, pre-scroll setup and full validation are outside the timed interval. The independent reference inverts the priority permutation and enumerates descending priority positions, rather than asking the grid to sort or filter. Compare **every projected row** by stable ID, status, quantity, rank and revision; verify **every** mounted cell in both panes, before and after any restoration. Enforce a viewport-derived DOM bound, reject any empty/unexpected view, and fail on browser/page/network errors. A local negative control corrupted one offscreen quantity; the full-row oracle failed even though the target cell rendered. `npm run test:oracle` checks matching visible cells, hidden and transparent ancestors, vertically clipped rows, horizontally clipped main cells, and incorrect text. An independent real-grid negative control hid the data panes: the original DOM-only check passed, but the strengthened oracle rejected that result.

## Published Core 4.35.0 observations (26 December 2026)

| Source size | Measured snapshots | User-ready median | User-ready p95 | Away-from-origin clipped projection (including warmups) | Largest mounted cell count |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 7 | 96.7 ms | 149.1 ms | 0 / 6 | 300 |
| 100,000 | 7 | 154.7 ms | 175.1 ms | **6 / 6** | 300 |

Read [full raw observations](results/viewport-verified-core-4.35.0-2026-12-26.json), including warmups, projection/restore/ready times and native scroll coordinates. The 100k case did **not** show a visible origin reset: the correct origin cells were mounted far outside the viewport while native scroll remained at the deep or tail offset. Both panes had zero visible cells until explicit re-anchor. All projected rows and both panes remained correct after restoration. The original [DOM-only observations](results/core-4.35.0-2026-12-25.json) are preserved for provenance; their `reset-to-origin` label and refresh timings describe mounted origin cells, not visible paint, and must not be used as retained-view or user-ready latency.

The strengthened [near-boundary run](results/viewport-verified-boundary-4.35.0-2026-12-26.json) shows 14,996 orders retain all four away-from-origin views while exactly 15,000 orders produce four clipped origin projections. Strict mode exits 1 after reporting the observations; all explicit re-anchor and data oracles pass. The original [DOM-only boundary observations](results/async-filter-boundary-4.35.0-2026-12-25.json) likewise must not be read as visible origin resets. The published source's [async-filter threshold](https://github.com/revolist/revogrid/blob/v4.35.0/src/plugins/filter/filter.constants.ts) is 15,000: [FilterPlugin](https://github.com/revolist/revogrid/blob/v4.35.0/src/plugins/filter/filter.plugin.tsx) hides visible rows via a pending state before refreshing/filtering a large source, avoiding a flash of unfiltered records. [DataProvider](https://github.com/revolist/revogrid/blob/v4.35.0/src/services/data.provider.ts) then updates dimension size from that pending projection. The clipped origin projection aligns with that boundary. This does not justify removing pending protection. If retained browsing is required, a product fix should preserve the intended scroll coordinate in state and restore after the latest asynchronous operation only if superseding source/filter requests or user navigation have not invalidated the anchor.

These are local observations using published Core 4.35.0, Vite 8.2.4, Playwright 1.62.1 and Chromium 158.0.8127.0 on Linux x64 (Node 24.24.0). The host was shared with other work; each workload used a fresh browser context, no CPU throttling, and sequential samples. Seven samples provide a descriptive median and p95 (p95 is the sample maximum), not statistical significance or production latency guarantees. No real network/backend, Pro package, or other competitor was measured. Compare repeated runs of the same workload with matching browser, package and machine settings; never conflate retained-view times with clipped projection or explicit restore times. No production code, existing benchmark, or workflow is changed.

# Live order review: snapshot refresh with a virtualised view

A standalone public-package benchmark for a frequently refreshed order queue. This intentionally does **not** repeat the existing mount/scroll, one-off sort/filter, grouping, paste, or incremental-edit timings. It exercises their interaction when the application replaces a complete immutable source while a user is browsing filtered, sorted results across pinned and horizontally virtualised columns.

## Run

With Node 24, from this directory:

```sh
npm ci
npx playwright install chromium
BENCH_OUTPUT=local-results.json npm run benchmark
```

This builds a production Vite consumer of the exact locked public Core package, then serves it only on local loopback. `CHROMIUM_PATH` optionally selects an existing browser binary. Default workloads are 10,000 and 100,000 records, two warm-ups and seven measurements each. `BENCH_ROWS=10000` or `BENCH_SAMPLES=3` gives a quicker smoke. Row counts must be between 1,000 and 200,000, divisible by four and coprime to 17. To evaluate another Core release, change the exact Core dependency and regenerate the lockfile; keep the harness and all other versions constant.

### Retained-viewport requirement

```sh
BENCH_ROWS=14996,15000 BENCH_SAMPLES=3 BENCH_REQUIRE_RETAINED_VIEW=1 \
  BENCH_OUTPUT=boundary-results.json npm run benchmark
```

The strict option fails **after** saving/printing the observations if any away-from-origin viewport resets. Default mode still reports every reset as `reset-to-origin` and verifies that the application can explicitly re-anchor at the previous *visual row index*. It does not silently count that reset as successful retention, nor attempt to preserve an order ID that may itself no longer meet the active filter. This is diagnostic performance tooling, not a workflow wired to hosted Actions or a pass/fail latency budget for shared machines.

## Workflow and independent oracle

- Fifteen deterministic order columns, one pinned ID, ten horizontally virtualised detail columns; 540×980 grid in a 1280×800 browser viewport, 24px row height.
- Select open orders (one quarter of source rows) and sort by descending unique priority once. Browse origin, 63% of the projected rows and near the end; alternate the first data column and the final virtualised detail column using public scroll APIs.
- Each incoming immutable snapshot changes status membership, priority, quantity, revision and detail values; odd revisions reverse the incoming source sequence. The filter and sort must continue to apply without reapplying them externally.
- After source assignment, wait until the expected pinned order and actual visible data cell are repainted, then wait two animation frames. If instead the view returns to the origin, record that and separately time the application's explicit re-anchor. This measuring endpoint is a coherent rendered-cell observation, not an asserted GPU presentation timestamp.
- Fixture allocation, pre-scroll setup and full validation are outside the timed interval. The independent reference inverts the priority permutation and enumerates descending priority positions, rather than asking the grid to sort or filter. Compare **every projected row** by stable ID, status, quantity, rank and revision; verify **every** mounted cell in both panes, before and after any restoration. Enforce a viewport-derived DOM bound, reject any empty/unexpected view, and fail on browser/page/network errors. A local negative control corrupted one offscreen quantity; the full-row oracle failed even though the target cell rendered.

## Published Core 4.35.0 observations (25 December 2026)

| Source size | Measured snapshots | Refresh median | Refresh p95 | Away-from-origin reset count (including warmups) | Largest mounted cell count |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10,000 | 7 | 94.1 ms | 100.5 ms | 0 / 6 | 300 |
| 100,000 | 7 | 99.1 ms | 103.4 ms | **6 / 6** | 300 |

Additional re-anchor work for the 100k case: 62.9–66.4 ms (six observations). All projected rows and both panes remained correct after restoration. Read [full raw observations](results/core-4.35.0-2026-12-25.json), including warmups and the per-snapshot restore times. The 100k refresh times end at the coherent origin paint when a reset happens, **not** the restoration of the earlier viewport; do not compare them as equivalent user-ready latency to retained-view samples.

A separate near-boundary run reproduced the retention difference: 14,996 orders retained the four away-from-origin views; exactly 15,000 orders reset all four. `BENCH_REQUIRE_RETAINED_VIEW=1` exited with code 1, with all subsequent explicit re-anchor and data oracles passing. The [boundary observations](results/async-filter-boundary-4.35.0-2026-12-25.json) are separate from the primary measurements. The published source's [async-filter threshold](https://github.com/revolist/revogrid/blob/v4.35.0/src/plugins/filter/filter.constants.ts) is 15,000: [FilterPlugin](https://github.com/revolist/revogrid/blob/v4.35.0/src/plugins/filter/filter.plugin.tsx) hides visible rows via a pending state before refreshing/filtering a large source, avoiding a flash of unfiltered records. [DataProvider](https://github.com/revolist/revogrid/blob/v4.35.0/src/services/data.provider.ts) then updates dimension size from that pending projection. The observed reset aligns with that boundary. This does not justify removing pending protection. If retained browsing is required, a product fix should preserve the intended scroll coordinate in state and restore after the latest asynchronous operation only if superseding source/filter requests or user navigation have not invalidated the anchor.

These are local observations using published Core 4.35.0, Vite 8.2.4, Playwright 1.62.1 and Chromium 158.0.8127.0 on Linux x64 (Node 24.24.0). The host was shared with other work; each workload used a fresh browser context, no CPU throttling, and sequential samples. Seven samples provide a descriptive median and p95 (p95 is the sample maximum), not statistical significance or production latency guarantees. No real network/backend, Pro package, or other competitor was measured. Compare repeated runs of the same workload with matching browser, package and machine settings; never conflate retained-view times with reset-to-origin or explicit restore times. No production code, existing benchmark, or workflow is changed.

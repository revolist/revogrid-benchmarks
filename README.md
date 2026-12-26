# RevoGrid benchmarks

This repository includes the historical Vue rendering/scrolling comparison and a maintained CompareGrids payment benchmark. They are separate workloads with distinct timing contracts. Neither local benchmark publishes official CompareGrids results.

## Historical rendering and scrolling comparison

The root project intentionally retains its original dependency lock: RevoGrid Core/Vue wrapper **4.10.30**, AG Grid Community/Vue **32.3.3**, Handsontable/Vue **14.6.1**. This is a reproducible historical comparison, not a ranking of current releases, and results from different versions or methodologies must not be conflated. The Handsontable fixture uses that historical release's non-commercial/evaluation configuration. The installed Handsontable 14.6.1 license explicitly restricts competitive software development. Review the applicable license and obtain any necessary authorization before using this benchmark for commercial competitive development or publishing comparative performance claims.

Use Node 24 (the runner records the actual version), npm and Chromium. Run from the repository root:

```sh
npm ci
npx playwright install chromium
npm run test:methodology
npm run test:browser-oracles
npm test -- --output benchmark-report.json
```

`npm test` builds and type-checks the production fixture, starts an isolated loopback Vite preview, runs serially, writes raw and summarized JSON to stdout (and optionally a file), then shuts down. Do not start a development server or other performance workloads concurrently; the shared development machine is suitable for diagnostics, not publishable performance rankings. If port 5174 is in use, specify `--port 5175`. The runner checks installed versions against the lock and records the browser version, CPU, OS, memory, viewport, lock and built artifact hashes.

Defaults: 1,000 and 10,000 rows, 100 columns, one warm-up and three measured repeats per adapter, 2,000 pixels over two seconds. To explicitly run the old large data sizes, ensure sufficient memory and allow extra time:

```sh
npm test -- --rows 1000,100000,200000,400000 --columns 100 --repeats 3 --warmups 1 --duration-ms 5000 --distance-px 10000 --output large-report.json
```

Optional `--timeout-ms` bounds navigation/readiness/scroll checks; `--executable-path` allows recording an externally installed Chromium revision. Unknown options, non-positive sizes, duplicate row sets and impossible requested scroll distances are rejected. Failed or missing measured repeats produce an incomplete result, not a median of only successful attempts. Failed warm-ups or measured cases exit nonzero.

### Measurement contract v2

- All grids use distinct identical integer cells (`row * columns + column + 1`), generated in a worker; native object/array row shapes differ by adapter. The browser checks the received row count/last value, first three visible first-column values (inside the scroll viewport; layout-preserving hidden/transparent cells are excluded) and realistic scroll extent before accepting results.
- Equal outer grid size (600px), 23px row height and 100px column width; each library retains its own header and viewport overhead (actual viewport height is recorded). The runner fixes light color scheme, 1280×900 viewport, device scale factor 1; each case uses a fresh browser context closed before the next and repeat order rotates. Warm-ups excluded from summaries.
- `firstVisibleCellMs`: browser navigation time origin to observed correct visible cells. This includes route load, initialization, worker and cell rendering, **not** an isolated renderer timing or a visual paint timestamp. `dataReadyMs` is navigation time through worker transfer completion.
- Scroll drives a fixed-distance timed trajectory through each native scroll element. `scrollRafHz` measures requestAnimationFrame callback throughput, not compositor/frame-presentation FPS; `scrollP95FrameMs` is the frame callback interval p95. Timed travel and distinct positions must show sustained movement; the final position and changed expected virtual row must settle after a uniform final target request, recorded separately from timed frames. An absent scroller, short extent, stalled motion, wrong visible row or browser error fails the case rather than returning 0 FPS or a successful timing.
- `usedJSHeapBytes` is the browser-reported Chromium JS heap at scroll settlement, potentially coarse, not total browser memory, working set or peak process RSS. No forced garbage collection. Unavailable measurements remain null.
- Raw per-repeat results retain failures and warnings; summaries report median/min/max only for complete measured sets. Do not compare v2 timings directly with the former script, which began first-cell timing after data preparation, included idle scrolling frames, reused open pages and generated different repeated values for each library.

For manual exploration, run `npm run dev`, then visit `/ag`, `/ht` or `/rv`. This is not the measured production workflow.

## CompareGrids payment benchmark

See the [CompareGrids setup](comparegrids/SETUP.md) to build the fixture with a licensed RevoGrid Pro checkout and run its export and grouping workloads. This integration is separate from the historical root benchmark above.

# Build the maintained CompareGrids fixture

Build the selected Core checkout and the normal licensed Pro/Pivot packages,
then create the browser bundle and fetch the pinned payment inputs. Run these
commands from the directory indicated for each step.

## Prerequisites

- A RevoGrid Pro checkout and permission to use its commercial Pro/Pivot code.
- Node 24 and the repository's pinned `pnpm@11.25.0`.
- A browser with Origin Private File System and `CompressionStream` support.
  The output integration requires a secure origin; the supplied localhost
  server provides one. The qualification records identify their exact browser
  revision and flags separately.

From the RevoGrid Pro repository root, initialize the required submodules and
install its locked dependencies:

```sh
git submodule update --init packages/ui revogrid
pnpm install --frozen-lockfile
```

The normal workspace build reads the original TypeScript project-reference
configuration. Do not remove references, replace the package config, or use a
previous generated bundle to bypass a missing dependency. In a scoped recovery,
the referenced configs and Portal's declared Astro dependency must be present
even when the Portal application itself is not built.

## Build Core and the product packages

Core is an independent repository. Build it inside its own checkout:

```sh
cd revogrid
npm ci
npm run build
cd ..
```

For a candidate Core PR, use a separate checkout at the intended commit, run its
same normal build commands, and pass that directory to `--core-dir` below.
The bundler reads that directory without changing the submodule or installing
a different Core version. A frozen built copy must retain `package.json`, its
lockfile, `standalone/`, any package-exported runtime files it uses, and the
pinned `node_modules` dependency resolution (a link to the original installed
Core dependencies is sufficient). `standalone/index.js` imports Stencil's
client runtime. The bundler resolves Stencil from that Core dependency tree,
requires its version to equal Core's exact manifest pin, and records the
resolved path/version. It does not substitute the Pro checkout's Stencil.

Build the normal dependency graph serially:

```sh
pnpm exec turbo run build --filter=@revolist/pivot --concurrency=1
```

This graph includes Data Query, the pinned UI package, Pro, Charts and Pivot.
Pro and Pivot produce their normal framework wrappers as well as browser
runtime outputs; Charts supplies the public ESM imports used by Pivot. The UI
public build includes its library, unstyled and browser outputs. The declaration
generation and framework passes make this a several-minute cold build; exact
duration depends on the machine and cache. Build before timing benchmarks.

From the benchmark repository root, enter `comparegrids/`, install its locked
dependencies, and point the browser bundler at that built Pro checkout. Run
the remaining benchmark commands from `comparegrids/`.

```sh
cd comparegrids
pnpm install --frozen-lockfile
node build-grid.mjs --pro-dir /absolute/path/to/revogrid-pro
node build-outputs.mjs
```

To select a separately built Core candidate:

```sh
node build-grid.mjs --pro-dir /absolute/path/to/revogrid-pro --core-dir /absolute/path/to/core-candidate
```

`build-grid.mjs` imports normal package outputs through their public exports.
It uses the selected Core's `standalone/index.js` for both the browser custom
elements and every product import, and rejects a second Core package identity.
It also rejects raw Pro, Charts or Pivot source in the final bundle graph.
Pivot runtime metadata comes from its public package exports. ExcelJS is not
required by this adapter.

The generated `fixture/grids/revogrid.js` loads `revogrid.css` and exposes
`RevoGrid`, `RevoGridPro` and `RevoGridPivot` for the maintained HTML. The bundler
preserves built worker asset URLs under `fixture/grids/products/`; it does not
rewrite product logic or change trial/license flags. Keep the generated CSS,
assets and linked license files beside the JavaScript when serving the fixture.
`revogrid.build-info.json` records tool versions, selected package paths/Git
heads, the single-Core audit, and consumed input/output SHA-256 values.
`revogrid.metafile.json` retains the bundler input graph. A recorded Git head
does not prove an unmodified source tree; use the artifact hashes and separate
source/patch evidence when reporting results.

## Fetch the exact original inputs

`fixture-inputs.json` pins the original CompareGrids CSS, accounts table and
1k/10k/100k/1M/5M datasets. Its hashes and retrieval dates come from the preserved
original fixture manifest and download provenance. The maintained HTML and
new product/output bundles are built or committed locally; they are not fetched
from the hosted page.

For a small correctness check:

```sh
node fetch-fixtures.mjs --counts 1000
```

For all five datasets, approximately 230 MB in total:

```sh
node fetch-fixtures.mjs
```

The downloader streams each response to a temporary file and installs it only
after matching both its exact byte count and SHA-256. It verifies existing files
and refuses to overwrite a different fixture. If the hosted bytes change, keep
that failure visible and obtain the preserved original input; do not silently
change the manifest to make a run pass.

To verify a previously restored fixture tree without network access:

```sh
node fetch-fixtures.mjs --check
```

Use `--counts` to check a subset, or `--directory /path/to/fixture` for a separate
tree with the same `grids/` layout. Downloaded data and generated product bundles
are ignored by Git.

## Serve and verify

```sh
node serve.mjs
```

Open `http://127.0.0.1:8765/grids/revogrid.html`. The server binds to loopback,
serves JavaScript module workers with the correct MIME type, and sends actual
COOP/COEP headers for cross-origin isolation. Use `--port` or `--directory` when
running separate fixture trees.

After the output source has changed, run its focused correctness checks before
large qualification:

```sh
pnpm test
```

Run the native Excel checks from the Pro repository root.

```sh
pnpm --filter @revolist/revogrid-pro exec vitest run plugins/export-excel/index.test.ts --maxWorkers=1
pnpm --filter @revolist/revogrid-pro lint:types
```

An integrated browser check must confirm the new native stream path, real file
completion, actual preview rendering and temporary-file cleanup. Run measured
cases serially with their recorded deadlines, viewport, dataset hash and browser
revision, with no overlapping builds or tests. The output timing contract and
its difference from the historical Printable DOM endpoint are documented in
[README.md](README.md). Local fixture results do not publish or update the
hosted CompareGrids ranking.

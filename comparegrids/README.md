# Maintained CompareGrids integration

This directory owns the RevoGrid adapter changes used to investigate the large
XLSX and Printable failures and the large grouping operations. It is an
integration maintained in the RevoGrid benchmarks repository. It does **not** update the
hosted [CompareGrids RevoGrid page](https://comparegrids.com/grids/revogrid.html)
or establish an official CompareGrids desktop/laptop score. Hosted submission,
acceptance and publication are a separate step.

The starting HTML is attributed to the CompareGrids payment benchmark and the
RevoGrid submission recovered on 2026-12-07. The preserved source snapshot has
SHA-256 `820b9c6f684984306d8bba311e6bd2580ab63f3d0b83a10349d0572ecd1a6745`.
The original snapshot and failed benchmark records are retained separately;
this maintained copy changes the output contract explicitly.

## Changes and invariants

The opt-in native `ExcelExportRowStreamProvider` supplies the same ordered grid
projection, pinned segments, formula values and column callbacks lazily. It
does not build the complete prepared-row or per-cell matrix. Existing providers
with `export(context)` keep the matrix pipeline and feature transformers. A
provider with `exportRows(context)` owns row-level workbook presentation;
whole-context transformers are rejected on that path.

The XLSX provider writes every projected payment and group row. It preserves
the 22 payment columns, typed numbers/booleans/dates, number formats, group
labels/merges/outline levels, repeated headers, frozen leading columns and
Excel's 1,048,576-row worksheet limit. Three-row span blocks stay together.
Sheet splits repeat column headers; ancestor group headings remain at their
original projection positions and are not duplicated on the next sheet.
The selection panel is omitted, as in the original XLSX adapter. XML and ZIP
compression are incremental; group-merge XML is spooled to a temporary file
instead of accumulating hundreds of thousands of strings. Inline strings avoid
a workbook-sized shared-string dictionary. The writer explicitly rejects a
ZIP32 entry/archive overflow or cell text longer than 32,767 UTF-16 code units;
it never returns
a silently truncated workbook.

Printable now creates a **complete paginated PDF** and renders its first page
with PDF.js. It includes every projected row, row number, selection column and
payment column. All pages remain in the downloadable PDF, and preview controls
can navigate to any page. Payment status is represented by its text label;
Boolean/selection values use a vector checkbox with Yes/No text. Group labels,
indentation, numeric alignment, monetary colors and complete wrapped values are
preserved. The PDF uses embedded Roboto Unicode fonts. It does not create one
DOM cell per source value.

The current PDF layout keeps the grid's column widths and natural 9-point text.
Its default height is `round(pageWidth / sqrt(2))`, giving landscape paper
proportions. The 24-column payment fixture is 2061.75 × 1458 points; the
preserved v5 format was 2061.75 × 842 points. This is an explicit page-format
change, with separately recorded page counts and timings. An explicit
`pageHeight` override is retained. The renderer rejects
a page wider than PDF's 200-inch limit or an indivisible row/span block taller
than the configured page. It does not drop columns or truncate cell text to
make those inputs fit. The large-output qualification uses the payment
fixture's 24 displayed columns, including row numbers and selection.

PDFKit 0.18.0 flushes completed pages to the file. Its default unbounded word
layout cache is replaced by a per-font lookup bounded by both entry count and
an estimated byte budget. A second bounded, document-local cache captures
PDFKit-produced text commands and reuses them at translated text matrices;
every combining-mark placement matrix is translated, and a page-font resource
guard delegates to PDFKit when a font first appears on a new page. Shaping,
glyph encoding, glyph offsets and embedded Unicode mappings remain PDFKit's
implementation. One bounded page of text is emitted in a balanced text object
after its background and checkbox paths. Font and color operators are emitted
only when they change; every absolute text matrix and glyph operator remains.
Path operators are rejected inside the captured text object. Shared cell
borders are unioned and stroked once per page,
preserving gaps for merged cells.

Full-value width lookup uses bounded LRU eviction and can reuse the exact
advance width already produced by PDFKit text encoding. These caches maintain
their least-recently-used order with linked entries, so a cache hit does not
delete and reinsert its Map entry. Entry limits and estimated byte limits still
apply; width/template caches retain at most 8,192 entries and 16 MiB each, and
each font cache retains at most 4,096 entries and 8 MiB.
An already-most-recent entry is returned before the Map lookup; eviction order,
retained entries and both limits remain the same.

Single-line cells that fit can retain that exact PDFKit text template and its
advance width through the current row/span block, avoiding repeated cache
lookups when the block is painted. A cache miss is measured before encoding;
over-wide text, control characters, pre-page headers and disabled caches keep
the existing wrapping path. Preparation restores the document cursor. Painting
checks the captured font object, font ID, font size and page height, and registers
the font on a new page before reusing its operators. These temporary references
are released with the current block; the global cache limits remain unchanged.

Projected row numbers and transaction IDs are explicitly marked as single-use
text. For fitting ASCII decimal values of at most 16 digits, preparation bypasses
global width/template admission and temporarily gives that font a one-entry,
8 KiB estimated-budget cache. PDFKit's original width, glyph shaping and encoding
calls can reuse that run only during the synchronous preparation or new-page
font-registration call. The exact prior font cache is restored in `finally`,
and the temporary run is cleared; only the current block's emitted text template
survives until painting. Wrapped or ineligible values retain the original path.
Global cache hits/misses exclude this transient work; separate transient counters
report scopes, reads, writes, peak bytes, prepared cells and page registrations.
The developer-only `transientText: false` option retains the previous cache path
for the same-dimension text and raster comparisons.

Each font's own Fontkit 2.0.4 GSUB/GPOS processor also retains one unchanged
script/language selection and at most 32 ordered feature-lookup lists within
an estimated 64 KiB budget. A hit requires identical requested script,
language and direction plus unchanged font, table, variation and selection
state. Other selections and excluded-lookup requests use the original methods.
Only immutable selection/lookup metadata is reused: every run still performs
the original glyph setup, feature assignment, substitution, positioning, mark
and cursive corrections, and cleanup. No glyph run or shaping plan is cached.

Coverage lookups use a separate bounded integer-result memo only inside freshly
registered, renderer-owned fonts. Admission checks the document, registration,
source-buffer identity and decoded table ancestry. Only validated eager plain
coverage objects, their glyph/range arrays and range records become read-only;
font buffers, parent tables and foreign, malformed or accessor-backed structures
remain untouched. This is an enforced internal font-data contract, not a general
ownership check for arbitrary callers. Fontkit shaping and subsetting only read
this coverage metadata. Each miss still calls the original `coverageIndex`, so
first-match, overlap, missing-glyph and omitted-glyph behavior is retained. Per
processor, at most 32 table maps and 512 KiB of estimated cache storage are kept;
font, table or variation changes invalidate the memo. All original glyph setup,
feature application and positioning remain active. `coverageCacheOptions: false`
disables this developer diagnostic path for comparisons.

All page operators are batched through PDFKit's public `addContent` method
before page finalization. ASCII-only command strings use native `TextEncoder`
with the exact trailing newline PDFKit would add; UTF-8 and Latin1 bytes are
identical for ASCII. Non-ASCII commands and browsers without `TextEncoder`
retain PDFKit's original binary-string path. PDFKit still receives and accounts
for every command byte. This changes neither font encoding nor text content.
Completed page content uses native `CompressionStream('deflate')` when
available; the original PDFKit/Pako compressor remains the fallback. The page
adapter closes marked content first and replaces only that page's content
buffers. PDFKit still calculates stream lengths and owns encryption, references,
font finalization and cross-reference offsets. There is no custom glyph encoder.

This integration depends explicitly on PDFKit 0.18.0's `layoutCache`, current
font/page-resource fields, Fontkit processor selection/lookup state, fill-color
state, text-object envelope, text-matrix
command shape, numeric precision, Uint8Array/string reference-write semantics
and unfinalized page-reference layout.
The build rejects a changed PDFKit version; runtime guards reject an unexpected
cache/command contract instead of emitting incomplete output. Tests compare
Unicode text and rasterized pages against a baseline with both caches and page
text batching disabled, including
eviction, repeated commands across page/font boundaries and combining marks.
Diagnostic options are available only in the developer API; the canonical
adapter uses fixed defaults, and each measured variant records its own bundle,
fixture and input hashes.

## Output timing and memory

The old Printable endpoint was construction/layout of the complete static DOM.
It produced no PDF. The new endpoint is complete PDF file generation followed
by actual first-page canvas rendering. `window.BenchmarkOutput` reports
`fileElapsedMs`, `previewElapsedMs`, total `elapsedMs`, page/row/column counts,
file size and render evidence separately. A file-generation pass must not be
reported as a pass of the historical static-DOM timing. Failed historical
records and original qualification deadlines remain intact.

The file writers require the Origin Private File System on a secure origin
(localhost is supported). They apply backpressure to disk writes, retain at
most a row or span block plus bounded XML/compression/page buffers, and have no
all-memory fallback. The full source already belongs to the grid. Projection
indexes, formula coordinates and the identity map still scale with rows;
PDF cross-reference
and page-tree metadata still scale with pages. Disk space grows with complete
output. Applications must keep the source stable while the iterator runs.

The PDF.js preview reads requested ranges with `Blob.slice`, and renders one
page at a time. **PDF.js 6.4.299 still reserves a file-length `Uint8Array` inside
its `ChunkedStream`, even with range transport.** The preview therefore is not
strictly constant-memory. Independent large-file validation uses PyMuPDF on a
file path rather than loading the full PDF into a JavaScript ArrayBuffer. The
actual host/browser budget and preview outcome must be measured and reported.

## Build and verification

See [SETUP.md](SETUP.md) for the maintained product bundle build and verified
fixture-input bootstrap.

From this directory, install the locked benchmark dependencies and build and
test the output writers. These steps run independently of the product checkout.

```sh
pnpm install --frozen-lockfile
node build-outputs.mjs
pnpm test
```

The output build creates `fixture/grids/comparegrids-outputs.js` and a pinned
PDF.js module worker. These generated files are excluded from Git. Serve `.mjs`
as `application/javascript`. The HTML additionally expects `grids/revogrid.js`
(the tested Core/Pro/Pivot browser bundle), `grids/accounts.js`,
`grids/data/grid-data-<count>.js` and `grids_test.css`. Use the preserved
CompareGrids fixture assets and exact generated inputs recorded in the
qualification manifest. Large datasets, downloaded artifacts, source snapshots
and generated product bundles are not repository source files and are not
committed here. A canonical product build with these changes is required before
testing; copying a historical bundle does not exercise the native stream API.

The standalone tests parse the generated ZIP/OOXML and the full small PDFs with
independent readers. Integrated browser tests must additionally verify real
download completion, actual canvas content, cancellation and temporary-file
cleanup. Large requalification is serial with the original 240-second whole
case deadline; independent artifact validation has its own recorded budget.

`validate-pdf.py PDF EXPECTED_JSON --output REPORT_JSON --workers 1` checks every page,
visible row number, payment transaction ID, group/data count, page range/footer
and repeated header. It checks sampled displayed cells and group indentation
against a pre-output snapshot containing actual column sizes. It buckets page
words once, then processes each row. This is complete structure/count coverage
with representative value checks; it is not an independent recomputation of
every formatted payment cell. The XLSX artifact validator likewise must parse
complete row/cell structure, sheet order, repeated headers, group outlines and
merges, and representative typed values after the browser download.

The PDF validator also accepts an explicit `--workers N`. Each worker opens an
independent PyMuPDF document for a disjoint page range. The parent verifies
contiguous full page/row ranges and merges all group/data/sample checks. Serial
mode remains the default and is used as the equivalence reference. Parallel
artifact validation is a separately budgeted stage after the browser case;
it must not run beside another timed browser workload.

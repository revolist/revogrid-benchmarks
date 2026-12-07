# Large grouping operations

The maintained adapter uses `GroupingRowPlugin.setAllGroupsExpanded()` for the
initial individual-toggle reset and each bulk transition. Reassigning
`grid.grouping` reconstructs the source, synthetic headers and index maps; that
work is unnecessary when only the expansion state changes.

The individual workload still opens 100 groups through the native
`groupexpandclick` event, then closes the same groups in reverse order. The bulk
workload still performs ten alternating collapse/expand transitions. Neither
workload reduces the data, skips groups or increases the 240-second case budget.

Both paths wait for `aftertrimmed` and the existing observed viewport/DOM
completion. Missing completion rejects the operation. Bulk completion no longer
treats a five-second timeout as success. The observed DOM endpoint is not a GPU
presentation timestamp.

The accompanying Core change keeps dense bulk-collapse trims in indexed maps
that can be copied without enumerating millions of string keys. Individual
updates preserve earlier trim snapshots. Visible rows are projected directly
through the active trim layers, preserving proxy/sort order and the union of
grouping, filter and custom trims. Explicit `false` trim entries remain visible
when custom row heights are projected.

## Compatibility and deployment

Use a Core build containing the companion scroll/grouping fixes. The adapter
checks for the bulk grouping API and reports a clear error if it is absent.
The source and exact build hashes used for verification are recorded alongside
the benchmark results; a package version alone does not identify a source build.

This directory is the maintained integration. Updating it does not deploy the
separate hosted CompareGrids page. The historical archived adapter and its
333-case matrix remain unchanged. Bulk timings from the maintained adapter
measure native bulk expansion and observed viewport completion, whereas the old
adapter timed full regrouping and a root-render/fallback wait.

Requalification must validate all data rows and group headers, the final
expanded/collapsed projection, all 200 individual actions or all ten bulk
transitions, and a fresh browser for each case. Keep failed attempts and complete
case times alongside operation-only timings.

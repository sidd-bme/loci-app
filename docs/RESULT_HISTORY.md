# Saved result history

The workbench opens the newest history page for each source unless a revision
is already selected. For a source with more than 50 results, **Layers & results**
and **Review & export** show **Previous**, **Next** and the visible range.
Selecting a revision brings its page into view. Exact cross-source links and job
targets still use the complete saved catalog.

The navigation snapshot checks result records, review bindings and artifact
descriptors. It shows shape and dtype for tiled results. Viewing a tile or
opening the result's object table verifies the relevant artifact. A saved
annotation agreement keeps its bound inputs in history and fetches metrics
when you open the exact report. A history entry can remain visible when its
artifact is missing or corrupt. The detail reader reports that failure.
Scientific reads and the fully verified snapshot retain their existing checks.

The worker still scans the complete saved catalog. Rendering one page at a
time bounds the history list in the interface. The separate cursor API
supports bounded identity reads for callers that need them.

## Reproduce the history checks

For a source-only benchmark of synthetic 100- and 1,000-result studies, run
`uv run pytest -s tests/benchmark_result_browse.py` from `engine/`.
The benchmark measures worker operations with shared artifacts and a warm
filesystem. Renderer latency and memory use are outside that measurement.

For the packaged macOS journey, run from the repository root with Node 24 and
the desktop development dependencies installed. Set `LOCI_QA_REFERENCE_PYTHON`
to an absolute path to the engine Python and `LOCI_QA_HISTORY_ROOT` to a new
directory under an existing parent.

```sh
"$LOCI_QA_REFERENCE_PYTHON" scripts/qa/prepare-result-history.py "$LOCI_QA_HISTORY_ROOT" --count 1000
export LOCI_QA_HISTORY_FIXTURE="$LOCI_QA_HISTORY_ROOT/fixture.json"
node scripts/qa/packaged-result-history-journey.mjs
```

Also set `LOCI_PACKAGED_APP` to the absolute app path,
`LOCI_QA_SOURCE_COMMIT` to its full source revision, and
`LOCI_QA_OUTPUT_ROOT` to an existing absolute output directory. The driver
checks first open, reopen through **Recent work**, navigation between pages,
and inspection of an older result by exact revision.

# Native CytAssist resource and cancellation checks

The 256 MiB working allowance for this profile covers new expression, query, cache and in-flight buffers for the Space Ranger 2 CytAssist FFPE profile. Total process RSS includes interpreter and library baselines, allocator overhead, histology decoding and other Loci features. The evidence records RSS separately.

## Buffer admission

- The importer checks each local input's size and file identity before hashing it. It preflights the HDF5 matrix shape, pointer monotonicity, integer widths and sparse array lengths before reading feature labels or sparse values. Limits are 32,768 features, 6,000 capture positions, 32 million stored entries, 8,192 allocated chunks per vector, 1 MiB decoded per chunk and 2 MiB stored per chunk. HDF5 is configured with an 8 MiB metadata cache ceiling and a 256 KiB raw chunk cache per dataset.
- The importer admits a stripe only when it has at most 512,000 entries and its reservation fits 32 MiB. The reservation is `56 × entries + 16 × (features + stripe columns + 2)` bytes and covers both raw integer vectors, CSC and CSR, masks, casts, indices, output scratch and a SQLite bind copy. The direct allocations occur in stages and are released before the next stripe. The supported maximum shape reserves at most 28 MiB for a stripe. SQLite writes and later reads feature groups of at most 128 features, with up to 4,096,516 payload bytes per group. There is no dense feature-by-position array.
- V1 catalog serialization streams into a 16 MiB cap. The reader checks BLOB lengths before fetching contents and admits the checksummed catalog before decoding. It charges 128 bytes per JSON token plus four bytes per encoded byte of each string, limits nesting to three, and rejects a charge above 96 MiB. This leaves room for container and string expansion as well as the two encoded/decoded representations during parsing. A bounded memo stores recent admission hashes and file verification identities, with no expression values. SQLite configures a 4 MiB page cache target and disables memory mapping on these connections.
- During import, a uint64 sum per filtered matrix column occupies at most 48,000 bytes. A separate checksummed block stores that vector in original barcode order. For older v1 sections the worker computes totals from verified sparse blocks on first read, checking cancellation between blocks. Its catalog-digest-keyed cache holds up to 64 vectors (under 3 MiB) and each draw uses the loaded spot rows.
- Picked imports and native pages run on the serial control worker. The desktop admits one executing read and one pending request per fixed lane. The two renderer feature lanes each hold at most 6,000 rows and request one page of at most 1,000 rows at a time. Cancellation drops a superseded lane's partial rows. Each query reads one sparse feature and its own section's coordinates. Zero remains measured, excluded positions carry no UMI, and missing feature and observation remain distinct.

The caps give a conservative working estimate of 207 MiB for reads. This includes a 128 MiB catalog allowance (raw bytes, ASCII text and decoded objects), 36 MiB for SQLite staging and the page cache, 8 MiB for one sparse group and page workspace, and 32 MiB for data in transit and renderer rows. The analogous import estimate is 231 MiB with the legacy cache, including 64 MiB for width- and count-limited metadata, 40 MiB for streaming catalog assembly, 36 MiB for SQLite, 32 MiB for one stripe, 16 MiB for HDF5 caches and chunk staging, 8 MiB for input readers, and the same 32 MiB of desktop headroom. These are sizing estimates for bounded scientific payloads and their implementation copies. Third-party library internals, the V8 heap and OS residency have separate measurement limits and no allocator-level fence here.

## Cancellation

The main process creates a private temporary directory for each executing request. The serial worker checks that directory during source verification, catalog admission, stripe reads and import writes. Superseded reads release the directory and the queue drops older pending pages in the same lane. A study change cancels the outstanding reads.

The import button exposes **Cancel CytAssist import** while the operation is pending. The worker checks cancellation inside the SQLite transaction, including immediately before handing it back for commit. A cancellation observed before that point rolls back section metadata, locators and sparse blocks together. A later request may arrive after the commit point, in which case the completed import is reported. Cancellation keeps the worker running and waits for its actual result.

## Reproduce the evidence

Run from the repository root. Set `LOCI_QA_REFERENCE_PYTHON` to an absolute path to an engine Python and `LOCI_QA_CYTASSIST_ROOT` to the two prepared CC BY 4.0 mouse-brain fixtures. [Fixture layout and publisher links](BUILDING.md#verify-cytassist-spatial-expression-and-saved-cells-access) The tool verifies all four published input digests per section before creating a disposable study. It reads source arrays and persisted block lengths independently to report dimensions and maximum stripe sizes.

```sh
PYTHONPATH=engine/src "$LOCI_QA_REFERENCE_PYTHON" scripts/qa/cytassist_resources.py "$LOCI_QA_CYTASSIST_ROOT" --mode trace
PYTHONPATH=engine/src "$LOCI_QA_REFERENCE_PYTHON" scripts/qa/cytassist_resources.py "$LOCI_QA_CYTASSIST_ROOT" --mode rss
PYTHONPATH=engine/src "$LOCI_QA_REFERENCE_PYTHON" scripts/qa/cytassist_resources.py "$LOCI_QA_CYTASSIST_ROOT" --mode cancel
```

- **Trace** resets the `tracemalloc` peak at each phase. Growth is the maximum live traced allocation minus live traced memory at phase start. Native allocations that do not register with Python's tracer are outside that measurement. Run RSS separately to avoid tracing overhead.
- **RSS** samples the initialized engine with `ps` at both phase boundaries and 25 ms plus sampling overhead in between. The per-phase peak is the highest sample. The receipt also includes the OS process-lifetime high-water mark, which is cumulative. A sample can miss a short transient.
- **Reopen** closes and reopens the study within the initialized process, then verifies inputs and pages both sections. The switch sequence pages Slc17a7, Mbp, Gad1, and Slc17a7 across both sections. The existing [independent oracle](../scripts/qa/cytassist_oracle.py) also checks original positions, signed excluded coordinates and sparse integer values.
- **Cancel** sends the same JSON-lines methods used by the application. It waits for a nonempty SQLite journal, cancels the import, checks that the document and index tables were rolled back, retries, and verifies a current page after a revoked page. Set `LOCI_QA_WORKER_EXECUTABLE` to the executable and pass `--worker-executable "$LOCI_QA_WORKER_EXECUTABLE"` to test a frozen worker.
- The [packaged GUI QA](../desktop/tests/cytassist-spots.qa.mjs) samples process-tree RSS across import, repeated switches and fresh-app reopen, checks native import cancellation after a journal appears, and verifies the settled feature and section identities in both comparison slots.

## Coordinates and expression units

Loci places each spot centre at its full-resolution pixel column and row multiplied by the supplied hires scale. The H&E image defines the frame for that section. [Space Ranger spatial outputs](https://www.10xgenomics.com/support/software/space-ranger/2.1/analysis/outputs/spatial-outputs)

The denominator for expression per 10,000 is the sum of filtered Gene Expression UMIs at one spot in its own section. The optional linear display applies library-size scaling without adding a pseudocount or taking a logarithm. The inspected gene count always retains its raw units. [10x feature-barcode matrix specification](https://www.10xgenomics.com/support/software/space-ranger/latest/analysis/outputs/space-ranger-feature-barcode-matrices)

Spot library size can reflect differences in tissue composition as well as technical variation. The display supports descriptive comparison of the two sections. [Hafemeister and Satija, 2019](https://doi.org/10.1186/s13059-019-1874-1) · [Bhuva et al., 2024, Fig. 1](https://doi.org/10.1186/s13059-024-03241-7)

## Taking registered sections to another computer

Under **Results → Import & share results**, choose **Export with all CytAssist originals** to include each registered section’s hires histology PNG, filtered H5 matrix, tissue positions CSV and scale factors JSON. This choice includes all registered sections. Other study images still need their external originals. The ordinary portable export asks you to choose the originals route when the study has CytAssist sections. **Save study as** keeps external links for linked sections and copies the managed originals of an imported study.

Use **Import portable study** and select an absent destination. Loci checks the files against the saved section fingerprints and rebuilds each Space Ranger 2 sparse index locally. The ZIP retains the section and source IDs, saved spatial view and source annotations. Reading an archive with originals requires a v3-capable Loci. The importer also accepts earlier v1 and v2 archives.

The corresponding CLI commands are `loci export-study --project /path/to/Study.loci-study --destination /path/to/Sections.zip --include-cytassist-originals` and `loci import-study --archive /path/to/Sections.zip --destination /path/to/Restored.loci-study`.

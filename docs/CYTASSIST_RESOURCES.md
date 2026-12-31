# Native CytAssist resource and cancellation checks

The 256 MiB study allowance covers new expression, query, cache and in-flight buffers for the Space Ranger 2 CytAssist FFPE profile. Total process RSS includes interpreter and library baselines, allocator overhead, histology decoding and other Loci features. The evidence records RSS separately.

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

Run from the repository root with an engine Python and the two staged CC BY 4.0 mouse-brain fixtures. The tool verifies all four published input digests per section before creating a disposable study. It reads source arrays and persisted block lengths independently to report dimensions and maximum stripe sizes.

```sh
PYTHONPATH=engine/src engine/.venv/bin/python scripts/qa/cytassist_resources.py "$FIXTURE_ROOT" --mode trace
PYTHONPATH=engine/src engine/.venv/bin/python scripts/qa/cytassist_resources.py "$FIXTURE_ROOT" --mode rss
PYTHONPATH=engine/src engine/.venv/bin/python scripts/qa/cytassist_resources.py "$FIXTURE_ROOT" --mode cancel
```

- **Trace** resets the `tracemalloc` peak at each phase. Growth is the maximum live traced allocation minus live traced memory at phase start. Native allocations that do not register with Python's tracer are outside that measurement. Run RSS separately to avoid tracing overhead.
- **RSS** samples the initialized engine with `ps` at both phase boundaries and 25 ms plus sampling overhead in between. The per-phase peak is the highest sample. The receipt also includes the OS process-lifetime high-water mark, which is cumulative. A sample can miss a short transient.
- **Reopen** closes and reopens the study within the initialized process, then verifies inputs and pages both sections. The switch sequence pages Slc17a7, Mbp, Gad1, and Slc17a7 across both sections. The existing [independent oracle](../scripts/qa/cytassist_oracle.py) also checks original positions, signed excluded coordinates and sparse integer values.
- **Cancel** sends the same JSON-lines methods used by the application. It waits for a nonempty SQLite journal, cancels the import, checks that the document and index tables were rolled back, retries, and verifies a current page after a revoked page. Pass `--worker-executable /absolute/path/to/loci-engine` to test a frozen worker.
- The [packaged GUI QA](../desktop/tests/cytassist-spots.qa.mjs) samples process-tree RSS across import, repeated switches and fresh-app reopen, checks native import cancellation after a journal appears, and verifies the settled feature and section identities in both comparison slots.

## Coordinates and expression units

Loci places each spot centre at its full-resolution pixel column and row multiplied by the supplied hires scale. The H&E image defines the frame for that section. [Space Ranger spatial outputs](https://www.10xgenomics.com/support/software/space-ranger/2.1/analysis/outputs/spatial-outputs)

The denominator for expression per 10,000 is the sum of filtered Gene Expression UMIs at one spot in its own section. The optional linear display applies library-size scaling without adding a pseudocount or taking a logarithm. The inspected gene count always retains its raw units. [10x feature-barcode matrix specification](https://www.10xgenomics.com/support/software/space-ranger/latest/analysis/outputs/space-ranger-feature-barcode-matrices)

Spot library size can reflect differences in tissue composition as well as technical variation. The display supports descriptive comparison of the two sections. [Hafemeister and Satija, 2019](https://doi.org/10.1186/s13059-019-1874-1) · [Bhuva et al., 2024, Fig. 1](https://doi.org/10.1186/s13059-024-03241-7)

## Taking registered sections to another computer

Under **Results → Import & share results**, choose **Export with all CytAssist originals** to include each registered section’s hires histology PNG, filtered H5 matrix, tissue positions CSV and scale factors JSON. This choice includes all registered sections. Other study images still need their external originals. The ordinary portable export asks you to choose the originals route when the study has CytAssist sections. **Save study as** keeps external links for linked sections and copies the managed originals of an imported study.

Use **Import portable study** and select an absent destination. Loci checks the files against the saved section fingerprints and rebuilds each Space Ranger 2 sparse index locally. The ZIP retains the section and source IDs, saved spatial view and source annotations. A study with [saved region counts](USING_LOCI.md#review-a-tissue-count-after-redrawing-its-boundary) also includes each original boundary and its measured and excluded positions. Loci rechecks every saved count against the rebuilt index before publishing the imported study. Use a Loci build with saved count support for these archives. Older v3 readers can reject the new document type. The importer also accepts earlier v1 and v2 archives.

The corresponding CLI commands are `loci export-study --project /path/to/Study.loci-study --destination /path/to/Sections.zip --include-cytassist-originals` and `loci import-study --archive /path/to/Sections.zip --destination /path/to/Restored.loci-study`.

## Molecular cross-check

For the observation, feature and sparse encoding conventions see the [AnnData file format](https://anndata.scverse.org/en/stable/fileformat-prose.html). For optional packaged QA, prepare the [two-section AnnData fixture](../scripts/qa/anndata_fixture.py) in an isolated Python environment with anndata 0.12.6, pandas 2.3 and pyarrow 22. The script checks the pinned public originals, interleaves the two sections and writes three markers as sparse counts and log-transformed values. Its PCA uses those three markers for selection tests only. Supply the [10x mouse ileum file-format example](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/3.1/resources/xenium-example-data) (XOA 3.0, 10x Genomics, CC BY 4.0) unchanged. The example contains clipped fields and serves only to check interoperability.

```sh
python scripts/qa/anndata_fixture.py "$FIXTURE_ROOT" "$QA_DIR/markers.h5ad"
export LOCI_QA_H5AD="$QA_DIR/markers.h5ad"
export LOCI_QA_XENIUM_ZIP="$QA_DIR/Xenium_Prime_MultiCellSeg_Mouse_Ileum_tiny_outs.zip"
python scripts/qa/molecular_readback.py "$APP/Contents/Resources/loci-engine/loci-engine" "$LOCI_QA_H5AD" "$LOCI_QA_XENIUM_ZIP"
```

The [independent readback](../scripts/qa/molecular_readback.py) compares all six feature vectors and two PCA coordinates per observation with AnnData. It compares transcript IDs, cell assignments, gene status, coordinates and quality with the vendor Parquet rows. Run the packaged CytAssist journey with both environment variables to exercise [selection and tissue links](../desktop/tests/molecular.qa-helper.mjs) through the desktop as well.

## Full section and boundary comparison

**Reference acquisition.** [10x Genomics, Xenium Prime fresh frozen mouse brain](https://www.10xgenomics.com/datasets/xenium-prime-fresh-frozen-mouse-brain), released 31 July 2024 under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Use the [original output ZIP](https://cf.10xgenomics.com/samples/xenium/3.0.0/Xenium_Prime_Mouse_Brain_Coronal_FF/Xenium_Prime_Mouse_Brain_Coronal_FF_outs.zip), 13,315,451,681 bytes, SHA-256 `d624a46a468596969b7021dc12b0fa09690b92f741e6d51642183da8e45a3729`. This is a single acquisition. A saved comparison contains a derived crop, a proposed mask and recalculated assignments. Retain attribution when sharing it.

**Scope.** The large-section reader targets XOA 3.0 multi-stain output with intact ZIP members, original mask and transcript Zarr archives stored without outer recompression, H5 matrix and four tiled focus TIFFs. The ZIP limit is 32 GiB, with up to 200,000 cells. Each 208 × 208 field allows up to 255 visible labels and 50,000 detections. Smaller format examples up to 128 MiB retain their separate read-only workflow. These bounds do not guarantee compatibility with other panels, encodings, software versions or tissue preparations.

**Calculation.** The [10x output description](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/3.1/analysis/outputs/xoa-output-understanding-outputs) and [Zarr reference](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/latest/analysis/outputs/xoa-output-zarr) describe quality, cell labels and coordinates. We checked the older `xenium-3.0.0.15` files directly. Use the stored mask transform at full precision, floor the XY pixel coordinates, and retain Z separately. The label at that pixel determines membership. Count Q ≥ 20 detections, separating gene expression from all other feature types. Compare every complete cell against its sparse H5 column, including implicit zeros. Preserve cells touching the edge or with incomplete area as partial. A higher assignment count does not establish a better boundary. See [Plummer et al., Fig. 3](https://doi.org/10.1038/s41587-025-02811-9) on assignment and purity.

**Reproduction.** On a Mac, set `LOCI_PACKAGED_APP` to the verified app and `LOCI_QA_SOURCE_COMMIT` to its full source commit. Set `LOCI_QA_PYTHON` to an absolute Python executable with the repository MCP SDK and `LOCI_QA_OUTPUT_ROOT` to a private scratch directory. Supply `LOCI_QA_XENIUM_ZIP` as above. Use a separate QA environment with h5py, NumPy, PyArrow 22, Zarr 3.1.6, imagecodecs and tifffile for the independent check. Zarr 3.5.0 can issue partial byte reads that the tifffile 2026.8.23 store rejects. Set `QA_RUN` to the run directory printed by the UI test. Keep several GiB of additional working space available.

```sh
export LOCI_QA_XENIUM_SECTION="$QA_DIR/Xenium_Prime_Mouse_Brain_Coronal_FF_outs.zip"
node desktop/tests/xenium-boundary.qa.mjs
python scripts/qa/xenium_readback.py "$LOCI_QA_XENIUM_SECTION" "$QA_RUN/comparison.json" \
  --scratch "$QA_DIR" --whole-section
```

The [packaged journey](../desktop/tests/xenium-boundary.qa.mjs) uses isolated profiles, a disposable copy of the public section, substituted native dialogs and the local MCP SDK. The [independent readback](../scripts/qa/xenium_readback.py) uses the original Parquet assignments, level-zero TIFF samples, label raster and H5 columns without importing Loci. The optional whole-section pass reconstructs the sparse matrix and checks every detection against its original label. These are engineering checks. They provide no evidence of diagnostic performance or inter-reader agreement.

## Visium HD regions and SpatialData

**Fixture.** [10x Genomics, mouse small intestine FFPE](https://www.10xgenomics.com/datasets/visium-hd-cytassist-gene-expression-libraries-of-mouse-intestine),
Space Ranger 3.0.0, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Loci displays a crop of the registered grayscale microscope image with a
derived expression overlay. The source H5 and matrices stay separate.
The three markers and scales come from one section. This exercise checks
calculation and interchange, without a claim about biological accuracy.

| Publisher download | Bytes | SHA-256 |
| --- | ---: | --- |
| [Feature slice](https://cf.10xgenomics.com/samples/spatial-exp/3.0.0/Visium_HD_Mouse_Small_Intestine/Visium_HD_Mouse_Small_Intestine_feature_slice.h5) | 532,608,076 | `09429612d975f3bb48091b4742884f6edd24117dd37e6e3db97fd025e0ac2753` |
| [Binned outputs](https://cf.10xgenomics.com/samples/spatial-exp/3.0.0/Visium_HD_Mouse_Small_Intestine/Visium_HD_Mouse_Small_Intestine_binned_outputs.tar.gz) | 6,034,152,093 | `3d3a945b6caef00a4a22cbd845884b0f05c10c09037297f1d82bbe27f0aba4d8` |

**Measurement.** The [Space Ranger feature slice](https://www.10xgenomics.com/support/software/space-ranger/3.0/analysis/outputs/space-ranger-feature-slice-h5)
provides aligned sparse counts, image, target set, transform and masks.
Loci reads only the selected gene in bounded stripes. It retains the last
gene plane and uses the original grid origin at all sizes. An absent
slice for a targeted feature represents all zeros. Features outside the
probe set are unavailable. The supported profile requires Space Ranger
3.0.x, H5 feature slice 0.1.0, a single probe set, 2 µm squares,
consistent 8 and 16 µm tissue masks, and a registered microscope image.
The file limit is 4 GiB and each axis is limited to 4,096 squares.
A request is limited to 512 × 512, plus alignment to the enclosing 16 µm bins.

- The [10x binning rule](https://www.10xgenomics.com/support/software/space-ranger/3.0/algorithms-overview/gene-expression)
  aggregates all constituent counts before filtering. One in-tissue
  square qualifies its parent. Loci checks the supplied masks against
  that rule. It selects a bin when the center of its captured footprint
  is inside a half-open rectangle. A partial final row or column is clipped
  to the array before taking this center.
- X is the array column, Y is the row and the top left is (0, 0).
  Coordinates in `section_um` are measured from the upper-left edge of
  the section. The center of square (0, 0) is (1, 1) µm. The stored
  `to_microscope` matrix takes integer-centered 2 µm square indices
  in column-row order, followed by homogeneous division.
- For this fixture the coarse Parquet positions match the transformed
  first square of each bin plus a constant offset. The offset is half
  the displacement between the first and last square centers of the
  first bin. This observation is used in the independent check only.
  Loci measures on the capture grid without rounding microscope positions.
- [Bin2cell, Figure 1](https://doi.org/10.1093/bioinformatics/btae546)
  and [the study of mixed signatures, Figure 6](https://www.nature.com/articles/s41588-025-02193-3)
  motivate treating bins and cells separately. The [Loupe tutorial](https://www.10xgenomics.com/support/software/loupe-browser/latest/tutorials/assay-analysis/lb-hd-spatial-gene-expression)
  also distinguishes HD bins from cell identities.

**Independent readback.** The [QA script](../scripts/qa/visium_hd_readback.py)
uses no Loci modules. It checks the original tissue positions, masks
and filtered matrix barcodes at each size, then compares each marker at
every tissue position with a separate sparse reconstruction. All comparisons
matched on the pinned section.

| Bin size | Tissue bins | Muc2 UMIs | Epcam UMIs | Lyz1 UMIs |
| --- | ---: | ---: | ---: | ---: |
| 2 µm | 5,479,660 | 556,481 | 347,503 | 763,450 |
| 8 µm | 351,817 | 560,775 | 351,428 | 764,135 |
| 16 µm | 91,033 | 564,041 | 354,099 | 764,896 |

**Exchange contract.** Following the [SpatialData coordinate model](https://doi.org/10.1038/s41592-024-02212-x),
a region contains four aligned numeric images in a local Zarr v3 store.
The profile uses SpatialData container 0.2 and image 0.3. The grayscale
`microscope` layer is uint8. The `square_002um`, `square_008um` and
`square_016um` layers are uint32 CYX arrays with channels `raw_umi`,
`tissue_squares` and `clipped_center_in_region`. Affine transforms
describe a regular raster at the nominal pitch. At the last row or column
a pixel can extend beyond the acquired area. Use the explicit membership
channel together with positive tissue support when summing UMIs. The
`loci_hd` metadata stores source identity, transform, gene, bounds,
grid frame, producer, counting method and content digest. On read, Loci
recomputes all three arrays and totals before displaying the region.
A saved region can be inspected without the H5. Only a separate check
against the original verifies the acquisition.

This exchange profile accepts those four registered images with the
metadata preserved, uncompressed or using the tested Zstandard layout.
Arbitrary SpatialData studies, remote stores, tables and software extensions
are outside this profile. A CSV contains the three summary rows. A
portable study includes saved regions only after explicit consent.

**Reproduce.** Use the same Mac candidate environment as the preceding
journey. Assign the pinned slice to `LOCI_QA_VISIUM_HD` and the extracted
binned outputs directory to `HD`. Select only the three filtered H5 files,
their tissue positions Parquet and scale factors JSON. The official reader
ran separately with SpatialData 0.9.1, PyArrow 27 and Zarr 3.1.6.
Use a new output directory and point `RUN` at the region directory
printed by the [packaged journey](../desktop/tests/visium-hd.qa.mjs).

```sh
node desktop/tests/visium-hd.qa.mjs
python scripts/qa/visium_hd_readback.py "$LOCI_QA_VISIUM_HD" --binned "$HD" \
  --store "$RUN/Muc2.zarr" --csv "$RUN/Muc2.csv" --rewrite "$RUN/roundtrip.zarr"
"$LOCI_PACKAGED_APP/Contents/Resources/bin/loci" --json molecular \
  "$RUN/roundtrip.zarr" --verify-source "$LOCI_QA_VISIUM_HD"
```

Check the [worked counts](RESEARCHER_WALKTHROUGH.md#why-do-the-totals-change-with-bin-size)
and compare the content digest before and after the external rewrite.

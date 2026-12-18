# Research recipe, study and annotation interchange

This document describes the implemented engine formats. It does not certify a
packaged desktop journey or make the exported methods biologically validated.

## Recipe templates

`loci.recipe-interchange/v1` is a canonical JSON recipe template. Export first
revalidates the saved selection, processing steps, segmentation settings,
measurement channels, gates, memory budget and reference bindings with the
workbench recipe validator. The file contains logical source roles (`primary`,
`flatfield` and `darkfield` where used), original source fingerprints and kinds,
the fully normalized selection and settings, and a canonical template SHA-256.
It contains no source paths.

Import requires an explicit local source ID for every role. Reuse on a new
sample is allowed: the importer records both the original template bindings and
the new local bindings, rebuilds reference bindings, and runs the complete
recipe validator again. It does not assume that a new source is the original
sample. An optional exact-source mode requires the original fingerprints and is
for restoration rather than general recipe reuse.

## Upgrade a local schema 1 study

Open the original `.loci-study`, find **Import & share results** in the workbench
tool search, and choose **Create upgraded copy…** under **Legacy study**.
Choose a new name in a plain local folder. Once the copy is saved, use **Open
study** to switch to it. The command-line equivalent is:

```sh
loci upgrade-study --project /absolute/original.loci-study --destination /absolute/upgraded.loci-study
```

The upgrade accepts schema 1 and produces schema 2. Ordinary open and Save As
preserve the stored version. Schema 2 can read existing v1 results and store
new tiled results with indexed object tables. The upgrade preserves project,
source and result IDs, revision hashes, recorded reviews, stored document
revisions and job records. External source links stay private and exact.
Sources awaiting relink still require relink. The local copy includes array
bytes and managed model packages with their local package roots relocated.
Keep the raw images separately if you need a backup of the pixels.

Loci reserves the study against database writers, checks for active jobs, and
takes a SQLite backup in a private sibling staging folder. It changes both
version markers in a transaction, verifies the staged results and artifacts,
and publishes the folder with an atomic no-replace rename. An occupied name,
unsupported version or failed verification stops the operation. To return to
the pre-upgrade state, reopen the original study. If the process was killed,
a hidden `.loci-save-*` staging folder may remain. Open only the named
destination if it was published, or retry from the original with an absent name.

## Study archives

`loci.study-interchange/v1` is a deterministic-member-order, stored ZIP
archive. It contains:

- path-redacted source records and their exact fingerprints;
- versioned project metadata and document envelopes;
- immutable result records, revision hashes and parent bindings;
- review receipts bound to exact result revisions;
- terminal historical job records with request fingerprints; and
- content-addressed numeric NPY artifacts with hashes, shapes and dtypes.

ZIP members are sorted by filename. On import, Loci reconstructs browsing
order from the recorded UTC creation times and places each corrected
revision after its parent. Ties between unrelated records use their IDs.
Earlier archives do not store the original database row order.

Version 2 adds review history. Both profiles omit raw images. Choosing **Export with all CytAssist originals** writes version 3 with content-addressed originals for each registered Space Ranger 2 section. Import rebuilds the section indexes before publishing the study. All three profiles omit original source locators. [CytAssist portable workflow](CYTASSIST_RESOURCES.md#taking-registered-sections-to-another-computer)

Managed model packages are not
included because they require a separate provenance, rights and runtime trust
decision; their documents retain public package identity and explicitly record
that the exact package must be reimported. Remote credentials, private request
bytes, retrieval locations, local process IDs and active execution state are not
portable. A remote scheduler job ID may remain only inside explicit historical
evidence; the active identity is cleared. Queued or running jobs are imported as
interrupted historical records and cannot resume automatically.

The importer does not extract arbitrary ZIP paths and does not ingest an
archived SQLite database. It accepts only canonical, stored, regular-file
members in fixed namespaces, rejects duplicate, linked, traversing, compressed,
oversized, unexpected or hash-mismatched members, and decodes NPY with pickle
disabled. It validates source/result/parent/artifact/review/job cross-references,
rebuilds the schema in a sibling staging directory, verifies the rebuilt study,
and publishes it to an absent destination with an atomic no-replace rename.

Each source whose original was omitted has `locator_state: relink-required`. The source record
can be inspected without a path, but pixel access must fail until an explicitly
selected local file, OME-Zarr directory or medical series passes the exact
stored fingerprint and byte-size check through `relink_interchanged_source()`.

### Indexed components results

For a study containing native tiled CPU components results, select **Include indexed result crops (raw pixels, labels and object measurements)** before exporting. An indexed crop can contain an entire selected plane. The CLI equivalent is `loci export-study --project STUDY --destination ARCHIVE --include-indexed-crops`. CytAssist originals require their separate choice in either interface.

Version 4 archives store each distinct image or label tile once and carry the object index as ordered measurement rows. On import, Loci rebuilds the index in a new local SQLite file and verifies its exact fingerprint. It verifies the source selection and physical geometry, recomputes measurements from the stored crop, and checks each deletion against its parent label grid. Both revisions can be inspected, paged and picked while the original acquisition is offline. Reanalysis of the original acquisition requires relinking it.

This profile supports locally produced `large-components` revisions and their whole-object deletions. Other indexed producers, including remote-exchange provenance, fail export. The ZIP has a 4,096-member limit, a 32 GiB size limit and a 32 MiB budget for JSON metadata. Tiles and streamed index rows have separate bounds. Expanded revisions must fit the study budget. A reader that cannot reconstruct the exact original index refuses import before publishing the destination.

## Annotation files

The `roi_import` integration calls `research_annotation_import.import_annotations()`
with an exact result ID and revision hash, format (`geojson` or `imagej`), a
bounded payload, and explicit measurement channels. GeoJSON text is parsed with
duplicate-key and non-finite-number rejection and may contain one Loci Feature
or a FeatureCollection of up to 1,000 Loci polygon features. ImageJ bytes are
canonical base64 and must be a Loci-authored polygon ROI with its complete
embedded envelope.

Both formats must match the selected source fingerprint, result revision,
image shape and voxel-to-world geometry. Import recomputes measurements on the
selected result's source or registered-derived channels and publishes one new
unreviewed immutable child. It does not accept an arbitrary external ImageJ ROI
or infer a stain, marker, biological identity, annotation truth or accuracy.

The standalone `ResearchInterchangePanel` reads the selected annotation file in
the renderer, sends only bounded content to the engine, exposes the available
measurement channels, and requires result review after import.

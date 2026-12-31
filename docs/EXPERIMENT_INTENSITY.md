# Experiment raw mean intensity — implementation contract

This bounded extension consumes stored measurements; it never measures pixels.
Its endpoint is a typed raw-channel mean in source-intensity units, for ordinary
objects or the stored cell, nuclear-intersection and cytoplasm compartments.
Only descriptors actually present in each exact result may be selected. Channel
keys remain literal, including punctuation and Unicode. Integrated measurements,
arbitrary expressions, inferred biological identity and automatic corrections are
outside this format.

## Workspace

Open **Results → Study & batch**. **Samples**, **Cells**, **Intensity**, **Batch**,
**Storage** and, when available, **Corrections** have separate sections. Switching
sections retains unapplied CSV, comparison drafts and saved-report views.
**Focus study** expands the data workspace; **Show image** restores the linked image.
Comparing intensity from a result opens Intensity with that exact revision selected.

Routine labels use source and method names; **Technical identity** retains the
complete source/result/revision bindings. Long decimal displays may use six
significant figures with an `≈` marker. Expand the value with a pointer or keyboard
to inspect and select its exact stored spelling. Counts, signed values and null
states remain distinct; calculation, saved reports and exports retain full precision.

## Evidence and estimand

Choose at most 100 exact v1 result revisions, one per source, and at most 50,000
objects in total. Pending review (including agent-triaged revisions awaiting
researcher **Mark reviewed** in **Details & export → Details**) is blocked.
Excluded results remain in the audit and never contribute. Each source needs
explicit study/sample/condition metadata; a missing biological replicate stays
unassigned and never enters a condition estimate. Same replicate text in
different conditions identifies different groups.

For eligible reviewed images, average finite per-object raw means with equal
object weights within that image. Average valid image means equally within the
declared (condition, biological_replicate) group, then average valid replicate
means equally within each condition. SD is the descriptive sample SD (ddof=1) of
replicate means, null below two contributors. **Within-replicate sensitivity &
field balance** reports an additional valid-cell-weighted replicate mean, the
equal-field minus cell-weighted shift, valid-cell range per field and field
imbalance ratio without altering the primary equal-field estimand or applying
hard exclusion cutoffs. Null empty compartments, absent measurements and
numerical zero are distinct. All values retain signed full precision; non-finite
values and overflow are rejected. Counts distinguish total objects, valid
objects, images, valid images, declared replicate groups and valid replicate
contributors. This estimand does not establish independent sampling.

Software checks kind/statistic/unit, producer method/settings, acquisition/run
scope and dimensions, literal channel bindings, source fingerprints, review and
metadata revisions and compartment partition definitions. Full segmentation/input
C selection is retained independently of the selected intensity channel. For a
compartment endpoint, the original cell and nuclear label-producing scopes are
resolved and compared, including their methods, input channels and dimensions.
The endpoint uses the exact `compartment_measurement.channel_metadata` snapshot
captured at measurement time, retained as `measurement_channel_metadata` in new
report bindings. Original segmentation declarations remain separate. Source,
literal channel/index, acquisition names and declaration epochs must agree with
the retained result. A v1 binding without this additive field is accepted only
when its original producer snapshot exactly matches the retained measurement
snapshot; inconsistent historical reports are rejected without rewriting them.
Missing producer evidence is rejected; partition formulas alone do not establish
compatible label production. A specific persisted
declaration names the intended shared channel and acquisition context and explains
comparability; it is user evidence, not verified calibration or biological identity.
Unavailable acquisition settings are recorded as unavailable rather than inferred.
Incompatible software-verifiable method/unit/scope facts cannot be overridden.

The independent oracle is A/R1 images (100 objects at 10; one at 30) -> 20;
A/R2 (one at 40) -> condition 30, sample SD sqrt(200), 102 objects/3 images/2
declared replicate groups. Object-pooled and pixel-pooled answers are wrong.

## Samples

The Sources & samples table joins source and sample records by exact source ID.
Search image/sample names, filter exact condition and replicate declarations, or
filter **Status** by **Missing metadata**, **Unassigned replicate**, **Has
unreviewed results**, **Agent-triaged (needs signoff)**, or **No results**.
Missing study/sample/condition values differ from an optional unassigned
replicate; the table makes no analysis-readiness claim.

In **Samples → Plate map**, choose the study and plate, then select a well to see
its source images. The number in each well counts images. Arrow keys move among
occupied wells, and Enter selects one. The map extends to the last recorded well
within A1–AF48. A01 and A1 occupy the same well on the same plate. The source
table retains the original spelling. **Unmapped images** includes images with a
missing study or plate, or a well label outside this range. Condition and
replicate filters also apply to the source table.

Counts include every visible result revision, with pending, reviewed,
agent-triaged and excluded states separately. Expand Results to inspect one
explicit revision and its review actor; agent triage is not researcher approval. Inspection rechecks the source
fingerprint and exact revision, including after a deferred image switch. Edit
metadata selects the source only. Neither route mutates scientific state, and
returning to Samples preserves filters and unapplied CSV. Source lists page at 25
rows and expanded result lists at 10; local table scrolling remains keyboard accessible.

UTF-8 CSV columns are source_id, study, sample, condition,
biological_replicate, plate and well. IDs match exactly; no filename inference.
Maximum 1 MiB, 1,000 data rows and 1,000 registered study sources. Duplicate IDs, unknown IDs, malformed fields
and missing required values block apply. Preview shows every before/after row and
issues. Apply explicitly validates the exact preview and its current source/sample
bindings within one transaction; all updates commit together or none do.

Choose **Extended study design** under **Template columns** to include field,
tissue section, biological unit ID and type (such as animal or donor), treatment,
dose and unit, experimental time and unit, and technical replicate ID. A blank
quantity and unit mean unassigned. Enter a number and its unit together to record
a dose or time, including zero. The seven-column template preserves extended
assignments already in the study. **Download template** includes current values.
The biological replicate column determines replicate grouping in saved Cells
summaries. Technical replicate IDs and donor labels are separate declarations.

In **Samples → Sources & samples**, expand **Study design** beside an image to
read its saved declarations and revision. The record remains available when
the source image is offline. **Refresh design** reads that field again.

## Reports and interchange

A saved loci.experiment-intensity-report/v1 snapshot is immutable and bounded.
It captures endpoint, exact selected revisions, source/review/sample/channel
bindings, full precision object observations, all three aggregate levels, audit,
specific declarations, aggregation definition and software identity. Its canonical
content hash binds every field. Reopen validates the snapshot without recomputation;
current input status is separate. Recompute explicitly creates a new report.
The preview carries an opaque canonical JSON snapshot (maximum 8 MiB). The UI
parses a separate display view and sends the original snapshot text back on save,
preserving integral float spelling, negative zero and full precision across the
JavaScript boundary. Save still validates its hash, arithmetic, retained inputs
and current state. The escaped transport envelope has a separate 16 MiB bound.
Native/portable study persistence preserves the exact referenced revisions and
rejects corrupt or unsupported records. Existing studies and comparison documents
keep their current semantics.

A separate loci.experiment-intensity-package/v1 exports the exact saved snapshot,
objects/image/replicate/condition/audit tables, settings/provenance, manifest and
data dictionary. Maximum 16 files / 64 MiB. Native destination authority, bounded
cooperative cancellation, immutable bindings and atomic no-replace publication
are required. No private source locators or profile/accepted-request payloads enter
the package.
Cancellation is checked throughout final report/source/status/software verification
and immediately before atomic rename. A cancellation observed before rename leaves
no destination and removes owned staging; after successful rename, a late cancel
retains the published package, success state and receipt.
Existing scientific-data-package/v1 is unchanged. Independent stdlib Python and
existing R/jsonlite readers check the hierarchy without production aggregation.

## Researcher route and explicit limits

Open **Study & batch**, load or download the sample-sheet template, fill exact
source IDs and declared metadata, inspect the before/after preview, then apply.
The manual sample editor (**Study metadata**) remains in **Details & export**.
From a current result, **Compare intensity** seeds its exact revision. Select
one revision per source, the measured compartment and each literal stored
channel. Enter the shared channel, acquisition context and comparability
rationale, choose **Grid scope policy** (**Exact shared grid (default)**, or
**Per-field focal plane (Z) or ROI crop** when fields share calibration, scale,
time, channel and producing method), then preview. Image rows can open their
exact revision without discarding the comparison.

Save the preview to create an immutable report. Saved reports reopen from the
same surface. Their captured values are displayed directly; current input status
is checked separately. **Recompute as new preview** prepares a new snapshot;
saving it preserves the older report. Export always prepares a fresh plan before
the native destination picker. Choose an absent directory name. Cancellation
requests cooperative cleanup; inspect the Jobs state if publication has already
completed. Existing destinations are never replaced.

This first format requires matching producing methods, dimensional shape,
geometry, selected spatial/time scope, partition definitions and recorded
acquisition facts, including the label-input producers of a compartment result.
Different segmentation/input C selections are blocked in this slice; only the
intensity measurement channel has an explicit per-result mapping. Unknown label
producers cannot be inferred from stored arrays. The declaration cannot override
a mismatch. Source IDs and
channel indices remain source-specific bindings; matching display names do not
prove biological identity. Missing exposure/gain and other acquisition facts are
listed explicitly in the captured scope. Empty compartment means are null; empty
object results with no stored endpoint descriptor cannot be selected. The
standalone Intensity report uses v1 results. To compare indexed CPU component
measurements from several fields, use **Study → Cells**.

## Build a Cells table from indexed objects

Review one native CPU component result per field and assign the study, sample
and condition in **Samples**. In **Cells**, choose each field and its reviewed
revision, select the stored raw mean for each field and enter the shared
channel and acquisition declarations. Each indexed run measures its selected
source channel at one time point and Z plane on the level-zero crop. The
fields must share the producing settings and acquisition scope. Creation
verifies the connected originals and their saved measurement indexes. A table
can hold up to 50,000 objects across up to 100 fields within the 8 MiB report
limit.

Select a row or distribution point to mark a pixel belonging to that exact
label. Picking an object on the indexed mask finds its table row, including
on another page. A label number can occur in several fields. The source,
result revision and label identify the measured object together.

After deleting a whole object, review the new result and build a second
table. The original table still contains the removed label and its measured
mean. To carry both snapshots to another machine, choose **Include indexed
result crops** when exporting the study. The stored values and retained
crops can be inspected after portable import with the originals offline.
Relink an original to build a new table from its field or open that source
image. Each table uses one storage format throughout. Indexed results
retrieved from a remote exchange have a different provenance contract.

CSV report cells use reversible JSON encoding, including strings and nulls. Parse
each cell as JSON; the package's schema dictionary names every field and count.
`read_report.py` uses only the standard library. `read_report.R` uses an existing
R/jsonlite runtime and macOS/Linux `shasum`; neither installs dependencies. Both
verify file hashes, exact table/snapshot agreement and the hierarchy independently.

## Explore a saved cell distribution

In **Results → Study & batch → Cells**, select a saved table. The distribution
shows the fraction of measured cells at or below each raw intensity. Cells
with the same intensity have the same cumulative fraction. The denominator
includes numeric zeros. Recorded nulls and missing measurements have their
own counts. The quartiles use every measured cell in the snapshot, including
cells on other table pages.

Select a point, or choose a cell in **Observed quantile representatives**, to
open its row and mark an owned pixel in the source image. The field and result
revision identify the cell alongside its label. An interpolated quartile can
fall between two observed cells. Large tables show a limited number of
selectable points and report how many are displayed.

Open **Object gallery** to inspect source crops for the observed minimum, lower quartile,
median, upper quartile and maximum. For percentile fraction `p`, the zero-based row
is `floor(p × (N − 1))` among the N numeric observations sorted by value and saved
row order. Multiple roles at one rank share a tile. The gallery reports its object
and field counts. Some fields may have no selected rank.

Each tile reads the measured scalar channel on its verified 2D source grid.
The ring marks a pixel owned by the saved object label. The 64 × 64 source-level
pixel window shifts at the measured region’s edge and shrinks along dimensions
shorter than 64 pixels. Each crop uses its own displayed raw minimum and maximum
for grayscale contrast. Compare the printed measurements for quantitative work.
**Locate object** selects the saved row and opens the object on the source image.
An unavailable crop retains the saved measurement and the reason for the missing image.

Under **Condition & biological replicate summary**, open **Contributing
replicates & fields** to inspect each input. Field means contribute equally within a declared
biological replicate. Replicate means contribute equally within a condition.
Fields without a replicate assignment remain visible in the distribution and
are counted separately in the summary.

## Save a population by measurement range

In **Cells**, open a saved table and expand **Cell populations**. Enter lower and
upper bounds in the stored raw-intensity units, then choose **Preview range**.
Both bounds are inclusive. The preview reports the number of matching objects
and counts finite, null and missing measurements for each field.

Name the selection and choose **Save population**. Open a member to locate it
on the original image, or choose **Export membership…** to save the range,
source and result bindings, labels and measured values as JSON. Each population
belongs to its original table. After a correction, open that table to recover
the original membership or preview a new range on the corrected table.

## Export a saved Cells table

In **Study → Cells**, select the saved table and choose **Export cell table…**.
Choose a new directory name. The CLI accepts the same saved table ID.

```sh
loci export-cell-table --project "$STUDY" --table-id "$TABLE_ID" --destination "$NEW_ABSOLUTE_DIRECTORY" --json
python3 "$NEW_ABSOLUTE_DIRECTORY/read_report.py" "$NEW_ABSOLUTE_DIRECTORY"
Rscript "$NEW_ABSOLUTE_DIRECTORY/read_report.R" "$NEW_ABSOLUTE_DIRECTORY"
```

The package keeps the exact stored raw means and sample assignments from that
table. In `schema.json`, `observation_table` records the table ID, full hash,
revision policy, feature definitions and per-result mappings. Join each object
row on `result_id` to recover its source, revision and feature. The original
numeric channel index is zero-based. Use `images.csv` to trace samples and wells,
and `replicates.csv` to trace the images contributing to each declared group.
An unassigned replicate stays null. The canonical report retains source,
producer and measurement provenance. Later assignments or reviews are recorded
in the separate current-input status in `provenance.json`.

For indexed tables, each field in `schema.json` also records the full label
SHA-256 and the object index's SHA-256, byte length and row count. The Python
and R readers check these values against the saved report and replay the
summaries from the exported means. The portable study carries the label
tiles and object index when **Include indexed result crops** is selected.

## Acceptance

Focused adversarial numerical/CSV/persistence/publication tests, combined desktop
and engine checks, the source regression runner, a freshly signed isolated app,
all five core packaged journeys, the scientific export journey and a dedicated
actual-control experiment journey are required for qualification. Graphite/Paper,
1024x720/1440x940, large text, keyboard/focus and reduced motion receive one batched
visual inspection and a repair confirmation. Historical receipts do not qualify
this tree. Until those checks pass this feature remains a draft candidate.

### Pair two raw features in Cells

Open a saved table for X, then choose a Y feature table under **Paired cell features**.
Both tables must cover exactly the same fields, samples, result revisions, grids and object labels.
The native reader verifies both retained reports and their current inputs. The feature dictionary
identifies the raw channel, compartment and unit for each field on each axis.
Select a plotted point or use **Inspect numeric rows** to locate the object on the X-channel image.
Counts cover the complete object universe. The display chooses up to 240 complete pairs and
20 incomplete pairs at evenly spaced ranks within each group's sorted identity keys.
Each point represents an object. Biological replication depends on independent experimental
assignment. [Lazic, Clarke-Williams & Munafò, 2018, Box 2](https://doi.org/10.1371/journal.pbio.2005282)

The two-field QA uses section 40 of the public center and edge Hoechst and EGFP stacks.
The reference reads checksum-pinned publisher files, crops both channels on their shared grid,
labels threshold components independently, and checks the channel means and selected label coordinates.
Center and edge have no ground-truth masks. Attribution: Thirstrup et al., BBBC034v1,
Allen Institute for Cell Science, CC BY 4.0, distributed by the Broad Bioimage Benchmark Collection.
[Dataset, field descriptions and license](https://bbbc.broadinstitute.org/BBBC034)

For packaged verification, set absolute paths for `LOCI_PACKAGED_APP`, `LOCI_QA_PYTHON`
(with NumPy and tifffile), `LOCI_QA_BBBC034_FIELDS` (parent of the two Colony folders with their
Publisher channels), and `LOCI_QA_OUTPUT_ROOT`. Set `LOCI_QA_SOURCE_COMMIT` to the packaged
commit and run `node desktop/tests/cell-pair.qa.mjs` from the repository root.
For a separate display, configure the secondary-display launch helper in `NODE_OPTIONS`
and set `LOCI_QA_SECONDARY_DISPLAY` to the requested display name or ID accepted by that helper.

The output includes `fixture/oracle.json` and the two image-selection traces in `selection.json`.

### Save a polygon on a paired cell scatter plot

Under **Polygon gate**, choose **Draw on plot** and click each vertex, or enter one raw
X, Y coordinate per line. Choose **Preview polygon** to inspect the counts and page through
all members. The polygon must enclose a nonzero area and have 3–64 distinct vertices without
crossing or overlapping edges. Enter coordinates for constant-valued axes.
Edges and vertices include every object at that position. The tied-object count includes
each finite object sharing both coordinates with another object, once. Each incomplete
object is excluded once, with null and missing values also counted separately on each axis.
The calculation uses every matched row, including points omitted from the scatter display.

Name the preview and choose **Save polygon**. Reopen it from **Saved polygon** on the same
ordered X/Y table pair. Select **Locate** on a member to see its exact object on the X-channel
image. **Export polygon members** writes JSON with both table digests, per-field axis features,
the vertices, edge policy, counts and each member's label and raw X/Y values grouped by
source fingerprint and result revision. The limit is 64 named polygons per ordered pair,
with member pages of 25. Edited sample assignments and incompatible result revisions require
a fresh compatible pair. A polygon records a descriptive selection of objects.
[Single-cell gating and image inspection in CellProfiler Analyst, Figure 4](https://doi.org/10.1186/1471-2105-9-482)

Append `--polygon` to the packaged Sidecar command above to check the BBBC034 center and edge
fields against an independent triangle calculation, preview and save through the native Cells
controls, reopen the reference gate, check both member pages and trace a member to the image.

### Compare explicitly paired biological replicates

Open a saved table in **Study → Cells → Paired conditions**. Choose reference and comparison
conditions. For each matched experimental unit, select its biological replicate identifier on
each side. Enter a name and the reason the two sets of observations are paired, such as a donor
sampled before and after treatment. Each replicate can appear once per condition. Matching
identifiers alone do not establish a pair.

**Preview comparison** shows the mean for each side and the signed difference, calculated as
comparison minus reference, in the table's original unit. Loci averages finite cell values
within each field, gives each contributing field equal weight within its biological replicate,
then gives each complete pair equal weight in the mean difference. A measured zero contributes.
A pair with an unavailable mean has an empty difference. The summary lists unpaired replicates
and counts fields without a replicate assignment. Expand a pair to inspect its field means,
object counts and an example cell on its original image.

**Save comparison** binds the design and values to the full saved table fingerprint. The same
comparison can be reopened after the study's current assignments change. The calculation is a
descriptive, two-condition summary for one feature. Its interpretation depends on the
researcher's experimental unit and pairing declaration.
[Lord et al., Fig. 1, on cells within independent experiments](https://doi.org/10.1083/jcb.202001064)
· [Goedhart, Fig. 3, on paired experimental designs](https://doi.org/10.1091/mbc.E20-09-0583)

The authored numerical fixture uses eight measured objects in five fields. Unequal cell counts
give one reference replicate a field-weighted mean of 6. Its explicitly paired comparison
replicate has mean 4, yielding a difference of −2. A comparison replicate with the same name
as the reference remains unpaired. The original BBBC039 fields have unknown biological
replicate assignments. To prepare the authored study, run
`python scripts/qa/paired_replicate_fixture.py --output /absolute/new/directory` in the engine
environment, optionally passing `--cli` with the packaged executable. With the packaged app,
source commit and QA output root configured, pass the generated `oracle.json` to
`node desktop/tests/paired-replicate.qa.mjs` for the preview, save, reopen and image checks.

To reproduce a saved comparison, choose **Export cell table…**, then **Export paired comparison…**.
Save the comparison JSON beside the exported folder. It contains the declared name and pairing
rationale, the exact per-side replicate assignments, contributing field identities and values,
and the descriptive summary. Copy the full saved comparison SHA-256 displayed in Cells.

Run either reader from the exported table folder, substituting the actual companion filename and
the fingerprint copied from Cells. Each verifies the table package, checks the companion against
the selected fingerprint, and reconstructs signed differences and the equal-weight mean over
complete pairs. The R reader uses the same R/jsonlite and SHA-256 utility as the table reader.

```sh
python3 read_report.py . ../comparison.json SAVED_COMPARISON_SHA256
Rscript read_report.R . ../comparison.json SAVED_COMPARISON_SHA256
```

Append `--check-export` to the packaged paired-replicate QA command to exercise both native
exports and verify both reader results against the authored study.

### Explore variation across multiple cell features

In **Study → Cells**, open the first feature table and expand **Exploratory PCA**. Add one
to seven other saved raw features in the desired order. Each table must contain exactly
the same source fingerprints, sample assignments, grids, result revisions and object
labels. Two tables measuring the same channel and compartment in any field cannot serve
as distinct columns. Choose centering alone or centering with sample-SD scaling, enter a
name, and choose **Fit and save PCA**.

Each object with a finite measurement in every column contributes one row. Measured zeros
participate. The summary counts each incomplete object once. **Feature loadings and
preprocessing** gives separate zero, null and missing counts per feature over all input
objects, together with its original channel, compartment, unit, complete-row mean, scale
and loadings. Fields containing more complete objects have more weight in the fit.
Biological replication depends on the experimental design. Ljosa et al. evaluated
preprocessing and aggregation for treatment-level predictions. Here the scores describe
variation among measured objects. [Ljosa et al., 2013, Methods](https://doi.org/10.1177/1087057113503553)

Loci computes a float64 singular value decomposition of the centered complete-row matrix.
Sample-SD scaling divides each column by its standard deviation with denominator *n* − 1.
The component variances are squared singular values divided by *n* − 1, and plotted axis
percentages use variance across all components. Each direction passes through the mean
in feature space. The sign convention makes the first loading within a relative 10⁻¹² of
the largest absolute loading positive. It has no biological polarity. At least three
complete objects, nonconstant features and two identifiable directions are required.
Numerical rank uses machine epsilon × max(rows, columns) × the largest singular value.
If either leading direction has a neighboring singular value within 10⁻⁸ of the largest
singular value in absolute gap, Loci rejects the fit because the axes can rotate within
that subspace. These tolerances are implementation choices. [Pearson, 1901](https://doi.org/10.1080/14786440109462720)

Reopen **Saved PCA** from its original first table. The immutable record binds the ordered
full table hashes, feature descriptors, preprocessing, numerical model, solver/runtime
versions and every scored identity. Reopening verifies the model and scores against the
saved tables and checks current source and study bindings. A changed assignment or corrected
input requires compatible snapshots. Select a plotted point or a row in **Inspect PCA
score rows** to locate its label on the exact first-feature source image and result revision.
The plot displays up to 240 points at deterministic ranks in sorted object-key order.
Pages of 25 reach every score. Each fit supports up to 50,000 input objects, 100 fields,
eight features and two plotted axes. Up to 64 analyses can be saved per first-feature table.

Append `--pca` to the packaged Sidecar command above. The helper compares every score in
both preprocessing modes against an independent covariance eigensolver using publisher
Hoechst, EGFP and CellMask Deep Red values from both BBBC034 fields. The desktop journey
fits and saves a named analysis, then reopens the study in a fresh app process and selects
that analysis by its saved ID. It verifies all 54 scores across three pages and follows
both a plotted point and a numeric row to their source image coordinates. For a headless check use
`python scripts/qa/cell_pair_oracle.py "/absolute/BBBC034 fields" "/absolute/new/output" --pca`
in the engine environment.

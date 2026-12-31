# Statistics & objects

Select a measured result and open **Results → Statistics & objects**. Choose
**Focus statistics** for more space or **Show image** to work beside the
specimen. **Object table** jumps to the rows. With only an image open, choose a
saved revision, **Segment & measure** or **Histogram & levels** to inspect a
raw channel.

The population is the set of measured objects in one exact revision. These
descriptive summaries do not test a hypothesis. Objects in one field do not
count as independent biological replicates.

## Find a measurement in the image

1. Choose recorded measurements for **X axis** and **Y axis**. For example,
   compare area with the mean of a measured channel. Confirm calibration before
   using physical units. A TIFF resolution tag alone can be ambiguous.
   Raw intensity alone cannot establish marker identity or concentration.
2. Select a point, table row or object in the image. A ring marks a selected
   point if it is present in the plotted sample and visible at this zoom.
   Choose **Locate** to move to a pixel or voxel owned by the label. This also
   works for concave objects whose centroid falls outside the label.
3. To look up a label, enter its positive integer ID in **Go to object label**.
   An absent or filtered label leaves the selection and ranges unchanged.
   **Show selected object's page** reveals a selection on another page.
   **Edit** opens label correction where available. A saved correction creates
   a new revision.

The table shows 25 objects per page. Ties sort by label ID and missing values
come last. **Previous object**, **Next object** and the table arrow keys cross
page boundaries. Home and End select the first and last rows on the page.
Selecting a plot point keeps the plot in view.

## Filter or change the view

- Use **Add range** and **Apply filter** for inclusive bounds. Missing values
  stay missing and are counted separately. While editing a range, apply it or
  use **Reset draft** or Escape before choosing a bin, downloading a receipt
  or exporting a figure.
- Select a histogram bar to narrow the ranges to its exact membership. The
  lower edge is included. The upper edge belongs to the next bin except in
  the final bin. Select 8, 16, 32 or 64 bins to change the distribution view.
- Summaries and histogram counts use the full filtered population. The
  relationship plot shows up to 500 pairs spaced in label order. This
  deterministic sample can miss rare objects. The chart reports sampling
  and missing pairs.
- **Zoom**, **Pan** and **Enlarge** preserve counts, filters and bin edges.
  With the chart focused, + and − zoom, arrows pan and Home resets. With a
  point focused, arrows move among displayed points and Enter selects.
  Escape closes the enlarged chart and returns focus.
- Under **Axes, gates & groups** choose **Linear** or **log10** for either
  relationship axis. A pair with a nonpositive value on any log axis is
  omitted once from the plot. The raw measurements remain available.
  Select a point to read its exact X and Y coordinates below the plot. Each
  number selects as a unit for copying into a gate. On a log axis use the
  transformed number shown there. A rounded hover label can change which
  boundary objects are included.
- Rectangle and polygon gates evaluate every eligible object in the revision,
  independently of the plotted sample and numeric filters. A drag to the edge
  includes points drawn on it. Typed limits retain the exact numbers you
  enter. The outline marks the active object. The highlighted set stays
  visible when you enlarge the plot. See
  [gates and named groups](EXPLORATION_AND_GROUPS.md).

Tool switches preserve the query, page, selection and chart view. Changing
metrics or filters resets the zoom. Changing result revision starts a fresh
query and selection.

## Save a table or a query

**Export data** opens **Details & export → Export**. Choose all objects or
saved groups for a [data package](SCIENTIFIC_DATA_EXPORT.md). Filters and
zoom do not limit CSV rows. For a record of the current query, use **Source &
query details → Download query receipt**. It includes the normalized query,
source and result identities, membership hash and counts.

## Publication figures

1. Open **Export figure**. Choose **Distribution** or **Relationship**.
2. Set **Range** to **Full data range** or **Current chart view**. Both
   preserve the relationship axis scales. The current view clips the
   original histogram bins or scatter sample without rebinning. A constant
   measurement stays centred at its measured value.
3. Choose **Single column** (85 × 65 mm), **Double column** (180 × 110 mm)
   or **Custom size**. Each custom edge must be 40–300 mm. The rendered area
   must fit within 16 million pixels.
4. Choose **Export SVG + PNG…** and a new destination. The `.loci-figure`
   folder contains an editable monochrome `figure.svg`, a 600 dpi
   `figure.png` and `manifest.json`.

Linear figures retain the v1 format. For a log relationship the v2 manifest
records raw pairs, both scales, the full transformed bounds and the effective
view. If the full minimum on a log axis is nonpositive, the smallest positive
value among surviving plotted pairs supplies the lower limit. The manifest
identifies those axes, records the visible label IDs and counts nonpositive
pairs separately from pairs outside the view. No offset is added to zero.

The engine rechecks the source, revision and query before and after the
destination picker and again before publication. The manifest preserves
query and membership hashes, counts, missing values, sampling, metric
descriptors, T/C/Z and region scope, geometry, calibration, dimensions,
font and runtime identities and artifact hashes. Missing legacy scope is
marked as unrecorded.

Use a new folder on fixed local NTFS on Windows x64 or a filesystem supporting
atomic folder publication on macOS or Linux. A changed source, unsupported
glyph or occupied destination stops publication. Use the PNG for fixed
glyphs. Editing the SVG elsewhere requires a compatible font.

## Engine and CLI contract

`population_query` and `population_locate` are read-only engine operations. Both
require `result_id` and exact `revision_hash`; source identity is verified. The
query reads ordinary and tiled result measurements without decoding source images
or label arrays. It supports up to 100,000 objects, 32 measurement channels,
eight filters, 200 table rows per response, 2,000 plot points and 64 bins.
The `scatter_log10` field returns per-axis limits and values in the same
order as `scatter.points`, using the engine’s gate transform. A nonpositive
or missing measurement has no log coordinate (`null`). Raw pairs and
summaries keep their original units.
Unsupported measurements, incompatible units, duplicate labels, invalid bounds
and stale identities fail closed.

Save a query request as JSON for use in the CLI.

```json
{
  "result_id": "REPLACE_WITH_RESULT_ID",
  "revision_hash": "REPLACE_WITH_EXACT_REVISION_SHA256",
  "x_metric": "measure",
  "y_metric": "voxel_count",
  "filters": [{"metric": "measure", "min": 100, "max": 1000}],
  "sort": {"metric": "measure", "direction": "desc"},
  "offset": 0,
  "limit": 25
}
```

Use the [CLI guide](CLI.md) for invocation. Intensity metric IDs encode the actual
stored channel name as UTF-8 hex followed by the statistic; use the metric
descriptors returned by the query rather than constructing biological identities.
The `loci.population/v1` response includes normalized query, full/filtered counts,
missing-value accounting, page rows, the selected row even outside the filter,
scatter sampling details, histogram endpoints, descriptive summaries and SHA-256
query/membership receipts. Membership is independent of display sampling and
pagination. Locate reads bounded label blocks to return `point_index` in YX/ZYX.

## Evidence boundaries

The numerical regression suite checks ordinary/tiled results, paging beyond 200
objects, sparse IDs, histogram endpoints, missing values, units, immutable source
bindings and owned-pixel location. The reproducible
[real-image check](../scripts/qa/population-real-images.py) uses licensed BBBC039
fields and independent direct-pixel calculations. Annotation agreement with
manual nucleus masks is a separate endpoint; it does not validate general
biological accuracy, diagnoses, whole-cell boundaries or other imaging domains.
Current check outcomes and exact app identities belong in
[release status](RELEASE_STATUS.md).

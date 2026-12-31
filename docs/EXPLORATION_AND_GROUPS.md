# Guided exploration and population groups

Compare bright connected components on one or more representative crops. A
preview leaves the study results unchanged. A comparison saves a record with
the exact regions, settings and measurements.

## Researcher walkthrough

1. Open a native scalar image. In **Analyze → Segment & measure**, choose the
   classical method and expand **Compare settings on regions**. Draw a crop or
   expand **Region & plane**. X and Y start at 0 in the upper left. Channel, Z
   and time start at 1 as in the viewer. Stored indices remain zero-based.
   Panning preserves the crop. Each crop can span up to 512 × 512 pixels.
2. Enter a raw intensity threshold and minimum area in the displayed units.
   **Preview setting 1** tries one setting. **Compare 1 region × 3 settings**
   compares three distinct settings on the current crop. For several crops,
   use **Add current ROI** for each of up to three regions on the same channel,
   Z, time and pyramid level. The list then defines the comparison. Select a
   listed region to return to it with the same setting. Choosing a count
   moves the working region to that row. Editing the crop or setting makes
   the previous measurements unavailable for adoption until they match again.
3. Select an object count to inspect the crop, labels, mean area and number of
   objects touching the edge. **Enlarge parameter comparison** shows the
   source crop followed by all three settings. **Measure region** verifies the
   source, runtime, recipe, measurements and array hashes, then reruns that
   configuration and adds a result. **Use settings** replaces the current
   recipe and analysis region with the preview settings and crop.
   **Saved comparisons** offers a separate JSON download for each record,
   including after portable import, before the original is relinked.
   To measure the same part of a different channel, select the channel
   and open a saved result on the source. If its crop or plane differs,
   **Use result region** copies the displayed bounds, Z and time while
   keeping your channel and settings.
4. Use the channel controls above the image to change visibility, isolate one
   channel or adjust its range. When space is limited, open **Display channels**.
   Choose **Full display options** to reach **View → Image & channels**.
   Display settings leave the analysis channel unchanged. Interleaved RGB(A)
   uses one tone curve and preserves alpha. Colour components carry no assumed
   biological identity. Loci overlays 2D labels only when it can verify their
   source grid. A result without a verified source grid keeps its own view.
5. In **Results → Statistics & objects**, choose recorded size/raw-channel or
   compartment metrics, then open **Axes, gates & groups**. Drag a rectangle or
   click polygon vertices. You can also type the bounds or vertices. Choose linear or log10 coordinates explicitly. **Evaluate gate
   on all objects** highlights selected objects' measured centroids on the matching displayed
   plane, including objects omitted from the scatter display sample.
6. Give the selection a name and **Save fixed group & gate**. Saved members are a
   snapshot of that revision. Apply the rule to a compatible result to evaluate
   it there. Select groups on the same revision to compute their union,
   intersection or unclassified remainder. Loci highlights the new members on
   the image and names the active group beside the count. The membership
   download follows that exact selection. Editing labels creates a child
   revision with no inherited membership.
7. Download an exact membership record or use **Import & share results → Export
   portable study**. Saved studies retain groups, comparison records and channel
   display state across restarts. Portable v1 studies keep full group records.
   Relink the exact source to view it after import. Portable studies do not
   support v2 tiled results.

## Numerical and identity contract

- Gates evaluate every eligible actual measurement row, up to the existing
  100,000-object bound. Display sampling, current numeric filters and plot zoom
  never substitute for full gate evaluation. Gates do not infer cell types.
- Rectangle bounds and simple polygon vertices are in the chosen transformed
  measurement coordinates. Edges are included with no floating tolerance that
  expands membership. A log10 axis excludes nonpositive values. Missing and
  non-finite values are excluded and counted; no value is silently repaired.
- Each receipt binds exact result/source hashes, metric IDs/descriptors/units,
  transforms, geometry, edge policy, missing/log accounting, sorted label IDs,
  evaluated population and membership hashes. Overlap is allowed. Union means
  any selected group, intersection means all, and unclassified means the complement
  of the union of the explicitly selected groups within that exact population.
- Group records are immutable. Reuse creates a new identity; label numbers from
  another revision cannot carry membership. Invalid hashes, incompatible metric
  kinds/units and stale bindings fail closed. Combined-group dependencies retain
  exact immutable input hashes. Limits are 256 saved groups, 32 operands and a
  dependency depth below 16. This is a bounded descriptive population tool.
- Group counts describe objects in one result, not patient/specimen replicate
  counts. Source/sample records are preserved; this journey introduces no pooling
  of specimens, incompatible units or measurement kinds. Compartment axes reuse
  existing raw whole-cell/nuclear-intersection/remaining measurements. The
  **Raw channels & compartments** guide connects to the existing compatible
  nucleus/cell workflow; roles and assumptions remain explicit declarations.
- Preview/comparison uses crop-local connected components, bright polarity, zero
  processing halo and no preprocessing. Objects cut by an ROI are retained with
  clipped measurements. The crop can change connectivity and size relative to a
  full-image run. Counts/sizes compare these sampled regions; they are not an
  accuracy benchmark or a full-image equivalence claim.
- GUI adoption forwards the exact server-issued receipt JSON text; downloads also
  preserve that canonical encoding. JavaScript display objects never reserialize
  the sealed receipt, so integral float spellings and their hashes survive transit.
- Preview execution is bounded CPU work, submitted explicitly. A pending request
  retains its source/plane/ROI/settings. Obsolete responses are discarded; cancel
  addresses the unique submitted task key and publication guards prevent partial adoption.
  A source/plane/ROI change or leaving the tool also cancels obsolete execution.
  Navigation never redirects a running request. There is no model/runtime download
  or automatic remote computation in this feature.
- Saved gates preserve their exact transformed coordinates. Relationship
  [figure exports](OBJECT_POPULATIONS.md#publication-figures) retain both
  axis scales. On a log axis with a nonpositive full minimum, the lower
  plotted bound comes from the positive display sample. The gate still
  evaluates the complete population.
- When zeros or negative values matter, examine them on linear axes.
  [Parks et al.](https://pubmed.ncbi.nlm.nih.gov/16604519/) describe this
  limitation for cytometry. The same log-domain restriction applies here.
  Loci counts omissions and leaves the measurements unchanged.

## Reproduce engineering checks

Run the normal source and packaged regression commands in [BUILDING](BUILDING.md).
The additional native journey uses an explicitly selected separate candidate and
an isolated QA profile:

```sh
LOCI_PACKAGED_APP=/absolute/path/to/candidate/Loci.app \
LOCI_QA_OUTPUT_ROOT=/absolute/path/to/ignored/evidence \
node desktop/tests/exploration-groups.qa.mjs
```

Its mathematical fixture has three disjoint objects with areas 16, 36 and 64 µm²
and raw means 100, 160 and 220. Thresholds 64/128/192 produce counts 3/2/1.
An independent reader checks SQLite, NPY and ZIP contents without importing Loci.
The current handoff and exact candidate/test identities live in
[release status](RELEASE_STATUS.md). Synthetic numerical/native checks do not
establish biological accuracy, cross-platform support or independent usability.
Synchronized revision A/B comparison is outside this delivery.

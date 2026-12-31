# Named 3D boxes and physical spheres

Open a retained dense ZYX label result in the native workbench, choose **3D volume → 3D region**, and enter the box name and six integer bounds. Coordinates are absolute level-zero **X, Y, Z voxel-centre indices** at the displayed time. The minimum is inclusive and the stop is exclusive. The box must fit inside the result selection. **Inspect box** measures a draft. **Save named box** appends it to this result. After reopening the study, select the same result and choose the region from **Saved box**. Use **Show box centre in four panes** to see its three slice intersections. Slice navigation moves through the outlined volume.

The worker counts each distinct nonzero uint32 label ID once, including disconnected pieces with that ID. Each membership row retains the raw ID, the number of centres inside the box, and the total voxels of that ID in the retained result. An object is partial when its numerator is positive and smaller than its denominator. The **at least one** rule includes partial and fully enclosed objects. The **every voxel** rule includes only fully enclosed objects. A crop can truncate an object in the original specimen. Full enclosure describes the stored label voxels.

The label affine maps result-local XYZ centre indices into the declared world frame. Subtract the source-selection XYZ offset before applying it. The slice outline intersects the actual world plane with the voxel faces at start − 0.5 and stop − 0.5, including rotated and anisotropic orthogonal grids. Unknown calibration remains in pixels. **Source and result identity** shows the affine, offset, frame, unit and fingerprints.

Boxes and calibrated spheres operate at one T on the bounded native scalar label path. Full-grid 3D/MPR display stays capped at 32 MiB of uint32 labels, while **3D region** measurement, save, reopen, export, and portable validation stream C-order `<u4` NPY 1.0 label artifacts up to the existing **512 MiB** retained artifact bound (`MAX_ARTIFACT_BYTES`) in bounded chunks and scratch buffers without materializing the full grid. The worker validates the complete retained file on every read (header, C-order `<u4`, full-file SHA-256, numerical `loci-label-array-v1` hash, and before/after file identity), so mutations outside the region fail closed. Native upstream TIFF label import remains bounded by `pixels × 8 + 4096 ≤ 512 MiB` (256 MiB uint32 labels) and the **Analyze → Recipe memory allowance** (`working_bytes` up to 8 GiB; e.g., 2 GiB covers ~42 MiB of uint32 labels). Results retain the existing limits: 4,096 distinct foreground IDs, 64 named regions and 16,384 saved membership rows per shape and result. Names are unique within each collection. Each save compares the study document revision and retains the previous regions. The record binds the source and artifact hashes, numerical label identity, result revision, selection and geometry. Reopening recomputes membership and checks the stored integer counts.

On retained results larger than 32 MiB, open **3D volume**, move the crosshair inside the result, and choose **Detail at crosshair** to inspect a bounded native label crop. **3D region** remains reachable in large-volume detail mode; its bounds, MPR section overlays, and per-label denominators always cover the complete retained result, never the displayed detail crop.

The coordinate interpretation follows the existing Loci voxel-centre affine. NGFF defines the order of array axes and the scale and translation mapping into physical space. The overlap numerator uses a discrete set intersection. Taha and Hanbury describe same-grid binary overlap using voxel-set cardinalities. The two object inclusion rules are application choices. [OME-NGFF 0.4, sections 3.3–3.4](https://ngff.openmicroscopy.org/0.4/) · [Taha and Hanbury, 2015, overlap-based metrics](https://doi.org/10.1186/s12880-015-0068-x)

## Packaged Sidecar run

Use the integrated, identity-qualified macOS package. Run from its matching checkout with Node 24. Prepare fresh fixtures under an unused ignored evidence path. The kidney preparation uses the existing pinned CC0 OME-TIFF and checks its local rights record. Its labels are authored technical objects. The synthetic case uses anisotropic sampling, a cropped Z range, two time points and sparse uint32 IDs. The `synthetic-large` case authors a 34 MiB (`34 × 512 × 512`) uint32 label volume above the 32 MiB display cap with a nonzero Z/T/C selection, sparse IDs, boundary voxels, and a 2 GiB import memory allowance.

```sh
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case synthetic --output "$PWD/.loci/evidence/view08/synthetic"
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case synthetic-large --output "$PWD/.loci/evidence/view08/synthetic-large"
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case kidney --output "$PWD/.loci/evidence/view08/kidney"
```

For an external evidence volume, pass `--evidence-root` and choose a fresh output directory below it. The fixture records canonical paths for the native picker. Use `--kidney-fixtures` to select the directory containing the pinned kidney image and its provenance record, or `--public-fixtures` for the CellSeg3D inputs.

Set the ordinary journey inputs to the absolute package path, existing Python interpreter and existing evidence output directory. Set the exact Sidecar Electron display ID or label from the host and the source commit embedded in the package.

```sh
export LOCI_PACKAGED_APP LOCI_QA_PYTHON LOCI_QA_OUTPUT_ROOT LOCI_QA_SOURCE_COMMIT LOCI_QA_SECONDARY_DISPLAY
for fixture in synthetic synthetic-large kidney
do
  LOCI_QA_VIEW08=1 LOCI_QA_VIEW08_SPHERE=1 LOCI_QA_VIEW08_EXPORT=1 \
    LOCI_QA_VOLUME_FIXTURE="$PWD/.loci/evidence/view08/$fixture/fixture.json" \
    node scripts/qa/packaged-volume-workspace-journey.mjs || break
done
```

The additional journey saves a named full-enclosure box, compares every table row with an independent NumPy coordinate predicate, checks all three plane outlines, cold-reopens the study and repeats the checks. The regular journey also verifies display placement, label import, picking, correction and source integrity. Its report describes simulated picker responses. Use its existing native picker option when that interaction is part of the run.

## Calibrated spheres

In **3D region**, choose **Region shape → Physical sphere**. Enter the centre as three integer XYZ indices in the level-zero source grid at the displayed T. The anchor must lie inside the retained result. Enter a finite positive radius in the displayed source unit. **Inspect sphere**, **Save named sphere** and **Saved sphere** use the same per-object inclusion rules as boxes. Box and sphere collections have separate revisions, names and storage limits.

For each stored voxel, the worker multiplies its XYZ index displacement from the anchor by the linear part of the verified result-local affine. It includes the voxel when the Euclidean length of that displacement is at most the radius, using double precision. The world origin cancels in this distance. The numerical domain ends at the retained label array, even when the sphere extends beyond the source or result. In each MPR pane at perpendicular physical distance *d* from the centre, the intersection has radius √(r² − d²) for |d| ≤ r. The outline and fill are clipped to the source-aligned result extent. Origin, spacing and direction follow the registered voxel-centre geometry. [SimpleITK physical image geometry](https://simpleitk.readthedocs.io/en/master/fundamentalConcepts.html#images) · [OME-NGFF scale and translation](https://ngff.openmicroscopy.org/0.4/)

Supported inputs are the bounded retained dense uint32 ZYX label results described above (up to 512 MiB C-order `<u4` NPY 1.0) with verified orthogonal XYZ calibration in nm, um, mm or m. Translated and rotated orthogonal grids are supported. Pixel units, missing physical Z spacing and shear are outside this measurement path. On results larger than 32 MiB, spheres stream over the complete retained result while the 3D/MPR viewer displays a bounded detail crop; counts never use the displayed crop as the denominator. The original box workflow remains available on uncalibrated bounded grids.

For Sidecar, prepare fresh `synthetic`, `synthetic-large` and `kidney` fixtures with this version of the preparation script. Add `LOCI_QA_VIEW08_SPHERE=1` to the journey command above. The additional checks save and cold-reopen the sphere, compare the complete membership table with direct NumPy world-coordinate masks, and verify centred and displaced MPR sections. The kidney case uses a 1.245 µm radius between its 1.24 µm lateral and 1.25 µm axial spacings.

## Export saved membership

After saving or reopening a named region, choose **Export membership JSON…** and select a new file outside the study. Editing the region clears the export action until an exact saved region is inspected again. The worker checks the collection revision, recomputes the counts from the retained labels, and verifies the source and label artifact before publishing.

The `loci.volume-region-membership/v1` JSON file contains one row for every foreground label, including those outside the region. Its dictionary defines the integer columns and the inclusion rule. The binding identifies the source, result revision, label artifact and numerical label grid, selection, XYZ dimensions and voxel-centre affine. Physical spacing is null on uncalibrated pixel grids. The file records the saved region fingerprint, result provenance fingerprint and engine version, parent result ID when present, and the result review disposition and receipt fingerprint at export. With the same saved inputs and review, repeated exports have identical bytes.

Set `LOCI_QA_VIEW08_EXPORT=1` in the packaged journey command above for each of the synthetic and kidney fixtures. This exercises both shapes, supplies simulated responses to the save picker, compares the exported rows with the fixture's independent counts and checks file equality after cold reopen.

## Shared faces and volume corrections

**Object contacts** measures one retained scalar ZYX grid at native level zero.
The worker verifies the raw source, selection, time, revision, geometry, label
file and numerical label digest. It processes blocks of up to 65,536 voxels
and keeps one previous XY plane. The 512 MiB artifact bound applies, with
a 64 MiB limit per XY plane, 4,096 foreground IDs and 8,192 distinct pairs.
Oversized tables fail as a whole. Loading a detail crop leaves this scope
unchanged.

Each nonzero uint32 ID is one object. The scanner compares each voxel with
its negative X, Y and Z neighbours, including across read boundaries. It
excludes background, identical IDs, edges and corners. For a basis with XYZ
columns **u**, **v**, **w**, one X face contributes ‖**v** × **w**‖. Y and Z
use the cyclic permutations. Volume is the voxel count times the absolute
determinant. A staircase boundary can overestimate a smooth interface, as
explained by [Windreich et al.](https://doi.org/10.1016/S0031-3203(03)00173-0).
A measured interface describes the supplied labels. It cannot establish
physical cell contact or segmentation accuracy.

The **Components** method labels large threshold masks in consecutive Z slabs.
It unifies provisional IDs only at coincident XY positions on adjacent planes
and orders final IDs by the first voxel in ZYX raster order. This adapts the
local labelling and boundary reconciliation in
[Harrison et al., section 4 and figure 3](https://diglib.eg.org/server/api/core/bitstreams/2be429ca-70f8-4d17-a4a8-d32abb3803c9/content#page=5).
The slabs run serially. The input, mask and output remain dense and the
existing memory estimate applies. Small, very deep or highly fragmented grids
use the original SciPy path.

A manual edit replaces one ID inside a half-open native XYZ box, a
calibrated sphere centred on a source voxel or a calibrated brush stroke. The sphere shares the membership
predicate used for quantitative regions. The native affine basis maps
displacements to physical coordinates. Translation cancels. The radius
includes its boundary. Only in-grid voxels bearing the specified old ID
change, even if a different ID passes through the shape. It can join
disconnected pieces under one ID and can remove the last voxel of a label.
Preview hashes the proposed output without writing an artifact. Save repeats
the transform, verifies that hash and publishes an immutable child. The
image is shared. One additional label file is needed unless an identical file
already exists. Sphere and brush saves bind the exact physical edit to the
preview. Two radii or two different paths yielding identical output bytes
remain distinguishable.
The result records the geometry, ID mapping, changed count, parent
revision, input and output hashes and newly measured volumes. Intensity values,
region collections and review decisions remain on the earlier revision.

For a brush, pass 1 to 2,048 absolute, zero-based source voxel centres as
`points_source_xyz` in drawing order, plus a finite positive `radius` and
the calibrated `unit`. The stroke covers all retained voxel centres whose
shortest Euclidean distance to any segment in physical space is at most
the radius. One point makes a sphere. Repeated points are allowed. A
coarser Z step changes the number of affected planes. Endpoints must be in
the retained grid. Sheared grids and uncalibrated pixel units are unsupported.

`volume_relabel_preview` takes the exact source, result, time and label
bindings and both label IDs. `volume_relabel` requires the same request plus
`edit_sha256` and `output_sha256` from that preview for physical edits.
Separate display guides sample the current slice and can miss small regions.
The worker scans the full retained labels in bounded chunks. The saved edit
keeps the ordered path. The desktop summary shows its length in points and
the change count. No agent action can draw or commit the edit.

The CSV contains one row per unordered pair and a row for every isolated ID.
A blank second ID, second volume or area indicates no pair. Object volumes
repeat across pairs. Group by ID before summing volumes. The anchors are the
two adjacent voxel centres of the first face in ZYX scan order, with ties
broken X, Y, Z. Subtract the XYZ offset before applying the local affine.
The worker regenerates the table from the exact revision, adds its review
state and publishes to a new file outside the study.

For the packaged check, use the prepared `synthetic-large` fixture from the
journey above with `LOCI_QA_VOLUME_CONTACTS=1` and `LOCI_QA_VIEW08_EXPORT=1`.
The independent oracle paints 48 voxels across four planes and expects 24
X faces of 1.5 × 2.5 µm² each. It checks both files and both sides of the
90 µm² interface in the viewer before and after a cold reopen.

With the same fixture, use `LOCI_QA_VOLUME_CONTACTS=sphere` in a fresh
output directory. The independent oracle tests squared distances in half
micrometre units around source XYZ (56, 42, 5). A radius of 2.5 µm changes
18 background voxels to ID 65536. The corrected ID occupies 162 voxels
(303.75 µm³) and shares five X faces (18.75 µm²) with ID 17. The journey
checks native detail, three slice outlines, the parent and child bytes,
the statistics table, the contact CSV and both adjacent positions after
reopening. These constructed labels test software behaviour only.

Use `LOCI_QA_VOLUME_CONTACTS=brush` on a fresh `synthetic-large` fixture
to join positions at source Z indices 4 and 7, covering four sections. The 0.5 µm radius includes neighbours exactly on the
boundary. Eight background voxels change to ID 65536. Four X faces share
15 µm² with ID 17. The journey checks the full artifact, CSV and contact
locations after a cold reopen.

For a real-image interaction check, use only the pinned PlantSeg N590 files
described in [the reference verifier](../scripts/qa/verify_plantseg_ovules.py).
Choose new absolute paths for `LOCI_QA_BRUSH_FIXTURE` and `LOCI_QA_OUTPUT_ROOT`.
The 0.28 µm stroke was selected using the published annotations. It checks
coordinate handling, label preservation, undo and measurement consistency.
Exclude it from model tuning and held-out evaluation.

```sh
export LOCI_QA_BRUSH_FIXTURE LOCI_QA_OUTPUT_ROOT LOCI_QA_SOURCE_COMMIT LOCI_PACKAGED_APP
WORKER="$LOCI_PACKAGED_APP/Contents/Resources/loci-engine/loci-engine"
PYTHONPATH=engine/src:. "$LOCI_QA_PYTHON" -m scripts.qa.plantseg_brush \
  --reference "$N590_REFERENCE" --worker "$WORKER" --output "$LOCI_QA_BRUSH_FIXTURE"
LOCI_QA_DISPOSABLE=1 node --import ./scripts/qa/secondary-display-loader.mjs \
  desktop/tests/plantseg-brush.qa.mjs
PYTHONPATH=engine/src:. "$LOCI_QA_PYTHON" -m scripts.qa.plantseg_brush \
  --reference "$N590_REFERENCE" --worker "$WORKER" --output "$LOCI_QA_BRUSH_FIXTURE" --verify
```

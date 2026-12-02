# Named 3D boxes and physical spheres

Open a retained dense ZYX label result in the native workbench, choose **3D volume → 3D region**, and enter the box name and six integer bounds. Coordinates are absolute level-zero **X, Y, Z voxel-centre indices** at the displayed time. The minimum is inclusive and the stop is exclusive. The box must fit inside the result selection. **Inspect box** measures a draft. **Save named box** appends it to this result. After reopening the study, select the same result and choose the region from **Saved box**. Use **Show box centre in four panes** to see its three slice intersections. Slice navigation moves through the outlined volume.

The worker counts each distinct nonzero uint32 label ID once, including disconnected pieces with that ID. Each membership row retains the raw ID, the number of centres inside the box, and the total voxels of that ID in the retained result. An object is partial when its numerator is positive and smaller than its denominator. The **at least one** rule includes partial and fully enclosed objects. The **every voxel** rule includes only fully enclosed objects. A crop can truncate an object in the original specimen. Full enclosure describes the stored label voxels.

The label affine maps result-local XYZ centre indices into the declared world frame. Subtract the source-selection XYZ offset before applying it. The slice outline intersects the actual world plane with the voxel faces at start − 0.5 and stop − 0.5, including rotated and anisotropic orthogonal grids. Unknown calibration remains in pixels. **Source and result identity** shows the affine, offset, frame, unit and fingerprints.

Boxes and calibrated spheres operate at one T on the bounded native scalar label path. Full-grid 3D/MPR display stays capped at 32 MiB of uint32 labels, while **3D region** measurement, save, reopen, export, and portable validation stream C-order `<u4` NPY 1.0 label artifacts up to the existing **512 MiB** retained artifact bound (`MAX_ARTIFACT_BYTES`) in bounded chunks and scratch buffers without materializing the full grid. The worker validates the complete retained file on every read (header, C-order `<u4`, full-file SHA-256, numerical `loci-label-array-v1` hash, and before/after file identity), so mutations outside the region fail closed. Native upstream TIFF label import remains bounded by `pixels × 8 + 4096 ≤ 512 MiB` (256 MiB uint32 labels) and the **Analyze → Recipe memory allowance** (`working_bytes` up to 8 GiB; e.g., 2 GiB covers ~42 MiB of uint32 labels). Results retain the existing limits: 4,096 distinct foreground IDs, 64 named regions and 16,384 saved membership rows per shape and result. Names are unique within each collection. Each save compares the study document revision and retains the previous regions. The record binds the source and artifact hashes, numerical label identity, result revision, selection and geometry. Reopening recomputes membership and checks the stored integer counts.

On retained results larger than 32 MiB, open **3D volume**, move the crosshair inside the result, and choose **Detail at crosshair** to inspect a bounded native label crop. **3D region** remains reachable in large-volume detail mode; its bounds, MPR section overlays, and per-label denominators always cover the complete retained result, never the displayed detail crop.

The coordinate interpretation follows the existing Loci voxel-centre affine. NGFF defines the order of array axes and the scale and translation mapping into physical space. The overlap numerator uses a discrete set intersection. Taha and Hanbury describe same-grid binary overlap using voxel-set cardinalities. The two object inclusion rules are application choices. [OME-NGFF 0.4, sections 3.3–3.4](https://ngff.openmicroscopy.org/0.4/) · [Taha and Hanbury, 2015, overlap-based metrics](https://doi.org/10.1186/s12880-015-0068-x)

## Verify a packaged macOS build

Run from the checkout matching the packaged macOS app, with Node 24 and the Python environment from the [build guide](BUILDING.md). Both synthetic cases generate their own inputs. The synthetic case uses anisotropic sampling, a cropped Z range, two time points and sparse uint32 IDs. The `synthetic-large` case authors a 34 MiB (`34 × 512 × 512`) uint32 label volume above the 32 MiB display cap with a nonzero Z/T/C selection, sparse IDs, boundary voxels, and a 2 GiB import memory allowance.

```sh
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case synthetic --output "$PWD/.loci/evidence/view08/synthetic"
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case synthetic-large --output "$PWD/.loci/evidence/view08/synthetic-large"
```

For an external evidence volume, pass `--evidence-root` and choose a fresh output directory below it. The fixture records canonical paths for the native picker. To exercise the optional kidney example, pass `--case kidney --kidney-fixtures DIRECTORY` with the pinned CC0 OME-TIFF and its provenance record. Its labels are authored technical objects. Use `--public-fixtures DIRECTORY` for the optional CellSeg3D inputs.

Set `LOCI_PACKAGED_APP`, `LOCI_QA_PYTHON` and `LOCI_QA_OUTPUT_ROOT` to the absolute app path, Python interpreter and existing output directory. Set `LOCI_QA_SOURCE_COMMIT` to the full source revision embedded in the app. To exercise a particular display, set `LOCI_QA_SECONDARY_DISPLAY` to its Electron ID or exact label.

```sh
export LOCI_PACKAGED_APP LOCI_QA_PYTHON LOCI_QA_OUTPUT_ROOT LOCI_QA_SOURCE_COMMIT LOCI_QA_SECONDARY_DISPLAY
for fixture in synthetic synthetic-large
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

The packaged journey above enables sphere checks with `LOCI_QA_VIEW08_SPHERE=1`. The additional checks save and cold-reopen the sphere, compare the complete membership table with direct NumPy world-coordinate masks, and verify centred and displaced MPR sections. The kidney case uses a 1.245 µm radius between its 1.24 µm lateral and 1.25 µm axial spacings.

## Export saved membership

After saving or reopening a named region, choose **Export membership JSON…** and select a new file outside the study. Editing the region clears the export action until an exact saved region is inspected again. The worker checks the collection revision, recomputes the counts from the retained labels, and verifies the source and label artifact before publishing.

The `loci.volume-region-membership/v1` JSON file contains one row for every foreground label, including those outside the region. Its dictionary defines the integer columns and the inclusion rule. The binding identifies the source, result revision, label artifact and numerical label grid, selection, XYZ dimensions and voxel-centre affine. Physical spacing is null on uncalibrated pixel grids. The file records the saved region fingerprint, result provenance fingerprint and engine version, parent result ID when present, and the result review disposition and receipt fingerprint at export. With the same saved inputs and review, repeated exports have identical bytes.

The packaged journey above enables membership export checks with `LOCI_QA_VIEW08_EXPORT=1`. This exercises both shapes, supplies simulated responses to the save picker, compares the exported rows with the fixture's independent counts and checks file equality after cold reopen.

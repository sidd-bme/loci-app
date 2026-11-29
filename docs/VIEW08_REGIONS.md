# Named 3D boxes

Open a retained dense ZYX label result in the native workbench, choose **3D volume → 3D region**, and enter the box name and six integer bounds. Coordinates are absolute level-zero **X, Y, Z voxel-centre indices** at the displayed time. The minimum is inclusive and the stop is exclusive. The box must fit inside the result selection. **Inspect box** measures a draft. **Save named box** appends it to this result. After reopening the study, select the same result and choose the region from **Saved box**. Use **Show box centre in four panes** to see its three slice intersections. Slice navigation moves through the outlined volume.

The worker counts each distinct nonzero uint32 label ID once, including disconnected pieces with that ID. Each membership row retains the raw ID, the number of centres inside the box, and the total voxels of that ID in the retained result. An object is partial when its numerator is positive and smaller than its denominator. The **at least one** rule includes partial and fully enclosed objects. The **every voxel** rule includes only fully enclosed objects. A crop can truncate an object in the original specimen. Full enclosure describes the stored label voxels.

The label affine maps result-local XYZ centre indices into the declared world frame. Subtract the source-selection XYZ offset before applying it. The slice outline intersects the actual world plane with the voxel faces at start − 0.5 and stop − 0.5, including rotated and anisotropic orthogonal grids. Unknown calibration remains in pixels. **Source and result identity** shows the affine, offset, frame, unit and fingerprints.

This implementation uses a source-grid box at one T on the existing bounded native scalar label path. It accepts up to 32 MiB of uint32 labels, 4,096 distinct foreground IDs, 64 named boxes and 16,384 saved membership rows per result. Names are unique per result. Each save compares the study document revision and retains the previous boxes. The record binds the source and artifact hashes, numerical label identity, result revision, selection and geometry. Reopening recomputes membership and checks the stored integer counts.

The coordinate interpretation follows the existing Loci voxel-centre affine. NGFF defines the order of array axes and the scale and translation mapping into physical space. The overlap numerator uses a discrete set intersection. Taha and Hanbury describe same-grid binary overlap using voxel-set cardinalities. The two object inclusion rules are application choices. [OME-NGFF 0.4, sections 3.3–3.4](https://ngff.openmicroscopy.org/0.4/) · [Taha and Hanbury, 2015, overlap-based metrics](https://doi.org/10.1186/s12880-015-0068-x)

## Packaged Sidecar run

Use the integrated, identity-qualified macOS package. Run from its matching checkout with Node 24. Prepare fresh fixtures under an unused ignored evidence path. The kidney preparation uses the existing pinned CC0 OME-TIFF and checks its local rights record. Its labels are authored technical objects. The synthetic case uses anisotropic sampling, a cropped Z range, two time points and sparse uint32 IDs.

```sh
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case synthetic --output "$PWD/.loci/evidence/view08/synthetic"
"$LOCI_QA_PYTHON" scripts/qa_volume_workspace.py prepare --case kidney --output "$PWD/.loci/evidence/view08/kidney"
```

For an external evidence volume, pass `--evidence-root` and choose a fresh output directory below it. The fixture records canonical paths for the native picker. Use `--kidney-fixtures` to select the directory containing the pinned kidney image and its provenance record, or `--public-fixtures` for the CellSeg3D inputs.

Set the ordinary journey inputs to the absolute package path, existing Python interpreter and existing evidence output directory. Set the exact Sidecar Electron display ID or label from the host and the source commit embedded in the package.

```sh
export LOCI_PACKAGED_APP LOCI_QA_PYTHON LOCI_QA_OUTPUT_ROOT LOCI_QA_SOURCE_COMMIT LOCI_QA_SECONDARY_DISPLAY
for fixture in synthetic kidney
do
  LOCI_QA_VIEW08=1 LOCI_QA_VOLUME_FIXTURE="$PWD/.loci/evidence/view08/$fixture/fixture.json" \
    node scripts/qa/packaged-volume-workspace-journey.mjs || break
done
```

The additional journey saves a named full-enclosure box, compares every table row with an independent NumPy coordinate predicate, checks all three plane outlines, cold-reopens the study and repeats the checks. The regular journey also verifies display placement, label import, picking, correction and source integrity. Its report describes simulated picker responses. Use its existing native picker option when that interaction is part of the run.

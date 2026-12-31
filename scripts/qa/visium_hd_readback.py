"""Independent, opt-in QA on 10x Visium HD mouse small intestine (Space Ranger 3.0).

Read original H5 matrices and Parquet positions separately from the feature
slice. Check calibrated raster contents with the official SpatialData reader.
Requires h5py, numpy, pyarrow and spatialdata in the QA environment only.
No Loci imports. Inputs must be the identified public files, never private data.
"""

import argparse
import csv
import hashlib
import json
from pathlib import Path

import h5py
import numpy as np
import pyarrow.parquet as pq

SLICE = "09429612d975f3bb48091b4742884f6edd24117dd37e6e3db97fd025e0ac2753"
GENES = {
    "Muc2": "ENSMUSG00000025515",
    "Epcam": "ENSMUSG00000045394",
    "Lyz1": "ENSMUSG00000069515",
}
N = 3350


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def positions(path, um, shape, transform):
    """Use integer array positions, validating the barcode mapping and microscope transform."""
    support = np.full(shape, -1, np.int8)
    parquet = pq.ParquetFile(path)
    size = um // 2
    for block in parquet.iter_batches(batch_size=131072):

        def column(name, block=block):
            return block.column(name).to_numpy(zero_copy_only=False)

        rows, cols = column("array_row"), column("array_col")
        tissue = column("in_tissue")
        assert (
            np.all((tissue == 0) | (tissue == 1))
            and np.min(rows) >= 0
            and np.min(cols) >= 0
        )
        assert np.all(support[rows, cols] < 0)
        support[rows, cols] = tissue
        # 10x uses a row-column barcode and an integer-centered 2 um spot transform.
        barcodes = column("barcode")
        for i in (0, len(cols) // 2, len(cols) - 1):
            assert barcodes[i] == f"s_{um:03}um_{rows[i]:05}_{cols[i]:05}-1"
        # On this 3.0.0 fixture a coarse bin position is the transformed first
        # square plus the fixed half-diagonal measured at the array origin.
        # This is an observed convention, not a general registration algorithm.
        endpoint = transform @ np.array([size - 1, size - 1, 1])
        offset = (endpoint[:2] / endpoint[2] - transform[:2, 2]) / 2
        pts = np.stack((cols, rows)) * size
        mapped = transform @ np.vstack((pts, np.ones(pts.shape[1])))
        np.testing.assert_allclose(
            mapped[:2] / mapped[2] + offset[:, None],
            [column("pxl_col_in_fullres"), column("pxl_row_in_fullres")],
            atol=1e-6,
            rtol=0,
        )
    assert not (support < 0).any() and parquet.metadata.num_rows == support.size
    return support == 1


def matrix_values(path, tissue, um):
    """Join CSC columns by barcode, never assume matrix columns are in array order."""
    with h5py.File(path) as f:
        m = f["matrix"]
        ids = list(m["features/id"][:])
        names = m["features/name"][:]
        assert len(ids) == 19059 and len(set(ids)) == len(ids)
        cols = len(m["barcodes"])
        assert cols == int(tissue.sum())
        mapping = np.empty(cols, dtype=np.int32)
        present = np.zeros(tissue.shape, bool)
        for start in range(0, cols, 200000):
            batch = m["barcodes"][start : start + 200000]
            assert batch.dtype.itemsize == 21
            parts = batch.view(
                [
                    ("prefix", "S8"),
                    ("row", "S5"),
                    ("sep", "S1"),
                    ("col", "S5"),
                    ("suffix", "S2"),
                ]
            )
            assert (parts["prefix"] == f"s_{um:03}um_".encode()).all()
            assert (parts["suffix"] == b"-1").all() and (parts["sep"] == b"_").all()
            r, c = parts["row"].astype(np.int32), parts["col"].astype(np.int32)
            present[r, c] = True
            mapping[start : start + len(r)] = np.ravel_multi_index((r, c), tissue.shape)
        np.testing.assert_array_equal(present, tissue)
        pointers = m["indptr"][:]
        targets = {gene: ids.index(key.encode()) for gene, key in GENES.items()}
        assert all(names[k].decode() == g for g, k in targets.items())
        result = {gene: np.zeros(tissue.size, np.uint32) for gene in GENES}
        for start in range(0, len(m["indices"]), 2_000_000):
            stripe = slice(start, start + 2_000_000)
            indices = m["indices"][stripe]
            values = m["data"][stripe]
            for gene, target in targets.items():
                loc = np.flatnonzero(indices == target)
                if not len(loc):
                    continue
                indexes = mapping[
                    np.searchsorted(pointers, start + loc, side="right") - 1
                ]
                assert (values[loc] > 0).all()
                np.add.at(result[gene], indexes, values[loc].astype(np.uint32))
    return {k: v.reshape(tissue.shape) for k, v in result.items()}


def raster(group, shape, dtype=np.uint32):
    v = np.zeros(shape, dtype)
    np.add.at(v, (group["row"][:], group["col"][:]), group["data"][:].astype(dtype))
    return v


def compare_all(original, root):
    with h5py.File(original) as file:
        transform = np.array(
            json.loads(file.attrs["metadata_json"])["transform_matrices"][
                "spot_colrow_to_microscope_colrow"
            ]
        )
        ids = list(file["features/id"][:])
        for um in (16, 8, 2):
            k = um // 2
            path = root / f"square_{um:03}um"
            n = (N + k - 1) // k
            assert (
                json.loads((path / "spatial/scalefactors_json.json").read_text())[
                    "bin_size_um"
                ]
                == um
            )
            on = positions(
                path / "spatial/tissue_positions.parquet", um, (n, n), transform
            )
            masks = file["masks"]
            mask = masks["filtered" if k == 1 else f"square_{um:03}um"]
            np.testing.assert_array_equal(raster(mask, (n, n), np.uint8), on)
            observed = matrix_values(path / "filtered_feature_bc_matrix.h5", on, um)
            totals = {}
            for gene, key in GENES.items():
                g = file["feature_slices"][str(ids.index(key.encode()))]
                predicted = np.zeros((n, n), np.uint32)
                np.add.at(predicted, (g["row"][:] // k, g["col"][:] // k), g["data"][:])
                predicted[~on] = 0
                np.testing.assert_array_equal(predicted, observed[gene])
                totals[gene] = int(predicted.sum())
            print(
                json.dumps(
                    {"bin_um": um, "checked_bins": int(on.sum()), "totals": totals}
                ),
                flush=True,
            )
            del observed, predicted


def check_export(original, store, table, rewrite):
    import spatialdata as sd
    from spatialdata.transformations import get_transformation

    dataset = sd.read_zarr(store, on_bad_files="error")
    doc = dataset.attrs["loci_hd"]
    assert doc["source"]["sha256"] == SLICE
    gene = doc["feature"]
    assert GENES[gene["label"]] == gene["id"]
    region, frame = doc["region"], doc["frame"]

    def bounds(rect):
        return [rect[key] for key in ("x", "y", "width", "height")]

    x, y, w, h = bounds(region)
    left, top, width, height = bounds(frame)
    assert left == 8 * (x // 8) and top == 8 * (y // 8)
    assert left + width == min(N, 8 * ((x + w + 7) // 8)) and top + height == min(
        N, 8 * ((y + h + 7) // 8)
    )
    roi = np.s_[top : top + height, left : left + width]

    def read(name, step, channels):
        a = dataset.images[name]
        assert (
            tuple(a.dims) == ("c", "y", "x") and list(a.coords["c"].values) == channels
        )
        affine = get_transformation(
            a, to_coordinate_system="section_um"
        ).to_affine_matrix(input_axes=("x", "y"), output_axes=("x", "y"))
        np.testing.assert_array_equal(
            affine, [[2 * step, 0, 2 * left], [0, 2 * step, 2 * top], [0, 0, 1]]
        )
        return a.values

    assert set(dataset.images) == {
        "microscope",
        "square_002um",
        "square_008um",
        "square_016um",
    }
    with h5py.File(original) as f:
        metadata = json.loads(f.attrs["metadata_json"])
        assert (
            metadata["transform_matrices"]["spot_colrow_to_microscope_colrow"]
            == doc["source"]["to_microscope"]
        )
        np.testing.assert_array_equal(
            read("microscope", 1, ["grayscale"])[0],
            raster(f["images/microscope"], (N, N), np.uint8)[roi],
        )
        target = list(f["features/id"][:]).index(gene["id"].encode())
        raw = raster(f["feature_slices"][str(target)], (N, N))[roi]
        mask = raster(f["masks/filtered"], (N, N), np.uint8)[roi].astype(bool)
    yy, xx = np.indices(mask.shape)
    inside = (
        (xx + left >= x) & (xx + left < x + w) & (yy + top >= y) & (yy + top < y + h)
    )
    rows = list(csv.DictReader(table.read_text().splitlines()))
    result = []
    for step, row in zip((1, 4, 8), rows, strict=True):
        layers = read(
            f"square_{2 * step:03}um",
            step,
            ["raw_umi", "tissue_squares", "clipped_center_in_region"],
        )
        assert layers.shape == (
            3,
            (height + step - 1) // step,
            (width + step - 1) // step,
        )

        # Independent summation by a padded block view. The physical edge clips a final partial bin.
        def sum_blocks(array, step=step, layers=layers):
            pad = np.pad(array, ((0, (-height) % step), (0, (-width) % step)))
            return pad.reshape(layers.shape[1], step, layers.shape[2], step).sum(
                axis=(1, 3)
            )

        np.testing.assert_array_equal(layers[0], sum_blocks(raw))
        np.testing.assert_array_equal(layers[1], sum_blocks(mask))
        r, c = np.indices(layers.shape[1:])
        cy = top + r * step + np.minimum(height - r * step, step) / 2
        cx = left + c * step + np.minimum(width - c * step, step) / 2
        selected = (x <= cx) & (cx < x + w) & (y <= cy) & (cy < y + h)
        np.testing.assert_array_equal(layers[2], selected)
        included = (layers[1] > 0) & selected
        part = included[yy // step, xx // step]
        expected = {
            "bin_um": step * 2,
            "tissue_bins": int(included.sum()),
            "excluded_bins": int((selected & ~included).sum()),
            "positive_bins": int(np.count_nonzero(layers[0][included]))
            if included.any()
            else "",
            "umi": int(raw[part].sum()) if included.any() else "",
            "included_outside_region_umi": int(raw[part & mask & ~inside].sum()),
            "included_off_mask_umi": int(raw[part & ~mask].sum()),
            "omitted_inside_umi": int(raw[~part & mask & inside].sum()),
        }
        assert row["feature_id"] == gene["id"] and row["source_sha256"] == SLICE
        assert row["content_sha256"] == doc["content_sha256"]
        assert all(str(v) == row[k] for k, v in expected.items()), (expected, row)
        result.append(expected)
    if rewrite:
        dataset.write(rewrite)
    print(
        json.dumps(
            {
                "spatialdata": sd.__version__,
                "gene": gene,
                "region": region,
                "content_sha256": doc["content_sha256"],
                "levels": result,
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("slice", type=Path)
    parser.add_argument("--binned", type=Path)
    parser.add_argument("--store", type=Path)
    parser.add_argument("--csv", type=Path)
    parser.add_argument("--rewrite", type=Path)
    args = parser.parse_args()
    assert __debug__ and digest(args.slice) == SLICE
    if args.binned:
        compare_all(args.slice, args.binned)
    if args.store:
        check_export(args.slice, args.store, args.csv, args.rewrite)
    assert args.store or args.binned

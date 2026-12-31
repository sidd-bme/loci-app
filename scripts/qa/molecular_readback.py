"""Compare the packaged worker to the official AnnData reader and 10x Parquet.

Use markers.h5ad from anndata_fixture.py and the pinned 10x XOA 3.0 mouse
ileum file-format example only. Requires QA extras anndata and pyarrow.
"""

import argparse
import hashlib
import io
import json
import subprocess
import zipfile
from collections import Counter
from pathlib import Path

import anndata as ad
import numpy as np
import pyarrow.parquet as pq

ILEUM = "c4d028676e8b74d0241f77306685d12c237acb9d7ded7d41333ca9398ddc56bf"


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def readback(worker, h5ad, bundle):
    assert digest(bundle) == ILEUM
    source = ad.read_h5ad(h5ad)
    sha = digest(h5ad)
    requests = [("research_anndata_inspect", {"path": str(h5ad)})]
    for matrix in ("X", "layers/counts"):
        for feature in source.var_names:
            requests.append(
                (
                    "research_anndata_marker",
                    {
                        "path": str(h5ad),
                        "matrix": matrix,
                        "feature": feature,
                        "sha256": sha,
                    },
                )
            )
    requests.append(("research_xenium_inspect", {"path": str(bundle)}))
    frames = "".join(
        json.dumps({"id": i, "method": m, "params": p}) + "\n"
        for i, (m, p) in enumerate(requests)
    )
    response = subprocess.run(
        [worker], input=frames, text=True, capture_output=True, check=True, timeout=120
    )
    answers = [json.loads(row) for row in response.stdout.splitlines()]
    assert [r["id"] for r in answers] == list(range(len(requests)))
    header, *vectors, xenium = [r["result"] for r in answers]
    assert header["sha256"] == sha and xenium["sha256"] == ILEUM
    assert [f["id"] for f in header["features"]] == list(source.var_names)
    for row, (key, obs) in zip(
        header["observations"], source.obs.iterrows(), strict=True
    ):
        assert row == {
            "id": key,
            "sample": obs.sample_id,
            "section": obs.section_id,
            "library": obs.library_id,
            "barcode": obs.barcode,
        }
    np.testing.assert_array_equal(
        header["embeddings"]["X_pca"], source.obsm["X_pca"][:, :2]
    )
    for vector, (_, req) in zip(vectors, requests[1:-1], strict=True):
        assert all(vector[k] == req[k] for k in ("sha256", "feature", "matrix"))
        matrix = source.X if req["matrix"] == "X" else source.layers["counts"]
        column = source.var_names.get_loc(req["feature"])
        np.testing.assert_array_equal(
            vector["values"], matrix[:, column].toarray().ravel()
        )
    with zipfile.ZipFile(bundle) as archive:
        rows = pq.read_table(
            io.BytesIO(archive.read("transcripts.parquet"))
        ).to_pylist()
    ref = {str(r["transcript_id"]): r for r in rows}
    assert len(rows) == len(ref) == len(xenium["molecules"])
    counts = Counter()
    assigned = Counter()
    for uid, feature, cell, x, y, z, quality in xenium["molecules"]:
        r = ref.pop(uid)
        gene = xenium["features"][feature]
        assert gene["label"] == r["feature_name"]
        assert (gene["kind"] == "Gene Expression") == r["is_gene"]
        assert r["cell_id"] == (
            xenium["cells"][cell]["id"] if cell >= 0 else "UNASSIGNED"
        )
        assert (x, y, z, quality) == tuple(
            r[k] for k in ("x_location", "y_location", "z_location", "qv")
        )
        group = "low" if quality < 20 else "outside" if cell < 0 else "counted"
        counts[("gene_" if r["is_gene"] else "other_") + group] += 1
        if group == "counted":
            assigned[feature, cell] += 1
    assert not ref
    assert dict(assigned) == {
        (i, c): qty for i, f in enumerate(xenium["features"]) for c, qty in f["counts"]
    }
    assert digest(bundle) == ILEUM and digest(h5ad) == sha
    return {
        "worker_sha256": digest(worker),
        "h5ad_sha256": sha,
        "observations": source.n_obs,
        "distinct_barcodes": source.obs.barcode.nunique(),
        "matched_values": source.n_obs * len(vectors),
        "matched_pca_rows": source.n_obs,
        "xenium_sha256": ILEUM,
        "cells": len(xenium["cells"]),
        "matched_transcripts": len(rows),
        "matched_nonzero_entries": len(assigned),
        "quality": counts,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("worker", "h5ad", "xenium"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    print(
        json.dumps(
            readback(args.worker.resolve(), args.h5ad.resolve(), args.xenium.resolve()),
            indent=2,
        )
    )

"""Build a small, deliberately interleaved AnnData view of two pinned 10x sections.

For isolated QA only, use anndata 0.12.6 and pandas 2.3. Readback comes from the independent
cytassist_oracle, never a Loci study or the reader under test.
"""

import argparse
import json
from pathlib import Path

import anndata as ad
import numpy as np
import pandas as pd
from cytassist_oracle import FEATURES, oracle, sha256
from scipy.sparse import csc_matrix, csr_matrix


def make(reference, path):
    sections = reference["sections"]
    rows = [
        (s, spot)
        for s in sections
        for spot in s["positions"].values()
        if spot["in_tissue"]
    ]
    np.random.default_rng(127).shuffle(rows)
    ids = [s["section_id"] + ":" + p["barcode"] for s, p in rows]
    counts = np.array(
        [[spot["umis"][key] for key in FEATURES] for s, spot in rows], dtype="i4"
    )
    total = np.array([spot["library_umi"] for _, spot in rows])
    assert np.all(total > 0)
    x = np.log1p(1e4 * counts / total[:, None])
    u, singular, _ = np.linalg.svd(x - x.mean(axis=0), full_matrices=False)
    obs = pd.DataFrame(
        {
            "barcode": [p["barcode"] for s, p in rows],
            **{
                field: [s[field] for s, p in rows]
                for field in ("sample_id", "library_id", "section_id")
            },
        },
        index=ids,
    )
    var = pd.DataFrame({"gene_symbols": list(FEATURES.values())}, index=list(FEATURES))
    study = ad.AnnData(
        X=csr_matrix(x),
        obs=obs,
        var=var,
        layers={"counts": csc_matrix(counts)},
        obsm={"X_pca": u * singular},
    )
    if path.exists():
        raise FileExistsError(path)
    study.write_h5ad(path, compression="gzip")
    restored = ad.read_h5ad(path)
    assert list(restored.obs_names) == ids and list(restored.var_names) == list(
        FEATURES
    )
    np.testing.assert_array_equal(restored.layers["counts"].toarray(), counts)
    np.testing.assert_array_equal(restored.X.toarray(), x)
    return {
        "sha256": sha256(path),
        "observations": len(rows),
        "features": FEATURES,
        "X": "log1p(10,000 × UMI / full GEX library UMI)",
        "counts": "Filtered raw UMI",
        "X_pca": "Scores of the three column-centred markers in X, unscaled",
        "sources": [
            {
                key: s[key]
                for key in ("dataset_url", "publisher", "license", "file_sha256")
            }
            for s in sections
        ],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    print(json.dumps(make(oracle(args.fixture), args.output), indent=2))

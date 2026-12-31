"""Check gallery PNG pixels and focus registration against the pinned BBBC039 TIFFs."""

import argparse
import base64
import io
import json
from pathlib import Path

import numpy as np
from experiment_observations_oracle import (
    capture_fields,
    components,
    measurements,
    read_crop,
    sha,
)
from PIL import Image


def verify(training, table, tiles):
    fields = {}
    for _, _, name, fingerprint in capture_fields(training):
        raw = read_crop(training / name, fingerprint)
        labels = components(raw)
        rows = {r["label"]: r for r in measurements(raw, labels)}
        binding = next(
            b for b in table["bindings"] if b["source_sha256"] == fingerprint
        )
        fields[binding["result_id"]] = (raw, labels, rows)

    # Stable sort preserves saved row order within equal raw means.
    ordered = sorted(
        table["rows"], key=lambda r: fields[r["result_id"]][2][r["label"]]["mean"]
    )
    assert len(ordered) == table["total"] == 172
    end = len(ordered) - 1
    selected = [ordered[i] for i in (0, end // 4, end // 2, 3 * end // 4, end)]
    assert len({r["source_id"] for r in selected}) == 2
    receipts = []
    for tile, row in zip(tiles, selected, strict=True):
        assert (tile["result"], tile["label"]) == (row["result_id"], row["label"])
        raw, labels, rows = fields[row["result_id"]]
        y, x = rows[row["label"]]["point_index"]
        assert labels[y, x] == row["label"]
        top = min(max(0, y - 32), raw.shape[0] - 64)
        left = min(max(0, x - 32), raw.shape[1] - 64)
        assert (tile["u"], tile["v"]) == (x - left, y - top)
        crop = raw[top : top + 64, left : left + 64].astype(float)
        low, high = crop.min(), crop.max()
        assert tile["range"] == f"Display range {int(low)}–{int(high)}"
        expected = np.rint((crop - low) / (high - low) * 255).astype(np.uint8)
        prefix, encoded = tile["image"].split(",", 1)
        assert prefix == "data:image/png;base64"
        png = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(png)) as image:
            assert image.size == (64, 64) and image.mode == "RGB"
            np.testing.assert_array_equal(
                np.asarray(image), np.repeat(expected[..., None], 3, 2)
            )
        receipts.append(
            {"result": row["result_id"], "label": row["label"], "png_sha256": sha(png)}
        )
    return receipts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("training", type=Path)
    parser.add_argument("table", type=Path)
    parser.add_argument("tiles", type=Path)
    args = parser.parse_args()
    print(
        json.dumps(
            verify(
                args.training,
                json.loads(args.table.read_text()),
                json.loads(args.tiles.read_text()),
            )
        )
    )

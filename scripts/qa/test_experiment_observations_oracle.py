"""Focused controls for the independent BBBC039 QA oracle."""

import tempfile
import unittest
from pathlib import Path

import numpy as np
from experiment_observations_oracle import components, measurements, plot_summary, read_crop


class ObservationOracleTests(unittest.TestCase):
    def test_four_connected_strict_threshold_and_compaction(self):
        raw = np.array([[8, 0, 9, 5], [0, 6, 9, 0], [0, 0, 0, 8]], dtype=np.uint16)
        expected = [[0, 0, 1, 0], [0, 1, 1, 0], [0, 0, 0, 0]]
        np.testing.assert_array_equal(components(raw, threshold=5, min_size=2), expected)

    def test_owned_pixel_uses_index_order_and_original_origin(self):
        raw = np.array([[9, 6], [10, 0]], dtype=np.uint16)
        labels = np.array([[0, 4], [4, 0]], dtype=np.uint32)
        self.assertEqual(
            measurements(raw, labels),
            [
                {
                    "label": 4,
                    "pixels": 2,
                    "sum": 16,
                    "mean": 8.0,
                    "centroid_index": [0.5, 0.5],
                    "point_index": [0, 1],
                    "point_source_yx": [23, 18],
                    "point_raw_value": 6,
                }
            ],
        )

    def test_true_zero_is_a_measured_value_and_absent_label_has_no_row(self):
        raw = np.array([[0, 8, 4]], dtype=np.uint16)
        labels = np.array([[1, 0, 3]], dtype=np.uint32)
        self.assertEqual(
            [(row["label"], row["mean"]) for row in measurements(raw, labels)], [(1, 0), (3, 4)]
        )

    def test_source_fails_before_tiff_decode_if_pin_disagrees(self):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "wrong.ome.tif"
            source.write_bytes(b"substituted bytes")
            with self.assertRaisesRegex(AssertionError, "source digest mismatch"):
                read_crop(source, "0" * 64)

    def test_plot_summary_preserves_unassigned_replicates_and_exact_quantiles(self):
        summary = plot_summary(
            [
                {
                    "well": "A06",
                    "name": "f1",
                    "rows": [{"label": 1, "mean": 10.0}, {"label": 2, "mean": 10.0}],
                },
                {
                    "well": "A15",
                    "name": "f2",
                    "rows": [{"label": 1, "mean": 10.0}, {"label": 2, "mean": 100.0}],
                },
            ]
        )
        self.assertEqual(summary["denominators"]["total_objects"], 4)
        self.assertEqual(summary["denominators"]["unassigned_field_count"], 2)
        self.assertEqual(summary["denominators"]["declared_replicate_count"], 0)
        self.assertIsNone(summary["condition_mean"])
        self.assertIsNone(summary["condition_sd"])
        self.assertEqual(summary["replicates"], [])
        self.assertEqual(summary["unique_value_count"], 2)
        self.assertEqual(summary["ecdf_steps"], [[10.0, 0.75], [100.0, 1.0]])
        self.assertEqual(summary["quantiles"]["min"], 10.0)
        self.assertEqual(summary["quantiles"]["median"], 10.0)
        self.assertEqual(summary["quantiles"]["max"], 100.0)
        self.assertEqual([f["mean"] for f in summary["fields"]], [10.0, 55.0])


if __name__ == "__main__":
    unittest.main()

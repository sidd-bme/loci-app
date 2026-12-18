"""Regression tests for loci_engine.training_config and loci_engine.training_files."""

from __future__ import annotations

import hashlib
import math
import os
from pathlib import Path

import numpy as np
import pytest

from loci_engine import training_config as tc
from loci_engine import training_files as tf
from loci_engine.training_pixels import pixel_hash
from loci_engine.training_tensors import write_tensors


def _config(**overrides: object) -> dict[str, object]:
    cfg = dict(tc.DEFAULTS)
    cfg.update(overrides)
    return tc.settings(cfg)


def _hex_id(seed: int, length: int = 32) -> str:
    return hashlib.sha256(f"id-{seed}".encode()).hexdigest()[:length]


def _make_pair_inputs(
    shape: tuple[int, int] = (17, 21),
    *,
    ids: tuple[int, ...] = (1, 2**31 + 19),
) -> tuple[np.ndarray, np.ndarray]:
    h, w = shape
    image = np.linspace(10.0, 250.0, h * w, dtype=np.float32).reshape(h, w)
    labels = np.zeros(shape, dtype=np.uint32)
    for idx, label_id in enumerate(ids):
        r0 = 2 + idx * 6
        c0 = 2 + idx * 6
        labels[r0 : r0 + 4, c0 : c0 + 4] = np.uint32(label_id)
    return image, labels


def _frozen_row(
    field_id: str,
    image: np.ndarray,
    labels: np.ndarray,
    *,
    split: str = "train",
    group: str = "plate-A/well-1",
    reference: str = "reviewed",
) -> dict[str, object]:
    return {
        "id": field_id,
        "split": split,
        "group": group,
        "reference": reference,
        "height": int(image.shape[0]),
        "width": int(image.shape[1]),
        "objects": int(np.count_nonzero(np.unique(labels))),
        "image_sha256": pixel_hash(image),
        "labels_sha256": pixel_hash(labels),
        "source_path": "/private/should/never/appear.tif",
    }


def test_training_config_settings_digest_and_budget() -> None:
    cfg = tc.settings(dict(tc.DEFAULTS))
    assert cfg == tc.DEFAULTS
    assert cfg is not tc.DEFAULTS
    assert tc.digest({"b": 2, "a": 1}) == tc.digest({"a": 1, "b": 2})

    with pytest.raises(ValueError):
        tc.digest({"x": float("nan")})

    # Missing key, extra key, and non-dict rejected.
    missing = dict(tc.DEFAULTS)
    missing.pop("patience")
    with pytest.raises(ValueError):
        tc.settings(missing)
    with pytest.raises(ValueError):
        tc.settings({**tc.DEFAULTS, "extra": 1})
    with pytest.raises(ValueError):
        tc.settings([])

    # Invalid values and strict bool-vs-int/float checks.
    bad_variants = [
        {"architecture": "huge"},
        {"device": "mps"},
        {"seed": True},
        {"epochs": 0},
        {"epochs": 12.0},
        {"batch_size": 65},
        {"patch_size": 96},
        {"downsample": 3},
        {"downsample": True},
        {"augment": 1},
        {"learning_rate": True},
        {"learning_rate": 0.0},
        {"learning_rate": 0.2},
        {"learning_rate": float("nan")},
        {"learning_rate": float("inf")},
        {"diameter_px": 23, "downsample": 4},  # 23 < 6 * 4
        {"working_bytes": 64 * 1024**2 - 1},
    ]
    for patch in bad_variants:
        with pytest.raises(ValueError):
            tc.settings({**tc.DEFAULTS, **patch})

    # Exact diameter boundary passes.
    assert tc.settings({**tc.DEFAULTS, "diameter_px": 24, "downsample": 4})["downsample"] == 4

    # Budget math and require_budget boundaries (test rows ignored; train required; caps enforced).
    est = tc.budget(
        _config(architecture="compact", downsample=2, batch_size=3, patches_per_field=5, epochs=4),
        13,
        17,
        2,
    )
    assert est["samples_per_epoch"] == 10
    assert est["steps_per_epoch"] == math.ceil(10 / 3)
    assert est["max_steps"] == 4 * math.ceil(10 / 3)
    assert est["parameters_and_optimizer_bytes"] == 32 * 1024**2

    rows = [
        {"split": "train", "height": 64, "width": 64},
        {"split": "test", "height": 65536, "width": 65536},
    ]
    # Huge test field must not inflate active budget.
    est_with_test = tc.require_budget(
        _config(patch_size=64, batch_size=1, working_bytes=128 * 1024**2), rows
    )
    assert est_with_test["peak_estimate_bytes"] <= 128 * 1024**2

    with pytest.raises(ValueError, match="training field"):
        tc.require_budget(_config(), [{"split": "validation", "height": 64, "width": 64}])
    with pytest.raises(ValueError, match="allowance"):
        tc.require_budget(
            _config(
                architecture="large",
                patch_size=512,
                batch_size=64,
                working_bytes=64 * 1024**2,
            ),
            [{"split": "train", "height": 512, "width": 512}],
        )
    with pytest.raises(ValueError, match="smaller training plan"):
        tc.require_budget(
            _config(epochs=1000, patches_per_field=512, batch_size=1, patch_size=64),
            [{"split": "train", "height": 64, "width": 64}] * 25,
        )


def test_directory_and_json_safety_guards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path.resolve()
    child = tf.directory(root, "run_01", create=True)
    assert child.is_dir()

    # Rejects invalid identifiers and traversal/hidden directory names.
    for bad_id in ("", "A" * 32, "a" * 31, "g" * 32, "a" * 31 + "\n", 123):
        with pytest.raises(ValueError):
            tf.identifier(bad_id)
    for bad_name in ("", "..", ".", ".hidden", "a/b", "-lead", "a" * 101):
        with pytest.raises(ValueError):
            tf.directory(root, bad_name, create=True)

    # Rejects symlink directory.
    link_dir = root / "symdir"
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(child), str(link_dir))
        with pytest.raises((ValueError, OSError)):
            tf.validate_directory(link_dir)
    else:
        link_dir.symlink_to(child)
        with pytest.raises(ValueError):
            tf.validate_directory(link_dir)

    # Atomic save_json / load_json round-trip and overwrite refusal.
    rec = child / "plan.json"
    tf.save_json(rec, {"k": 1, "arr": [1, 2]})
    assert tf.load_json(rec) == {"k": 1, "arr": [1, 2]}
    with pytest.raises(FileExistsError):
        tf.save_json(rec, {"k": 2}, replace=False)
    tf.save_json(rec, {"k": 2}, replace=True)
    assert tf.load_json(rec) == {"k": 2}

    # Refuses symlink target on replace=True and on load_json.
    sym_file = child / "sym.json"
    if os.name == "nt":
        sym_file = link_dir / rec.name
    else:
        sym_file.symlink_to(rec)
    refused = (ValueError, OSError) if os.name == "nt" else ValueError
    with pytest.raises(refused):
        tf.save_json(sym_file, {"k": 3}, replace=True)
    with pytest.raises(refused):
        tf.load_json(sym_file)
    assert tf.load_json(rec) == {"k": 2}

    # Refuses hardlinked JSON record.
    hard_file = child / "hard.json"
    os.link(rec, hard_file)
    try:
        with pytest.raises(ValueError):
            tf.load_json(hard_file)
    finally:
        hard_file.unlink()

    # Refuses duplicate keys, non-finite numbers, non-dict JSON, and oversized records.
    dup = child / "dup.json"
    dup.write_text('{"a": 1, "a": 2}', encoding="utf-8")
    with pytest.raises(ValueError, match="Duplicate"):
        tf.load_json(dup)

    nan_file = child / "nan.json"
    nan_file.write_text('{"a": NaN}', encoding="utf-8")
    with pytest.raises(ValueError):
        tf.load_json(nan_file)

    list_file = child / "list.json"
    list_file.write_text("[1, 2, 3]", encoding="utf-8")
    with pytest.raises(ValueError):
        tf.load_json(list_file)

    big_on_disk = child / "big_on_disk.json"
    big_on_disk.write_text('{"payload":"0123456789abcdef"}', encoding="utf-8")
    monkeypatch.setattr(tf, "FILE_LIMIT", 16)
    with pytest.raises(ValueError, match="too large"):
        tf.save_json(child / "big.json", {"payload": "0123456789abcdef"})
    with pytest.raises(ValueError):
        tf.load_json(big_on_disk)


@pytest.mark.parametrize("factor", [1, 2])
def test_write_and_load_pair_high_ids_empty_negative_and_identity(
    tmp_path: Path,
    factor: int,
) -> None:
    root = tmp_path.resolve()
    cfg = _config(downsample=factor, diameter_px=max(12, 6 * factor))
    high_ids = (2**31, 2**31 + 42, 2**32 - 1)
    image, labels = _make_pair_inputs((21, 25), ids=high_ids)
    field_id = _hex_id(10 + factor)
    row = _frozen_row(field_id, image, labels, split="train", group="secret-lab-group-A")

    entry = tf.write_pair(root, row, cfg, image, labels)
    # Rewriting an already published pair id is refused (immutable prepared field).
    with pytest.raises((FileExistsError, OSError)):
        tf.write_pair(root, row, cfg, image, labels)
    assert set(entry) == tf.FIELD_KEYS
    assert entry["group_key"] == hashlib.sha256(b"secret-lab-group-A").hexdigest()
    assert "secret-lab-group-A" not in str(entry)
    assert "source_path" not in entry

    loaded_x, loaded_y = tf.load_pair(root, entry, cfg)
    expected_shape = ((21 + factor - 1) // factor, (25 + factor - 1) // factor)
    assert loaded_x.shape == expected_shape and loaded_x.dtype == np.float32
    assert loaded_y.shape == expected_shape and loaded_y.dtype == np.uint32
    assert set(np.unique(loaded_y).tolist()) == {0, *high_ids}

    # Empty negative round-trips cleanly.
    neg_img, neg_lbl = _make_pair_inputs((17, 19), ids=())
    neg_row = _frozen_row(_hex_id(20 + factor), neg_img, neg_lbl, split="validation", group="grp-B")
    neg_entry = tf.write_pair(root, neg_row, cfg, neg_img, neg_lbl)
    assert neg_entry["objects"] == 0
    nx, ny = tf.load_pair(root, neg_entry, cfg)
    assert nx.shape == ((17 + factor - 1) // factor, (19 + factor - 1) // factor)
    assert not ny.any()


def test_write_pair_refuses_test_split_changed_inputs_and_lost_labels(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    cfg = _config(downsample=2, diameter_px=12)
    image, labels = _make_pair_inputs((16, 16), ids=(5,))

    # Test split is strictly refused and writes no file.
    test_id = _hex_id(100)
    test_row = _frozen_row(test_id, image, labels, split="test")
    with pytest.raises(ValueError, match="Test pixels"):
        tf.write_pair(root, test_row, cfg, image, labels)
    assert not (root / f"{test_id}.safetensors").exists()

    # Mutated image pixel, mutated label pixel, wrong shape, wrong object count refused.
    good_id = _hex_id(101)
    good_row = _frozen_row(good_id, image, labels, split="train")
    mutated_img = image.copy()
    mutated_img[0, 0] += 1.0
    with pytest.raises(ValueError, match="changed"):
        tf.write_pair(root, good_row, cfg, mutated_img, labels)

    mutated_lbl = labels.copy()
    mutated_lbl[0, 0] = 5
    with pytest.raises(ValueError, match="changed"):
        tf.write_pair(root, good_row, cfg, image, mutated_lbl)

    bad_count = {**good_row, "objects": 2}
    with pytest.raises(ValueError, match="changed"):
        tf.write_pair(root, bad_count, cfg, image, labels)

    # Lost 1px label under downsample=2 is refused without publishing a file.
    lost_lbl = labels.copy()
    lost_lbl[0, 0] = np.uint32(99)  # row 0, col 0 skipped by factor=2 lattice (1, 3, ...)
    lost_id = _hex_id(102)
    lost_row = _frozen_row(lost_id, image, lost_lbl, split="train")
    with pytest.raises(ValueError, match="loses labels"):
        tf.write_pair(root, lost_row, cfg, image, lost_lbl)
    assert not (root / f"{lost_id}.safetensors").exists()


def test_load_pair_refuses_tampering_swaps_and_invalid_tensor_payloads(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    cfg = _config(downsample=1)
    image, labels = _make_pair_inputs((16, 16), ids=(3,))
    field_id = _hex_id(200)
    entry = tf.write_pair(root, _frozen_row(field_id, image, labels), cfg, image, labels)
    pair_path = root / f"{field_id}.safetensors"

    # 1) Size mismatch refused.
    with pytest.raises(ValueError, match="size"):
        tf.load_pair(root, {**entry, "size": int(entry["size"]) + 1}, cfg)

    # 2) Byte flip with same size refused by SHA-256 check.
    raw = bytearray(pair_path.read_bytes())
    raw[-1] ^= 0xFF
    pair_path.write_bytes(bytes(raw))
    with pytest.raises(ValueError):
        tf.load_pair(root, entry, cfg)

    # 3) Rewritten valid safetensors targeting each identity/grid guard specifically.
    def _forge_and_load(
        tensors: dict[str, np.ndarray],
        *,
        meta_id: str | None = None,
        transform: str = tf.TRANSFORM,
        objects: int = 1,
        match: str,
    ) -> None:
        fid = _hex_id(201 + len(list(root.iterdir())))
        fpath = root / f"{fid}.safetensors"
        sha = write_tensors(
            fpath,
            tensors,
            metadata={"id": fid if meta_id is None else meta_id, "transform": transform},
        )
        forged_row = {
            **entry,
            "id": fid,
            "sha256": sha,
            "size": fpath.stat().st_size,
            "objects": objects,
        }
        with pytest.raises(ValueError, match=match):
            tf.load_pair(root, forged_row, cfg)

    valid_x = np.linspace(0.0, 1.0, 256, dtype=np.float32).reshape(16, 16)
    valid_y = np.zeros((16, 16), dtype=np.int32)
    valid_y[2:6, 2:6] = 3

    _forge_and_load({"image": valid_x, "instances": valid_y}, meta_id=field_id, match="identity")
    _forge_and_load(
        {"image": valid_x, "instances": valid_y}, transform="wrong-transform/v0", match="identity"
    )
    _forge_and_load({"image": valid_x, "instances": valid_y, "extra": valid_x}, match="identity")
    out_of_range = valid_x.copy()
    out_of_range[0, 0] = 1.05
    _forge_and_load({"image": out_of_range, "instances": valid_y}, match="grid or label")
    neg_x = valid_x.copy()
    neg_x[0, 0] = -0.01
    _forge_and_load({"image": neg_x, "instances": valid_y}, match="grid or label")
    _forge_and_load(
        {"image": valid_x.astype(np.float64), "instances": valid_y}, match="grid or label"
    )
    _forge_and_load({"image": valid_x, "instances": valid_y}, objects=2, match="grid or label")
    # Non-finite float payload is rejected before/during read.
    nan_x = valid_x.copy()
    nan_x[1, 1] = np.nan
    with pytest.raises(ValueError):
        write_tensors(
            root / f"{_hex_id(994)}.safetensors",
            {"image": nan_x, "instances": valid_y},
            metadata={"id": _hex_id(994), "transform": tf.TRANSFORM},
        )


def test_make_plan_and_validate_plan_malformed_and_test_or_group_leakage(tmp_path: Path) -> None:
    root = tmp_path.resolve()
    cfg = _config(patch_size=64, batch_size=2, downsample=1)
    split_digest = _hex_id(300, 64)
    base_digest = _hex_id(301, 64)

    img1, lbl1 = _make_pair_inputs((20, 24), ids=(1, 2))
    img2, lbl2 = _make_pair_inputs((20, 24), ids=())  # empty negative in train
    img3, lbl3 = _make_pair_inputs((20, 24), ids=(7,))

    # Unsorted input order; make_plan must sort by id deterministically.
    f_train_pos = tf.write_pair(
        root, _frozen_row("b" * 32, img1, lbl1, split="train", group="g1"), cfg, img1, lbl1
    )
    f_train_neg = tf.write_pair(
        root, _frozen_row("a" * 32, img2, lbl2, split="train", group="g1"), cfg, img2, lbl2
    )
    f_val = tf.write_pair(
        root, _frozen_row("c" * 32, img3, lbl3, split="validation", group="g2"), cfg, img3, lbl3
    )

    plan = tf.make_plan(cfg, split_digest, [f_train_pos, f_val, f_train_neg], base=base_digest)
    assert [row["id"] for row in plan["fields"]] == ["a" * 32, "b" * 32, "c" * 32]
    budget_est = tf.validate_plan(plan, tc.digest(plan))
    assert budget_est["samples_per_epoch"] == 2 * cfg["patches_per_field"]

    # Odd dimensions with downsample=2 validate cleanly against ceil-divided payload grid.
    cfg_down = _config(patch_size=64, batch_size=2, downsample=2, diameter_px=12)
    odd_img, odd_lbl = _make_pair_inputs((17, 21), ids=(1, 2**31 + 5))
    odd_entry = tf.write_pair(
        root,
        _frozen_row("d" * 32, odd_img, odd_lbl, split="train", group="g3"),
        cfg_down,
        odd_img,
        odd_lbl,
    )
    odd_plan = tf.make_plan(cfg_down, split_digest, [odd_entry])
    tf.validate_plan(odd_plan, tc.digest(odd_plan))

    # Digest mismatch catches any mutation after authorization.
    tampered = {**plan, "base": None}
    with pytest.raises(ValueError, match="plan changed"):
        tf.validate_plan(tampered, tc.digest(plan))

    def _expect_invalid(mutated_plan: dict[str, object]) -> None:
        with pytest.raises(ValueError):
            tf.validate_plan(mutated_plan, tc.digest(mutated_plan))

    # Fixed contract field tampering & extra top-level or field metadata.
    _expect_invalid({**plan, "schema": "loci.cell-training/v2"})
    _expect_invalid({**plan, "adapter": "custom/v1"})
    _expect_invalid({**plan, "optimizer": {**tc.OPTIMIZER, "name": "SGD"}})
    _expect_invalid({**plan, "extra": "leak"})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "filename": "raw.tif"}]})

    # Test leakage into plan refused.
    _expect_invalid({**plan, "fields": [f_train_pos, {**f_val, "split": "test"}]})

    # Group leakage across train and validation refused (same group_key in both splits).
    leaked_val = {**f_val, "group_key": f_train_pos["group_key"]}
    _expect_invalid({**plan, "fields": [f_train_pos, leaked_val]})

    # Unsorted fields, duplicate IDs, empty field list, invalid reference, invalid base.
    _expect_invalid({**plan, "fields": [f_val, f_train_pos]})
    _expect_invalid({**plan, "fields": [f_train_pos, dict(f_train_pos)]})
    _expect_invalid({**plan, "fields": []})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "reference": "pseudo"}]})
    _expect_invalid({**plan, "base": "not-a-sha"})

    # All-empty training split refused even when validation has foreground cells.
    _expect_invalid({**plan, "fields": [f_train_neg, f_val]})

    # Payload size, object count, dimension, and pixel-area grid mismatches refused.
    area = 20 * 24
    _expect_invalid({**plan, "fields": [{**f_train_pos, "size": 8 * area}]})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "size": 8 * area + 4097}]})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "objects": area + 1}]})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "height": 7}]})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "width": 10000, "height": 10000}]})
    _expect_invalid({**plan, "fields": [{**f_train_pos, "objects": True}]})


@pytest.mark.skipif(os.name != "nt", reason="Requires native NTFS")
def test_windows_private_plan_replacement_and_junction(tmp_path):
    import _winapi
    import subprocess

    root = tf.directory(tmp_path, "run", create=True)
    plan = root / "plan.json"
    data = {"name": "µ 研究", "epoch": 0}
    tf.save_json(plan, data)
    assert tf.load_json(plan) == data
    with pytest.raises(FileExistsError):
        tf.save_json(root / "PLAN.JSON", {})
    for bad in ("plan.json:stream", "name.", "AUX.json"):
        with pytest.raises(ValueError):
            tf.save_json(root / bad, {}, replace=True)
        with pytest.raises(ValueError):
            tf.load_json(root / bad)
    alias = tmp_path / "alias"
    _winapi.CreateJunction(str(root), str(alias))
    with pytest.raises((ValueError, OSError)):
        tf.directory(alias, "redirected", create=True)
    linked = tmp_path / "linked"
    linked.hardlink_to(plan)
    with pytest.raises(ValueError):
        tf.save_json(plan, {}, replace=True)
    assert linked.samefile(plan)
    linked.unlink()
    assert tf.load_json(plan) == data
    tf.save_json(plan, {"epoch": 1}, replace=True)
    assert tf.load_json(plan) == {"epoch": 1}
    assert list(root.iterdir()) == [plan]

    shared = tmp_path / "shared"
    shared.mkdir()
    subprocess.run(["icacls", str(shared), "/grant", "*S-1-1-0:(W)"], check=True)
    with pytest.raises(ValueError, match="privately writable"):
        tf.save_json(shared / "plan.json", data)
    assert not list(shared.iterdir())


@pytest.mark.skipif(os.name != "nt", reason="NTFS reader and writer sharing")
@pytest.mark.parametrize("outcome", ["released", "held", "replaced"])
def test_windows_progress_publish_during_supervisor_read(tmp_path, monkeypatch, outcome):
    from contextlib import ExitStack
    from types import SimpleNamespace

    from loci_engine import windows_files as files

    root = tf.directory(tmp_path, "run", create=True)
    path = root / "progress.json"
    tf.save_json(path, {"epoch": 1})
    waits = []
    with ExitStack() as reader:
        fd, size, verify = reader.enter_context(tf._windows_input(path))

        def reader_tick(delay):
            # Only reached after the actual rename encountered the reader.
            waits.append(delay)
            if outcome == "held":
                return
            assert os.read(fd, size) == b'{"epoch":1}'
            verify()
            reader.close()
            if outcome == "replaced":
                tf.save_json(path, {"epoch": 99}, replace=True)

        monkeypatch.setattr(files, "time", SimpleNamespace(sleep=reader_tick))
        if outcome == "held":
            with pytest.raises(OSError) as caught:
                tf.save_json(path, {"epoch": 2}, replace=True)
            assert caught.value.winerror in (5, 32)
            verify()
        elif outcome == "replaced":
            with pytest.raises(ValueError, match="destination changed"):
                tf.save_json(path, {"epoch": 2}, replace=True)
        else:
            tf.save_json(path, {"epoch": 2}, replace=True)
    assert waits and sum(waits) < 0.3
    assert list(root.iterdir()) == [path]
    assert tf.load_json(path) == {"epoch": {"held": 1, "released": 2, "replaced": 99}[outcome]}

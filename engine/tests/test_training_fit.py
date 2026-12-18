"""Real optimization and interruption using tiny, constructed instance grids."""

from __future__ import annotations

import os
import shutil
from pathlib import Path

import numpy as np
import pytest

from loci_engine.training_checkpoint import exclusive_run, load_weights, restore
from loci_engine.training_config import DEFAULTS, LEGACY_SAMPLER, OPTIMIZER, SAMPLER, digest
from loci_engine.training_files import load_json, make_plan, save_json, write_pair
from loci_engine.training_fit import _AdamW, fit
from loci_engine.training_pixels import pixel_hash

torch = pytest.importorskip("torch")
if torch.__version__.split("+")[0] != "2.13.0":
    pytest.skip("Requires optional pinned training worker", allow_module_level=True)


def tiny_plan(root, *, base=None, validation=True, sampler=SAMPLER, reverse_ids=False, **options):
    root.mkdir(mode=0o700)
    config = {
        **DEFAULTS,
        "patch_size": 64,
        "diameter_px": 14,
        "batch_size": 2,
        "patches_per_field": 3,
        "epochs": 3,
        "patience": 0,
        **options,
    }
    fields = []
    y, x = np.indices((74, 87))
    for i, split in enumerate(["train", "train"] + (["validation"] if validation else [])):
        labels = np.zeros(x.shape, np.uint32)
        for k in range(4):
            labels[(x - 14 - 18 * k) ** 2 + (y - 12 - 15 * k - 2 * i) ** 2 <= 49] = k + 1
        image = (
            500 + (labels > 0) * 200 + np.random.default_rng(i).integers(0, 20, x.shape)
        ).astype(np.uint16)
        row = {
            "id": f"{(7 - i if reverse_ids else i):032x}",
            "group": str(i),
            "split": split,
            "reference": "reviewed",
            "height": len(y),
            "width": len(x[0]),
            "objects": 4,
            "image_sha256": pixel_hash(image),
            "labels_sha256": pixel_hash(labels),
        }
        fields.append(write_pair(root, row, config, image, labels))
    plan = make_plan(
        config, digest(["fixed split", validation]), fields, base=base, sampler=sampler
    )
    save_json(root / "plan.json", plan)
    return plan


def work(path: Path):
    path.mkdir()
    return path


def test_reimported_pixels_preserve_draw_order_but_not_study_bindings(tmp_path):
    def train(name, sampler, reverse=False):
        source = tmp_path / name
        plan = tiny_plan(source, sampler=sampler, reverse_ids=reverse, epochs=2)
        out = work(tmp_path / (name + "-out"))
        result = fit(source, out, digest(plan))
        weights, header = load_weights(
            out / "weights.safetensors", result["model"]["sha256"], "compact"
        )
        assert header["plan_sha256"] == result["plan_sha256"] == digest(plan)
        return result, weights

    first, a = train("first", SAMPLER)
    second, b = train("second", SAMPLER, True)
    assert first["plan_sha256"] != second["plan_sha256"]
    assert first["model"]["sha256"] != second["model"]["sha256"]
    assert first["curve"] == second["curve"]
    assert a.keys() == b.keys()
    for key in a:
        np.testing.assert_array_equal(a[key], b[key])
    # The old sampler genuinely did depend on the unrelated study-local IDs.
    legacy, _ = train("legacy", LEGACY_SAMPLER)
    changed, _ = train("legacy-reordered", LEGACY_SAMPLER, True)
    assert legacy["curve"] != changed["curve"]


def test_resume_and_rollback_never_mix_optimizers(tmp_path):
    root = tmp_path.resolve()
    plan = tiny_plan(root / "input")
    reference = fit(root / "input", work(root / "normal"), digest(plan))
    assert reference["steps"] == 9

    def cancel(event):
        if event["epoch"] == 2 and event["stage"] == "training" and event["examples"] >= 4:
            raise InterruptedError()

    out = work(root / "out")
    with pytest.raises(InterruptedError):
        fit(root / "input", out, digest(plan), progress=cancel)
    assert not (out / "weights.safetensors").exists()
    assert load_json(out / "last.json")["state"]["steps"] == 3
    with pytest.raises(ValueError, match="explicitly"):
        fit(root / "input", out, digest(plan))
    result = fit(root / "input", out, digest(plan), resume=True)
    assert result == reference == fit(root / "input", out, digest(plan), resume=True)
    assert (out / "weights.safetensors").read_bytes() == (
        root / "normal" / "weights.safetensors"
    ).read_bytes()
    assert len(list(out.glob("checkpoint-*"))) == 1
    assert result["selection"] == "minimum_validation_loss"
    assert all(item["validation_loss"] is not None for item in result["curve"])
    assert (
        result["model"]["epoch"]
        == min(result["curve"], key=lambda r: r["validation_loss"])["epoch"]
    )
    arrays, header = load_weights(out / "weights.safetensors", result["model"]["sha256"], "compact")
    assert len(arrays) == 63 and header["plan_sha256"] == digest(plan)


def test_adapt_weights_and_preserve_parent(tmp_path):
    root = tmp_path.resolve()
    parent = tiny_plan(root / "first", validation=False, epochs=1)
    result = fit(root / "first", work(root / "original"), digest(parent))
    sha = result["model"]["sha256"]
    assert result["selection"] == "final_epoch"
    assert result["curve"][0]["validation_loss"] is None
    second = tiny_plan(root / "child", base=sha, validation=False, epochs=1)
    original = root / "original" / "weights.safetensors"
    shutil.copyfile(original, root / "child" / "base.safetensors")
    result2 = fit(root / "child", work(root / "new"), digest(second))
    model1, _ = load_weights(original, sha, "compact")
    model2, _ = load_weights(
        root / "new" / "weights.safetensors", result2["model"]["sha256"], "compact"
    )
    assert result2["curve"][0]["train_loss"] != result["curve"][0]["train_loss"]
    assert all(not np.array_equal(model1[k], model2[k]) for k in model1)
    with pytest.raises(ValueError):
        load_weights(original, sha, "large")


@pytest.mark.parametrize(
    "corrupt", ["tensor", "runtime", "curve", "plan", "weights", "unexpected", "pair"]
)
def test_fail_closed_on_resume(tmp_path, corrupt):
    root = tmp_path.resolve()
    plan = tiny_plan(root / "input", epochs=1)
    out = work(root / "out")
    result = fit(root / "input", out, digest(plan))
    last = load_json(out / "last.json")
    if corrupt == "plan":
        plan["config"]["seed"] += 1
        save_json(root / "input" / "plan.json", plan, replace=True)
    if corrupt in ("runtime", "curve", "unexpected"):
        if corrupt == "runtime":
            last["state"]["runtime_sha256"] = digest("other")
        if corrupt == "curve":
            last["state"]["curve"][0]["train_loss"] += 0.5
        if corrupt == "unexpected":
            last["state"]["best_epoch"] = True
        save_json(out / "last.json", last, replace=True)
        with pytest.raises(ValueError):
            restore(out, plan, result["runtime"], result["estimate"]["steps_per_epoch"])
    if corrupt in ("tensor", "weights", "pair"):
        if corrupt == "tensor":
            path = next(out.glob("checkpoint-*"))
        elif corrupt == "weights":
            path = out / "weights.safetensors"
        else:
            path = next((root / "input").glob("*.safetensors"))
        with path.open("r+b") as stream:
            stream.seek(-1, os.SEEK_END)
            value = stream.read(1)
            stream.seek(-1, os.SEEK_END)
            stream.write(bytes([value[0] ^ 1]))
    with pytest.raises(ValueError):
        fit(root / "input", out, digest(plan), resume=True)
    assert result == load_json(out / "complete.json")


def test_cancel_after_checkpoint_readback(tmp_path):
    root = tmp_path.resolve()
    plan = tiny_plan(root / "input", epochs=2)
    out = work(root / "out")

    def check():
        if len(list(out.glob("checkpoint-*"))) >= 2:
            raise InterruptedError()

    with pytest.raises(InterruptedError):
        fit(root / "input", out, digest(plan), check=check)
    assert len(list(out.glob("checkpoint-*"))) == 1
    assert len(load_json(out / "last.json")["state"]["curve"]) == 1
    assert fit(root / "input", out, digest(plan), resume=True)["steps"] == 6


def test_exclusive_writer(tmp_path):
    with (
        exclusive_run(tmp_path.resolve()),
        pytest.raises(ValueError, match="already running"),
        exclusive_run(tmp_path.resolve()),
    ):
        pytest.fail("Two writers acquired the same lock")


def test_explicit_adamw_matches_torch():
    torch.manual_seed(401)
    ref = torch.nn.Linear(18, 10)
    native = torch.nn.Linear(18, 10)
    native.load_state_dict(ref.state_dict())
    optimizer = torch.optim.AdamW(
        ref.parameters(),
        lr=0.002,
        weight_decay=OPTIMIZER["weight_decay"],
        betas=tuple(OPTIMIZER["betas"]),
        eps=OPTIMIZER["eps"],
        fused=False,
        foreach=False,
    )
    actual = _AdamW(native, 0.002)
    for _ in range(11):
        for a, b in zip(ref.parameters(), native.parameters(), strict=True):
            a.grad = torch.randn_like(a) * 3.0
            b.grad = a.grad.clone()
        torch.nn.utils.clip_grad_norm_(
            ref.parameters(), OPTIMIZER["clip_norm"], error_if_nonfinite=True, foreach=False
        )
        optimizer.step()
        actual.step()
        for key, p in ref.named_parameters():
            torch.testing.assert_close(p, actual.parameters[key], rtol=0, atol=0)
            torch.testing.assert_close(
                optimizer.state[p]["exp_avg"], actual.moment[key], rtol=0, atol=0
            )
            torch.testing.assert_close(
                optimizer.state[p]["exp_avg_sq"], actual.variance[key], rtol=0, atol=0
            )


@pytest.mark.skipif(os.name != "posix", reason="Linux network filesystem")
def test_nfs_no_rename_exclusion_falls_back_to_link(monkeypatch, tmp_path):
    import ctypes
    import errno

    from loci_engine import training_tensors

    def unsupported(*args):
        ctypes.set_errno(errno.EINVAL)
        return -1

    monkeypatch.setattr(training_tensors, "_NATIVE_RENAME", (unsupported, 1))
    root = tmp_path.resolve()
    plan = tiny_plan(root / "input", epochs=1)
    out = work(root / "out")
    fit(root / "input", out, digest(plan))
    with pytest.raises(FileExistsError):
        save_json(out / "last.json", {})
    assert (out / "weights.safetensors").stat().st_nlink == 1


def test_windows_cpsam_thread_policy_is_exact_and_recorded(monkeypatch):
    from types import SimpleNamespace

    import scipy
    import skimage

    from loci_engine import training_fit as trainer
    from loci_engine.training_config import CPSAM, training_threads
    from loci_engine.training_runs import _runtime

    config = {**DEFAULTS, "architecture": CPSAM}
    # Resolve optional dependencies before substituting the reported platform.
    assert scipy.__version__ and skimage.__version__
    original = torch.get_num_threads()
    random_state = torch.get_rng_state()
    try:
        monkeypatch.setattr(trainer, "sys", SimpleNamespace(platform="win32"))
        monkeypatch.setattr(trainer.platform, "machine", lambda: "AMD64")
        monkeypatch.setattr(torch, "__version__", "2.13.0+cpu")
        report = trainer._initialize(config)
        assert torch.get_num_threads() == report["threads"] == 4
        _runtime(report, config)
        assert trainer._initialize(config, previous_threads=4) == report
        legacy = trainer._initialize(config, previous_threads=1)
        assert legacy == {**report, "threads": 1}
        _runtime(legacy, config)
        # A malformed checkpoint can never choose an arbitrary thread count.
        assert trainer._initialize(config, previous_threads=900)["threads"] == 4
        for changed in (
            {"machine": "arm64"},
            {"platform": "linux"},
            {"torch": "2.13.0+cu130"},
            {"threads": 3},
            {"threads": True},
        ):
            with pytest.raises(ValueError):
                _runtime({**report, **changed}, config)
        for changed in ({"architecture": "compact"}, {"architecture": "large"}, {"device": "cuda"}):
            with pytest.raises(ValueError):
                _runtime(report, {**config, **changed})
            assert training_threads({**config, **changed}, "win32", "AMD64", "2.13.0+cpu") == 1
        assert training_threads(config, "darwin", "arm64", "2.13.0") == 1
    finally:
        torch.set_num_threads(original)
        torch.set_rng_state(random_state)

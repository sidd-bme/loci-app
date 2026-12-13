"""Exercise the fixed private-adaptation contract without a download or an accelerator."""

from __future__ import annotations

import uuid
from types import SimpleNamespace

import numpy as np
import pytest
import test_research_training as study
import test_training_remote as remote_study

from loci_engine import agent_training
from loci_engine import training_cpsam_comparison as compare
from loci_engine import training_cpsam_data as data
from loci_engine import training_runs as runs
from loci_engine.remote_compute import CommandResult, RemoteComputeClient, RemoteComputeError
from loci_engine.training_checkpoint import load_weights, selected_weights
from loci_engine.training_config import (
    ADAPTER,
    CPSAM,
    DEFAULTS,
    digest,
    pretrained_contract,
    settings,
)
from loci_engine.training_files import make_plan, validate_plan
from loci_engine.training_pixels import infer, normalize, tiled_logits

bench = study.bench
target = remote_study.target


def config(**kw):
    return {
        **DEFAULTS,
        "architecture": CPSAM,
        "patch_size": 256,
        "working_bytes": 4 * 1024**3,
        "pretrained": pretrained_contract(),
        **kw,
    }


def test_opt_in_binds_base_parameters_and_export_boundary(bench, tmp_path, monkeypatch):
    library = bench.execute("training_library", {})
    assert library["pretrained"] == pretrained_contract()
    assert library["architectures"] == ["compact", "large", CPSAM]
    assert library["defaults"]["architecture"] == "compact"
    example = study.field(bench, tmp_path, 1)
    dataset = bench.execute(
        "training_freeze", study.examples(example, rights={**study.RIGHTS, "export_weights": True})
    )["dataset"]
    spec = {
        "config": config(),
        "dataset_id": dataset["id"],
        "dataset_sha256": dataset["digest"],
        "target": None,
        "base_model_id": None,
    }
    plan = bench.execute("training_plan", spec)
    with pytest.raises(ValueError, match="each new round"):
        bench.execute("training_plan", {**spec, "base_model_id": "a" * 32})
    assert plan["adapter"] == data.ADAPTER and plan["layers"] == data.LAYERS
    assert plan["rights"]["export_weights"] is False
    assert (
        plan["estimate"]["parameters"] == sum(np.prod(s) for s in data.TRAINABLE.values()) == 918784
    )
    assert plan["estimate"]["peak_estimate_bytes"] > data.ORIGINAL.size_bytes
    assert (
        plan["base_sha256"] is None
        and plan["spec"]["config"]["pretrained"]["sha256"] == data.ORIGINAL.sha256
    )
    assert agent_training._view(plan)["starting_weights"] == "cellpose-sam"
    assert "patch_size" not in agent_training._adjustable(plan)
    assert "learning_rate" in agent_training._adjustable(plan)
    with pytest.raises(ValueError, match="listed training options"):
        agent_training._candidate(bench, plan, {"patch_size": 256})
    with pytest.raises(ValueError):
        agent_training._candidate(bench, plan, {"patch_size": 128})
    with pytest.raises(ValueError):
        agent_training._candidate(bench, plan, {"pretrained": None})
    proposal = agent_training._candidate(bench, plan, {"learning_rate": 0.00005})
    assert proposal["authorization_sha256"] != plan["authorization_sha256"]
    assert proposal["spec"]["config"]["pretrained"] == library["pretrained"]
    checked = []

    def original(*, verify_only, check):
        assert verify_only
        checked.append(True)
        raise ValueError("Missing original")

    monkeypatch.setattr(data, "original", original)
    request = {
        "run_id": uuid.uuid4().hex,
        "spec": spec,
        "authorization_sha256": plan["authorization_sha256"],
        "train": True,
        "transfer": False,
        "retrieve": False,
    }
    with pytest.raises(ValueError, match="Missing original"):
        study.start(bench, request)
    assert len(checked) == 1 and not bench.project.documents(runs.RUN)
    assert not (bench.project.root / "training-v1" / request["run_id"]).exists()


def test_invalid_pins_and_mixed_profiles_are_refused():
    ok = config()
    assert settings(ok) == ok
    bad = [
        {**DEFAULTS, "pretrained": ok["pretrained"]},
        config(patch_size=128),
        config(patch_size=256.0),
        config(pretrained=None),
        {k: v for k, v in ok.items() if k != "pretrained"},
    ]
    for key, value in {
        "sha256": "a" * 64,
        "profile": "newer",
        "bytes": float(data.ORIGINAL.size_bytes),
        "trainable": "encoder",
        "fixed": "none",
        "use": "publish",
        "path": "model.bin",
    }.items():
        bad.append(config(pretrained={**ok["pretrained"], key: value}))
    for spec in bad:
        with pytest.raises(ValueError):
            settings(spec)


def test_training_uses_private_readout_only_and_binds_adapter(tmp_path):
    cfg = config()
    fields = [
        {
            "id": "c" * 32,
            "height": 128,
            "width": 64,
            "split": "train",
            "reference": "reviewed",
            "objects": 3,
            "size": 128 * 64 * 8 + 256,
            "group_key": "2" * 64,
            "sha256": "1" * 64,
        }
    ]
    with pytest.raises(ValueError, match="original"):
        make_plan(cfg, "e" * 64, fields, base="f" * 64)
    batch = make_plan(cfg, "e" * 64, fields)
    assert batch["adapter"] == data.ADAPTER and batch["base"] is None
    altered = {**batch, "adapter": ADAPTER}
    with pytest.raises(ValueError):
        validate_plan(altered, digest(altered))
    arrays = {k: np.zeros(s, np.float32) for k, s in data.TRAINABLE.items()}
    state = {
        "plan_sha256": digest(batch),
        "runtime_sha256": "a" * 64,
        "architecture": CPSAM,
        "best_epoch": 2,
    }
    meta = selected_weights(tmp_path, state, arrays)
    assert meta["bytes"] < 4 * 1024**2
    loaded, header = load_weights(tmp_path / "weights.safetensors", meta["sha256"], CPSAM)
    assert set(loaded) == set(data.TRAINABLE) and header["adapter"] == data.ADAPTER
    assert selected_weights(tmp_path, state, arrays) == meta
    with pytest.raises(ValueError):
        load_weights(tmp_path / "weights.safetensors", meta["sha256"], "large")
    with pytest.raises(ValueError):
        selected_weights(tmp_path, state, {**arrays, "encoder.pos_embed": np.zeros(1, np.float32)})


def test_verified_target_probe_is_fixed_and_does_not_disclose_detail():
    calls = []

    def ssh(command, **kw):
        calls.append((command, kw))
        return CommandResult(0, data.ORIGINAL.sha256 + "\n", "")

    stub = SimpleNamespace(
        _require_tested_connection=lambda: calls.append("checked"),
        _verify_managed_worker=lambda: calls.append("managed"),
        profile=SimpleNamespace(runtime_python="fixed-python"),
        _ssh=ssh,
    )
    probe = RemoteComputeClient.check_training_base
    with pytest.raises(RemoteComputeError):
        probe(stub, "bad")
    assert not calls
    probe(stub, data.ORIGINAL.sha256)
    assert calls[:2] == ["checked", "managed"]
    args, kw = calls[-1]
    assert args[:4] == ("fixed-python", "-I", "-B", "-c")
    assert "remote_checkpoint()" in args[-1] and "verify_only=True" in args[-1]
    assert "torch" not in args[-1] and kw["output_limit"] == 8192
    for result in [
        CommandResult(1, data.ORIGINAL.sha256, ""),
        CommandResult(0, "untrusted", "private"),
    ]:
        stub._ssh = lambda *a, response=result, **kw: response
        with pytest.raises(RemoteComputeError, match="No images sent") as err:
            probe(stub, data.ORIGINAL.sha256)
        assert "private" not in str(err.value)


def test_wrong_target_base_stops_before_upload(target, monkeypatch):
    wb, request, client, _ = target
    request["spec"]["config"] = config()
    plan = wb.execute("training_plan", request["spec"])
    request["authorization_sha256"] = plan["authorization_sha256"]
    checks = []
    monkeypatch.setattr(data, "original", lambda **kw: checks.append("local"))

    def stop(pin):
        checks.append(pin)
        raise RemoteComputeError("Original is missing")

    monkeypatch.setattr(client, "check_training_base", stop, raising=False)
    monkeypatch.setattr(client, "stage", lambda *a, **kw: pytest.fail("must not upload"))
    monkeypatch.setattr(client, "submit", lambda *a, **kw: pytest.fail("must not submit"))
    with pytest.raises(RemoteComputeError, match="Original is missing"):
        study.start(wb, request)
    assert checks == ["local", data.ORIGINAL.sha256]


def test_initial_readout_has_correct_foreground_boundary_and_vector_order():
    arrays = {k: np.zeros(s, np.float32) for k, s in data.NECK.items()}
    for key, shape in [("out.weight", (192, 256, 1, 1)), ("out.bias", (192,))]:
        arrays[key] = np.repeat(np.array([20, 15, 7], np.float32), 64).reshape(
            (192,) + (1,) * (len(shape) - 1)
        ) * np.ones(shape, np.float32)
    result = compare.initial(arrays)
    assert {k: v.shape for k, v in result.items()} == data.TRAINABLE
    assert result["out.bias"][::64].tolist() == [7, -2, 3, 4]
    assert result["out.weight"][::64, 0, 0, 0].tolist() == [7, 0, 3, 4]


@pytest.mark.parametrize("reduction", [1, 2])
def test_comparison_reuses_only_identical_input_grids(monkeypatch, reduction):
    cfg = config(downsample=reduction, diameter_px=28)
    monkeypatch.setattr(compare, "initial", lambda _: 6)
    image = np.random.default_rng(22).random((261, 289)).astype(np.float32)
    calls = []
    token = object()
    monkeypatch.setattr(compare, "original", lambda **kw: token)

    def output(tile, bias):
        return np.concatenate(
            (tile * 10 - bias, np.zeros_like(tile) - 2, np.zeros_like(tile), np.zeros_like(tile)),
            axis=1,
        )

    def build(source, weights, *, reference=None, check=None):
        assert source is token

        def predict(tile):
            calls.append((weights, reference))
            out = output(tile, weights)
            return np.concatenate((out, output(tile, reference)), axis=1) if reference else out

        return predict

    monkeypatch.setattr(compare, "create_predictor", build)
    fitted, ref = compare.pair(cfg, 5, None)(image, None)
    assert calls == [(5, 6)] * (4 if reduction == 1 else 1)
    assert np.array_equal(fitted, infer(image, cfg, lambda x: output(x, 5)))
    assert np.array_equal(ref, infer(image, cfg, lambda x: output(x, 6)))
    for paired in (True, False):
        with pytest.raises(ValueError, match="prediction tensor"):
            tiled_logits(
                normalize(image, 1),
                256,
                lambda x, flag=paired: np.zeros((1, 4 if flag else 8, 256, 256), np.float32),
                paired=paired,
            )


def test_prediction_allowance_is_for_local_cpu():
    from loci_engine import training_models

    cfg = dict(DEFAULTS, architecture=CPSAM, pretrained=pretrained_contract(), patch_size=256)
    local = training_models._require_inference_budget(cfg, (256, 256), 2048 * 1024**2)
    trained = training_models._require_inference_budget(
        dict(cfg, device="cuda"), (256, 256), 2048 * 1024**2
    )
    assert trained == local
    assert 1280 * 1024**2 < local <= 2048 * 1024**2
    with pytest.raises(ValueError, match=r"estimated [0-9]+ MiB"):
        training_models._require_inference_budget(cfg, (256, 256), local - 1)


def test_adapted_result_needs_exact_private_and_original_grants():
    from loci_engine.agent_policy import AgentPolicy
    from loci_engine.agent_study import _require_private_model

    private = dict(id="2" * 32, sha256="a" * 64)
    binding = dict(
        model_id=private["id"],
        weights_sha256=private["sha256"],
        adapter=data.ADAPTER,
        pretrained=pretrained_contract(),
    )
    provenance = dict(model=private, cell_model=binding)
    pinned = (data.ORIGINAL.artifact_id, data.ORIGINAL.sha256)
    child = (private["id"], private["sha256"])
    grants = set()
    policy = SimpleNamespace(model_packages=grants)
    policy.require_model = lambda model: AgentPolicy.require_model(policy, model)
    for allowed in [(), (child,), (pinned,)]:
        grants.clear()
        grants.update(allowed)
        with pytest.raises(PermissionError):
            _require_private_model(policy, provenance)
    grants.update([child, pinned])
    _require_private_model(policy, provenance)
    for override in [
        dict(pretrained={**pretrained_contract(), "sha256": "0" * 64}),
        dict(adapter=ADAPTER),
        dict(adapter="unknown"),
        dict(pretrained=None),
        dict(weights_sha256="b" * 64),
    ]:
        with pytest.raises(PermissionError):
            _require_private_model(policy, dict(provenance, cell_model={**binding, **override}))
    grants.remove(pinned)
    binding["adapter"] = ADAPTER
    del binding["pretrained"]
    _require_private_model(policy, provenance)


def test_frozen_inference_receipt_binds_runtime_and_transform():
    from loci_engine.training_models import transfer_identity

    assert transfer_identity(DEFAULTS) == {}
    with pytest.raises(ValueError, match="checkpoint changed"):
        transfer_identity(config(pretrained={"sha256": "0" * 64}))
    onnx = pytest.importorskip("onnx")
    runtime = pytest.importorskip("onnxruntime")
    receipt = transfer_identity(config(downsample=2, diameter_px=42))
    assert receipt["pretrained"] == pretrained_contract()
    assert receipt["inference"] == {
        "provider": "CPUExecutionProvider",
        "onnx": onnx.__version__,
        "onnxruntime": runtime.__version__,
        "opset": 20,
        "intra_threads": 4,
        "patch_size": 256,
        "downsample": 2,
        "diameter_px": 42,
    }


def test_worker_memory_reports_current_process_bytes():
    from loci_engine.training_fit import _memory

    counters = _memory("cpu")
    assert counters["peak_cuda_bytes"] is None
    assert 1024**2 < counters["peak_rss_bytes"] < 2**53


def test_local_original_status_is_explicit_exact_and_device_free(bench, tmp_path, monkeypatch):
    from loci_engine import cellpose_backend

    def forbidden(*_args, **_kwargs):
        pytest.fail("A file check must not probe a GPU or import Cellpose")

    home = tmp_path / "local-only"
    checkpoint = home / "cpsam"
    monkeypatch.setattr(cellpose_backend, "_runtime_diagnostics", forbidden)
    monkeypatch.setattr(data, "managed_model_path", lambda profile: checkpoint)
    with pytest.raises(ValueError):
        bench.execute("training_original", {"path": "external"})
    expected = {"profile": pretrained_contract(), "state": "missing"}
    assert bench.execute("training_original", {}) == expected
    home.mkdir()
    checkpoint.write_bytes(b"unverified")
    assert bench.execute("training_original", {}) == {**expected, "state": "invalid"}

    def verified(*, check, verify_only):
        assert verify_only is True
        if check:
            check()

    monkeypatch.setattr(data, "original", verified)
    assert bench.execute("training_original", {}) == {**expected, "state": "verified"}

    def cancel():
        raise InterruptedError

    with pytest.raises(InterruptedError):
        data.original_status(check=cancel)

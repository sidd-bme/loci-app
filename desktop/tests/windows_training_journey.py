"""Opt-in Windows x64 study training QA on one synthetic, scripted-review field.

Use --device cpu or --device cuda --cuda-model-home <provisioned QA models>.
No setup, download, transfer or export. A prediction on the same training
field tests persistence only. It provides no independent accuracy evidence.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import uuid
from pathlib import Path

import numpy as np
import tifffile
from windows_onnx_journey import (
    WorkerRunner,
    _resolve_absent_qa_root,
    build_isolated_worker_env,
    canonical_json,
    require,
    sha256_bytes,
    sha256_file,
)

REPO = Path(__file__).resolve().parents[2]
SELECTION = dict(level=0, t=0, z=0, c=0, x=4, y=2, width=151, height=111)
MEASURE = dict(measurement_channels=[0], working_bytes=512 * 1024**2)
RIGHTS = dict(
    private_training=True,
    remote_training=False,
    export_weights=False,
    basis="Generated field for isolated local QA",
)
EPOCHS = 2


def digest(record):
    return sha256_bytes(canonical_json(record).encode())


class Study:
    """Each RPC starts a new worker process, including every read after training."""

    def __init__(self, runner, path):
        self.runner = runner
        self.path = path

    def execute(self, operation, **request):
        return self.runner.rpc(
            "research_execute",
            dict(project=str(self.path), operation=operation, request=request),
        )

    def task(self, operation, *, trainer=None, **request):
        submission = dict(project=str(self.path), operation=operation, request_key=uuid.uuid4().hex)
        if operation == "training_start":
            self.runner.rpc(
                "research_submit",
                dict(**submission, request={**request, "train": False}),
                expect_error_type="ValueError",
                expect_error="Approve this exact training budget",
            )
        job = self.runner.rpc("research_submit", dict(**submission, request=request))
        result = (trainer or self.runner).rpc(
            "research_run", dict(project=str(self.path), job_id=job["id"])
        )
        require(
            job["state"] == "queued"
            and result["job"]["id"] == job["id"]
            and result["job"]["state"] == "succeeded",
            f"{operation} did not complete the submitted job",
        )
        return result


def reviewed_field(study, path):
    y, x = np.indices((118, 164))
    disks = (
        np.minimum.reduce(
            [(y - cy) ** 2 + (x - cx) ** 2 for cy, cx in [(42, 45), (78, 118), (33, 94)]]
        )
        < 14**2
    )
    noise = np.random.default_rng(112).integers(0, 150, y.shape)
    image = (27000 + noise - 16000 * disks).astype("<u2")
    with path.open("xb") as stream:
        tifffile.imwrite(stream, image, photometric="minisblack")
    sha = sha256_file(path)
    project = str(study.path)
    (source,) = study.runner.rpc(
        "research_import",
        dict(project=project, paths=[str(path)], kind="files", include_import_receipt=True),
    )["imported_sources"]
    require(source["sha256"] == sha, "Imported TIFF hash changed")
    result = study.task(
        "run_recipe",
        source_id=source["id"],
        selection=SELECTION,
        recipe=dict(
            segmentation=dict(
                method="transmitted_light",
                modality="brightfield",
                polarity="dark",
                diameter_px=28,
                sensitivity=0,
                exclude_border=False,
                add_seeds=[],
                remove_seeds=[],
            ),
            **MEASURE,
        ),
    )["result"]
    require(result["object_count"] == 3, "Expected three native objects before review")
    binding = dict(result_id=result["id"], revision_hash=result["revision_hash"])
    study.runner.rpc("research_review", dict(project=project, disposition="reviewed", **binding))
    preview = study.execute("training_field", **binding)
    field = preview["field"]
    require(
        preview["human_reviewed"] is True
        and field["id"] == result["id"]
        and field["revision_hash"] == binding["revision_hash"]
        and field["source_id"] == source["id"]
        and field["source_sha256"] == sha
        and field["objects"] == 3
        and field["selection"] == SELECTION
        and field["image_sha256"]
        == sha256_bytes(b"<u2:(111, 151)" + image[2:113, 4:155].tobytes()),
        "Reviewed training field differs from the synthetic crop or revision",
    )
    return field


def verify_device(device, runtime, peak, *, platform=sys.platform):
    require(runtime["device"] == device, "Training device changed")
    require(
        runtime["platform"] == platform
        and runtime["deterministic"] is True
        and runtime["threads"] == 1,
        "Training platform or deterministic settings changed",
    )
    if device == "cuda" or platform == "win32":
        require(
            runtime["platform"] == "win32" and runtime["machine"].lower() in ("amd64", "x86_64"),
            "Expected Windows x64",
        )
    if device == "cuda":
        require(
            runtime["torch"] == "2.13.0+cu130"
            and runtime["python"] == "3.12.13"
            and runtime["cuda"] == "13.0"
            and runtime["cuda_work_space"] == ":4096:8"
            and runtime["accelerator"]
            and type(runtime["cudnn"]) is int
            and runtime["cudnn"] > 0
            and type(peak) is int
            and peak > 0,
            "Missing pinned CUDA runtime or GPU allocation evidence",
        )
    else:
        require(
            device == "cpu"
            and (platform != "win32" or runtime["torch"] == "2.13.0+cpu")
            and all(runtime[k] is None for k in ("cuda", "cudnn", "accelerator", "cuda_work_space"))
            and peak is None,
            "Unexpected CPU training runtime or GPU allocation",
        )


def verify_fit(study, run_id, plan, fit):
    status = study.execute("training_status", run_id=run_id)
    progress = status["progress"]
    receipt = fit["receipt"]
    result = receipt["result"]
    curve = result["curve"]
    require(
        status["id"] == receipt["run_id"] == run_id
        and status["plan"] == plan
        and status["receipt"] == receipt
        and receipt["digest"] == digest({k: v for k, v in receipt.items() if k != "digest"})
        and status["job"]["id"] == fit["job"]["id"]
        and status["job"]["state"] == "succeeded"
        and status["job"]["progress"] == 1
        and status["error"] is None
        and status["remote"] is None
        and progress["stage"] == "finished"
        and progress["epoch"] == progress["epochs"] == EPOCHS
        and progress["checkpoint_epoch"] == status["checkpoint_epoch"] == EPOCHS
        and progress["best_epoch"] == result["model"]["epoch"] == EPOCHS
        and result["steps"] == len(curve) == EPOCHS
        and [row["epoch"] for row in curve] == list(range(1, EPOCHS + 1))
        and all(row["validation_loss"] is None and row["train_loss"] >= 0 for row in curve)
        and progress["last"] == curve[-1]
        and status["curve"] == curve,
        "Cold training status, progress, receipt or loss history mismatch",
    )
    verify_device(plan["spec"]["config"]["device"], result["runtime"], progress["peak_cuda_bytes"])
    root = study.path / "training-v1" / run_id
    output = root / "output"
    worker = json.loads((root / "worker-plan.json").read_bytes())
    last = json.loads((output / "last.json").read_bytes())
    require(re.fullmatch("[a-f0-9]{32}", last["key"]), "Invalid checkpoint ID")
    checkpoint = output / f"checkpoint-{last['key']}.safetensors"
    weights = output / "weights.safetensors"
    require(
        not (root / "inputs").exists()
        and worker["config"] == plan["spec"]["config"]
        and worker["split_digest"] == plan["split_sha256"]
        and digest(worker) == progress["plan_sha256"] == result["plan_sha256"]
        and digest(result["runtime"]) == result["runtime_sha256"]
        and json.loads((output / "complete.json").read_bytes()) == result
        and last["state"]["steps"] == result["steps"]
        and last["state"]["curve"] == curve
        and last["sha256"] == result["checkpoint_sha256"] == sha256_file(checkpoint)
        and weights.stat().st_size == result["model"]["bytes"] > 0
        and sha256_file(weights) == result["model"]["sha256"],
        "Training staging, checkpoint or selected weights failed independent readback",
    )
    return progress


def keep_and_predict(study, field, run_id, weights):
    review = study.task(
        "training_compare",
        run_id=run_id,
        weights_sha256=weights,
        baseline="dark",
        scope="development",
    )
    pick = dict(review_id=review["id"], review_sha256=review["digest"], field_id=field["id"])
    view = study.execute("training_view", **pick)
    model = study.execute(
        "training_adopt",
        **pick,
        inspection_sha256=view["inspection_sha256"],
        adopt=True,
        name="Synthetic QA only",
    )["model"]
    require(
        model["run_id"] == run_id
        and model["card"]["weights_sha256"] == weights
        and model["card"]["rights"] == RIGHTS
        and model["card"]["exploratory"] is True
        and study.execute("training_library")["models"] == [model],
        "Cold model library lost the adopted model or its permissions",
    )
    prediction = dict(
        model_id=model["id"],
        weights_sha256=weights,
        source_id=field["source_id"],
        source_sha256=field["source_sha256"],
        selection=SELECTION,
        **MEASURE,
    )
    preview = study.execute("training_predict", **prediction)
    require(
        preview["selection"] == SELECTION
        and preview["objects"] > 0
        and preview["basis"] == "raw-selected-channel-values-on-result-grid"
        and study.execute("training_predict", **prediction) == preview,
        "Private model prediction failed cold replay",
    )
    return {
        "model_id": model["id"],
        **{k: preview[k] for k in ("objects", "labels_sha256", "preview_sha256")},
    }


def exercise(runner, trainer, root, evidence):
    device = evidence["requested_device"]
    health = runner.rpc("health", {})
    require(health["status"] == "ready", "Worker is not ready")
    evidence["engine_version"] = health["engine_version"]
    if device == "cuda":
        evidence["stage"] = "CUDA preflight"
        status = trainer.rpc("research_cuda_status", {})
        evidence["cuda_status"] = status
        require(
            status["model_id"] == "windows-cuda-13"
            and all(
                status[k] is True
                for k in ("platform_supported", "driver_supported", "runtime_ready")
            ),
            "Preinstall the verified Windows CUDA runtime in the isolated QA model home",
        )
    evidence["stage"] = "synthetic review"
    study = Study(runner, root / "fit.loci-study")
    project = runner.rpc("research_create", dict(path=str(study.path), title="Synthetic QA"))[
        "project"
    ]
    path = root / "generated field.tif"
    field = reviewed_field(study, path)
    evidence["scripted_review"] = field
    example = dict(
        result_id=field["id"],
        revision_hash=field["revision_hash"],
        review_sha256=field["review_sha256"],
        group="Generated",
        reference="reviewed",
        coverage="complete",
        split="train",
        minutes=None,
    )
    evidence["stage"] = "freeze and authorize"
    dataset = study.execute(
        "training_freeze", name="QA", fields=[example], exploratory=True, rights=RIGHTS
    )["dataset"]
    config = {
        **study.execute("training_library")["defaults"],
        "architecture": "compact",
        "device": device,
        "epochs": EPOCHS,
        "patience": 0,
        "patch_size": 64,
        "patches_per_field": 2,
        "batch_size": 2,
        "diameter_px": 28,
    }
    spec = dict(
        dataset_id=dataset["id"],
        dataset_sha256=dataset["digest"],
        config=config,
        target=None,
        base_model_id=None,
    )
    plan = study.execute("training_plan", **spec)
    require(
        plan["spec"] == spec
        and plan["project_id"] == project["project_id"]
        and plan["target"] is None
        and plan["rights"] == RIGHTS
        and plan["counts"] == dict(train=1, validation=0, test=0)
        and plan["estimate"]["max_steps"] == EPOCHS
        and plan["estimate"]["transfer_upper_bytes"] == 0
        and plan["optimizer"]["precision"] == "float32"
        and plan["authorization_sha256"]
        == digest({k: v for k, v in plan.items() if k != "authorization_sha256"}),
        "Unexpected local training plan or approval digest",
    )
    evidence.update(stage="train", plan=plan, run_id=uuid.uuid4().hex)
    fit = study.task(
        "training_start",
        trainer=trainer,
        run_id=evidence["run_id"],
        spec=spec,
        authorization_sha256=plan["authorization_sha256"],
        train=True,
        transfer=False,
        retrieve=False,
    )
    evidence.update(stage="cold readback", receipt=fit["receipt"], unapproved_run_refused=True)
    evidence["progress"] = verify_fit(study, evidence["run_id"], plan, fit)
    evidence["stage"] = "keep and replay"
    evidence["cold_prediction"] = keep_and_predict(
        study, field, evidence["run_id"], fit["receipt"]["result"]["model"]["sha256"]
    )
    require(sha256_file(path) == field["source_sha256"], "Source changed during training")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--worker", type=Path)
    target.add_argument("--source-python", type=Path)
    parser.add_argument("--expected-worker-sha256")
    parser.add_argument("--qa-root", type=Path, required=True, help="New absolute QA directory")
    parser.add_argument("--device", required=True, choices=("cpu", "cuda"))
    parser.add_argument("--cuda-model-home", type=Path)
    parser.add_argument(
        "--receipt", type=Path, help="New receipt file (default QA root/receipt.json)"
    )
    args = parser.parse_args(argv)
    root = _resolve_absent_qa_root(args.qa_root)
    protected = [REPO] + [
        (Path(os.environ[k]) / "Loci").resolve()
        for k in ("APPDATA", "LOCALAPPDATA")
        if os.environ.get(k)
    ]
    require(
        ".." not in root.parts and not any(root.is_relative_to(p) for p in protected),
        "Keep QA outside the checkout and normal Loci profiles",
    )
    home = args.cuda_model_home
    require((args.device == "cuda") == (home is not None), "Only CUDA requires --cuda-model-home")
    if home is not None:
        require(
            home.is_absolute()
            and home.is_dir()
            and home.resolve(strict=True) == home
            and not any(home.is_relative_to(p) for p in protected)
            and not root.is_relative_to(home)
            and (home / "cuda-provision-v1" / "runtime.json").is_file(),
            "Use a separate, already provisioned QA model home outside the checkout",
        )
    worker_sha = None
    if args.worker:
        worker = args.worker.resolve(strict=True)
        require(not root.is_relative_to(worker.parent), "Keep QA outside the worker directory")
        worker_sha = sha256_file(worker)
        require(
            worker_sha == (args.expected_worker_sha256 or "").lower(),
            "Expected worker SHA-256 required and must match",
        )
        require(sys.platform == "win32", "Use the frozen Windows worker on Windows x64")
        command, cwd = [str(worker)], worker.parent
    else:
        require(not args.expected_worker_sha256, "Worker hash applies only to frozen mode")
        command = [str(args.source_python.absolute()), "-B", "-m", "loci_engine.worker"]
        cwd = root
    receipt = args.receipt or root / "receipt.json"
    require(
        receipt.is_absolute()
        and receipt.parent in (root, root.parent)
        and not os.path.lexists(receipt),
        "Use a new receipt under or beside the QA root",
    )
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    env = build_isolated_worker_env(
        root,
        is_frozen=bool(args.worker),
        base_env={k: v for k, v in os.environ.items() if not k.upper().startswith("LOCI_")},
    )
    for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TORCH_HOME", "MPLCONFIGDIR"):
        env[key] = str(root / "cache dir")
    env.update(
        OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1", HF_HUB_OFFLINE="1", PYTHONNOUSERSITE="1"
    )
    runner = WorkerRunner(command, cwd=cwd, env=env)
    # Only the explicit CUDA launch and status probe see the provisioned profile.
    trainer = (
        WorkerRunner(command, cwd=cwd, env={**env, "LOCI_MODEL_HOME": str(home)})
        if home
        else runner
    )
    evidence = dict(
        schema="loci.windows-training-journey/v1",
        status="failed",
        stage="health",
        requested_device=args.device,
        worker_sha256=worker_sha,
        mode="frozen-installed" if args.worker else "source-python",
    )
    try:
        exercise(runner, trainer, root, evidence)
        if args.worker:
            require(sha256_file(worker) == worker_sha, "Frozen worker changed during QA")
        evidence.update(status="passed", stage="complete")
    except Exception as exc:
        evidence["error"] = dict(type=type(exc).__name__, message=str(exc))
        raise
    finally:
        with receipt.open("x", encoding="utf-8") as stream:
            json.dump(evidence, stream, indent=2, sort_keys=True, allow_nan=False)
            stream.write("\n")
    print(json.dumps(evidence, sort_keys=True))


if __name__ == "__main__":
    main()

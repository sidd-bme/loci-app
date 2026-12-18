"""Run a selected Cellpose family check against a local copy of the public BBBC034 dataset."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import sys
from importlib import metadata
from pathlib import Path
from runpy import run_path

import numpy as np
import tifffile
import torch

SOURCE_SHA = "70655f858882e85928f8e10472bc72e2424485beb70dc9667ccf2d50b15345a1"
CANONICAL_SHA = "ded1dd77c403a75616c687216a8d0109ee613951ee67cbe12b19d2ac161d7223"
V2_SHA = "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667"
CYTO3_SHA = "2dc3087a8abd7da46d1ab0ddd5824639933cc3ff63b382af3fa1939a392db93c"
ORIGINAL_SHA = "e1440429eb384f95afe32bcba6510f90d518eaedc917ede549bed6804004abe2"
ROI = {
    "x": 320,
    "y": 192,
    "width": 256,
    "height": 256,
    "c": 0,
    "z": 0,
    "t": 0,
    "level": 0,
}


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def replay_classic(source, checkpoint, destination):
    from cellpose import models

    assert metadata.version("cellpose") == "3.1.1.2"
    assert (
        checkpoint and checkpoint.stat().st_size == 26_566_255 and digest(checkpoint) == CYTO3_SHA
    )
    with tifffile.TiffFile(source) as tif:
        assert tif.series[0].axes == "CYX"
        plane = tif.series[0].asarray()[0, 192:448, 320:576].copy()
    assert plane.dtype == np.uint16 and plane.shape == (256, 256)
    model = models.CellposeModel(
        gpu=False, device=torch.device("cpu"), pretrained_model=str(checkpoint)
    )
    settings = {
        "channels": [0, 0],
        "diameter": 30,
        "flow_threshold": 0.4,
        "cellprob_threshold": 0.0,
        "min_size": 15,
        "batch_size": 1,
        "do_3D": False,
        "normalize": True,
        "resample": True,
    }
    labels, _, _ = model.eval(plane, **settings)
    repeated, _, _ = model.eval(plane, **settings)
    np.testing.assert_array_equal(labels, repeated)
    assert labels.shape == plane.shape and labels.dtype.kind in "ui"
    labels = labels.astype("<u4")
    np.save(destination / "labels.npy", labels, allow_pickle=False)
    return {
        "scope": "Independent classic runtime only",
        "checkpoint_sha256": CYTO3_SHA,
        "source_plane_sha256": hashlib.sha256(plane.tobytes()).hexdigest(),
        "settings": settings,
        "repeat_mask_identical": True,
        "objects": int(np.unique(labels[labels > 0]).size),
        "labels_uint32_sha256": hashlib.sha256(labels.tobytes()).hexdigest(),
        "foreground_pixels": int(np.count_nonzero(labels)),
    }


# Separate references for the same field. A recomputed or reopened result must
# still match its own inspected preview exactly, including the measurement rows.
OMEN_BFLOAT16 = {
    "cpsam": "3b59532f058b83bb507fac3a99bb1ae1791f8167a2bfeae6c860af3f251210e9",
    "cpsam_v2": "7860f00bed1004ed7f69a4c05977f90a2ee9dfdbcaa8ff285b8dadd8a1456d52",
}
OMEN_FLOAT32 = {
    "cpsam": "c0f32d71c3de0c77c8f1ef41a96e7fae0e8ef06ddb65131e60ae380b2e312d48",
    "cpsam_v2": "f1d2a8ebcda14e25cfb292c3d6634efad6e3b70a112c6dfa47b3bfcb93c57e9d",
}


def replay_native(source, destination, artifact, checkpoint):
    from loci_engine.cellpose_backend import import_cellpose_model
    from loci_engine.models import CellposeSettings
    from loci_engine.research_jobs import run_job, submit_job
    from loci_engine.research_project import ResearchProject
    from loci_engine.research_task_preview import get_preview
    from loci_engine.workbench import Workbench

    assert metadata.version("cellpose") == "4.2.1.1"
    profile, expected_sha, label_sha = {
        "cpsam": (
            "cellpose-sam",
            ORIGINAL_SHA,
            "e3d47548032bac152046ad218782c265efbf3bc7e5dd07901ed85df657d37809",
        ),
        "cpsam_v2": (
            "cellpose-sam-v2",
            V2_SHA,
            "7793c5a295cbb104197d31ba87eb66319fd16f608dacb782adb0d39a17fb940a",
        ),
    }[artifact]
    if sys.platform == "win32":
        assert torch.__version__ == "2.13.0+cpu" and platform.machine().lower() in (
            "amd64",
            "x86_64",
        )
        label_sha = OMEN_FLOAT32[artifact]
    if checkpoint:
        if checkpoint.is_symlink() or digest(checkpoint) != expected_sha:
            raise ValueError("Wrong native Cellpose checkpoint")
        os.environ["LOCI_MODEL_HOME"] = str(destination / "model-home")
        import_cellpose_model(str(checkpoint.absolute()), profile)
    study = destination / "native.loci-study"
    workbench = Workbench(ResearchProject.create(study, f"BBBC034 {artifact}"))
    try:
        native = workbench.import_native(str(source))
        assert native["sha256"] == digest(source)
        request = {
            "source_id": native["id"],
            "profile_id": profile,
            "selection": ROI,
            "settings": CellposeSettings(device="cpu", batch_size=1).to_dict(),
            "measurement_channels": [1],
            "working_bytes": 2 * 1024**3,
        }
        job = submit_job(workbench, request, "family-original-preview", "cellpose_preview")
        pre = run_job(workbench, job["id"])
        assert pre["job"]["state"] == "succeeded" and not pre["job"]["result_ids"]
        assert workbench.project.list_results() == []
        cached = get_preview(workbench.project, job["id"])["preview"]
        assert cached["adopted"] is False and pre["preview"] == cached["output"]["preview"]
        receipt = pre["preview"]
        assert (
            receipt["package"]["id"] == artifact
            and receipt["package"]["package_sha256"] == expected_sha
        )
        approved = {
            "preview_id": receipt["id"],
            "preview_sha256": receipt["preview_sha256"],
        }
        adopt_job = submit_job(workbench, approved, "family-original-adopt", "cellpose_adopt")
        adopted = run_job(workbench, adopt_job["id"])
        assert adopted["job"]["state"] == "succeeded"
        result_id = adopted["result"]["id"]
        assert adopted["job"]["result_ids"] == [result_id]
    finally:
        workbench.close()
    project = ResearchProject(study)
    record = project.result(result_id)
    provenance = record["provenance"]
    assert provenance["model"]["id"] == artifact and provenance["model"]["sha256"] == expected_sha
    execution = provenance["runtime"]["cellpose"]
    assert execution["resolved_device"] == "cpu" and execution["fallback_reason"] is None
    if sys.platform == "win32":
        assert execution["use_bfloat16"] is False and execution["cpu_threads"] == 4
        assert label_sha != OMEN_BFLOAT16[artifact]
    labels = project.load_array(record["arrays"]["labels"])
    verify = run_path(str(Path(__file__).with_name("verify-cellpose-agent-export.py")))[
        "native_measurements"
    ]
    _, checked = verify(source, provenance, labels)
    assert provenance["cellpose_preview"]["sha256"] == receipt["preview_sha256"]
    assert provenance["cellpose_preview"]["labels_sha256"] == checked["labels_sha256"]
    assert checked["labels_sha256"] == receipt["output"]["labels_sha256"]
    assert checked["objects"] == 6
    assert checked["labels_sha256"] == label_sha, checked["labels_sha256"]
    return {
        "scope": "Native manual CPU preview, adoption and data-only reopen",
        "checkpoint_sha256": expected_sha,
        "torch_runtime": str(torch.__version__),
        "cpu_threads": execution.get("cpu_threads"),
        "use_bfloat16": execution.get("use_bfloat16", True),
        "platform": [platform.system(), platform.machine()],
        "preview_sha256": receipt["preview_sha256"],
        "revision_hash": record["revision_hash"],
        "profile_id": receipt["profile_id"],
        "settings": request["settings"],
        "verified_measurements": checked,
    }


def verify_gallery(source, destination):
    from loci_engine.cellpose_backend import segment_cellpose
    from loci_engine.models import CellposeSettings
    from PIL import Image

    folder = (
        Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples/cellpose-sam"
    )
    credit = json.loads((folder / "credit.json").read_text())
    source_planes = tifffile.imread(source)
    rgb_planes = []
    for plane, channel in zip(source_planes, credit["sourceChannels"], strict=True):
        assert hashlib.sha256(plane.tobytes()).hexdigest() == channel["planeSha256"]
        low, high = channel["linearWindow"]
        rgb_planes.append(
            np.rint(255 * np.clip((plane.astype(np.float64) - low) / (high - low), 0, 1)).astype(
                np.uint8
            )
        )
    rgb = np.stack(rgb_planes, axis=-1)
    assert hashlib.sha256(rgb.tobytes()).hexdigest() == credit["inputRgbArraySha256"]
    with Image.open(folder / "original.webp") as original:
        np.testing.assert_array_equal(rgb, np.asarray(original))
    settings = CellposeSettings(**credit["predictionSettings"])
    assert settings.device == "cpu"
    result = segment_cellpose(rgb, settings, "cellpose-sam")
    assert result.runtime["model"]["sha256"] == ORIGINAL_SHA
    labels = result.output.labels.astype("<u4")
    with Image.open(folder / "prediction.png") as recorded:
        np.testing.assert_array_equal(labels, np.asarray(recorded))
    expected_sha = hashlib.sha256(labels.tobytes()).hexdigest()
    assert expected_sha == credit["nativeUint32LabelSha256"]
    np.save(destination / "labels.npy", labels, allow_pickle=False)
    return {
        "scope": "Full RGB gallery input and predicted label replay",
        "checkpoint_sha256": ORIGINAL_SHA,
        "labels_uint32_sha256": expected_sha,
        "objects": result.output.count,
        "foreground_pixels": int(np.count_nonzero(labels)),
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions for qualification")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", choices=["cpsam", "cpsam_v2", "cyto3", "cpsam-gallery"])
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, help="Fresh evidence directory")
    parser.add_argument(
        "--checkpoint",
        type=Path,
        help="Matching official file for the selected model in the isolated QA environment",
    )
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    source_sha = digest(source)
    if source_sha not in (SOURCE_SHA, CANONICAL_SHA):
        raise ValueError("Expected the registered BBBC034 field.")
    out = args.destination.resolve()
    out.mkdir(mode=0o700)
    torch.set_num_threads(2)
    if args.model == "cyto3":
        report = replay_classic(
            source,
            args.checkpoint.resolve(strict=True) if args.checkpoint else None,
            out,
        )
    elif args.model == "cpsam-gallery":
        report = verify_gallery(source, out)
    else:
        report = replay_native(source, out, args.model, args.checkpoint)
    report.update(
        source_sha256=source_sha,
        selection=ROI
        if args.model != "cpsam-gallery"
        else {
            "x": 0,
            "y": 0,
            "width": 924,
            "height": 624,
            "z_in_original_stack": 40,
            "input": "RGB composite",
        },
        python=platform.python_version(),
        versions={
            n: metadata.version(n) for n in ["cellpose", "torch", "numpy", "scipy", "tifffile"]
        },
    )
    with (out / "report.json").open("x") as stream:
        json.dump(report, stream, indent=2)
        stream.write("\n")
    print(json.dumps(report))

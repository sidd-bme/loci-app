"""Offline paired evaluation of the frozen Compact size rule. See NUCLEAR_SIZE.md."""

import argparse
import io
import os
import platform
import time
from collections import Counter
from dataclasses import asdict
from importlib.metadata import version
from pathlib import Path
from zipfile import ZipFile

import numpy as np
import roifile
import tifffile
from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json, validate_directory
from loci_engine.training_pixels import normalize, pixel_hash
from scipy.ndimage import find_objects

from scripts.qa import nuclear_size as size
from scripts.qa import nuclei_external_stage2 as stage

grid, fly, fields = stage.grid, stage.fly, stage.fields
ROOT = Path(__file__).resolve().parents[2]
RULE = "243be616a66421364712d7fc143af9c36557566fe0c86de3c9e22f3c1eaa1f5f"
PROTOCOL = "6f5a06f18fd00bca0f4d48371cb71bb66a827abdcbd0f9039dd03b45f44f270c"
BITDEPTH = "6a9bc3d9be4f71c5685ba3ef503e91f2ff38dd9ffd11dee31053590fbbec1e56"
BLANKS = {
    "H01_s1_w1": (
        9,
        "f5123919a99b379a9703aabdea3a8edd8c1d692038eddef9ec10bb7c1eb64e8f",
    ),
    "F01_s4_w5": (
        100,
        "05fce70494a75b3dab055854eda9a0ef8bec2ef62cad1a54ee20e34a27442da1",
    ),
}
OBJECTIVES = {
    "20x": (9, 1310),
    "40x air": (19, 896),
    "40x oil": (20, 762),
    "63x oil": (22, 426),
}
STAGE_LOCK = "fdb1e46490406c6be2261b73e7eb6060f67daf8f9a147b59314035a3d31727df"
FIT_LOCK = "4b898798942426eed54cd6f3197b689bd49faa4f3d9820a6045b13896ea8f529"
CORE = "6db94ef57898aa0fe0db756c4ecddc6c1fafa7979ea54191c9c0b75586fffb41"


def check_outlines(mask, raw):
    """Maximum-ID overlap ownership may shrink an ROI, never expand it."""
    with ZipFile(io.BytesIO(raw)) as z:
        names = sorted(n for n in z.namelist() if n.endswith(".roi"))
        if not names or not np.array_equal(np.unique(mask), np.arange(len(names) + 1)):
            raise ValueError("Missing or additional outline ID")
        for name, (y, x) in zip(names, find_objects(mask), strict=True):
            roi = roifile.ImagejRoi.frombytes(z.read(name))
            if not (
                roi.roitype.name == "FREEHAND"
                and roi.left <= x.start < x.stop <= roi.right
                and roi.top <= y.start < y.stop <= roi.bottom
            ):
                raise ValueError("Label outside its ImageJ outline bounds")


def fresh(source):
    path = source / "bitdepth.zip"
    fly.check(path, BITDEPTH)
    counts, objects = Counter(), Counter()
    rng = np.random.default_rng(20261228)
    with ZipFile(path) as z:
        for name in sorted(z.namelist()):
            if "/images_16bit/" not in name or not name.endswith(".tif"):
                continue
            group, _, filename = name.split("/")
            code = Path(filename).stem
            pair = [
                grid.data.read_tiff(
                    z.read(f"{group}/{kind}/{filename}"), (512, 512), np.uint16
                )
                for kind in ("images_16bit", "label masks modify")
            ]
            image, mask = pair
            check_outlines(mask, z.read(f"{group}/imageJ_zips/{code}_RoiSet.zip"))
            ref = mask.astype(np.uint32)
            counts[group] += 1
            objects[group] += int(ref.max())
            yield code, group, image, ref
            if group == "63x oil":
                simulated = rng.poisson(1.25 * normalize(image, 1)).astype(np.uint16)
                yield "noise_" + code, "simulation", simulated, ref
    if {k: (v, objects[k]) for k, v in counts.items()} != OBJECTIVES:
        raise ValueError("Changed field or object inventory")
    for code, (ms, pin) in BLANKS.items():
        path = source / f"{code}.TIF"
        fly.check(path, pin)
        image = grid.data.read_tiff(path.read_bytes(), (2160, 2160), np.uint16, ms)
        yield code, "new-blank", image, None


def development(stage2, history):
    images, roster, _ = stage.panel(stage2 / "sources")
    for code, (image, ref) in images.items():
        yield code, roster[code]["project"], image, ref
    source = history / "nuclei-intact/sources"
    for name, pin in grid.data.prior.INPUTS.items():
        fly.check(source / name, pin)
    for code, group, image, ref in grid.data.prior.positives(source):
        yield code, "hela-" + group, image, ref
    for code, image in grid.data.prior.blanks(source).items():
        yield code, "old-blank", image, None
    for code, image, ref, info in grid.data.positives(
        history / "nuclei-replay/sources"
    ):
        yield code, "hacat-" + info["magnification"], image, ref
    for code, image, _, _ in grid.data.controls(source):
        yield code, "old-blank", image, None


def plan(image):
    x = normalize(image, 1)
    baseline = grid.settings(x)
    candidate = size.estimate(x)
    # This fallback is for paired scoring only. Preserve the refusal.
    return {
        "baseline": baseline,
        "candidate": asdict(candidate),
        "paired_grid": candidate.grid_px
        if candidate.grid_px is not None
        else baseline["new"],
    }


def prior_images(args):
    """Screen against historical inputs without changing the frozen benchmark."""
    manifest = load_json(validate_directory(args.study) / "manifest.json")
    decoder = "engine/src/loci_engine/training_pixels.py"
    if (
        digest(manifest) != fly.study.STUDY
        or digest(manifest["source_sha256"]) != fly.CORE
        or digest([manifest["split"], manifest["train"], manifest["members"]])
        != stage.cap.challenge.PANEL
        or manifest["source_sha256"][decoder] != stage.HISTORICAL
        or {**manifest["source_sha256"], decoder: stage.DECODER} != fields.sources()
    ):
        raise ValueError("Changed TRAIN panel or decoder")
    fields.verify_split(manifest["split"])
    trained = {r["id"] for r in manifest["train"]}
    with fields.pilot.archive(args.study.parent / "inputs", "images") as archive:
        for key, info in manifest["members"].items():
            raw = archive.read(f"images/{Path(info['name']).stem}.tif")
            image = tifffile.imread(io.BytesIO(raw), maxworkers=1)
            if pixel_hash(normalize(image, 1)) != info["normalized_sha256"]:
                raise ValueError("Unexpected TRAIN image")
            yield "fit" if key in trained else "other_train", image
    for _, _, image, _ in stage.challenge.transfer(args.aits):
        yield "aits", image
    fly.check(args.fly / "stage1_train.zip", fly.INPUTS["stage1_train.zip"])
    fly.check(args.fly / "evaluation/lock.json", stage.FLY_LOCK)
    with ZipFile(args.fly / "stage1_train.zip") as archive:
        for code, info in load_json(args.fly / "evaluation/lock.json")[
            "roster"
        ].items():
            image = fly.pixels(archive, f"{code}/images/{code}.png")[..., 0].copy()
            if pixel_hash(image) != info["image_sha256"]:
                raise ValueError("Unexpected stage-one image")
            yield "kc167", image


def preflight(args):
    source = args.output / "sources"
    if (
        not validate_directory(args.output).is_relative_to(ROOT / ".loci")
        or os.getpriority(os.PRIO_PROCESS, 0) != 15
        or any(os.getenv(k) != "1" for k in (*fly.THREADS, "OMP_THREAD_LIMIT"))
        or os.getenv("CUDA_VISIBLE_DEVICES") != "-1"
        or os.getenv("ORT_DISABLE_TELEMETRY") != "1"
    ):
        raise ValueError("Use private scratch, one CPU thread and nice +15")
    fly.check(args.output / "protocol.md", PROTOCOL)
    fly.check(Path(size.__file__), RULE)
    fly.check(args.stage2 / "evaluation/lock.json", STAGE_LOCK)
    prior = load_json(args.stage2 / "evaluation/lock.json")
    fly.check(args.fits / "evaluation/lock.json", FIT_LOCK)
    fits = load_json(args.fits / "evaluation/lock.json")
    qa = {
        p.name: fields.sha256(p)
        for p in Path(__file__).parent.glob("nuclei_*.py")
        if p.name
        not in ("nuclei_vanda.py", "nuclei_vanda_probe.py", "nuclei_external_stage2.py")
    }
    if (
        digest(fields.sources()) != CORE
        or digest(qa) != prior["scripts"]
        or fields.sha256(Path(stage.__file__)) != prior["driver"]
        or platform.python_version() != prior["python"]
        or any(version(k) != v for k, v in prior["versions"].items())
    ):
        raise ValueError("Training sources or runtime drift")
    models = {}
    for key, pin in prior["weights"].items():
        folder = args.fits / key
        fly.check(folder / "weights.safetensors", pin)
        fit = fly.prior.validate_fit(
            folder, load_json(folder / "plan.json"), fits["fits"][key]
        )
        if fit["model"]["sha256"] != pin:
            raise ValueError("Wrong Compact model")
        models[key] = fly.study.forward_cpu(folder, fit)
    cases, roster = {}, {}
    for stream in (development(args.stage2, args.history), fresh(source)):
        for code, group, image, ref in stream:
            if code in cases:
                raise ValueError("Duplicate input")
            cases[code] = image, ref
            roster[code] = {
                "image": pixel_hash(image),
                "reference": pixel_hash(ref) if ref is not None else None,
                "group": group,
                "plan": plan(image),
            }
    if len(roster) != 170:
        raise ValueError("Incomplete paired roster")

    def exposed():
        yield from prior_images(args)
        for code, info in roster.items():
            group = info["group"]
            if group not in (*OBJECTIVES, "new-blank", "simulation"):
                yield (
                    "stage2" if code in prior["roster"] else group.split("-")[0],
                    cases[code][0],
                )

    current = {
        c: p
        for c, p in cases.items()
        if roster[c]["group"] in (*OBJECTIVES, "new-blank")
    }
    overlap = stage.screen(current, exposed())
    if {k: v["fields"] for k, v in overlap.items()} != {
        "within": 72,
        "fit": 55,
        "other_train": 45,
        "aits": 30,
        "kc167": 72,
        "stage2": 33,
        "hela": 24,
        "hacat": 15,
        "old": 4,
    }:
        raise ValueError("Incomplete overlap screen")
    return (
        cases,
        models,
        {
            "rule": RULE,
            "protocol": PROTOCOL,
            "inputs": [
                STAGE_LOCK,
                FIT_LOCK,
                BITDEPTH,
                *[pin for _, pin in BLANKS.values()],
            ],
            "core": CORE,
            "driver": fields.sha256(Path(__file__)),
            "versions": {
                **prior["versions"],
                "python": prior["python"],
                "roifile": version("roifile"),
            },
            "weights": prior["weights"],
            "roster": roster,
            "overlap": overlap,
        },
    )


def archived_masks(args):
    """Exact baseline predictions from both studies that used the extended grid."""
    pins = {}
    for folder, expected in [
        (
            args.stage2,
            "7b54ffeb2ba9885dcf3c811e70cc6bebdeaee4aea79de3c5fd3ff2e8e24b3de1",
        ),
        (
            args.history / "nuclei-grid",
            "27150ad97e6c289d5e16e4bdebc587ce8c0ca69e3daafcb01443c70b0442b890",
        ),
    ]:
        folder = folder / "evaluation"
        fly.check(folder / "complete.json", expected)
        for code, pin in load_json(folder / "complete.json")["records"].items():
            rows = load_json(folder / code / "records.json")
            if digest(rows) != pin or code in pins:
                raise ValueError("Archived comparison changed")
            pins[code] = {
                k.replace("extended", "continue"): rows[k]["mask"]
                for k in grid.METHODS[3:]
            }
    return pins


def measure(dest, image, ref, models, choice, archived=None):
    if plan(image) != choice:
        raise ValueError("Scale decision changed")
    dest.mkdir(mode=0o700)
    records = {}
    x = normalize(image, 1)
    selected = choice["paired_grid"]
    for key, forward in models.items():
        baseline, actual = grid.extended(image, key, models)
        if actual != choice["baseline"] or (
            archived is not None and pixel_hash(baseline) != archived[key]
        ):
            raise ValueError("Extended grid replay failed")
        labels = size.predict_at(x, selected, forward)
        same = selected == actual["new"]
        expected = baseline if same else size.predict_at(x, selected, forward)
        if pixel_hash(expected) != pixel_hash(labels):
            raise ValueError("Paired prediction did not repeat")
        # Save one mask if both independent calls agreed at the same grid.
        for role, mask in [("baseline", baseline), ("paired", labels)]:
            if same and role == "paired":
                continue
            path = dest / f"{key}-{role}.npz"
            with path.open("xb") as f:
                np.savez_compressed(f, labels=mask)
            records[f"{key}-{role}"] = {
                "file": fields.sha256(path),
                "mask": pixel_hash(mask),
                "calls": int(mask.max()),
                "instances": fields.area.checked_instances(ref, mask)
                if ref is not None
                else None,
            }
        del baseline, expected, labels, mask
        stage.cap.check_memory()
    save_json(dest / "records.json", records)
    return digest(records)


def run(args):
    folder = args.output / "evaluation"
    if folder.exists():
        raise FileExistsError("Use a new private output folder")
    cases, models, lock = preflight(args)
    archived = archived_masks(args)
    if not archived.keys() <= cases.keys():
        raise ValueError("Missing archived fields")
    folder.mkdir(mode=0o700)
    save_json(folder / "lock.json", lock)
    print("Locked", digest(lock), flush=True)
    start = time.monotonic()
    records = {}
    # Release smaller fields before running the large negative controls.
    for index, code in enumerate(sorted(cases, key=lambda c: cases[c][0].size), 1):
        image, ref = cases.pop(code)
        choice = lock["roster"][code]["plan"]
        records[code] = measure(
            folder / code, image, ref, models, choice, archived.get(code)
        )
        if index % 10 == 0 or ref is None:
            print(index, round(time.monotonic() - start, 2), flush=True)
    receipt = {
        "lock": digest(lock),
        "records": records,
        **stage.cap.worker._memory("cpu"),
    }
    save_json(folder / "complete.json", receipt)
    print("Complete", digest(receipt), flush=True)


def parser():
    cli = argparse.ArgumentParser(description=__doc__)
    for name in ("output", "fits", "stage2", "history", "study", "aits", "fly"):
        cli.add_argument(name, type=Path)
    return cli


if __name__ == "__main__":
    run(parser().parse_args())

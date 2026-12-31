"""Paired, single-thread replay on two exposed training archives. No network access."""

import argparse
import os
from pathlib import Path

from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json, validate_directory
from loci_engine.training_pixels import normalize, pixel_hash

from scripts.qa import compact_recovery as candidate
from scripts.qa import nuclei_challenge as challenge
from scripts.qa import nuclei_challenge_score as sources
from scripts.qa import nuclei_external as fly
from scripts.qa import nuclei_fields as fields
from scripts.qa import nuclei_transfer as study
from scripts.qa import nuclei_transfer_score as prior

EXTERNAL = "b7f3408d8c7e9ac3165787c572606e7803a9f64b2ad38fc64136b576a92dbd88"
PROTOCOL = "7d79058209665d8bf0fe1b7ef0d159ecba48c05be46e44bdcc86b09d570c1032"
ROOT = Path(__file__).resolve().parents[2]
PANELS = ("aitslab", "kc167")


def verify_manifest(root, pin):
    path = root / "SHA256SUMS"
    fly.check(path, pin)
    for line in path.read_text().splitlines():
        sha, name = line.split("  ", 1)
        if not (root / name).is_relative_to(root) or ".." in Path(name).parts:
            raise ValueError("Unexpected evidence filename")
        fly.check(root / name, sha)


def identity(fits, external, previous, folder):
    if not all(p.is_absolute() for p in (fits, external, previous, folder)):
        raise ValueError("Use absolute paths")
    if any(os.getenv(k) != "1" for k in fly.THREADS):
        raise ValueError("Set the single-thread CPU limits before startup")
    if not validate_directory(folder.parent).is_relative_to(ROOT / ".loci"):
        raise ValueError("Keep evidence under this checkout's .loci")
    fly.check(folder.parent / "protocol.md", PROTOCOL)
    verify_manifest(fits, fly.PREVIOUS)
    verify_manifest(external, EXTERNAL)
    trained, transfer = fly.verify_fits(fits)
    fly.check(previous / "sources/training_nuclei.zip", sources.AITS)
    fly.check(previous / "fits/evaluation/lock.json", transfer["parent_lock_sha256"])
    challenge_lock = load_json(previous / "fits/evaluation/lock.json")
    ext = load_json(external / "evaluation/lock.json")
    if transfer != ext["previous_lock"] or ext["inputs"] != fly.INPUTS:
        raise ValueError("Different transfer parent or external panel")
    for name, pin in ext["scripts"].items():
        if name.startswith("nuclei_"):
            fly.check(Path(__file__).with_name(name), pin)
    aits = {
        k: v for k, v in challenge_lock["fields"].items() if v["source"] == "Aitslab_bioimaging1"
    }
    if (
        len(aits) != 30
        or len({v["series"] for v in aits.values()}) != 6
        or len({(v["series"], v["well"]) for v in aits.values()}) != 27
        or sum(v["objects"] for v in aits.values()) != 1294
    ):
        raise ValueError("Unexpected Aitslab roster")
    receipt = dict(
        schema="loci.compact-recovery/v1",
        protocol=PROTOCOL,
        inputs=dict(transfer=fly.PREVIOUS, external=EXTERNAL, aitslab=sources.AITS),
        scripts={p.name: fields.sha256(p) for p in (Path(__file__), Path(candidate.__file__))},
        core=fly.CORE,
        python=ext["python"],
        versions=transfer["versions"],
        threads=1,
        weights={k: r["model"]["sha256"] for k, r in trained.items()},
        fits=transfer["fits"],
        roster=dict(aitslab=aits, kc167=ext["roster"]),
        methods=list(candidate.METHODS),
    )
    return trained, receipt


def panel(name, external, previous, roster):
    if name == "kc167":
        images, labels, checked = fly.panel(external)
        if checked != roster:
            raise ValueError("Changed parent, scale, masks or pixels")
        for code in sorted(roster):
            yield code, images[code], labels[code]
    elif name == "aitslab":
        remaining = set(roster)
        for code, info, image, mask in sources.transfer(previous / "sources/training_nuclei.zip"):
            actual = dict(
                info,
                image_sha256=pixel_hash(image),
                normalized_sha256=pixel_hash(normalize(image, 1)),
                labels_sha256=pixel_hash(mask),
                shape_yx=list(image.shape),
                objects=int(mask.max()),
            )
            if code not in remaining or roster[code] != actual:
                raise ValueError("Changed source, grouping or annotations")
            remaining.remove(code)
            yield code, image, mask
        if remaining:
            raise ValueError("Missing fields")
    else:
        raise ValueError("Unknown panel")


def controls(root, name, roster):
    result = {}
    folder = root / "evaluation"
    pins = load_json(folder / "complete.json")["scores"]
    for key in prior.KEYS:
        method = f"guided-{key}" if name == "aitslab" else key
        old = load_json(folder / method / "scores.json")
        if digest(old) != pins[method] or not set(roster) <= old.keys():
            raise ValueError("Incorrect control scores")
        result[key] = {k: old[k] for k in roster}
    return result


def repeat(image, forward, expected):
    masks, origins = candidate.readouts(image, forward)
    again, events = candidate.readouts(image, forward)
    if (
        origins != events
        or set(masks) != set(candidate.METHODS)
        or any(pixel_hash(masks[k]) != pixel_hash(again[k]) for k in candidate.METHODS)
        or pixel_hash(masks["guided"]) != expected["prediction_sha256"]
    ):
        raise ValueError("Prediction drift or inconsistent CPU replay")
    return masks, origins


def score(fits, external, previous, folder):
    args = (fits, external, previous, folder)
    trained, lock = identity(*args)
    folder.mkdir(mode=0o700)
    save_json(folder / "lock.json", lock)
    models = {k: study.forward_cpu(fits / k, r) for k, r in trained.items()}
    pins = {}
    for name, root in zip(PANELS, (fits, external), strict=True):
        roster = lock["roster"][name]
        before = controls(root, name, roster)
        records = {f"{m}-{k}": {} for k in models for m in candidate.METHODS}
        for method in records:
            (folder / name / method).mkdir(mode=0o700, parents=True)
        for code, image, labels in panel(name, external, previous, roster):
            for key, forward in models.items():
                expected = before[key][code]
                masks, origins = repeat(image, forward, expected)
                for mode, mask in masks.items():
                    method = f"{mode}-{key}"
                    row = study.measure(
                        folder / name / method, code, lambda mask=mask: mask, labels
                    )
                    # The timer inside measure sees only the cached mask.
                    del row["repeat_seconds"]
                    if mode == "guided" and row["instances"] != expected["instances"]:
                        raise ValueError("Assignment drift")
                    if mode == "recover":
                        row["origins"] = origins
                    records[method][code] = row
            challenge.check_memory()
            print(name, code, flush=True)
        pins[name] = {}
        for method, rows in records.items():
            if rows.keys() != roster.keys():
                raise ValueError("Incomplete panel")
            save_json(folder / name / method / "scores.json", rows)
            pins[name][method] = digest(rows)
    if identity(*args)[1] != lock:
        raise ValueError("Study changed during scoring")
    challenge.check_memory()
    complete = dict(lock_sha256=digest(lock), scores=pins, **challenge.worker._memory("cpu"))
    save_json(folder / "complete.json", complete)
    print(digest(complete))


def parser(description):
    cli = argparse.ArgumentParser(description=description)
    for arg in ("fits", "external", "previous", "folder"):
        cli.add_argument(arg, type=Path)
    return cli


if __name__ == "__main__":
    score(**vars(parser(__doc__).parse_args()))

"""Post hoc error inspection from the verified saved grids, with native crop coordinates."""

from pathlib import Path

import numpy as np
from loci_engine.training_config import digest
from loci_engine.training_files import load_json, save_json
from loci_engine.training_pixels import normalize
from PIL import Image, ImageDraw, ImageFont
from skimage.segmentation import find_boundaries

from scripts.qa import compact_recovery_report as report
from scripts.qa import compact_recovery_score as scoring
from scripts.qa import nuclei_fields as fields
from scripts.qa import nuclei_transfer as study

# Fixed from the earlier panel reports. Illustrations only, never used to score or select a rule.
PANELS = {"aitslab": ("Aitslab", "diffuse-2026", 96), "kc167": ("Kc167", "continue-2026", 72)}
EVENTS = (
    "Small mask gained",
    "Pair completed",
    "Repeated shape missed",
    "Match lost",
    "Unmatched addition",
)
SIZE = 288
GAP = 16
LEFT = 240


def selections(labels, rows, common):
    before = set(report.matched(rows["guided"]).values())
    after = set(report.matched(rows["recover"]).values())
    shapes = report.footprints(labels)
    gain = sorted(shapes.keys() & (after - before))
    missed = sorted(i for i, (sha, _) in shapes.items() if sha in common and i not in after)
    contacts = sorted(
        pair
        for pair in report.contacts(labels)
        if after.issuperset(pair) and not before.issuperset(pair)
    )
    loss = sorted(before - after)
    matched = report.matched(rows["recover"])
    extras = [
        i
        for i, (kind, _) in enumerate(rows["recover"]["origins"], 1)
        if kind in {"supported", "peak"} and i not in matched
    ]
    return [gain[:1], list(contacts[0]) if contacts else [], missed[:1], loss[:1], extras[:1]]


def illustration(panel, code, image, labels, rows, event, ids, folder):
    _, fit, side = PANELS[panel]
    masks = {
        mode: study.audit.read_mask(folder / f"{mode}-{fit}" / f"{code}.npz", row)
        for mode, row in rows.items()
    }
    extra = event == EVENTS[-1]
    target = masks["recover"] if extra else labels
    loc = np.nonzero(np.isin(target, ids))
    y, x = (
        int(np.clip(np.rint(axis.mean()) - side // 2, 0, n - side))
        for axis, n in zip(loc, image.shape, strict=True)
    )
    box = np.s_[y : y + side, x : x + side]
    gray = np.rint(255 * normalize(image, 1)[box]).astype(np.uint8)
    raw = np.stack([gray] * 3, axis=2)
    tiles = [raw]
    focus = {"reference": [] if extra else ids}
    for mode, row in rows.items():
        focus[mode] = [p for p, r in report.matched(row).items() if r in focus["reference"]]
    if extra:
        focus["recover"] = ids
    for mode, mask in {"reference": labels, **masks}.items():
        crop = mask[box]
        outline = find_boundaries(mask, mode="inner")[box]
        overlay = raw.copy()
        overlay[outline] = [85, 218, 213]
        overlay[outline & np.isin(crop, focus[mode])] = [255, 166, 49]
        tiles.append(overlay)
    info = dict(
        code=code,
        origin_yx=[y, x],
        side=side,
        event=event,
        focus_ids=focus,
        areas_px2=[int((target == i).sum()) for i in ids],
        crop_counts={k: row["instances"]["prediction_count"] for k, row in rows.items()},
    )
    return info, tiles


def draw(path, panel, cases):
    title, fit, side = PANELS[panel]
    width = LEFT + 5 * (SIZE + GAP)
    height = 180 + len(cases) * (SIZE + GAP) + 80
    sheet = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(sheet)

    def line(x, y, text, size, ink="#122630"):
        draw.text((x, y), text, font=ImageFont.load_default(size=size), fill=ink)

    line(24, 16, f"{title}    /    Compact {fit.replace('-', ' ').title()}", 40)
    line(
        24,
        78,
        "Orange marks selected references and their matches at IoU 0.50, "
        "or an unmatched addition. Other boundaries appear in teal.",
        23,
    )
    for i, col in enumerate(("Signal", "Reference", "Guided", "Floor", "Recover")):
        line(LEFT + i * (SIZE + GAP), 130, col, 27)
    for j, (info, tiles) in enumerate(cases):
        y = 173 + j * (SIZE + GAP)
        line(24, y + 6, info["event"], 18)
        code = info["code"]
        if panel == "aitslab":
            _, plate, well = code.split("_")
            line(24, y + 55, plate, 19)
            line(24, y + 82, well, 19)
        else:
            line(24, y + 55, code[:12], 19)
        line(24, y + 124, "Native Y, X origin", 17, "#516471")
        line(24, y + 150, ", ".join(map(str, info["origin_yx"])), 20)
        line(24, y + 201, "Selected area in pixels", 17, "#516471")
        line(24, y + 227, " + ".join(map(str, info["areas_px2"])), 20)
        for i, tile in enumerate(tiles):
            im = Image.fromarray(tile).resize((SIZE, SIZE), Image.Resampling.NEAREST)
            sheet.paste(im, (LEFT + i * (SIZE + GAP), y))
    line(
        24,
        height - 77,
        f"Development examples. Each view is {side} x {side} native pixels, "
        f"enlarged {SIZE // side}x. Full image p1-p99 display. IDs matched on full images.",
        19,
    )
    credit = (
        "Arvidsson, Kazemi Rashed and Aits. Aitslab_bioimaging1. doi:10.5281/zenodo.6657260"
        "   |   CC BY 4.0   |   Cropped, windowed and annotated here."
        if panel == "aitslab"
        else "Broad Institute Imaging Platform and contributors. BBBC038v1"
        "   |   CC0   |   Cropped, windowed and annotated here."
    )
    line(24, height - 43, credit, 18, "#516471")
    with path.open("xb") as stream:
        sheet.save(stream, "PNG")


def examples(fits, external, previous, folder, pin):
    summary = load_json(folder / "summary/report.json")
    if digest(summary) != pin or fields.sha256(Path(report.__file__)) != summary["script_sha256"]:
        raise ValueError("Changed report")
    lock, complete = report.verified(fits, external, previous, folder, summary["complete_sha256"])
    out = folder / "examples"
    out.mkdir(mode=0o700)
    receipt = dict(report_sha256=pin, script_sha256=fields.sha256(Path(__file__)), panels={})
    for panel, (_, fit, _) in PANELS.items():
        roster = lock["roster"][panel]
        pins = {
            f"{mode}-{fit}": complete["scores"][panel][f"{mode}-{fit}"]
            for mode in scoring.candidate.METHODS
        }
        saved = report.records.read_scores(folder / panel, pins, set(roster))
        shapes = summary["footprints"][panel]
        common = {s["sha256"] for s in shapes if s["copies"] == shapes[0]["copies"] > 1}
        cases = {}
        for code, image, labels in scoring.panel(panel, external, previous, roster):
            rows = {m: saved[f"{m}-{fit}"][code] for m in scoring.candidate.METHODS}
            for event, ids in zip(EVENTS, selections(labels, rows, common), strict=True):
                if ids and event not in cases:
                    cases[event] = illustration(
                        panel, code, image, labels, rows, event, ids, folder / panel
                    )
        chosen = [cases[k] for k in EVENTS if k in cases]
        path = out / f"{panel}.png"
        draw(path, panel, chosen)
        receipt["panels"][panel] = dict(
            fit=fit, sha256=fields.sha256(path), examples=[c[0] for c in chosen]
        )
    save_json(out / "examples.json", receipt)
    print(digest(receipt))


if __name__ == "__main__":
    cli = scoring.parser(__doc__)
    cli.add_argument("pin")
    examples(**vars(cli.parse_args()))

"""Render the six source-bound atlas examples from their credited local inputs.

Usage: python scripts/fixtures/model_zoo_specimens.py SOURCE_DIRECTORY [MODEL_ID]
The credit's sourceFiles and reproduction fields identify the inputs to provide.
Never downloads a specimen or a model. Numerical inputs remain immutable.
"""

import argparse
import hashlib
import json
from pathlib import Path

import h5py
import numpy as np
import SimpleITK as sitk
import tifffile
from PIL import Image, ImageDraw
from scipy.ndimage import binary_erosion

EXAMPLES = (
    Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def window(array, low, high):
    return np.clip((array.astype(np.float64) - low) / (high - low), 0, 1)


def rgb(colors):
    return Image.fromarray(np.rint(np.clip(colors, 0, 255)).astype(np.uint8))


def tint(signal, color):
    return rgb(signal[:, :, None] * np.asarray(color))


def ovule(directory):
    with h5py.File(directory / "EM_C_81.ims") as image:
        plane = image["DataSet/ResolutionLevel 0/TimePoint 0/Channel 0/Data"][95]
    return tint(window(plane, 1, 175), (201, 239, 194)), None


def mesmer(directory):
    # Offsets in the exact, hash-pinned Series016 LIF. Bio-Formats 8.5.0 independently
    # decoded these two 512 × 512 uint16 planes (Z index 12) to the same byte hashes.
    planes = []
    with (directory / "mouse-kidney.lif").open("rb") as stream:
        for offset, expected in [
            (
                25380309,
                "f118f67f4241a851d61a3b1461c7a21ea1e7155cd42c0cff56064356c1df7685",
            ),
            (
                26428885,
                "619c1eeaee2feeadce15aaa7e5da0ff59e4803e39ecc6fd7d001770284950b13",
            ),
        ]:
            stream.seek(offset)
            plane = stream.read(512 * 512 * 2)
            assert hashlib.sha256(plane).hexdigest() == expected
            planes.append(np.frombuffer(plane, "<u2").reshape(512, 512))
    nuclei = window(planes[0], 115, 1565)[:, :, None]
    lectin = window(planes[1], 60, 3160)[:, :, None]
    return rgb(nuclei * [110, 180, 245] + lectin * [226, 135, 72]), None


def dynacell(directory):
    with Image.open(directory / "wtc11.png") as image:
        field = image.convert("RGB").crop((12, 114, 297, 377))
    return field, None


def mindgrab(directory):
    image = sitk.ReadImage(str(directory / "tpl-MNI152NLin2009cAsym_res-01_T1w.nii.gz"))
    mask = sitk.ReadImage(str(directory / "brain-mask-1mm.nii.gz"))
    for key in ("GetSize", "GetSpacing", "GetDirection", "GetOrigin"):
        assert getattr(image, key)() == getattr(mask, key)(), (
            f"MRI geometry mismatch: {key}"
        )
    labels = sitk.GetArrayFromImage(mask)
    assert np.array_equal(np.unique(labels), [0, 1])
    # Reverse the superior and anterior axes for an upright left-facing sagittal section.
    section = sitk.GetArrayFromImage(image)[::-1, ::-1, 96]
    selected = labels[::-1, ::-1, 96].astype(bool)
    base = np.asarray(tint(window(section, 0, 9300), (255, 255, 255)))
    layered = base.copy()
    layered[selected] = np.rint(base[selected] * 0.81 + np.array([97, 207, 193]) * 0.19)
    layered[selected & ~binary_erosion(selected)] = (117, 232, 207)
    return Image.fromarray(base), Image.fromarray(layered)


def organoid(directory):
    sequence = tifffile.memmap(directory / "publisher.tif")
    assert (
        sequence.shape == (51, 30, 512, 512)
        and sequence.dtype.newbyteorder("=") == np.uint16
    )
    field = sequence[31, 5:17, 125:395, 105:405].max(axis=0)
    # A short axial projection reduces fluorescence lost between adjacent nuclear sections.
    image = tint(window(field, 0, 4095), (243, 211, 178))
    graph = json.loads((directory / "Marginalized positions.aut").read_text())
    assert graph["version"] == "v1" and graph["image_offsets"] == []
    overlay = image.copy()
    draw = ImageDraw.Draw(overlay)

    def in_view(point):
        return (
            5 <= point["z"] < 17 and 105 <= point["x"] < 405 and 125 <= point["y"] < 395
        )

    def xy(point):
        return point["x"] - 105, point["y"] - 125

    # Only trace ancestors of a displayed t31 detection. Links stop on leaving the slab.
    visible = {
        xy(node["id"]) + (node["id"]["z"],)
        for node in graph["links"]["nodes"]
        if node["id"]["_time_point_number"] == 31 and in_view(node["id"])
    }
    current = visible
    for time in range(30, 27, -1):
        parents = set()
        for link in graph["links"]["links"]:
            source, target = link["source"], link["target"]
            if (
                source["_time_point_number"] != time
                or target["_time_point_number"] != time + 1
            ):
                continue
            if not in_view(source) or xy(target) + (target["z"],) not in current:
                continue
            draw.line([xy(source), xy(target)], fill=(86, 197, 175), width=2)
            parents.add(xy(source) + (source["z"],))
        current = parents
    for x, y, _ in visible:
        draw.ellipse((x - 3, y - 3, x + 3, y + 3), outline=(111, 253, 220), width=1)
    return image, overlay


def care(directory):
    with np.load(directory / "care-display-planes.npz", allow_pickle=False) as pair:
        measured, restored = pair["measured"], pair["restored"]
    assert measured.shape == restored.shape

    # Both are on the same intensity scale after the Fiji demonstration input normalization.
    def display(plane):
        v = window(plane, 0, 1)
        knots = [0.0, 0.22, 0.55, 0.82, 1.0]
        colors = np.array(
            [[8, 5, 22], [50, 26, 84], [148, 64, 126], [242, 141, 108], [255, 231, 170]]
        )
        return rgb(
            np.stack([np.interp(v, knots, channel) for channel in colors.T], axis=-1)
        )

    return display(measured), display(restored)


RENDER = {
    "plantseg-ovules-ds1x": ovule,
    "mesmer-multiplex-tissue": mesmer,
    "organoidtracker-2": organoid,
    "dynacell-ipsc-nucleus": dynacell,
    "mindgrab": mindgrab,
    "care-planaria-3d": care,
}


def render(model_id, directory):
    target = EXAMPLES / model_id
    credit = json.loads((target / "credit.json").read_text())
    for filename, checksum in credit["sourceFiles"].items():
        path = directory / filename
        if digest(path) != checksum:
            raise ValueError(f"{model_id} source hash mismatch: {filename}")
    original, overlay = RENDER[model_id](directory)
    assert (overlay is not None) == (credit["kind"] == "prediction")
    if overlay is not None:
        assert overlay.size == original.size
    thumbnail = (overlay if overlay is not None else original).copy()
    thumbnail.thumbnail((600, 600), Image.Resampling.LANCZOS)
    images = {"original.webp": original, "thumbnail.webp": thumbnail}
    if overlay is not None:
        images["overlay.webp"] = overlay
    credit["files"] = {}
    for filename, image in images.items():
        path = target / filename
        image.save(path, lossless=True, method=6)
        credit["files"][filename] = {
            "sha256": digest(path),
            "dimensionsXY": list(image.size),
        }
    (target / "credit.json").write_text(
        json.dumps(credit, indent=2, ensure_ascii=False) + "\n"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_directory", type=Path)
    parser.add_argument("model_id", choices=RENDER, nargs="?")
    args = parser.parse_args()
    for model in [args.model_id] if args.model_id else RENDER:
        render(model, args.source_directory)

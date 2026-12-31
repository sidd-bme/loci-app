"""Authenticated public microscopy and native-grid rendering for zoo_mgx_verify.py."""

import hashlib
import io
import json
import zlib
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_mgx
from PIL import Image

CC_BY = "https://creativecommons.org/licenses/by/4.0/"
SURFCUT = "https://doi.org/10.5281/zenodo.2577053"
PLANTSEG = "https://doi.org/10.5281/zenodo.7768142"
MODEL_AUTHORS = (
    "Nicola Trozzi, Gerrit T.S. Beemster, Brendan Lane, Mateusz Majda and Richard S. Smith"
)
SAM = "SAM_PI_Col-0.tif"
PAVEMENT = "PC_PI_Col0_1.tif"
SOURCES = {
    SAM: (119828496, "9d152d0d456c04a8002d9f2ee6098fc6c6bf7446d59ad24c9bc8d9a061efdfd9"),
    PAVEMENT: (152358600, "0b53a6fca708ef53113ef54b449495787c3adf865df497b0cf5ba82fb9069280"),
    "test_input.npy": (6553728, "f1f8ca796543958272fa0886bf95fd2b60be86fcb382bddba5795d226c10b2e7"),
    "sample_input_0.tif": (
        6571590,
        "05fbcc83d103c5d6368556e288afad6b11360cb21aeddef72d14330e46f41744",
    ),
    "rdf.yaml": (2444, "5486f732b6c451d3f8be646b57e2176db47f0bddc155b5daa5f97148b064c59b"),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verified(path, size, pin):
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Expected original {path.name}")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size or digest(data) != pin:
        raise ValueError(f"Unexpected {path.name} digest")
    return data


def save_json(path, record):
    text = json.dumps(record, indent=2, ensure_ascii=False, allow_nan=False)
    path.write_text(text + "\n", encoding="utf-8", newline="\n")
    return digest(path.read_bytes())


def surfcut(root, file, origin, shape):
    """Take one section or a block. Preserve the measured spacing of the selected axes."""
    data = verified(root / file, *SOURCES[file])
    crc = f"{zlib.crc32(data):08x}"
    assert crc == {SAM: "24ae1fb0", PAVEMENT: "809cf864"}[file]
    z, y, x = origin
    height, width = shape[-2:]
    with tifffile.TiffFile(io.BytesIO(data)) as tif:
        stack = tif.series[0]
        assert stack.axes == "ZYX" and stack.dtype == np.uint8
        assert stack.shape == ((114 if file == SAM else 145), 1024, 1024)
        meta = tif.imagej_metadata
        assert meta["unit"] == "micron" and tif.pages[0].resolutionunit == tifffile.RESUNIT.NONE
        rx, ry = tif.pages[0].resolution
        spacing = (meta["spacing"], 1 / ry, 1 / rx)
        np.testing.assert_allclose(spacing, (0.5, 0.363, 0.363), atol=0.001, rtol=0)
        raw = np.empty(shape, dtype=np.uint8)
        for index, plane in enumerate(raw.reshape(-1, height, width), start=z):
            plane[:] = tif.pages[index].asarray(maxworkers=1)[y : y + height, x : x + width]

    subject = (
        "Propidium iodide in an Arabidopsis shoot apical meristem"
        if file == SAM
        else "Propidium iodide in Arabidopsis cotyledon pavement cells"
    )
    return (
        raw,
        spacing[-len(shape) :],
        {
            "subject": subject,
            "attribution": (
                "Özer Erguvan and Stéphane Verger, SurfCut (2019). Loci cropped a confocal "
                "stack, adjusted display contrast and added the boundary scores."
            ),
            "imageLicense": "CC-BY-4.0",
            "licenseUrl": CC_BY,
            "licenseRecord": "https://zenodo.org/api/records/2577053",
            "sourceUrl": SURFCUT,
            "sourceAssetUrl": "https://zenodo.org/api/records/2577053/files/Data.zip/content",
            "publicationUrl": "https://doi.org/10.1186/s12915-019-0657-1",
            "sourceFiles": {file: SOURCES[file][1]},
            "sourceMember": "Data/" + file,
            "sourceMemberCrc32": crc,
            "sourceShapeZYX": stack.shape,
            "sourceSpacingZYXum": spacing,
            "cropOriginZYX": origin,
            "sourceScope": (
                "The SAM filename and internal series label disagree on genotype. "
                "No genotype is assigned. The 3D and Light cards share this crop."
                if file == SAM
                else "A single optical section. No surface projection or contour extraction."
            ),
        },
    )


def plantseg(root):
    files = ("test_input.npy", "sample_input_0.tif", "rdf.yaml")
    array, sample, rdf = (verified(root / file, *SOURCES[file]) for file in files)
    assert b"license: MIT" in rdf and b"axes: bczyx" in rdf
    data = np.load(io.BytesIO(array), allow_pickle=False)
    assert data.shape == (1, 1, 100, 128, 128) and data.dtype == np.float32
    with tifffile.TiffFile(io.BytesIO(sample)) as tif:
        assert tif.series[0].axes == "ZYX" and "unit" not in tif.imagej_metadata
        np.testing.assert_array_equal(data[0, 0], tif.asarray(maxworkers=1), strict=True)
    # This exact image already has an MIT notice and training credits in Loci.
    notice = Path(__file__).resolve().parents[2] / (
        "desktop/src/renderer/model-zoo/examples/plantseg-stem-3d/credit.json"
    )
    previous = json.loads(notice.read_text(encoding="utf-8"))
    assert previous["sourceFiles"]["test_input.npy"] == SOURCES["test_input.npy"][1]
    assert previous["sourceUrl"] == PLANTSEG and previous["imageLicense"] == "MIT"
    return (
        data[0, 0, 18:82, 32:96, 32:96].copy(),
        None,
        {
            "subject": "Confocal section from the PlantSeg Arabidopsis shoot apex example",
            "attribution": (
                "Lorenzo Cerrone and Adrian Wolny, 3D UNet Arabidopsis Apical Stem Cells. "
                "PlantSeg credits S. H. Jonsson, L. Willis and Y. Refahi for the training data "
                "(CC BY 4.0, 10.17863/CAM.7793). Loci cropped, windowed and overlaid scores."
            ),
            "imageLicense": "MIT",
            "licenseNotice": previous["licenseNotice"],
            "licenseUrl": "https://opensource.org/license/mit/",
            "licenseRecord": "https://zenodo.org/api/records/7768142",
            "sourceUrl": PLANTSEG,
            "sourceAssetUrl": "https://zenodo.org/api/records/7768142/files/test_input.npy/content",
            "publicationUrl": "https://doi.org/10.7554/eLife.57613",
            "trainingReferenceUrl": "https://doi.org/10.17863/CAM.7793",
            "trainingLicenseUrl": CC_BY,
            "sourceFiles": {name: SOURCES[name][1] for name in files},
            "sourceShapeZYX": data.shape[2:],
            "sourceSpacingZYXum": None,
            "cropOriginZYX": (18, 32, 32),
            "sourceScope": (
                "The deposit describes 0.25 µm training voxels. Its TIFF gives no physical "
                "calibration. The acquisition and training split of this crop are unverified."
            ),
        },
    )


def example(root, model):
    if model.artifact_id == "stupendous-trex":
        return plantseg(root)
    if len(model.shape) == 2:
        return surfcut(root, PAVEMENT, (41, 384, 384), model.shape)
    return surfcut(root, SAM, (36, 480, 500), model.shape)


def gallery(out, model, raw, score, source, descriptor_hash, versions):
    path = out / "examples" / model.profile_id
    path.mkdir(parents=True)
    z = 32 if raw.ndim == 3 else None
    index = z if z is not None else np.s_[:]
    power = 1.0 if SAM in source["sourceFiles"] else 0.65
    gray = (raw[index].astype(np.float64) / 255.0) ** power
    assert 0 <= gray.min() < gray.max() <= 1
    tint = (69, 204, 168)
    blended = 50 * gray[..., None] + score[index][..., None].astype(np.float64) * tint
    original = Image.fromarray(np.rint(255 * gray).astype(np.uint8)).convert("RGB")
    overlay = Image.fromarray(np.rint(blended).astype(np.uint8))
    files = {}
    for name, view in (("original", original), ("overlay", overlay), ("thumbnail", overlay)):
        file = path / (name + ".webp")
        view.save(file, lossless=True, method=6)
        with Image.open(file) as replay:
            assert replay.mode == "RGB" and replay.tobytes() == view.tobytes()
        files[file.name] = {"sha256": digest(file.read_bytes()), "dimensionsXY": view.size}
    displayed_z = source["cropOriginZYX"][0] + (z or 0)
    scope = {
        "cheerful-elephant": (
            "Scores spread beyond thin walls. A separate shoot apex test also highlighted "
            "background. Check each field against its original."
        ),
        "stupendous-trex": (
            "The sample lacks physical calibration. Its training overlap is unknown."
        ),
    }.get(
        model.artifact_id,
        (
            "The original XY pitch of 0.364 µm is finer than the reported training range. "
            "The 3D and Light views show the same block."
        ),
    )
    credit = {
        "modelId": model.profile_id,
        "modelVersion": f"BioImage.IO {model.artifact_id} {model.version}",
        "kind": "prediction",
        **source,
        "displayTransform": (
            f"Source Z {displayed_z} (zero-based). Grayscale spans 0–255 with power {power:g}. "
            "Mint shows continuous boundary scores over dim grayscale."
        ),
        "predictionOrigin": f"Loci ran {model.name} on one native block. {scope}",
        "imageLabel": "Confocal section",
        "resultLabel": "Boundary score",
        "zeroBasedZ": z,
        "inputAxes": "ZYX"[-raw.ndim :],
        "inputShape": raw.shape,
        "inputDtype": raw.dtype.name,
        "sourcePixelArraySha256": digest(raw),
        "scoreArraySha256": {"boundary": digest(score)},
        "arrayHashBasis": "Whole native crop and score in C order, little-endian.",
        "modelAuthors": MODEL_AUTHORS,
        "modelLicense": model.terms,
        "modelLicenseUrl": CC_BY,
        "modelRdfUrl": model.rdf_url,
        "modelRdfSha256": descriptor_hash,
        "modelWeightsUrl": model.url,
        "modelWeightsSha256": model.sha256,
        "modelWeightsBytes": model.bytes,
        "predictionSettings": {
            "processing": model.processing,
            "threshold": None,
            "resampling": "none",
            "device": "cpu",
            "threads": 1,
        },
        "runtimeVersions": versions,
        "displayPower": power,
        "scoreRgb": tint,
        "reproduction": (
            "scripts/qa/zoo_mgx_verify.py. Add 50 times the windowed grayscale fraction "
            "to the boundary score times scoreRgb. Round to nearest uint8, ties to even. "
            "Lossless WebP at native size. The thumbnail repeats the overlay."
        ),
        "kernelSha256": {
            Path(module.__file__).name: digest(Path(module.__file__).read_bytes())
            for module in (zoo_mgx, zoo_mgx.offsets)
        },
        "files": files,
    }
    return save_json(path / "credit.json", credit)

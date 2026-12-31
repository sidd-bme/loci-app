"""Lossless display of measured mixtures and the two inferred planes. No image synthesis."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from loci_engine import zoo_gel_network, zoo_scsplit, zoo_scsplit_network
from PIL import Image, features
from zoo_scsplit_fields import SOURCES, digest

_CREATORS = [
    "Ashesh",
    "Francesca Casagrande",
    "Elena Restelli",
    "Moises Di Sante",
    "Sara Barozzi",
    "Francesco Pasqualini",
    "Nicola Maghelli",
    "Florian Jug",
]
_RIGHTS = "https://creativecommons.org/licenses/by/4.0/"
_ZIP = "https://zenodo.org/records/17752782/files/scSplit_data.zip?download=1"


def _settings(lif):
    if lif:
        return {
            "subject": "Microtubules and centromeres imaged together in fixed HeLa cells",
            "originalData": "https://download.fht.org/jug/msplit/ht_lif24/data/ht_lif24_500ms.zip",
            "origin": "Human Technopole Light Imaging Facility, 500 ms",
            "sourceMember": ("HT_LIF24/500ms/Ch_B-Ch_D-Ch_BD/test/test_500ms_Ch_B-Ch_D-Ch_BD.tif"),
            "sourceAxes": "field,Y,X,channel",
            "screen": {
                "input": [505, 12600, 0.65, [255, 255, 255]],
                "microtubules": [155, 3900, 0.68, [56, 217, 244]],
                "centromeres": [335, 4200, 0.75, [255, 139, 42]],
            },
            "displayTransform": (
                "The acquired mixture is grayscale. Cyan shows estimated microtubules "
                "and amber shows estimated centromeres. Each plane has its own window."
            ),
        }
    return {
        "subject": "Golgi and SOX2 signals imaged together in a fixed E37 ferret brain section",
        "originalData": "https://download.fht.org/jug/msplit/ht_t24/data/ht_t24.zip",
        "origin": "Taverna group, Human Technopole",
        "sourceMember": "HT_T24/test/test.tif",
        "sourceAxes": "z,Y,X,channel",
        "screen": {
            "input": [410, 2080, 0.85, [255, 255, 255]],
            "golgi": [225, 520, 0.85, [255, 155, 43]],
            "sox2": [225, 1570, 0.85, [65, 194, 255]],
        },
        "displayTransform": (
            "The acquired mixture is grayscale. Amber shows estimated Golgi (GRASP65) "
            "and blue shows estimated SOX2. Each plane has its own window."
        ),
    }


def render(raw, result, settings):
    def light(name, plane):
        low, high, exponent, rgb = settings[name]
        y = np.clip((plane.astype(np.float64) - low) / (high - low), 0, 1)
        return (y**exponent)[..., None] * rgb

    def pixels(y):
        return Image.fromarray(np.rint(y.clip(0, 255)).astype(np.uint8))

    original = pixels(light("input", raw))
    overlay = pixels(sum(light(key, plane) for key, plane in result.items()))
    thumb = overlay.resize((256, 256), resample=Image.Resampling.LANCZOS)
    return {"original.webp": original, "overlay.webp": overlay, "thumbnail.webp": thumb}


def gallery(out, model, triplet, result, paired, versions, rdf_sha, readme_sha):
    folder = out / "examples" / model.profile_id
    folder.mkdir(parents=True)
    source, _, sha, count, dtype, index = SOURCES[model.profile_id]
    settings = _settings(source == "HT_LIF24")
    files = {}
    for filename, view in render(triplet[2], result, settings["screen"]).items():
        path = folder / filename
        view.save(path, lossless=True, method=6)
        with Image.open(path) as check:
            assert check.mode == "RGB" and check.tobytes() == view.tobytes()
        files[filename] = {"dimensionsXY": view.size, "sha256": digest(path.read_bytes())}
    credit = {
        "kind": "prediction",
        "modelId": model.profile_id,
        "modelArtifactId": model.artifact_id,
        "modelVersion": f"BioImage.IO {model.artifact_id} {model.version}",
        "modelAuthors": ["Mehdi Seifi", "Ashesh"],
        "modelPublicationUrl": "https://doi.org/10.52202/085713-2160",
        "modelLicense": model.terms,
        "modelLicenseUrl": "https://opensource.org/license/bsd-3-clause",
        "modelRdfUrl": model.rdf_url,
        "modelRdfSha256": rdf_sha,
        "modelWeightsUrl": model.url,
        "modelWeightsBytes": model.bytes,
        "modelWeightsSha256": model.sha256,
        "modelCheckpointSha256": model.sha256,
        "attribution": (
            "Ashesh et al., MicroSplit, Human Technopole. Ashesh, Casagrande, Restelli, "
            "Di Sante, Barozzi, Pasqualini, Maghelli and Jug prepared the scSplit datasets "
            "(2025). Loci cropped the acquired mixture, ran scSplit and coloured the estimates."
        ),
        "sourceCreators": _CREATORS,
        "sourceUrl": "https://doi.org/10.5281/zenodo.17752782",
        "publicationUrl": "https://doi.org/10.1038/s41592-026-03082-1",
        "sourceAssetUrl": _ZIP,
        "imageLicense": "CC BY 4.0",
        "licenseUrl": _RIGHTS,
        "licenseNotice": (
            f"The Zenodo record and {source}/README.md identify CC BY 4.0 for the split and "
            "original data. Source attribution and changes are above. "
            "https://creativecommons.org/licenses/by/4.0/ No weights are bundled."
        ),
        "sourceFiles": {settings["sourceMember"]: sha, f"{source}/README.md": readme_sha},
        "sourceShape": [count, 1608, 1608, 3],
        "sourceSpacingZYXum": None,
        "sourceIndex": index,
        "inputChannel": 2,
        "referenceChannels": dict(zip(model.outputs, (0, 1), strict=True)),
        "cropYXHW": [548, 548, 512, 512],
        "indexConvention": "Zero-based. Central 512 × 512 native pixels.",
        "inputAxes": "YX",
        "inputDtype": dtype,
        "inputSha256": digest(triplet[2]),
        "scoreSha256": {name: digest(value) for name, value in result.items()},
        "referenceSha256": {name: digest(triplet[k]) for k, name in enumerate(model.outputs)},
        "arrayHashBasis": "C-order native YX bytes, little-endian. Outputs are float32.",
        "pairedChecks": paired,
        "imageLabel": "Acquired mixture",
        "comparisonLabel": "Predicted components",
        "resultLabel": "Predicted components",
        "predictionOrigin": (
            "Loci split one optically mixed field with the published dropout and noise "
            "sequence. Signals can leak or disappear. The colours cannot establish "
            "stain identity, intensity or colocalization."
        ),
        "processing": model.processing,
        "displayEncoding": (
            "Each screen entry gives low, high, power and RGB. Scale to the window, "
            "clip to [0, 1], raise to the stated power and multiply by RGB. Add the two "
            "estimates without input, clip to 255 and round to nearest, ties to even. "
            "Thumbnail uses Lanczos on the composite. All three views are lossless WebP."
        ),
        "runtimeVersions": {
            **versions,
            "Pillow": Image.__version__,
            "webp": features.version("webp"),
        },
        "kernelSha256": {
            Path(module.__file__).name: digest(Path(module.__file__).read_bytes())
            for module in (zoo_scsplit, zoo_scsplit_network, zoo_gel_network)
        },
        "reproduction": "scripts/qa/zoo_scsplit_verify.py",
        **settings,
        "files": files,
    }
    dest = folder / "credit.json"
    dest.write_text(
        json.dumps(credit, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    return digest(dest.read_bytes())

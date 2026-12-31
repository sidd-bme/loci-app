"""Replay the four credited NAFNet-GAN source and estimate pairs offline.

By default check all committed media. Use --output to stage a new gallery
folder. The credited original TIFF members and model files are private inputs.
"""

from __future__ import annotations

import argparse
import json
import tempfile
from pathlib import Path

import numpy as np
import torch
from gallery_restore import EXAMPLES, render
from loci_engine import zoo_nafnet as nafnet
from loci_engine import zoo_nafnet_graph as graph
from loci_engine.export import _rename_noreplace
from zoo_nafnet_reference import SOURCES, Source, check_descriptor, digest

# Use a native low-light field here. The separate BioImage.IO replay checks the
# publisher's 64 x 64 float32 Planaria patch against small_crops/noisy/09900.tif.
PLANARIA = Source(
    15615592,
    "large_crops/noisy/1042.tif",
    79_698_270,
    "d762af2f7ad924ca577e3926dc59fd09b2b6c19ccb8924c0d1451d210697629f",
    "d553a683",
    (38, 1024, 1024),
    "uint16",
    19,
)


def reproduce(root, model):
    key = model.profile_id
    credit_bytes = (EXAMPLES / key / "credit.json").read_bytes()
    credit = json.loads(credit_bytes)
    folder = root / model.artifact_id
    check_descriptor(folder, model)
    if (
        credit["modelId"] != key
        or credit["kind"] != "prediction"
        or credit["modelPackageUrl"] != model.rdf_url
        or credit["modelDescriptorSha256"] != model.rdf_sha256
        or credit["modelWeightsUrl"] != model.url
        or credit["modelWeightsSha256"] != model.sha256
        or credit["modelPublicationUrl"] != nafnet.PUBLICATION
        or credit["inference"]["kernelSha256"]
        != {p.name: digest(p.read_bytes()) for p in map(Path, [nafnet.__file__, graph.__file__])}
    ):
        raise ValueError(f"Incorrect gallery model binding for {key}")
    source = PLANARIA if key == "nafnet-planaria" else SOURCES[key]
    plane = source.read(root)
    selection = credit["selection"]
    if (
        credit["sourceUrl"] != f"https://doi.org/10.5281/zenodo.{source.record}"
        or credit["sourceMember"] != source.member
        or credit["sourceMemberCrc32"] != source.crc32
        or credit["sourceFiles"] != {Path(source.member).name: source.sha256}
        or credit["imageLicense"] != "CC BY 4.0"
        or credit["licenseUrl"] != "https://creativecommons.org/licenses/by/4.0/"
        or selection["sourceTIFFAxes"] != ("CYX" if len(source.shape) == 3 else "YX")
        or selection["sourceShape"] != list(source.shape)
        or selection["page"] != source.page
        or selection["dtype"] != source.dtype
        or credit["planeSha256"] != digest(plane.tobytes())
    ):
        raise ValueError(f"Incorrect gallery source binding for {key}")
    crop = [480, 140, 320, 320] if source is PLANARIA else [0, 0, *plane.shape]
    y, x, height, width = crop
    field = plane[y : y + height, x : x + width]
    field.setflags(write=False)
    if credit["cropYXHW"] != crop or credit["inputSha256"] != digest(field.tobytes()):
        raise ValueError(f"Incorrect gallery crop for {key}")
    estimate = nafnet.predict(key, folder / nafnet.FILENAME, field)
    if (
        estimate.shape != field.shape
        or estimate.dtype != np.float32
        or credit["predictionFloat32YXSha256"] != digest(estimate.tobytes())
        or credit["estimateAtSourceMaximum"] != int(np.count_nonzero(estimate == field.max()))
    ):
        raise ValueError(f"Incorrect native estimate for {key}")
    media = {}
    for name, filename, image in (
        ("source", "original.webp", field),
        ("estimate", "overlay.webp", estimate),
    ):
        if credit["cropRanges"][name] != [float(image.min()), float(image.max())]:
            raise ValueError(f"Incorrect gallery intensity range for {key}")
        media[filename] = render(image, credit["displayIntensityRGB"])
    media["thumbnail.webp"] = media["overlay.webp"]
    files = {
        filename: {"sha256": digest(payload), "dimensionsXY": [width, height]}
        for filename, payload in media.items()
    }
    if media["original.webp"] == media["overlay.webp"] or credit["files"] != files:
        raise ValueError(f"Gallery render mismatch for {key}")
    return {"credit.json": credit_bytes, **media}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Absolute private fixture root")
    parser.add_argument("--output", type=Path, help="New folder instead of media verification")
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    results = {k: reproduce(args.root, m) for k, m in nafnet.MODELS.items()}
    if args.output:
        with tempfile.TemporaryDirectory(dir=args.output.parent) as scratch:
            stage = Path(scratch) / "examples"
            stage.mkdir()
            for key, files in results.items():
                (stage / key).mkdir()
                for name, payload in files.items():
                    (stage / key / name).write_bytes(payload)
            _rename_noreplace(stage, args.output)
    else:
        for key, files in results.items():
            for name, expected in files.items():
                if (EXAMPLES / key / name).read_bytes() != expected:
                    raise ValueError(f"Bundled gallery mismatch for {key}/{name}")
    print(f"Reproduced {len(results)} NAFNet-GAN source/estimate pairs and thumbnails.")


if __name__ == "__main__":
    main()

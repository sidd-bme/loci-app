"""Replay four pinned BioImage.IO NAFNet-GAN examples and their AI4Life source TIFFs.

Offline only. See docs/design/ZOO_NAFNET.md for fixture names and rights.
Use --export for a new private directory of scalar OME-TIFFs and a JSON receipt.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import sys
import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import tifffile
import torch
import yaml
from loci_engine import zoo_nafnet as nafnet
from loci_engine import zoo_nafnet_graph as graph
from loci_engine.export import _rename_noreplace
from zoo_restore_reference import metrics, read_tensor, verified


@dataclass(frozen=True)
class Source:
    record: int
    member: str
    size: int
    sha256: str
    crc32: str
    shape: tuple[int, ...]
    dtype: str
    page: int = 0

    @property
    def filename(self):
        return f"{self.record}-{Path(self.member).name}"

    def read(self, root):
        data = verified(root / "sources" / self.filename, self.size, self.sha256)
        with tifffile.TiffFile(io.BytesIO(data)) as tif:
            series = tif.series[0]
            # The CARE subset writes C for the stack dimension. The challenge
            # identifies these volumes as Z stacks. Select exactly one page.
            if (
                series.axes != ("CYX" if len(self.shape) == 3 else "YX")
                or series.shape != self.shape
                or str(series.dtype) != self.dtype
                or len(tif.pages) != (self.shape[0] if len(self.shape) == 3 else 1)
            ):
                raise ValueError(f"Unexpected challenge image geometry for {self.member}")
            plane = tif.pages[self.page].asarray(maxworkers=1)
        if plane.shape != self.shape[-2:] or not np.isfinite(plane).all():
            raise ValueError("Invalid challenge YX plane")
        return plane


SOURCES = {
    "nafnet-nuclei": Source(
        15624741,
        "small_images/noisy/1719.tif",
        131_328,
        "66566e83ac0d8b8154f29f4030636e9c501e5e15e10c59d04def8639b434249b",
        "4d865ddf",
        (256, 256),
        "uint16",
    ),
    "nafnet-planaria": Source(
        15615592,
        "small_crops/noisy/09900.tif",
        265_166,
        "c1f90ffbf37021f49497618141e9928fe9bed23549cf44364e60ca4a3fa8d533",
        "64320e1f",
        (16, 64, 64),
        "float32",
        5,
    ),
    "nafnet-poisson-gaussian": Source(
        15761900,
        "noisy/TP_G_L2_522_15.tif",
        262_480,
        "4c2605ce2b10b6337194c2dbb77f6a480da5e5a5505ebf8c95ee84307e933318",
        "b6931ce6",
        (512, 512),
        "uint8",
    ),
    "nafnet-tribolium": Source(
        15615943,
        "noisy/06401.tif",
        265_166,
        "ae5f4909f2561858529d852c7500b2106ca32ef74611a0beef6cb572295934cd",
        "13e620f5",
        (16, 64, 64),
        "float32",
        2,
    ),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_descriptor(folder, model):
    rdf = yaml.safe_load(verified(folder / "rdf.yaml", model.rdf_bytes, model.rdf_sha256))
    weights = rdf["weights"]["torchscript"]
    if (
        rdf["id"] != model.artifact_id
        or rdf["format_version"] != "0.5.10"
        or rdf["name"] != model.name
        or rdf["license"] != model.terms
        or rdf["config"] != {}
        or weights["source"] != nafnet.FILENAME
        or weights["sha256"] != model.sha256
        or weights["pytorch_version"] != "2.0.0"
        or "https://doi.org/" + rdf["cite"][0]["doi"] != nafnet.PUBLICATION
    ):
        raise ValueError("Unexpected NAFNet-GAN release identity")
    for prefix, operation, channel, sha in (
        ("input", "preprocessing", "noisy_intensity", model.input_sha256),
        ("output", "postprocessing", "denoised_intensity", model.output_sha256),
    ):
        (item,) = rdf[prefix + "s"]
        axes = [{"type": "batch", "size": 1}, {"type": "channel", "channel_names": [channel]}]
        for axis in ("y", "x"):
            size = (
                {"min": nafnet.MIN_SIDE, "step": nafnet.STEP}
                if prefix == "input"
                else {"tensor_id": "input", "axis_id": axis}
            )
            axes.append({"type": "space", "id": axis, "size": size})
        if (
            item["id"] != prefix
            or item["axes"] != axes
            or item[operation] != [{"id": "ensure_dtype", "kwargs": {"dtype": "float32"}}]
            or item["test_tensor"] != {"source": f"test_{prefix}.npy", "sha256": sha}
        ):
            raise ValueError("Unexpected NAFNet-GAN geometry, processing or test tensor")


def export_plane(stage, name, plane):
    path = stage / name
    identity = uuid.uuid5(uuid.NAMESPACE_URL, name + "/" + digest(plane.tobytes()))
    tifffile.imwrite(
        path,
        plane,
        ome=True,
        photometric="minisblack",
        metadata={"axes": "YX", "UUID": str(identity)},
    )
    np.testing.assert_array_equal(tifffile.imread(path), plane, strict=True)
    return digest(path.read_bytes())


def replay(root, model, stage):
    key = model.profile_id
    folder = root / model.artifact_id
    check_descriptor(folder, model)
    source = SOURCES[key]
    original = source.read(root)
    image = read_tensor(folder / "test_input.npy", model, model.input_sha256)
    target = read_tensor(folder / "test_output.npy", model, model.output_sha256)
    divisor = 141 if key == "nafnet-nuclei" else 1
    np.testing.assert_array_equal(original.astype("f4") / divisor, image, strict=True)
    image.setflags(write=False)
    actual = nafnet.predict(key, folder / nafnet.FILENAME, image)
    # Local engineering thresholds. None of these RDFs specifies a tolerance.
    np.testing.assert_allclose(actual.astype(float), target.astype(float), rtol=1e-5, atol=1e-5)
    errors = metrics(actual, target)
    errors["max_abs_over_input_span"] = errors["max_abs"] / float(np.ptp(image.astype(float)))
    if errors["max_abs_over_input_span"] > 1e-6:
        raise ValueError("Reference error exceeds one millionth of the input span")
    # Verify the managed bytes route and the unscaled challenge TIFF independently.
    frozen = verified(folder / nafnet.FILENAME, model.bytes, model.sha256)
    from_tiff = nafnet.predict(key, frozen, original)
    np.testing.assert_array_equal(from_tiff, actual * divisor, strict=True)
    files = {}
    if stage is not None:
        for suffix, plane in (
            ("", image),
            ("-publisher", target),
            ("-prediction", actual),
            ("-source", original),
        ):
            name = f"{key}{suffix}.ome.tif"
            files[name] = export_plane(stage, name, plane)
    return {
        "artifact": model.artifact_id,
        "descriptor": model.rdf_url,
        "descriptor_sha256": model.rdf_sha256,
        "weights_sha256": model.sha256,
        "tensor_input_sha256": model.input_sha256,
        "tensor_output_sha256": model.output_sha256,
        "shape_yx": model.shape_yx,
        "source": f"https://doi.org/10.5281/zenodo.{source.record}",
        "member": source.member,
        "member_sha256": source.sha256,
        "page_zero_based": source.page,
        "source_divisor": divisor,
        "source_prediction_float32_yx_sha256": digest(from_tiff.tobytes()),
        "comparison": errors,
        "tiff_sha256": files,
    }


def report(root, stage=None):
    result = {
        "scope": "Reproduction of published predictions, no biological validation",
        "local_tolerances": {"rtol": 1e-5, "atol": 1e-5, "max_abs_over_input_span": 1e-6},
        "python": platform.python_version(),
        "platform": platform.platform(),
        "torch": str(torch.__version__),
        "torch_git": torch.version.git_version,
        "cpu_threads": torch.get_num_threads(),
        "numpy": np.__version__,
        "tifffile": tifffile.__version__,
        "code_sha256": {
            p.name: digest(p.read_bytes())
            for p in map(Path, [__file__, nafnet.__file__, graph.__file__])
        },
        "models": {k: replay(root, m, stage) for k, m in nafnet.MODELS.items()},
    }
    if sys.platform == "darwin":
        import resource

        result["peak_rss_bytes"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return json.dumps(result, indent=2, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True, help="Absolute private fixture root")
    parser.add_argument("--export", type=Path, help="New private OME-TIFF and report folder")
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    if args.export:
        with tempfile.TemporaryDirectory(dir=args.export.parent) as scratch:
            stage = Path(scratch) / "planes"
            stage.mkdir(mode=0o700)
            text = report(args.root, stage)
            (stage / "receipt.json").write_text(text + "\n", encoding="utf-8")
            _rename_noreplace(stage, args.export)
    else:
        text = report(args.root)
    print(text)


if __name__ == "__main__":
    main()

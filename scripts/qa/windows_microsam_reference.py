"""Independent Windows single-thread µSAM DAPI replay, one variant per process.

Run with the locked engine Python and -I -B. --manifest lists the original URLs
and pins for a separate operator fetch into a flat --sources directory. Supply
the v3 checkpoints in --assets. This QA tool does no fetching or installation.
It measures float32 scores and requires exact masks, without approving score pins.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import importlib.util
import io
import json
import platform
import sys
import tempfile
from pathlib import Path
from types import MethodType, SimpleNamespace
from typing import NamedTuple

import numpy as np
from PIL import Image

PNG = (
    Path(__file__).resolve().parents[2]
    / "desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png"
)
PNG_SHA = "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381"
RAW_SHA = "a5ee5026c3c4f4976c224b366e46b861ce1590ff471570704569853f33fe202a"
RGB_SHA = "4262bd2b030bdc64c803b7019b5504cef05631cefb98198c555b2303e23fcf99"
BOX = [414, 820, 555, 995]
META = "dca509fe793f601edb92606367a655c15ac00fdf"
META_SHA = "83ddac05880369e35dd1030b5a469b09ecf898298a3b1a92dc5cc4c516d234fc"
MOBILE = "f706ad9c4eb7f219c00d9050e46328518ffb65d2"
ORACLE_SHA = "8409f64fb461ebc9ba869494fd413d6bf037aee06601708619351c84913afbc2"
ADAPTOR_SHA = "7dad546ee39511a71d4c3c3365687aa9e4f788b29e6a3535c7b66e7b77bc3f51"
GITHUB = "https://raw.githubusercontent.com"
MOBILE_URL = f"{GITHUB}/ChaoningZhang/MobileSAM/{MOBILE}"


class Variant(NamedTuple):
    arch: str
    repository: str
    size: int
    weight_sha: str
    mask_sha: str
    foreground: int
    raw_sum: int
    mac_score: float


# BioImage.IO CC-BY-4.0 v3 light-microscopy checkpoints and build 115
# single-thread Meta / publisher-adaptor replays on the Marzec DAPI plane.
VARIANTS = {
    "tiny": Variant(
        "vit_t",
        "faithful-chicken",
        40_677_198,
        "32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
        "ccc713a818e671b24f86c417606bdc7c39e9773a6861f9be358722de8aceaa70",
        13_503,
        9_570_918,
        0.925055742263794,
    ),
    "base": Variant(
        "vit_b",
        "diplomatic-bug",
        375_023_499,
        "ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
        "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614",
        12_759,
        9_492_608,
        0.9160588979721069,
    ),
    "large": Variant(
        "vit_l",
        "idealistic-rat",
        1_249_494_635,
        "cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
        "c69a946eadad1e5d6bf6b1e46b1b522011e79600251d156988d8de2b408f972b",
        13_249,
        9_544_216,
        0.9099079966545105,
    ),
}

# fmt: off
META_FILES = {
    "__init__.py": (427, "c8d8eb649610b2d51f138481a89617a3dcb61106465121dcb1c2f23affc84c30"),
    "automatic_mask_generator.py": (15148, "71c698d2b6cbf5a62eafa5f12106fdf3bff676102adf1aed2287df3b3990b4e0"),
    "build_sam.py": (2941, "77bc4faf728118625ddd184dc4e6375bd1b5c636fc66fb429f9fc5276f331cc5"),
    "modeling/__init__.py": (385, "47f6363b86c0bfaa7a6abf723975136d17fae4a5f002d2814a5cce8834d18980"),
    "modeling/common.py": (1479, "59a53bfa5d0a4d446df7f2bb57d2e95808b130601592b934600fb663d256ce17"),
    "modeling/image_encoder.py": (14420, "1665ada2902722c9a8cd566c840e324d623ef2b12f7d9ae9f38b24aed0e39886"),
    "modeling/mask_decoder.py": (6615, "6a2455e990515c67a061187c92c236b879b189f21ef6ebfce1627cae9a6b2f93"),
    "modeling/prompt_encoder.py": (8594, "bd8f2f5903f0647f55c21c608bcbb334eec2901ebe76aa41061b1c513df4a06f"),
    "modeling/sam.py": (7226, "2d501173b7345f6829f745a2ade240c98026f6b3237bf6cf8e9473405e86c54e"),
    "modeling/transformer.py": (8397, "566a8f6db8b608398de939548bd0f485b21752fda2bdda36900e6444ef938d11"),
    "predictor.py": (11649, "ab66c29ac0b5b204d23997ef49d8a2476f71b596ce97e35efbf116cfc2118fce"),
    "utils/__init__.py": (197, "34bd8069c54764e7b8d73a78905dbe6467140a2f73170875128f6ca4d8cdd0aa"),
    "utils/amg.py": (12712, "5c10f8dd63facb642ff090f61426b35b3c6c3a07e72839595cb04d74828b1d39"),
    "utils/onnx.py": (5812, "b4410ac1dc9a7bb3a09827520fa08454f9b397608775e2fe4ebfb7c8dbb02666"),
    "utils/transforms.py": (3972, "26a649f2bca8a4a24b4d56617487a9a54c4279e559b2b813c9de38f58a60107c"),
}
TINY_FILES = {
    "tiny_vit_sam.py": (24809, "e6432ce8eee4727e921ab5b0530631fd71453f760247734f8fe63604cff4d303", f"{MOBILE_URL}/mobile_sam/modeling/tiny_vit_sam.py"),
    "build_sam.py": (4695, "bc195e97cdb20286b7312421f790cbb943659ca4bf5babb60dbebc6400cf32ed", f"{MOBILE_URL}/mobile_sam/build_sam.py"),
    "MobileSAM.LICENSE": (11357, "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4", f"{MOBILE_URL}/LICENSE"),
    "TinyViT.LICENSE": (2067, "a6fd7405fa1855dda8e6333a46bb47e1c78a98a7414b9be20f8bbe90d35be1f6", f"{GITHUB}/microsoft/Cream/7479a638eed995866bad27a03f6a5584019e69f6/TinyViT/LICENSE"),
}
# fmt: on


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, size, digest):
    if (
        path.absolute() != path.resolve(strict=True)
        or not path.is_file()
        or path.stat().st_size != size
    ):
        raise ValueError(f"Unexpected path or size for {path.name}")
    with path.open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size or sha(data) != digest:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return data


def sources(tiny):
    """Return verified installed bytes and records requiring a separate fetch."""
    installed = importlib.util.find_spec("segment_anything")
    local = {}
    required = {
        "predictor_adaptor.py": (
            8877,
            ADAPTOR_SHA,
            "https://hypha.aicell.io/bioimage-io/artifacts/diplomatic-bug/files/predictor_adaptor.py?version=v3",
        )
    }
    if tiny:
        required.update(TINY_FILES)
    for name, (size, digest) in META_FILES.items():
        key = "segment_anything/" + name
        if installed and installed.origin:
            path = Path(installed.origin).parent / name
            if path.is_file() and path.stat().st_size == size:
                data = path.read_bytes()
                if sha(data) == digest:
                    local[key] = data
                    continue
        required[key] = (
            size,
            digest,
            f"{GITHUB}/facebookresearch/segment-anything/{META}/{key}",
        )
    manifest = {
        key: {
            "name": key.replace("/", "-"),
            "bytes": size,
            "sha256": digest,
            "url": url,
        }
        for key, (size, digest, url) in required.items()
    }
    return local, manifest


def tiny_oracle(tiny, builder):
    """Build 115 QA-only transform, with LF bytes even on Windows."""
    top = tiny[: tiny.index("from timm.models.layers")]
    shim = """# Loci local QA changes only. Microsoft TinyViT MIT and MobileSAM Apache-2.0.
# Omit timm registration, generic training and weight IO. All weights are replaced.
from torch.nn.init import trunc_normal_
from torch.nn.modules.utils import _pair as to_2tuple
from segment_anything.modeling import Sam, MaskDecoder, PromptEncoder, TwoWayTransformer
class TimmDropPath(nn.Module):
    def __init__(self, *a, **kw):
        raise AssertionError("The light-microscopy model must have stochastic depth disabled")
"""
    body = tiny[
        tiny.index("from typing import Tuple") : tiny.index("_checkpoint_url_format =")
    ]
    ctor = builder[
        builder.index("def build_sam_vit_t") : builder.index("    mobile_sam.eval()")
    ]
    data = (
        top
        + shim
        + body
        + "\n"
        + ctor
        + "    assert checkpoint is None\n    return mobile_sam.eval()\n"
    ).encode()
    if sha(data) != ORACLE_SHA:
        raise ValueError("Unexpected Tiny QA implementation")
    return data


def prepare(folder, root, tiny):
    # Never add the operator's directory, installed SAM or its bytecode to the
    # reference import path. Assemble only exact sources in a fresh directory.
    files, manifest = sources(tiny)
    for key, item in manifest.items():
        files[key] = checked(folder / item["name"], item["bytes"], item["sha256"])
    if tiny:
        inputs = {name: files.pop(name) for name in TINY_FILES}
        files["oracle_t.py"] = tiny_oracle(
            inputs["tiny_vit_sam.py"].decode(), inputs["build_sam.py"].decode()
        )
    digest = hashlib.sha256()
    for name in sorted(map(Path, META_FILES)):
        key = name.as_posix()
        digest.update(key.encode() + b"\0" + files["segment_anything/" + key] + b"\0")
    if digest.hexdigest() != META_SHA:
        raise ValueError("Unexpected Meta SAM source tree")
    for key, data in files.items():
        path = root / key
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as output:
            output.write(data)


def dapi(source):
    with Image.open(io.BytesIO(checked(source, 1_464_432, PNG_SHA))) as image:
        raw = np.array(image)
    if raw.shape != (1020, 1360) or raw.dtype != np.uint16 or sha(raw) != RAW_SHA:
        raise ValueError("Invalid native DAPI plane")
    scalar = raw.astype(np.float32)
    scalar -= scalar.min()
    scalar /= scalar.max() + np.float32(1e-7)
    rgb = np.repeat((scalar * 255).astype(np.uint8)[None, None], 3, axis=1)
    if sha(rgb) != RGB_SHA:
        raise ValueError("Invalid DAPI encoder input")
    return raw, rgb


def summary(spec, raw, masks, scores, features):
    if (
        masks.shape != (1, 1, 1, *raw.shape)
        or masks.dtype != np.uint8
        or scores.shape != (1, 1, 1)
        or scores.dtype != np.float32
        or not 0 < scores.item() <= 1
        or features.shape != (1, 256, 64, 64)
        or features.dtype != np.float32
        or not np.isfinite(features).all()
    ):
        raise ValueError("Invalid publisher output")
    mask = masks[0, 0, 0]
    digest = sha(mask.tobytes(order="C"))
    foreground = int(np.count_nonzero(mask))
    raw_sum = int(raw[mask != 0].sum(dtype=np.uint64))
    if (digest, foreground, raw_sum) != (spec.mask_sha, spec.foreground, spec.raw_sum):
        raise ValueError(
            "DAPI mask or raw measurement differs from the build 115 reference"
        )
    delta = int(scores.view(np.uint32).item()) - int(
        np.float32(spec.mac_score).view(np.uint32)
    )
    return {
        "score": scores.item(),
        "mac_score": spec.mac_score,
        "score_ulp_from_mac": delta,
        "mask_sha256": digest,
        "foreground_pixels": foreground,
        "raw_sum": raw_sum,
        "embedding_sha256": sha(features.tobytes(order="C")),
    }


def scheduled_attention(module, image):
    """As in verify_microsam_box, use Meta's Attention.forward two heads at a time."""
    import torch
    from segment_anything.modeling.image_encoder import Attention

    b, h, w, _ = image.shape
    qkv = module.qkv(image).reshape(b, h, w, 3, module.num_heads, -1)
    outputs = []
    for part in qkv.split(2, dim=4):
        group = SimpleNamespace(
            qkv=lambda _, part=part: part,
            num_heads=part.shape[4],
            scale=module.scale,
            use_rel_pos=module.use_rel_pos,
            rel_pos_h=module.rel_pos_h,
            rel_pos_w=module.rel_pos_w,
            proj=lambda value: value,
        )
        outputs.append(Attention.forward(group, image))
    return module.proj(torch.cat(outputs, dim=-1))


def predict(spec, assets, rgb):
    import torch
    from segment_anything import sam_model_registry

    tiny = spec.arch == "vit_t"
    if tiny:
        from oracle_t import build_sam_vit_t

        sam_model_registry["vit_t"] = build_sam_vit_t
    from predictor_adaptor import PredictorAdaptor

    with torch.device("cpu" if tiny else "meta"):
        predictor = PredictorAdaptor(spec.arch)
    network = predictor.sam_model
    # Deserialize precisely the bytes that passed verification, never a reopened path.
    model = checked(assets / f"{spec.arch}.pt", spec.size, spec.weight_sha)
    state = torch.load(io.BytesIO(model), map_location="cpu", weights_only=True)
    del model
    if not all(
        type(k) is str and isinstance(v, torch.Tensor) for k, v in state.items()
    ):
        raise ValueError("Expected a tensor state dictionary")
    network.load_state_dict(state, strict=True, assign=True)
    predictor.eval()
    network.eval()
    if any(buf.device.type != "cpu" for buf in network.buffers()):
        raise ValueError("Expected CPU buffers")
    if not tiny:
        for block in network.image_encoder.blocks:
            if block.window_size == 0:
                block.attn.forward = MethodType(scheduled_attention, block.attn)
    calls = []
    network.image_encoder.register_forward_pre_hook(lambda *_: calls.append(1))
    with torch.inference_mode():
        image = torch.from_numpy(rgb)
        boxes = torch.from_numpy(np.array([[BOX]], dtype=np.int64))
        masks, scores, features = predictor(image, box_prompts=boxes)
        for _ in range(6):
            again, score, _ = predictor(image, box_prompts=boxes)
            if not torch.equal(masks, again) or not torch.equal(scores, score):
                raise ValueError("Unstable repeat on fixed prompt")
        if len(calls) != 1:
            raise ValueError("Expected one image encoding")
        return masks.numpy(), scores.numpy(), features.numpy()


def runtime():
    if (
        sys.platform != "win32"
        or platform.machine().lower() not in {"amd64", "x86_64"}
        or sys.maxsize != 2**63 - 1
        or sys.version_info[:2] != (3, 12)
    ):
        raise RuntimeError("Requires Windows x64 Python 3.12")
    if (
        tuple(importlib.metadata.version(name) for name in ("torch", "torchvision"))
        != ("2.13.0", "0.28.0")
        or np.__version__ != "2.4.6"
    ):
        raise RuntimeError("Unexpected numerical packages")
    import torch
    import torchvision

    if (
        (torch.__version__, torchvision.__version__) != ("2.13.0+cpu", "0.28.0+cpu")
        or torch.version.cuda is not None
        or torch.version.git_version != "cf30153c4c131c8164ee7798e5022d810682e2cb"
    ):
        raise RuntimeError("Unexpected loaded PyTorch runtime")
    if importlib.util.find_spec("mobile_sam") or any(
        name.partition(".")[0] in {"segment_anything", "oracle_t", "predictor_adaptor"}
        for name in sys.modules
    ):
        raise RuntimeError("Reference modules must come only from verified sources")
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    torch.manual_seed(1024)
    return {
        "platform": "win32-x64",
        "python": platform.python_version(),
        "numpy": np.__version__,
        "torch": torch.__version__,
        "torchvision": torchvision.__version__,
        "torch_git": torch.version.git_version,
        "threads": torch.get_num_threads(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("variant", nargs="?", choices=VARIANTS)
    parser.add_argument("--manifest", action="store_true")
    parser.add_argument("--sources", type=Path)
    parser.add_argument("--assets", type=Path)
    parser.add_argument("--source", type=Path, default=PNG)
    args = parser.parse_args()
    if not (__debug__ and sys.flags.isolated and sys.dont_write_bytecode):
        parser.error("Run with -I -B and assertions enabled")
    if args.manifest:
        print(json.dumps(list(sources(args.variant in (None, "tiny"))[1].values())))
        return
    if not (args.variant and args.assets and args.sources):
        parser.error("Specify variant, --assets and --sources")
    spec = VARIANTS[args.variant]
    env = runtime()
    raw, rgb = dapi(args.source)
    with tempfile.TemporaryDirectory() as directory:
        prepare(args.sources, Path(directory), args.variant == "tiny")
        sys.path.insert(0, directory)
        try:
            result = summary(spec, raw, *predict(spec, args.assets, rgb))
        finally:
            sys.path.remove(directory)
    result.update(
        schema="loci.windows-microsam-reference/v1",
        arch=spec.arch,
        runtime=env,
        driver_sha256=sha(Path(__file__).read_bytes()),
        artifact=spec.repository + "/v3",
        weights_sha256=spec.weight_sha,
        weights_license="CC-BY-4.0",
        source_doi="10.5281/zenodo.4462097",
        source_license="CC-BY-4.0",
        png_sha256=PNG_SHA,
        raw_sha256=RAW_SHA,
        encoder_input_sha256=RGB_SHA,
        box_xyxy=BOX,
        meta_commit=META,
        meta_sha256=META_SHA,
        adaptor_sha256=ADAPTOR_SHA,
    )
    if args.variant == "tiny":
        result.update(mobilesam_commit=MOBILE, oracle_sha256=ORACLE_SHA)
    print(json.dumps(result, allow_nan=False, separators=(",", ":")))


if __name__ == "__main__":
    main()

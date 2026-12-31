"""Offline EM contracts. The four real publisher replays live in scripts/qa/zoo_em.py."""

import hashlib
import json
import math
import subprocess
import sys
from dataclasses import FrozenInstanceError, replace
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_em as em
from loci_engine import zoo_em_network as graph
from loci_engine.zoo_specialists import _profile

TWO = "em-mito-2d"
THREE = "em-mito-3d"
CELLS = "em-platynereis-cells-3d"
NUCLEI = "em-platynereis-nuclei-3d"
CONTRACT = {
    TWO: ("shivering-raccoon", 115_784_347, (0.0046, 0.0046), ("mitochondria", "boundary")),
    THREE: ("kind-seashell", 341_691_611, (0.03, 0.008, 0.008), ("mitochondria", "boundary")),
    CELLS: ("willing-hedgehog", 85_446_349, (0.025, 0.02, 0.02), ("boundary",)),
    NUCLEI: ("organized-badger", 85_446_477, (0.1, 0.08, 0.08), ("nucleus", "boundary")),
}


def test_no_optional_import_at_discovery_and_closed_registry():
    subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys; from loci_engine import zoo_em, zoo_em_network; "
            "assert not {'torch', 'torchvision', 'torch_em', 'bioimageio'} & sys.modules.keys()",
        ],
        check=True,
    )
    assert em.MODELS.keys() == CONTRACT.keys()
    with pytest.raises(TypeError):
        em.MODELS["extra"] = em.MODELS[TWO]
    with pytest.raises(FrozenInstanceError):
        em.MODELS[TWO].bytes = 0
    for alias in (None, [], "shivering-raccoon", TWO.upper()):
        with pytest.raises(ValueError, match="Unknown"):
            em.predict(alias, b"", None)


def _shapes(width, dims, outputs):
    # Generate the expected layout independently from the direct span reader.
    channels = [width * 2**i for i in range(5)]
    blocks = [1, *channels[:-1], *channels[:0:-1]]
    targets = [*channels, *channels[-2::-1]]
    for source, target in zip(blocks, targets, strict=True):
        yield (target, source, *(3,) * dims)
        yield (target, target, *(3,) * dims)
    for source in reversed(channels[1:]):
        yield (source // 2, source, *(1,) * dims)
    yield (outputs, width, *(1,) * dims)


@pytest.mark.parametrize("key", CONTRACT)
def test_specialist_identity_and_nonoverlapping_float_spans(key):
    model = em.MODELS[key]
    profile = _profile(
        model,
        "em",
        model.outputs,
        fixed_shape=model.shape,
        spacing_um=model.reference_spacing_um,
        dtypes=model.dtypes,
    )
    artifact, size, grid, outputs = CONTRACT[key]
    assert profile.id == key and profile.artifact_id == artifact
    assert profile.kind == f"specialist-maps-{len(grid)}d"
    assert profile.spacing_um == grid and profile.outputs == outputs
    assert profile.fixed_shape == ((512, 512) if key == TWO else (32, 256, 256))
    assert profile.dtypes == (("uint8", "float32") if key == THREE else ("uint8",))
    assert profile.version == "v0" and profile.terms == "CC-BY-4.0"
    assert profile.checkpoint.size == size and profile.checkpoint.filename == "weights.pt"
    base = f"https://hypha.aicell.io/bioimage-io/artifacts/{artifact}/files/"
    assert profile.url == base + "weights.pt?version=v0"
    assert profile.reference == base + "rdf.yaml?version=v0"
    spans = []
    shapes = _shapes(model.width, len(grid), len(outputs))
    for (w, b), shape in zip(graph._OFFSETS[artifact], shapes, strict=True):
        spans.extend([(w, w + math.prod(shape) * 4), (b, b + shape[0] * 4)])
    assert len(spans) == 46
    previous = 0
    for start, stop in sorted(spans):
        assert start % 64 == 0 and previous <= start < stop <= size
        previous = stop


@pytest.mark.parametrize(
    "key,doi,plane,raw_sha",
    [
        # Keep the original VNC publisher sample out of the distributed gallery.
        (
            TWO,
            "10.25378/janelia.24944739.v1",
            None,
            "41c049bd070d5de77c71b23d8cf5a8bcbfbef4d525044aef289513f1b233f72d",
        ),
        (
            THREE,
            "10.5281/zenodo.6630266",
            12,
            "0bd01ecde7575f76a3a9b8ab0d92da2221768da7168c51095fe37d0c71220e63",
        ),
        (
            CELLS,
            "10.5281/zenodo.6647695",
            16,
            "8415b88481451609a5567590ba199274e59a73d7fc3e7e7972e5c6058bc5ecdc",
        ),
        (
            NUCLEI,
            "10.5281/zenodo.6028098",
            20,
            "179588d285001cb255389806858c674e65f666ed8fca3d988c746a409a2e9239",
        ),
    ],
)
def test_gallery_binds_licensed_field_and_registered_display(key, doi, plane, raw_sha):
    model = em.MODELS[key]
    folder = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples" / key
    credit = json.loads((folder / "credit.json").read_text(encoding="utf-8"))
    assert credit["kind"] == "prediction" and credit["modelId"] == key
    assert (
        credit["modelVersion"] == model.version and credit["modelArtifactId"] == model.artifact_id
    )
    assert credit["modelCheckpointSha256"] == model.sha256
    assert credit["modelLicense"] == credit["imageLicense"] == "CC-BY-4.0"
    assert credit["sourceUrl"] == f"https://doi.org/{doi}"
    assert credit["sourcePixelArraySha256"] == raw_sha and credit["zeroBasedZ"] == plane
    assert (
        tuple(credit["sourceShape"]) == model.shape
        and tuple(credit["scoreSha256"]) == model.outputs
    )
    y, x, h, w = credit["cropYXHW"]
    assert 0 <= y < y + h <= model.shape[-2] and 0 <= x < x + w <= model.shape[-1]
    assert credit["files"].keys() == {"original.webp", "overlay.webp", "thumbnail.webp"}
    for name, info in credit["files"].items():
        data = (folder / name).read_bytes()
        assert data[8:16] == b"WEBPVP8L" and hashlib.sha256(data).hexdigest() == info["sha256"]
        with Image.open(folder / name) as image:
            assert image.mode == "RGB" and list(image.size) == info["dimensionsXY"]
            if name == "thumbnail.webp":
                assert image.width <= min(w, 320) and image.height <= min(h, 320)
            else:
                assert image.size == (w, h)
            r, g, b = image.split()
            gray = r.tobytes() == g.tobytes() == b.tobytes()
            assert gray == (name == "original.webp")


@pytest.mark.parametrize("key", CONTRACT)
def test_refuse_wrong_grid_dtype_mask_or_constant(key):
    x = np.zeros(em.MODELS[key].shape, dtype=np.uint8)
    with pytest.raises(ValueError, match="nonconstant"):
        em.predict(key, b"", x)
    x.flat[0] = 19
    for bad in (None, x[None], x[..., None], x[:, :-1], np.ma.array(x), x.astype("u2"), x.T[1:]):
        with pytest.raises(ValueError, match="native"):
            em.predict(key, b"", bad)
    if key != THREE:
        with pytest.raises(ValueError, match="native"):
            em.predict(key, b"", x.astype("f4"))
    else:
        with pytest.raises(ValueError, match="native"):
            em.predict(key, b"", x.transpose(1, 2, 0))
        f = x.astype(np.float32)
        for value in (np.nan, np.inf, -np.inf):
            f.flat[-1] = value
            with pytest.raises(ValueError, match="finite"):
                em.predict(key, b"", f)


def _repin(monkeypatch, model, payload):
    test = replace(model, sha256=hashlib.sha256(payload).hexdigest(), bytes=len(payload))
    monkeypatch.setattr(em, "MODELS", {test.profile_id: test})


def test_pin_and_immutable_snapshot_before_runtime_or_weight_read(monkeypatch):
    payload = b"offline pin test"
    _repin(monkeypatch, em.MODELS[TWO], payload)
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: pytest.fail("runtime"))
    monkeypatch.setattr(graph, "_params", lambda *_: pytest.fail("tensor read"))
    raw = np.arange(512**2, dtype=np.uint8).reshape(512, 512)
    for bad in (None, bytearray(payload), memoryview(payload), payload[:-1], payload[::-1]):
        with pytest.raises(ValueError, match="SHA-256"):
            em.predict(TWO, bad, raw)
    with runtime._EXECUTION_LOCK, pytest.raises(ValueError, match="busy"):
        em.predict(TWO, payload, raw)
    with pytest.raises(InterruptedError):
        em.predict(TWO, payload, raw, cancel_check=lambda: True)


@pytest.fixture
def cpu(monkeypatch):
    torch = pytest.importorskip("torch")
    monkeypatch.setattr(runtime, "_import_and_verify_runtime", lambda: (torch, {}))
    return torch


def _fixture(cpu, monkeypatch, key):
    shape = (32, 48) if key == TWO else (16, 32, 48)
    model = replace(em.MODELS[key], width=2, shape=shape)
    rng = np.random.default_rng(4152)
    raw = rng.integers(0, 255, shape, dtype=np.uint8)[..., ::-1]
    if key == THREE:
        raw = raw.astype(">f4") * 0.015625
    raw.flags.writeable = False
    parameters = []
    offsets = []
    payload = bytearray()
    for dims in _shapes(model.width, raw.ndim, len(model.outputs)):
        w = rng.standard_normal(dims, dtype=np.float32) / np.float32(math.sqrt(math.prod(dims[1:])))
        b = rng.standard_normal(dims[0], dtype=np.float32) / 8
        parameters.append((cpu.from_numpy(w), cpu.from_numpy(b)))
        offsets.append((len(payload), len(payload) + w.nbytes))
        payload.extend(w.tobytes())
        payload.extend(b.tobytes())
    monkeypatch.setattr(graph, "_OFFSETS", {model.artifact_id: offsets})
    _repin(monkeypatch, model, payload)
    return raw, bytes(payload), parameters


def _direct(torch, key, raw, parameters):
    """Use full images, original upsample-before-project order, no chunking or aliasing."""
    f = torch.nn.functional
    conv, pool, mode = (
        (f.conv2d, f.max_pool2d, "bilinear")
        if raw.ndim == 2
        else (f.conv3d, f.max_pool3d, "trilinear")
    )

    def pair(x, layer):
        for i in (layer, layer + 1):
            x = f.relu(conv(f.instance_norm(x), *parameters[i], padding=1))
        return x

    scales = [(2,) * raw.ndim] * 4
    if key == THREE:
        scales[:2] = [(1, 2, 2)] * 2
    a = raw.astype(np.float64)
    x = torch.from_numpy(((a - a.mean()) / (a.std() + 1e-6)).astype("f4"))[None, None]
    skips = []
    for index, scale in enumerate(scales):
        skips.append(pair(x, 2 * index))
        x = pool(skips[-1], scale)
    x = pair(x, 8)
    for i, scale in enumerate(reversed(scales)):
        x = f.interpolate(x, scale_factor=scale, mode=mode, align_corners=False)
        x = conv(x, *parameters[18 + i])
        x = pair(torch.cat((x, skips.pop()), dim=1), 10 + 2 * i)
    return conv(x, *parameters[-1]).sigmoid()[0].numpy()


@pytest.mark.parametrize("key", CONTRACT)
def test_slab_halos_projection_and_full_instance_statistics(cpu, monkeypatch, key):
    raw, payload, params = _fixture(cpu, monkeypatch, key)
    saved = raw.copy()
    monkeypatch.setattr(graph, "_COLUMN_ELEMENTS", 970)
    with runtime._torch_cpu_execution(cpu):
        ref = _direct(cpu, key, raw, params)
    maps = em.predict(key, payload, raw)
    np.testing.assert_array_equal(raw, saved, strict=True)
    assert tuple(maps) == CONTRACT[key][-1]
    for score, expected in zip(maps.values(), ref, strict=True):
        assert score.dtype == np.float32 and score.shape == raw.shape
        assert score.flags.owndata and score.flags.c_contiguous and not score.flags.writeable
        np.testing.assert_allclose(score, expected, rtol=0, atol=1e-5)


def test_in_place_convolution_keeps_odd_y_and_z_fringes(cpu, monkeypatch):
    rng = np.random.default_rng(61)
    field = cpu.from_numpy(rng.standard_normal((1, 3, 7, 17, 11), dtype=np.float32))
    weight = cpu.from_numpy(rng.standard_normal((3, 3, 3, 3, 3), dtype=np.float32) / 9)
    bias = cpu.tensor([0.5, -0.5, 0.125])
    monkeypatch.setattr(graph, "_COLUMN_ELEMENTS", 3 * 11 * 4 + 5)
    with runtime._torch_cpu_execution(cpu):
        expected = cpu.nn.functional.conv3d(field, weight, bias, padding=1).relu()
        result = graph._conv(field, weight, bias, lambda: None)
        assert result is field
        cpu.testing.assert_close(result, expected, rtol=0, atol=3e-6)


def test_finite_weights_and_cancellation_inside_real_network(cpu, monkeypatch):
    raw, payload, _ = _fixture(cpu, monkeypatch, THREE)
    corrupt = np.float32(np.nan).tobytes() + payload[4:]
    _repin(monkeypatch, em.MODELS[THREE], corrupt)
    with pytest.raises(ValueError, match="Non-finite"):
        em.predict(THREE, corrupt, raw)
    _repin(monkeypatch, em.MODELS[THREE], payload)
    hits = iter([False] * 25 + [True])
    before = cpu.get_num_threads(), cpu.are_deterministic_algorithms_enabled()
    with pytest.raises(InterruptedError):
        em.predict(THREE, payload, raw, cancel_check=lambda: next(hits))
    assert not runtime._EXECUTION_LOCK.locked()
    assert before == (cpu.get_num_threads(), cpu.are_deterministic_algorithms_enabled())


@pytest.mark.parametrize("failure", ["nan", "inf", "missing", "channels", "double", "revoked"])
def test_fail_closed_before_publication(cpu, monkeypatch, failure):
    raw, payload, _ = _fixture(cpu, monkeypatch, TWO)
    finished = False

    def bad_forward(model, data, x, check):
        nonlocal finished
        finished = True
        assert cpu.is_inference_mode_enabled() and cpu.get_num_threads() == 1
        if failure == "missing":
            return None
        if failure == "channels":
            return x
        y = x.repeat(1, 2, 1, 1)
        if failure == "double":
            return y.double()
        if failure == "revoked":
            return y
        return y.fill_(float(failure))

    def check():
        if finished and failure == "revoked":
            raise PermissionError("source revoked")

    monkeypatch.setattr(graph, "forward", bad_forward)
    with pytest.raises(PermissionError if failure == "revoked" else ValueError):
        em.predict(TWO, payload, raw, cancel_check=check)
    assert finished and not runtime._EXECUTION_LOCK.locked()

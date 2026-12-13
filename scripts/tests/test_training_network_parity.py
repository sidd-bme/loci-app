"""Parity and loss checks: loci_modeling.model.LociResidualUNet vs engine CellNetwork."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import numpy as np
import pytest

# Gate optional PyTorch dependency BEFORE importing loci_modeling or training_network.
torch = pytest.importorskip("torch")

_ARCHITECTURES: tuple[str, ...] = ("compact", "large")


def _load_modules() -> tuple[Any, Any, Any, Any, Any, Any]:
    repo_root = Path(__file__).resolve().parents[2]
    for src_dir in (repo_root / "engine" / "src", repo_root / "modeling" / "src"):
        src_text = str(src_dir)
        if src_text not in sys.path:
            sys.path.insert(0, src_text)

    from loci_engine import training_config, training_network, training_pixels
    from loci_modeling.contracts import ModelConfig
    from loci_modeling.losses import LociInstanceLoss
    from loci_modeling.model import LociResidualUNet

    return (
        training_config,
        training_network,
        training_pixels,
        ModelConfig,
        LociResidualUNet,
        LociInstanceLoss,
    )


def _build_matched_models(
    architecture: str,
    *,
    seed: int,
) -> tuple[Any, Any]:
    training_config, training_network, _, model_config_cls, ref_cls, _ = _load_modules()
    width, depth = training_config.ARCHITECTURES[architecture]
    ref_model = ref_cls(
        model_config_cls(
            in_channels=1,
            base_channels=width,
            depth=depth,
            group_norm_groups=8,
            dropout=0.0,
        )
    )
    engine_model = training_network.CellNetwork(architecture)

    generator = torch.Generator(device="cpu").manual_seed(seed)
    with torch.no_grad():
        for name, param in ref_model.named_parameters():
            if name.endswith(".bias"):
                param.normal_(0.0, 0.2, generator=generator)
            elif name.endswith(".1.weight") and not name.startswith("head.1."):
                signs = torch.where(
                    torch.rand(param.shape, generator=generator) >= 0.5,
                    torch.ones(param.shape),
                    -torch.ones(param.shape),
                )
                mags = torch.empty(param.shape).uniform_(0.4, 1.4, generator=generator)
                param.copy_(signs * mags)
            else:
                fan_in = float(np.prod(param.shape[1:]))
                std = float(np.sqrt(2.0 / max(fan_in, 1.0))) * 0.4
                param.normal_(0.0, std, generator=generator)

    state = {k: v.detach().clone() for k, v in ref_model.state_dict().items()}
    engine_model.load_state_dict(state, strict=True)
    ref_model.to(device="cpu", dtype=torch.float32)
    engine_model.to(device="cpu", dtype=torch.float32)
    return ref_model, engine_model


def _asymmetric_batch(batch_size: int, size: int, *, seed: int) -> torch.Tensor:
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[:size, :size].astype(np.float32)
    grad = 0.6 * (yy / (size - 1)) - 0.4 * (xx / (size - 1))
    samples = []
    for idx in range(batch_size):
        img = rng.standard_normal((size, size), dtype=np.float32) * 0.3 + grad + 0.1 * idx
        img[0:2, :] += 1.2
        img[:, -3:] -= 0.9
        img[1, 2] = 2.5 - 0.5 * idx
        samples.append(img[None])
    return torch.from_numpy(np.ascontiguousarray(np.stack(samples, axis=0), dtype=np.float32))


def _synthetic_target_batch(batch_size: int, size: int) -> torch.Tensor:
    _, _, training_pixels, _, _, _ = _load_modules()
    yy, xx = np.ogrid[:size, :size]
    targets_list = []
    for idx in range(batch_size):
        labels = np.zeros((size, size), dtype=np.uint32)
        if idx % 2 == 0:
            # Touching pair exercising foreground, shared boundary, and interior offsets.
            d1 = (yy - 26) ** 2 + (xx - 22) ** 2 <= 10**2
            d2 = (yy - 26) ** 2 + (xx - 40) ** 2 <= 10**2
            labels[d1] = np.uint32(2**31 + 1)
            labels[d2 & ~d1] = np.uint32(2**31 + 2)
        else:
            d3 = (yy - 36) ** 2 + (xx - 30) ** 2 <= 9**2
            labels[d3] = np.uint32(5)
        t, _ = training_pixels._targets(labels, scale=16.0)
        targets_list.append(t)
    return torch.from_numpy(np.ascontiguousarray(np.stack(targets_list, axis=0), dtype=np.float32))


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
def test_state_dict_keys_shapes_and_parameter_count_match_reference(architecture: str) -> None:
    ref_model, engine_model = _build_matched_models(architecture, seed=101)
    ref_state = ref_model.state_dict()
    eng_state = engine_model.state_dict()

    assert list(eng_state.keys()) == list(ref_state.keys())
    for key, ref_tensor in ref_state.items():
        eng_tensor = eng_state[key]
        assert eng_tensor.dtype == ref_tensor.dtype == torch.float32
        assert tuple(eng_tensor.shape) == tuple(ref_tensor.shape)
        assert torch.equal(eng_tensor, ref_tensor)
    assert sum(p.numel() for p in engine_model.parameters()) == sum(
        p.numel() for p in ref_model.parameters()
    )


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
@pytest.mark.parametrize("shape", ((64, 64), (128, 128), (53, 61)))
def test_forward_logits_match_reference_unet(
    architecture: str,
    shape: tuple[int, int],
) -> None:
    h, w = shape
    seed = 300 + h + w + (0 if architecture == "compact" else 50)
    ref_model, engine_model = _build_matched_models(architecture, seed=seed)
    ref_model.eval()
    engine_model.eval()

    rng = np.random.default_rng(seed + 7)
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    grad = 0.6 * (yy / (h - 1)) - 0.4 * (xx / (w - 1))
    samples = []
    for idx in range(2):
        img = rng.standard_normal((h, w), dtype=np.float32) * 0.3 + grad + 0.1 * idx
        img[0:2, :] += 1.2
        img[:, -3:] -= 0.9
        img[1, 2] = 2.5 - 0.5 * idx
        samples.append(img[None])
    batch = torch.from_numpy(np.ascontiguousarray(np.stack(samples, axis=0), dtype=np.float32))
    low_var = 0.5 + batch[:1] * 1e-3

    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        with torch.inference_mode():
            for inputs in (batch, low_var):
                expected = ref_model(inputs)
                actual = engine_model(inputs)
                assert actual.shape == expected.shape
                assert actual.dtype == torch.float32
                assert torch.isfinite(actual).all()
                torch.testing.assert_close(actual, expected, rtol=1e-5, atol=1e-5)
    finally:
        torch.set_num_threads(previous_threads)


@pytest.mark.parametrize("architecture", _ARCHITECTURES)
def test_loss_and_parameter_gradients_match_reference(architecture: str) -> None:
    _, training_network, _, _, _, ref_loss_cls = _load_modules()
    seed = 700 + (0 if architecture == "compact" else 100)
    ref_model, engine_model = _build_matched_models(architecture, seed=seed)
    ref_model.train()
    engine_model.train()

    inputs = _asymmetric_batch(2, 64, seed=seed + 13)
    targets = _synthetic_target_batch(2, 64)
    valid = torch.ones((2, 64, 64), dtype=torch.bool)

    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        ref_logits = ref_model(inputs)
        ref_loss, _ = ref_loss_cls()(ref_logits, targets)
        ref_loss.backward()

        eng_logits = engine_model(inputs)
        eng_loss = training_network.instance_loss(eng_logits, targets, valid)
        eng_loss.backward()
    finally:
        torch.set_num_threads(previous_threads)

    assert torch.isfinite(eng_loss)
    torch.testing.assert_close(eng_logits, ref_logits, rtol=1e-5, atol=1e-5)
    torch.testing.assert_close(eng_loss, ref_loss, rtol=1e-5, atol=1e-5)

    for (ref_name, ref_param), (eng_name, eng_param) in zip(
        ref_model.named_parameters(), engine_model.named_parameters(), strict=True
    ):
        assert eng_name == ref_name
        assert ref_param.grad is not None and eng_param.grad is not None
        assert torch.isfinite(eng_param.grad).all()
        torch.testing.assert_close(eng_param.grad, ref_param.grad, rtol=1e-4, atol=1e-5)


def test_instance_loss_empty_negative_batch_matches_reference_and_zero_offset_grad() -> None:
    _, training_network, _, _, _, ref_loss_cls = _load_modules()
    gen = torch.Generator(device="cpu").manual_seed(909)
    logits_base = torch.randn((2, 4, 32, 32), generator=gen, dtype=torch.float32)
    empty_targets = torch.zeros((2, 4, 32, 32), dtype=torch.float32)
    valid = torch.ones((2, 32, 32), dtype=torch.bool)

    ref_in = logits_base.clone().requires_grad_(True)
    ref_loss, _ = ref_loss_cls()(ref_in, empty_targets)
    ref_loss.backward()

    eng_in = logits_base.clone().requires_grad_(True)
    eng_loss = training_network.instance_loss(eng_in, empty_targets, valid)
    eng_loss.backward()

    assert torch.isfinite(eng_loss)
    torch.testing.assert_close(eng_loss, ref_loss, rtol=1e-5, atol=1e-5)
    assert ref_in.grad is not None and eng_in.grad is not None
    assert torch.isfinite(eng_in.grad).all()
    torch.testing.assert_close(eng_in.grad, ref_in.grad, rtol=1e-5, atol=1e-5)
    # No foreground interior exists, so offset heads receive exact zero gradient.
    assert torch.equal(eng_in.grad[:, 2:], torch.zeros_like(eng_in.grad[:, 2:]))


def test_instance_loss_cropped_vs_padded_equivalence_and_zero_padding_gradient() -> None:
    _, training_network, training_pixels, _, _, _ = _load_modules()
    h, w, size = 29, 37, 64
    yy, xx = np.ogrid[:h, :w]
    labels = np.zeros((h, w), dtype=np.uint32)
    labels[(yy - 14) ** 2 + (xx - 16) ** 2 <= 8**2] = 1
    t_np, _ = training_pixels._targets(labels, scale=12.0)
    cropped_targets = torch.from_numpy(np.stack([t_np, np.zeros_like(t_np)], axis=0))

    gen = torch.Generator(device="cpu").manual_seed(2026)
    cropped_logits = torch.randn((2, 4, h, w), generator=gen, dtype=torch.float32)

    # 1) Unpadded crop loss and gradients.
    crop_in = cropped_logits.clone().requires_grad_(True)
    crop_valid = torch.ones((2, h, w), dtype=torch.bool)
    crop_loss = training_network.instance_loss(crop_in, cropped_targets, crop_valid)
    crop_loss.backward()

    # 2) Padded window with adversarial finite logits and non-zero targets outside valid.
    pad_logits = torch.full((2, 4, size, size), 12.0, dtype=torch.float32)
    pad_logits[:, :, :h, :w] = cropped_logits
    pad_logits[:, :, h:, :] = -11.0
    pad_targets = torch.ones((2, 4, size, size), dtype=torch.float32)
    pad_targets[:, 2:, :, :] = -1.0
    pad_targets[:, :, :h, :w] = cropped_targets
    pad_valid = torch.zeros((2, size, size), dtype=torch.bool)
    pad_valid[:, :h, :w] = True

    pad_in = pad_logits.clone().requires_grad_(True)
    pad_loss = training_network.instance_loss(pad_in, pad_targets, pad_valid)
    pad_loss.backward()

    assert torch.isfinite(pad_loss)
    torch.testing.assert_close(pad_loss, crop_loss, rtol=1e-6, atol=1e-6)
    assert crop_in.grad is not None and pad_in.grad is not None
    torch.testing.assert_close(pad_in.grad[:, :, :h, :w], crop_in.grad, rtol=1e-6, atol=1e-6)
    # Padded pixels must contribute strictly zero gradient.
    invalid_mask = (~pad_valid).unsqueeze(1).expand_as(pad_in.grad)
    assert torch.equal(pad_in.grad[invalid_mask], torch.zeros_like(pad_in.grad[invalid_mask]))

    # 3) D4-transformed valid region (at bottom-right) keeps identical loss and zero pad grads.
    rot_logits = pad_logits.transpose(2, 3).flip(2, 3).detach().clone().requires_grad_(True)
    rot_targets = pad_targets.transpose(2, 3).flip(2, 3).detach().clone()
    rot_valid = pad_valid.transpose(1, 2).flip(1, 2).detach().clone()
    rot_loss = training_network.instance_loss(rot_logits, rot_targets, rot_valid)
    rot_loss.backward()

    torch.testing.assert_close(rot_loss, crop_loss, rtol=1e-6, atol=1e-6)
    assert rot_logits.grad is not None
    rot_invalid = (~rot_valid).unsqueeze(1).expand_as(rot_logits.grad)
    assert torch.equal(rot_logits.grad[rot_invalid], torch.zeros_like(rot_logits.grad[rot_invalid]))


def test_cell_network_end_to_end_with_sampled_padded_and_empty_patches() -> None:
    training_config, training_network, training_pixels, _, _, _ = _load_modules()
    cfg = training_config.settings(
        {
            **training_config.DEFAULTS,
            "patch_size": 64,
            "patches_per_field": 2,
            "augment": True,
            "diameter_px": 24,
            "downsample": 1,
        }
    )
    h, w = 27, 35
    image = np.linspace(0.1, 0.9, h * w, dtype=np.float32).reshape(h, w)
    pos_labels = np.zeros((h, w), dtype=np.uint32)
    pos_labels[6:20, 8:24] = np.uint32(2**31 + 3)
    neg_labels = np.zeros((h, w), dtype=np.uint32)

    rng = np.random.default_rng(42)
    batch_items = [
        next(iter(training_pixels.sample_patches(image, pos_labels, cfg, rng))),
        next(iter(training_pixels.sample_patches(image, neg_labels, cfg, rng))),
    ]
    xs = torch.from_numpy(np.stack([item[0] for item in batch_items], axis=0))
    ts = torch.from_numpy(np.stack([item[1] for item in batch_items], axis=0))
    vs = torch.from_numpy(np.stack([item[2] for item in batch_items], axis=0))

    torch.manual_seed(17)
    model = training_network.CellNetwork("compact")
    previous_threads = torch.get_num_threads()
    torch.set_num_threads(1)
    try:
        logits = model(xs)
        loss = training_network.instance_loss(logits, ts, vs)
        loss.backward()
    finally:
        torch.set_num_threads(previous_threads)

    assert logits.shape == (2, 4, 64, 64)
    assert torch.isfinite(logits).all()
    assert torch.isfinite(loss)
    for param in model.parameters():
        assert param.grad is not None and torch.isfinite(param.grad).all()

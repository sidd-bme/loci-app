"""Offline checks of fixed scSplit tensors and an independent named CPU calculation.

Only the two already pinned archives are accepted. The index is compared as
opaque bytes and literal names. Neither it nor any publisher code is executed.
"""

from __future__ import annotations

import hashlib
import io
import re
import zipfile

import numpy as np
from loci_engine import zoo_scsplit_network

_INDEX = "7307f6620642dd46e8e2273f5e7c5479b7f3362a0ce4915b0900bc73b79b0355"


def read_numeric(model, content):
    if len(content) != model.bytes or hashlib.sha256(content).hexdigest() != model.sha256:
        raise ValueError("The scSplit file does not match its pin.")
    base = model.filename.removesuffix(".pth")
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        index = archive.read(f"{base}/data.pkl")
        assert hashlib.sha256(index).hexdigest() == _INDEX
        names = re.findall(
            rb"X....((?:time_predictor1|indi[12])\.[a-z0-9_.]+?)(?:q.|r....)"
            rb"h\x03\(\(h\x04h\x05X....([0-9]+)",
            index,
            re.S,
        )
        assert [int(number) for _, number in names] == list(range(3, 542))
        layout = zoo_scsplit_network._layout(model.start)
        result = {}
        for i, (offset, shape) in enumerate(layout):
            member = archive.getinfo(f"{base}/data/{i}")
            assert member.compress_type == zipfile.ZIP_STORED
            data = archive.read(member)
            assert data == content[offset : offset + int(np.prod(shape)) * 4]
            if i >= 3:
                name = names[i - 3][0].decode("ascii")
                result[name] = np.frombuffer(data, "<f4").reshape(shape).copy()
        assert len(result) == 539
        return result


def reference(torch, model, params, raw, *, seed=0, train=False, initial_draws=False):
    """Test unstriped convolutions, dense attention, and the publisher sample harness."""
    f = torch.nn.functional
    state = {k: torch.from_numpy(v) for k, v in params.items()}
    x = (torch.from_numpy(raw.copy())[None, None].float() - model.input_mean) / model.input_sd

    def affine(key):
        return state[key + ".weight"], state.get(key + ".bias")

    def unet(base, image, ratio=None):
        def activation(y):
            return y * torch.sigmoid(y)

        if ratio is not None:
            signal = state[base + ".time_mlp.0.inv_freq"] * ratio
            encoding = torch.cat([signal.sin(), signal.cos()])[None]
            signal = f.linear(encoding, *affine(base + ".time_mlp.1"))
            time = f.linear(activation(signal), *affine(base + ".time_mlp.3"))

        def block(name, value, drop=0.0):
            y = f.group_norm(value, 16, *affine(name + ".block.0"))
            y = f.dropout(activation(y), drop, training=train)
            return f.conv2d(y, *affine(name + ".block.3"), padding=1)

        def res(path, value):
            key = base + "." + path + ".res_block"
            y = block(key + ".block1", value)
            if ratio is not None:
                y += f.linear(activation(time), *affine(key + ".mlp.1"))[:, :, None, None]
            y = block(key + ".block2", y, 0.2 if ratio is None else 0.1)
            if key + ".res_conv.weight" in state:
                value = f.conv2d(value, *affine(key + ".res_conv"))
            return y + value

        levels = [f.conv2d(image, *affine(base + ".downs.0"), padding=1)]
        for i in range(1, 8):
            if i % 2:
                levels.append(res(f"downs.{i}", levels[-1]))
            else:
                down = affine(f"{base}.downs.{i}.conv")
                levels.append(f.conv2d(levels[-1], *down, stride=2, padding=1))
        y = res("mid.0", levels[-1])
        key = base + ".mid.0.attn."
        hidden = f.group_norm(y, 16, *affine(key + "norm"))
        q, k, v = f.conv2d(hidden, *affine(key + "qkv")).chunk(3, dim=1)
        scores = torch.einsum("bchw,bcyx->bhwyx", q, k) / np.sqrt(128.0)
        probs = torch.softmax(scores.flatten(3), dim=-1).reshape_as(scores)
        del scores
        aggregated = torch.einsum("bhwyx,bcyx->bchw", probs, v).contiguous()
        del probs
        y = res("mid.1", y + f.conv2d(aggregated, *affine(key + "out")))
        for i in range(11):
            if i in (2, 5, 8):
                y = f.interpolate(y, scale_factor=2, mode="nearest")
                y = f.conv2d(y, *affine(f"{base}.ups.{i}.conv"), padding=1)
            else:
                y = res(f"ups.{i}", torch.cat([y, levels.pop()], dim=1))
        return block(base + ".final_conv", y)

    def ratio():
        y = unet("time_predictor1.unet", x)
        mask = f.conv2d(x, *affine("time_predictor1.foreground_mask.layer"), padding=3).sigmoid()
        return (f.relu(y) * mask).sum() / mask.sum()

    with torch.random.fork_rng(devices=[]):
        torch.random.default_generator.manual_seed(seed)
        if initial_draws:
            # Each built-in convolution or linear map initializes once per
            # weight and bias. Group-normalization uses constants.
            for key, value in state.items():
                if value.ndim >= 2:
                    torch.empty_like(value).uniform_()
                    bias = state.get(key.removesuffix(".weight") + ".bias")
                    if bias is not None:
                        torch.empty_like(bias).uniform_()
        times = (ratio().item(), (1 - ratio()).item())
        planes = []
        for i, time in enumerate(times):
            perturbation = torch.randn_like(x) * (x.new_tensor([time]) * 0.01)
            y = unet(f"indi{i + 1}.denoise_fn", x + perturbation, time)
            fraction = time / x.new_tensor([time])
            y = fraction * y + (1 - fraction) * (x + perturbation)
            torch.randn_like(x)
            planes.append(y * model.output_sd[i] + model.output_mean[i])
        return torch.cat(planes, dim=1)[0].numpy().copy(), times

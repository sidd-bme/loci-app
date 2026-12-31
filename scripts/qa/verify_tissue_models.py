"""Replay local read-only BioImage.IO tissue examples. See docs/design/TISSUE_MODELS.md."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from loci_engine.zoo_tissue import TISSUES, predict

REFERENCES = {
    "laid-back-lobster": (
        "test-input.npy",
        "d70f5d499cacf85e8f4f4462ca124f161f9f1421e08806bc8e6998c97ef78f3b",
        "test-output.npy",
        "7cf4558f605bcf83510ac5924197d78b4ec0b4d11a42f6d9abe8dcc7a0a0c8b8",
    ),
    "pioneering-rhino": (
        "test-input.npy",
        "77fd66a82053bcb394e977ae878a909bc0b6658a501af6aa8f2f44a246b8147d",
        "test-output.npy",
        "db510230bd9a582730cf5c99243316976387539bec85e988b7e386989de80ef7",
    ),
    "noisy-fish": (
        "test-input.npy",
        "b91b1c0479b4a91c07e5713a03b6b8f91016208ed26a2ded56c0853b0235f3c4",
        "test-output.npy",
        "41c6610040afead552ca03d522476a0fb873532a87d6b38a7d276b596e3e47ae",
    ),
    "passionate-t-rex": (
        "test_input.npy",
        "a87387b955ad04bd572ba8908ef764a4f6373b1e7fe40c5157769b26b522c882",
        "test_output.npy",
        "6d44d91c15a6c6053f83c7408e0e0910026a81dce985671d0a85a5cfe2400b11",
    ),
    "emotional-cricket": (
        "test_input.npy",
        "f1f8ca796543958272fa0886bf95fd2b60be86fcb382bddba5795d226c10b2e7",
        "test_output.npy",
        "9deff125e441645c0ce0c1839523becb1b3d35576c47d6a8074a4fe1daa96e42",
    ),
    "thoughtful-turtle": (
        "test_input.npy",
        "38060473430bdf2a3023ecc17175b0354c1bd22fae66d359935f50d6f6db62a8",
        "test_output.npy",
        "5248d96e6e02d6b8285fa4c813bbeba9dd2bbe97b84a0ced033fa2000c3bb0ad",
    ),
    "efficient-chipmunk": (
        "test-input.npy",
        "3a21cce709e342eeddd7dc9550b914b330f27907bd96bc20af9a0943691c8901",
        "test-output.npy",
        "76be4ff12017abd206a3bc825ea13324ae559d713f3a2d4b4c0173453231c7d8",
    ),
    "loyal-squid": (
        "test_input.npy",
        "267a77ef48438518b73f9001b9b29b77379f318bb38dc07f11d0c63777d67779",
        "test_output.npy",
        "5d893de75b71b900d7cf85f2896f9246e4fcd327706d822924a3d25f9c6914a0",
    ),
}


def tensor(root, name, digest):
    path = root / name
    if (
        path.stat().st_size > 16 * 1024**2
        or hashlib.sha256(path.read_bytes()).hexdigest() != digest
    ):
        raise ValueError(f"Incorrect reference {name}")
    return np.load(path, allow_pickle=False)


def replay(profile, root):
    base = root / profile.artifact_id
    x, xhash, y, yhash = REFERENCES[profile.artifact_id]
    original = tensor(base, x, xhash)[0, 0]
    before = original.copy()
    reference = tensor(base, y, yhash)[0]
    if profile.artifact_id == "passionate-t-rex":
        # The publisher stored logits for this one release.
        reference = 1 / (1 + np.exp(-reference))
    maps = predict(profile.profile_id, (base / profile.filename).read_bytes(), original)
    np.testing.assert_array_equal(before, original)
    for channel, expected in zip(profile.outputs, reference, strict=True):
        actual = maps[channel]
        np.testing.assert_allclose(actual, expected, atol=1e-4, rtol=1e-4, equal_nan=False)
        print(
            json.dumps(
                dict(
                    profile=profile.profile_id,
                    channel=channel,
                    shape=list(actual.shape),
                    max_error=float(np.abs(actual - expected).max()),
                    mean_error=float(np.abs(actual - expected).mean()),
                    checkpoint=profile.sha256,
                    input_sha256=xhash,
                    output_sha256=yhash,
                )
            ),
            flush=True,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("ids", nargs="*")
    args = parser.parse_args()
    for name in args.ids or TISSUES:
        replay(TISSUES[name], args.root)

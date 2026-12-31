"""Pinned BioImage.IO v3 µSAM SAM1 box-prompt weights (stdlib only)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

DEFAULT_MODEL_ID = "micro-sam-vit-b-lm"
_VIT_B_COMMIT = "d45ab70ece93a9eb3ca1e237b9067767b0a18263"
_V202_COMMIT = "d201e917384daeb70790886eea0a121a6a9c5b25"


def _weights_url(repository: str, architecture: str) -> str:
    return (
        f"https://hypha.aicell.io/bioimage-io/artifacts/{repository}"
        f"/files/{architecture}.pt?version=v3"
    )


@dataclass(frozen=True)
class Variant:
    model_id: str
    architecture: str
    repository: str
    weights_bytes: int
    weights_sha256: str
    weights_xxh128: str
    rdf_sha256: str
    filename: str
    store: str
    weights_url: str
    microsam_commit: str

    @property
    def is_em(self) -> bool:
        return self.model_id.endswith("-em-organelles")


VARIANTS: Mapping[str, Variant] = MappingProxyType(
    {
        "micro-sam-vit-b-lm": Variant(
            model_id="micro-sam-vit-b-lm",
            architecture="vit_b",
            repository="diplomatic-bug",
            weights_bytes=375_023_499,
            weights_sha256="ffe862fa5b58d78375506041faf0eb3927ced5b5391e8be383e6d7ac07aed924",
            weights_xxh128="fe9252a29f3f4ea53c15a06de471e186",
            rdf_sha256="4501e9b7931a69fe734f21fb9bd5f8b92b60b495e61a83d78b960414bcd4bb58",
            filename="vit_b.pt",
            store="microsam-vit-b-lm-v3",
            weights_url=_weights_url("diplomatic-bug", "vit_b"),
            microsam_commit=_VIT_B_COMMIT,
        ),
        "micro-sam-vit-t-lm": Variant(
            model_id="micro-sam-vit-t-lm",
            architecture="vit_t",
            repository="faithful-chicken",
            weights_bytes=40_677_198,
            weights_sha256="32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
            weights_xxh128="72ec5074774761a6e5c05a08942f981e",
            rdf_sha256="4c5b05a4fd161408c9217cb006babb2873e21882af02873d2ba6c1dd9d4042b5",
            filename="vit_t.pt",
            store="microsam-vit-t-lm-v3",
            weights_url=_weights_url("faithful-chicken", "vit_t"),
            microsam_commit=_V202_COMMIT,
        ),
        "micro-sam-vit-l-lm": Variant(
            model_id="micro-sam-vit-l-lm",
            architecture="vit_l",
            repository="idealistic-rat",
            weights_bytes=1_249_494_635,
            weights_sha256="cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
            weights_xxh128="017f20677997d628426dec80a8018f9d",
            rdf_sha256="4ab9ae69d6d0f331d1512814ce481ec5c94a0eb7f5a836bf5a8268d37ab36f4a",
            filename="vit_l.pt",
            store="microsam-vit-l-lm-v3",
            weights_url=_weights_url("idealistic-rat", "vit_l"),
            microsam_commit=_V202_COMMIT,
        ),
        # The same architectures and filenames serve both modalities. Each EM
        # checkpoint has its own publisher record, byte digest and managed store.
        "micro-sam-vit-t-em-organelles": Variant(
            model_id="micro-sam-vit-t-em-organelles",
            architecture="vit_t",
            repository="greedy-whale",
            weights_bytes=40_677_198,
            weights_sha256="3bc964e07d284cbd88d2c2c92b39d3565376f6fe1cac635474978000d2c57258",
            weights_xxh128="253474720c497cce605e57c9b1d18fd9",
            rdf_sha256="e807fb7d101c41bf3034fe80448813cd7d0127a7f1e612ba4ab8344f5c0fe3f5",
            filename="vit_t.pt",
            store="microsam-vit-t-em-organelles-v3",
            weights_url=_weights_url("greedy-whale", "vit_t"),
            microsam_commit=_V202_COMMIT,
        ),
        "micro-sam-vit-b-em-organelles": Variant(
            model_id="micro-sam-vit-b-em-organelles",
            architecture="vit_b",
            repository="noisy-ox",
            weights_bytes=375_023_499,
            weights_sha256="0e08dd7bf3761df3f2440dcf74b3bc7156dd3c61ced65e838c845dd06102a7ac",
            weights_xxh128="f3bf2ed83d691456bae2c3f9a05fb438",
            rdf_sha256="e69d12187c4840f88981ba74657dc58bc47859eda03ee00b3bab1869556e6720",
            filename="vit_b.pt",
            store="microsam-vit-b-em-organelles-v3",
            weights_url=_weights_url("noisy-ox", "vit_b"),
            microsam_commit=_V202_COMMIT,
        ),
        "micro-sam-vit-l-em-organelles": Variant(
            model_id="micro-sam-vit-l-em-organelles",
            architecture="vit_l",
            repository="humorous-crab",
            weights_bytes=1_249_494_635,
            weights_sha256="90f436ceb160b8b8edc8f688c4015a27fde3c2a1b7bf2d40c1a438fb669557e8",
            weights_xxh128="810b084b6e51acdbf760a993d8619f2d",
            rdf_sha256="a4a6ba3c88955b92bf41351ae3a30f0080f36919c2fcc5a5abf3163238493daf",
            filename="vit_l.pt",
            store="microsam-vit-l-em-organelles-v3",
            weights_url=_weights_url("humorous-crab", "vit_l"),
            microsam_commit=_V202_COMMIT,
        ),
    }
)


def variant(model_id: str = DEFAULT_MODEL_ID) -> Variant:
    """Return the exact pinned µSAM variant for a full model ID."""
    if type(model_id) is not str or model_id not in VARIANTS:
        raise ValueError("Select a supported µSAM model variant.")
    return VARIANTS[model_id]


__all__ = ["DEFAULT_MODEL_ID", "VARIANTS", "Variant", "variant"]

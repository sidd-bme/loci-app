"""Pinned BioImage.IO v3 µSAM light-microscopy model variants (stdlib only)."""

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
    }
)


def variant(model_id: str = DEFAULT_MODEL_ID) -> Variant:
    """Return the exact pinned µSAM variant for a full model ID."""
    if type(model_id) is not str or model_id not in VARIANTS:
        raise ValueError("Select a supported µSAM model variant.")
    return VARIANTS[model_id]


__all__ = ["DEFAULT_MODEL_ID", "VARIANTS", "Variant", "variant"]

import ast
import sys
from dataclasses import FrozenInstanceError, fields
from pathlib import Path

import pytest

from loci_engine import microsam_prompt as prompt
from loci_engine import microsam_setup as setup
from loci_engine import microsam_variants as variants
from loci_engine.microsam_variants import DEFAULT_MODEL_ID, VARIANTS, Variant, variant


def test_registry_is_immutable_and_exports_exact_variant_contract():
    assert DEFAULT_MODEL_ID == "micro-sam-vit-b-lm"
    assert set(VARIANTS) == {
        "micro-sam-vit-b-lm",
        "micro-sam-vit-t-lm",
        "micro-sam-vit-l-lm",
    }
    assert tuple(field.name for field in fields(Variant)) == (
        "model_id",
        "architecture",
        "repository",
        "weights_bytes",
        "weights_sha256",
        "weights_xxh128",
        "rdf_sha256",
        "filename",
        "store",
        "weights_url",
        "microsam_commit",
    )
    with pytest.raises(TypeError):
        VARIANTS["extra"] = variant()  # type: ignore[index]
    with pytest.raises(TypeError):
        del VARIANTS[DEFAULT_MODEL_ID]  # type: ignore[attr-defined]
    with pytest.raises(FrozenInstanceError):
        variant().repository = "other"  # type: ignore[misc]


def test_vit_b_matches_original_prompt_and_setup_constants():
    spec = variant()
    assert spec is VARIANTS[DEFAULT_MODEL_ID]
    assert spec == Variant(
        model_id=prompt.MODEL_ID,
        architecture="vit_b",
        repository="diplomatic-bug",
        weights_bytes=prompt.WEIGHTS_BYTES,
        weights_sha256=prompt.WEIGHTS_SHA256,
        weights_xxh128=prompt.WEIGHTS_XXH128,
        rdf_sha256=prompt.RDF_SHA256,
        filename=setup._FILENAME,
        store=setup._STORE,
        weights_url=prompt.WEIGHTS_URL,
        microsam_commit=prompt.MICROSAM_COMMIT,
    )


def test_vit_t_and_vit_l_pinned_identities_and_distinct_slots():
    v202 = "d201e917384daeb70790886eea0a121a6a9c5b25"
    assert variant("micro-sam-vit-t-lm") == Variant(
        model_id="micro-sam-vit-t-lm",
        architecture="vit_t",
        repository="faithful-chicken",
        weights_bytes=40_677_198,
        weights_sha256="32b92ab64959088878a1cc3e52b9b64aaa0ba4b24c98e9959746d7390bec7b7a",
        weights_xxh128="72ec5074774761a6e5c05a08942f981e",
        rdf_sha256="4c5b05a4fd161408c9217cb006babb2873e21882af02873d2ba6c1dd9d4042b5",
        filename="vit_t.pt",
        store="microsam-vit-t-lm-v3",
        weights_url=(
            "https://hypha.aicell.io/bioimage-io/artifacts/"
            "faithful-chicken/files/vit_t.pt?version=v3"
        ),
        microsam_commit=v202,
    )
    assert variant("micro-sam-vit-l-lm") == Variant(
        model_id="micro-sam-vit-l-lm",
        architecture="vit_l",
        repository="idealistic-rat",
        weights_bytes=1_249_494_635,
        weights_sha256="cf8dfed81398808d2463e40f1520e8f285a1822bff1fe2f5517a0c35aedbe9e0",
        weights_xxh128="017f20677997d628426dec80a8018f9d",
        rdf_sha256="4ab9ae69d6d0f331d1512814ce481ec5c94a0eb7f5a836bf5a8268d37ab36f4a",
        filename="vit_l.pt",
        store="microsam-vit-l-lm-v3",
        weights_url=(
            "https://hypha.aicell.io/bioimage-io/artifacts/idealistic-rat/files/vit_l.pt?version=v3"
        ),
        microsam_commit=v202,
    )
    all_specs = list(VARIANTS.values())
    for attr in (
        "model_id",
        "architecture",
        "repository",
        "weights_bytes",
        "weights_sha256",
        "weights_xxh128",
        "rdf_sha256",
        "filename",
        "store",
        "weights_url",
    ):
        assert len({getattr(item, attr) for item in all_specs}) == 3


def test_variant_accepts_only_exact_string_ids():
    class SubStr(str):
        pass

    for bad in (
        None,
        "",
        "vit_b",
        "vit_t",
        "vit_l",
        "vit-b",
        "MICRO-SAM-VIT-B-LM",
        " micro-sam-vit-b-lm ",
        "micro-sam-vit-h-lm",
        b"micro-sam-vit-b-lm",
        123,
        SubStr(DEFAULT_MODEL_ID),
    ):
        with pytest.raises(ValueError):
            variant(bad)  # type: ignore[arg-type]


def test_microsam_variants_uses_stdlib_only():
    source = Path(variants.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert alias.name.split(".", 1)[0] in sys.stdlib_module_names
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0 and node.module is not None
            assert node.module.split(".", 1)[0] in sys.stdlib_module_names

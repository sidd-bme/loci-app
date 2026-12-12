"""Single-picker PUMA uses bounded byte projection, never training deserialization."""

import hashlib
import io
import os
import stat
import zipfile
from pathlib import Path

import pytest

from loci_engine import puma_archive as archive
from loci_engine import research_tissue_integration as integration


def digest(data):
    return hashlib.sha256(data).hexdigest()


def test_bundled_conversion_evidence_identity():
    raw, record = archive._record()
    assert len(raw) == 150_198
    assert digest(raw) == "9383634f6840b382e343a9bdc8b73fa92e606ce05e251508ddb904aebe31c486"
    assert len(record["storage_sizes"]) == 148
    assert record["output_bytes"] == 185_432_060
    assert record["cut_offset"] == 80_620


@pytest.fixture
def small_archive(tmp_path, monkeypatch):
    # Deliberately invalid pickle bytes. Conversion can only copy a verified
    # byte range of metadata. Any attempt to deserialize the input would fail.
    metadata = b"reference-prefix+training-log"
    files = {
        "data.pkl": b"reference-prefixu.",
        "byteorder": b"little",
        "version": b"3\n",
        "data/0": bytes(range(32)),
    }
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, "w") as z:
        for name, value in {**files, "data.pkl": metadata}.items():
            z.writestr(archive.PREFIX + name, value)
        z.writestr(archive.PREFIX + "data/1", b"optimizer")
    original = tmp_path / "checkpoints.zip"
    with zipfile.ZipFile(original, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr(archive.TRAINING_MEMBER, inner.getvalue())
        compressed = z.getinfo(archive.TRAINING_MEMBER)
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as z:
        for name, value in files.items():
            info = zipfile.ZipInfo(archive.PREFIX + name, date_time=(1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o600) << 16
            z.writestr(info, value)
    canonical = output.getvalue()
    record = {
        "data_pickle_bytes": len(metadata),
        "data_pickle_sha256": digest(metadata),
        "cut_offset": len(b"reference-prefix"),
        "storage_sizes": {"0": len(files["data/0"])},
        "output_members": {k: {"bytes": len(v), "sha256": digest(v)} for k, v in files.items()},
        "output_bytes": len(canonical),
    }
    constants = {
        "ARCHIVE_BYTES": original.stat().st_size,
        "ARCHIVE_SHA256": digest(original.read_bytes()),
        "COMPRESSED_OFFSET": compressed.header_offset + 30 + len(archive.TRAINING_MEMBER),
        "COMPRESSED_BYTES": compressed.compress_size,
        "CHECKPOINT_BYTES": compressed.file_size,
        "CHECKPOINT_CRC32": compressed.CRC,
        "PUMA_ORIGINAL_CHECKPOINT_SHA256": digest(inner.getvalue()),
        "PUMA_WEIGHTS_SHA256": digest(canonical),
    }
    for name, value in constants.items():
        monkeypatch.setattr(archive, name, value)
    monkeypatch.setattr(archive, "_record", lambda: (b"approved reference", record))
    published = []

    def install(weights, receipt, *, cache_root, check):
        assert cache_root == tmp_path / "models"
        assert weights.read_bytes() == canonical
        assert receipt.read_bytes() == b"approved reference"
        published.append(True)
        return "verified"

    monkeypatch.setattr(archive, "import_puma_weights", install)
    return original, record, published


def test_only_exact_canonical_bytes_reach_existing_importer(small_archive):
    src, _, published = small_archive
    assert (
        archive.install_original(src, cache_root=src.parent / "models", check=lambda: None)
        == "verified"
    )
    assert published == [True]


@pytest.mark.parametrize("mutation", ["outer", "storage", "derived", "symlink", "cancel"])
def test_identity_errors_and_cancellation_never_publish(mutation, small_archive, monkeypatch):
    src, record, published = small_archive

    def check():
        if mutation == "cancel":
            raise InterruptedError("stop")

    if mutation == "outer":
        changed = bytearray(src.read_bytes())
        changed[0] ^= 1
        src.write_bytes(changed)
    elif mutation == "storage":
        record["output_members"]["data/0"]["sha256"] = "0" * 64
    elif mutation == "derived":
        monkeypatch.setattr(archive, "PUMA_WEIGHTS_SHA256", "0" * 64)
    elif mutation == "symlink":
        link = src.with_suffix(".link")
        link.symlink_to(src)
        src = link
    with pytest.raises((ValueError, InterruptedError)):
        archive.install_original(src, cache_root=src.parent / "models", check=check)
    assert published == []


@pytest.mark.skipif(
    not os.getenv("LOCI_QA_TISSUE_ORIGINAL_ARCHIVE"), reason="publisher archive not supplied"
)
def test_original_publisher_archive_installs_exact_approved_pair(tmp_path, monkeypatch):
    cache = tmp_path / "models"
    monkeypatch.setenv("LOCI_MODEL_HOME", str(cache))
    response = integration.native_import(
        {
            "profile_id": "puma-tissue-cpu",
            "archive_path": str(
                Path(os.environ["LOCI_QA_TISSUE_ORIGINAL_ARCHIVE"]).resolve(strict=True)
            ),
        }
    )
    assert response["profiles"][0]["store"]["provisioned"]
    verified = integration.store.inspect_store(cache, check=lambda: None, verify=True)
    assert verified["files_verified"] and verified["state"] == "verified"
    assert verified["weights_bytes"] == 185_432_060
    assert (
        verified["weights_sha256"]
        == "f32a81e49ff3fc60e0831fcb4e6c1bce311586151ef2257c0f1ddcf7792804ad"
    )
    assert (
        verified["conversion_receipt_sha256"]
        == "9383634f6840b382e343a9bdc8b73fa92e606ce05e251508ddb904aebe31c486"
    )

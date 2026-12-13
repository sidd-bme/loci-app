"""Offline selection from the real lock, then staging with tiny local archives."""

import ast
import hashlib
import io
import json
import tomllib
import zipfile

import pytest
from packaging.utils import parse_wheel_filename

from scripts import build_compute_bundle as builder

bundle = builder.bundle
PYPI = "https://files.pythonhosted.org/packages/ab/cd/" + "e" * 60 + "/"


def test_exported_core_matches_lock_and_frozen_pins(capsys, monkeypatch):
    lock = tomllib.loads((builder.ENGINE / "uv.lock").read_text())
    known = {
        (w["url"], w["size"], w["hash"])
        for pkg in lock["package"]
        for w in pkg.get("wheels", [])
    }
    packages = builder.export_core()
    monkeypatch.setattr(builder, "export_core", lambda: packages)
    assert builder.main(["--print-pins"]) == 0
    generated = ast.literal_eval(capsys.readouterr().out.split("=", 1)[1].strip())
    assert generated == bundle.DEPENDENCY_PINS
    direct = next(p for p in lock["package"] if p["name"] == "loci-engine")
    assert direct["version"] == bundle.ENGINE_VERSION
    for python, glibc in generated:
        wheels = builder.select_wheels(packages, python, glibc)
        versions = {}
        for wheel in wheels:
            assert (
                wheel.url,
                wheel.record["size"],
                "sha256:" + wheel.record["sha256"],
            ) in known
            name, version, _, tags = parse_wheel_filename(wheel.record["name"])
            assert name not in versions
            versions[name] = str(version)
            assert all(
                t.platform == "any"
                or (
                    t.platform.startswith("manylinux")
                    and t.platform.endswith("_x86_64")
                )
                for t in tags
            )
            if name == "numpy":
                assert {t.abi for t in tags} == {"cp" + python.replace(".", "")}
            if name == "cryptography":
                assert {t.platform for t in tags} == {
                    f"manylinux_{glibc.replace('.', '_')}_x86_64"
                }
        assert len(versions) == 49
        assert {d["name"] for d in direct["dependencies"]} <= versions.keys()
        assert {
            "pyjwt",
            "cryptography",
            "cffi",
            "pycparser",
            "uvicorn",
        } <= versions.keys()
        assert versions["scipy"] == ("1.17.1" if python == "3.11" else "1.18.1")
        assert not versions.keys() & {
            "torch",
            "cellpose",
            "onnx",
            "pyinstaller",
            "pywin32",
            "httpx2-jsfetch",
            "pytest",
        }


@pytest.fixture
def local(tmp_path, monkeypatch):
    engine = tmp_path / bundle.ENGINE_WHEEL
    info = f"loci_engine-{bundle.ENGINE_VERSION}.dist-info/"
    with zipfile.ZipFile(engine, "w") as archive:
        archive.writestr("loci_engine/__init__.py", "")
        archive.writestr("loci_engine/worker.py", "raise RuntimeError('never execute')")
        archive.writestr(
            info + "METADATA", f"Name: loci-engine\nVersion: {bundle.ENGINE_VERSION}\n"
        )
        archive.writestr(info + "WHEEL", "Tag: py3-none-any\n")
        archive.writestr(info + "RECORD", "")
    wheel = tmp_path / "fixture-1-py3-none-any.whl"
    with zipfile.ZipFile(wheel, "w") as archive:
        archive.writestr("fixture.py", "")
    raw = wheel.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    package = {
        "name": "fixture",
        "version": "1",
        "index": "https://pypi.org/simple",
        "wheels": [
            {"url": PYPI + wheel.name, "size": len(raw), "hashes": {"sha256": digest}}
        ],
    }
    pin = bundle.dependency_pin(
        [{"name": wheel.name, "size": len(raw), "sha256": digest}]
    )
    monkeypatch.setitem(bundle.DEPENDENCY_PINS, ("3.13", "2.34"), pin)
    monkeypatch.setattr(builder, "export_core", lambda: [package])
    monkeypatch.setattr(
        builder, "_download", lambda *_: pytest.fail("unexpected network")
    )
    return engine, wheel, package


def test_local_and_explicit_download_produce_identical_verified_bytes(
    tmp_path, local, capsys, monkeypatch
):
    engine, wheel, _ = local
    output = tmp_path / "bundle"
    args = ["--engine-wheel", str(engine), "--output", str(output)]
    assert builder.main([*args, "--wheelhouse", str(tmp_path)]) == 0
    digest = capsys.readouterr().out.strip()
    raw = (output / "manifest.json").read_bytes()
    assert digest == hashlib.sha256(raw).hexdigest()
    assert bundle.read_bundle(output, digest) == json.loads(raw)
    assert {p.name for p in output.iterdir()} == {
        "manifest.json",
        wheel.name,
        engine.name,
    }
    assert (output / wheel.name).read_bytes() == wheel.read_bytes()
    assert (output / engine.name).read_bytes() == engine.read_bytes()
    requested = []

    def download(url):
        requested.append(url)
        return io.BytesIO(wheel.read_bytes())

    monkeypatch.setattr(builder, "_download", download)
    assert builder.main([*args[:-1], str(tmp_path / "second"), "--download"]) == 0
    assert capsys.readouterr().out.strip() == digest
    assert requested == [PYPI + wheel.name]
    assert (tmp_path / "second" / "manifest.json").read_bytes() == raw


@pytest.mark.parametrize(
    "source", [[], ["--down"], ["--download", "--wheelhouse", "."]]
)
def test_cli_requires_explicit_unique_source(local, source, tmp_path):
    with pytest.raises(SystemExit, match="2"):
        builder.main(
            [
                "--engine-wheel",
                str(local[0]),
                "--output",
                str(tmp_path / "new"),
                *source,
            ]
        )


@pytest.mark.parametrize(
    "defect",
    [
        "missing",
        "bad-size",
        "bad-hash",
        "download",
        "link",
        "pin",
        "engine",
        "existing-directory",
        "existing-file",
    ],
)
def test_fail_closed_staging_preserves_inputs_and_old_output(
    tmp_path, local, monkeypatch, defect, capsys
):
    engine, wheel, package = local
    output = tmp_path / "bundle"
    source = ["--wheelhouse", str(tmp_path)]
    if defect == "missing":
        wheel.unlink()
    elif defect == "bad-size":
        wheel.write_bytes(wheel.read_bytes() + b"extra")
    elif defect == "bad-hash":
        wheel.write_bytes(b"x" + wheel.read_bytes()[1:])
    elif defect == "download":
        source = ["--download"]
        monkeypatch.setattr(builder, "_download", lambda _: io.BytesIO(b"truncated"))
    elif defect == "link":
        wheel.symlink_to(wheel.rename(tmp_path / "original"))
    elif defect == "pin":
        package["wheels"][0]["hashes"]["sha256"] = "a" * 64
    elif defect == "engine":
        engine.write_bytes(b"unusable")
    elif defect == "existing-directory":
        output.mkdir()
        (output / "keep").write_bytes(b"existing")
    else:
        output.write_bytes(b"existing")
    before = {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    with pytest.raises(SystemExit, match="2"):
        builder.main(["--engine-wheel", str(engine), "--output", str(output), *source])
    assert {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()} == before
    assert [p for p in tmp_path.iterdir() if p.is_dir()] == (
        [output] if defect == "existing-directory" else []
    )
    assert str(tmp_path) not in capsys.readouterr().err


@pytest.mark.parametrize(
    "url",
    [
        PYPI.replace("https:", "http:") + "fixture-1-py3-none-any.whl",
        PYPI.replace(".org", ".org.invalid") + "fixture-1-py3-none-any.whl",
        PYPI + "../fixture-1-py3-none-any.whl",
        PYPI + "fixture-2-py3-none-any.whl",
        PYPI + "other-1-py3-none-any.whl",
        PYPI + "fixture-1-py3-none-any.whl?token=x",
        PYPI + "fixture-1.tar.gz",
        PYPI + "fixture-1-cp313-cp313t-manylinux_2_28_x86_64.whl",
        PYPI + "fixture-1-cp313-cp313-manylinux_2_35_x86_64.whl",
        PYPI + "fixture-1-cp313-cp313-musllinux_1_2_x86_64.whl",
    ],
)
def test_rejects_invalid_source_or_incompatible_wheel(local, url):
    package = local[2]
    package["wheels"][0]["url"] = url
    with pytest.raises(ValueError):
        builder.select_wheels([package], "3.13", "2.34")


def test_no_redirect_or_arbitrary_url():
    with pytest.raises(bundle.BundleError, match="redirected"):
        builder._NoRedirect().redirect_request(
            None, None, 302, None, {}, "http://invalid"
        )
    with pytest.raises(bundle.BundleError, match="URL"):
        builder._download("file:///untrusted.whl")


@pytest.mark.parametrize(("profile", "count"), [("cpu", 13), ("cu126", 32)])
def test_training_dependencies_are_explicit_and_platform_pinned(profile, count):
    wheels = builder.training_wheels(profile, "3.13", "2.34")
    assert len(wheels) == count
    assert len({w.record["name"] for w in wheels}) == count
    assert {
        w.url for w in wheels if not w.url.startswith("https://files.pythonhosted.org/")
    } == {
        f"https://download-r2.pytorch.org/whl/{profile}/torch-2.13.0%2B{profile}-cp313-cp313-manylinux_2_28_x86_64.whl"
    }
    for python, glibc in [("3.12", "2.34"), ("3.13", "2.28")]:
        with pytest.raises(bundle.BundleError, match="3.13"):
            builder.training_wheels(profile, python, glibc)
    with pytest.raises(bundle.BundleError, match="URL"):
        builder._download(next(iter(builder.TORCH_URLS.values())) + "?fake=1")

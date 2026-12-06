"""Prepare a disposable native paired Cells study and read immutable evidence."""

import argparse
import hashlib
import json
import shutil
import sqlite3
import subprocess
from pathlib import Path


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def files(root):
    result = {}
    for path in sorted(root.rglob("*")):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError("A fixture may contain only regular files and directories")
        if path.is_file():
            result[path.relative_to(root).as_posix()] = digest(path)
    return result


def db_state(study):
    with sqlite3.connect(
        (study / "study.sqlite3").as_uri() + "?mode=ro", uri=True
    ) as db:
        assert db.execute("pragma integrity_check").fetchall() == [("ok",)]
        documents = [
            json.loads(row[0])
            for row in db.execute(
                "select record from documents where kind='observation_contrast' order by id"
            )
        ]
        results = [
            json.loads(row[0])
            for row in db.execute("select record from results order by id")
        ]
        other_documents = [
            [kind, ident, rev, hashlib.sha256(record.encode()).hexdigest()]
            for kind, ident, rev, record in db.execute(
                "select kind,id,revision,record from documents where kind not in ('observation_contrast','display') order by kind,id"
            )
        ]
        sources = [
            json.loads(row[0])
            for row in db.execute("select record from sources order by id")
        ]
    return {
        "comparisons": [r["data"] for r in documents],
        "result_records": results,
        "artifacts": files(study / "artifacts"),
        "other_documents": other_documents,
        "source_bindings": [
            {k: r[k] for k in ("id", "name", "sha256", "private_path")} for r in sources
        ],
    }


def prepare(oracle_file, output, worker):
    oracle = json.loads(oracle_file.read_text())
    source = Path(oracle["study"]).resolve(strict=True)
    assert source.parent == oracle_file.parent and source.suffix == ".loci-study"
    assert not output.exists() and not output.is_relative_to(source.parent)
    assert not any(
        (source / ("study.sqlite3" + ext)).exists()
        for ext in ("-journal", "-wal", "-shm")
    )
    manifest = files(source.parent)
    output.mkdir(mode=0o700)
    copied = output / source.name
    shutil.copytree(source, copied)
    state = db_state(copied)
    requests = []
    for i, item in enumerate(state["source_bindings"]):
        origin = Path(item["private_path"]).resolve(strict=True)
        assert origin.parent == source.parent and origin.name == item["name"]
        candidate = output / origin.name
        assert digest(origin) == item["sha256"]
        shutil.copyfile(origin, candidate)
        requests.append(
            {
                "id": str(i),
                "method": "research_relink",
                "params": {
                    "project": str(copied),
                    "source_id": item["id"],
                    "candidate": str(candidate),
                },
            }
        )
    child = subprocess.run(
        [worker],
        input="".join(json.dumps(r) + "\n" for r in requests),
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
    )
    replies = [json.loads(line) for line in child.stdout.splitlines() if line.strip()]
    assert {r["id"] for r in replies} == {r["id"] for r in requests} and all(
        "result" in r and not r.get("error") for r in replies
    ), replies
    clone = db_state(copied)
    assert (
        clone["comparisons"] == state["comparisons"]
        and clone["result_records"] == state["result_records"]
    )
    assert all(
        Path(r["private_path"]).parent == output
        and digest(Path(r["private_path"])) == r["sha256"]
        for r in clone["source_bindings"]
    )
    return {
        "study": str(copied),
        "original_manifest": manifest,
        "oracle": oracle,
        "state": clone,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    prep = subs.add_parser("prepare")
    for key in ("oracle", "output", "worker"):
        prep.add_argument(key, type=Path)
    state = subs.add_parser("state")
    state.add_argument("study", type=Path)
    fingerprint = subs.add_parser("fingerprint")
    fingerprint.add_argument("directory", type=Path)
    args = parser.parse_args()
    value = (
        prepare(args.oracle, args.output, args.worker)
        if args.command == "prepare"
        else db_state(args.study)
        if args.command == "state"
        else files(args.directory)
    )
    print(json.dumps(value))

"""The desktop worker uses UTF-8 JSON lines regardless of the pipe code page."""

import json
import os
import subprocess
import sys


def _worker(payload, encoding):
    process = subprocess.run(
        [sys.executable, "-B", "-m", "loci_engine.worker"],
        env={**os.environ, "PYTHONIOENCODING": encoding},
        input=payload,
        capture_output=True,
        check=True,
        timeout=20,
    )
    return [json.loads(line) for line in process.stdout.decode("utf-8").splitlines()]


def test_raw_utf8_and_ascii_escaped_json_address_the_same_study(tmp_path):
    project = tmp_path / "run-助手.loci-study"
    title = "助手 · 50 µm"
    create = {
        "id": "run-助手",
        "method": "research_create",
        "params": {"path": str(project), "title": title},
    }
    read = {"id": "確認", "method": "research_snapshot", "params": {"project": str(project)}}
    payload = json.dumps(create, ensure_ascii=False) + "\r\n" + json.dumps(read) + "\n"
    created, opened = _worker(payload.encode("utf-8"), "cp1252:strict")
    assert project.is_dir()
    assert created["id"] == create["id"]
    assert opened["id"] == read["id"]
    assert created["result"]["project"]["title"] == opened["result"]["project"]["title"] == title


def test_bad_utf8_fails_only_its_line_and_responses_are_utf8():
    payload = b'{"id":"\xff","method":"health"}\n  \r\n{bad json}\n{"id":3,"method":"health"}\n'
    invalid, malformed, healthy = _worker(payload, "utf-16:strict")
    assert invalid["id"] is None and invalid["error"]["type"] == "UnicodeDecodeError"
    assert malformed["id"] is None and malformed["error"]["type"] == "JSONDecodeError"
    assert healthy["id"] == 3 and healthy["result"]["status"] == "ready"

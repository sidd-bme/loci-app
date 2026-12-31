"""Independent readback of plate-group comparison snapshots against pinned plates."""

import argparse
import json
import math
from decimal import Decimal, localcontext
from fractions import Fraction
from pathlib import Path

from scripts.qa.plate_readback import PLATES, reference
from scripts.qa.well_group_readback import SCOPES, check

HEX = frozenset("0123456789abcdef")
# The recorded wavelength and read direction in the three pinned originals.
OPTICS = {
    "kinetic": {"wavelength_nm": 420},
    "absorbance": {"wavelength_nm": 450},
    "fluorescence": {"excitation_nm": 485, "emission_nm": 535, "direction": "TOP"},
}


def _num(x):
    return type(x) in (int, float) and math.isfinite(x)


def _exact(obj, want, label, extra=()):
    check(isinstance(obj, dict) and set(obj) == {*want, *extra}, f"{label} keys")
    for k, v in want.items():
        check(type(obj[k]) is type(v) and obj[k] == v, f"{label} {k}")


def _unique_obj(pairs):
    check(len(pairs) == len({k for k, _ in pairs}), "duplicate JSON key")
    return dict(pairs)


def _check_summary(summary, tokens, label):
    counts = {"numeric": len(tokens), "missing": 0, "overflow": 0}
    _exact(summary, counts, label, ("mean", "sample_sd"))
    mean, sd = summary["mean"], summary["sample_sd"]
    check(_num(mean) and _num(sd), f"{label} finite")
    with localcontext() as ctx:
        ctx.prec = 50
        vals = [Decimal(t) for t in tokens]
        center = sum(vals) / len(vals)
        spread = (sum((v - center) ** 2 for v in vals) / (len(vals) - 1)).sqrt()
        tol = max(Decimal("1e-15"), Decimal("1e-14") * max(map(abs, vals)))
        check(abs(Decimal(mean) - center) <= tol, f"{label} mean")
        check(abs(Decimal(sd) - spread) <= tol, f"{label} sample_sd")
        if min(vals) == max(vals):
            check(sd == 0, f"{label} identical readings")


def verify_snapshot(folder, name):
    filename, digest = PLATES[name][:2]
    readings = reference(folder, name)
    raw = (folder / f"{name}-snapshot.json").read_bytes().decode("utf-8")
    for secret, kind in ((digest, "digest"), (filename, "file"), (str(folder.resolve()), "path")):
        check(secret not in raw, f"{name} exposed {kind}")
    doc = json.loads(raw, object_pairs_hook=_unique_obj, parse_constant=lambda t: check(False, t))
    check(isinstance(doc, dict) and set(doc) == {"instrument_view", "measurements"}, f"{name} root")
    view, m = doc["instrument_view"], doc["measurements"]
    _exact(view, {"scope": "plate-groups"}, f"{name} view", ("sha256", "revision", "view_sha256"))
    for k in ("sha256", "view_sha256"):
        h = view[k]
        check(isinstance(h, str) and len(h) == 64 and set(h) <= HEX, f"{name} {k}")
    check(type(view["revision"]) is int and view["revision"] >= 1, f"{name} revision")
    kinetic, fl = name == "kinetic", name == "fluorescence"
    elapsed, signal = (150 if kinetic else None), ("Fluorescence" if fl else "Absorbance")
    header = {
        "schema": "loci.plate-comparison/v1",
        "reader": "gen5-kinetic/1" if kinetic else "kaleido-endpoint/1",
        "signal": signal, "signal_index": None, "unit": None, "orientation_warning": fl,
        "elapsed_s": elapsed, "round": 2 if kinetic else None,
        "group": "1", "reference_group": "2",
        "sampling_unit": "well", "biological_replicates": None,
        "evidence": {"traces": "withheld" if kinetic else "not_recorded", "spectrum": "not_linked"},
    }
    _exact(m, header, name, ("optics", "groups", "difference"))
    check(m["optics"] == OPTICS[name], f"{name} recorded optics")
    groups = m["groups"]
    check(isinstance(groups, dict) and set(groups) == {"1", "2"}, f"{name} groups")
    omit_g1 = set(SCOPES["1", "all"].split()) - set(SCOPES["1", "kept"].split())
    check(omit_g1 == {"C3"}, "SCOPES omitted well")
    omitted = []
    for key, scopes, omit in (("1", ("all", "kept"), omit_g1), ("2", ("all",), set())):
        grp, addrs = groups[key], SCOPES[key, "all"].split()
        check(isinstance(grp, dict) and set(grp) == {"wells", *scopes}, f"{name} g{key} keys")
        check(isinstance(grp["wells"], list) and len(grp["wells"]) == len(addrs), f"{name} g{key}")
        for w, addr in zip(grp["wells"], addrs, strict=True):
            tok, line, col = readings[addr, elapsed]
            want = {
                "well": addr, "omitted": addr in omit, "role": "plate",
                "line": int(line), "column": int(col), "status": "measured", "raw": tok,
            }
            _exact(w, want, f"{name} {addr}", ("value",))
            check(_num(w["value"]) and w["value"] == float(Decimal(tok)), f"{name} {addr} value")
            if w["omitted"]:
                omitted.append(addr)
        for scope in scopes:
            _check_summary(
                grp[scope],
                [readings[a, elapsed][0] for a in SCOPES[key, scope].split()],
                f"{name} g{key}.{scope}",
            )
    check(omitted == ["C3"], f"{name} omitted")
    diff = m["difference"]
    check(isinstance(diff, dict) and set(diff) == {"all", "kept"}, f"{name} difference keys")
    exact = {}
    for scope in ("all", "kept"):
        actual = diff[scope]
        check(_num(actual), f"{name} diff {scope}")
        g1 = [Fraction(readings[a, elapsed][0]) for a in SCOPES["1", scope].split()]
        g2 = [Fraction(readings[a, elapsed][0]) for a in SCOPES["2", "all"].split()]
        delta = sum(g1) / len(g1) - sum(g2) / len(g2)
        check(actual == float(delta), f"{name} once-rounded difference {scope}")
        exact[scope] = delta
    return {
        "name": name, "all": diff["all"], "kept": diff["kept"],
        "omitted": omitted, "elapsed_s": elapsed,
        "direction_reversed": (exact["all"] * exact["kept"]) < 0,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder
    print(json.dumps([verify_snapshot(folder, name) for name in PLATES], indent=2))

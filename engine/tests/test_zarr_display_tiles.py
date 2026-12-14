import base64
import io
from unittest.mock import patch

import numpy as np
import pytest
from PIL import Image
from test_ome_zarr import _store

from loci_engine import ome_zarr, research_rpc
from loci_engine.research_project import ResearchProject
from loci_engine.viewer_image import ViewerImageError, viewer_tile, zarr_display_tiles
from loci_engine.workbench import Workbench


def pixels(reply):
    with Image.open(io.BytesIO(base64.b64decode(reply["image"].split(",")[1]))) as image:
        return np.array(image)


def display(count):
    return [
        dict(
            channel=i,
            low=0.0,
            high=65535.0,
            gamma=0.8 + i / 4,
            visible=True,
            color=["#d45134", "#47aafb"][i],
            opacity=0.65,
        )
        for i in range(count)
    ]


@pytest.fixture()
def view(tmp_path):
    root, _ = _store(
        tmp_path / "raw", shapes=((1, 2, 2, 43, 71), (1, 2, 2, 22, 36)), chunks=(1, 1, 1, 20, 32)
    )
    p = ResearchProject.create(tmp_path / "tile.loci-study", "Unequal spacing")
    work = Workbench(p)
    try:
        s = work.import_native(str(root))
        selections = [
            dict(x=x, y=y, width=min(19, 71 - x), height=min(23, 43 - y), z=1, t=0, c=0, level=0)
            for y in range(0, 43, 23)
            for x in range(0, 71, 19)
        ]
        yield (
            work,
            root,
            dict(
                source_id=s["id"],
                source_sha256=s["sha256"],
                selections=selections,
                channels=display(2),
            ),
        )
    finally:
        work.close()


@pytest.mark.parametrize("channels", [1, 2])
def test_zarr_group_matches_whole_and_individual_tile_bytes_with_two_inventory_passes(
    view, channels
):
    work, _, req = view
    req["channels"] = display(channels)
    session = work._session(req["source_id"])

    def one(s):
        return viewer_tile(
            session, dict(source_id=req["source_id"], selection=s, channels=req["channels"])
        )

    whole = one(dict(x=0, y=0, width=71, height=43, c=0, t=0, z=1, level=0))
    expected = [one(s) for s in req["selections"]]
    with patch.object(ome_zarr, "_inventory", wraps=ome_zarr._inventory) as inventory:
        tiles = zarr_display_tiles(session, req)
        assert inventory.call_count == 2
    assert len(tiles) == 8 and tiles == expected
    joined = np.zeros_like(pixels(whole))
    for r in tiles:
        s = r["selection"]
        joined[s["y"] : s["y"] + s["height"], s["x"] : s["x"] + s["width"]] = pixels(r)
    assert np.ptp(joined) > 0
    np.testing.assert_array_equal(joined, pixels(whole))


def test_final_chunk_mutation_cannot_publish_any_tiles(view, monkeypatch):
    work, root, req = view
    session = work._session(req["source_id"])
    read = session.store._read_plane
    attempts = 0

    def drift(*args, **kw):
        nonlocal attempts
        plane = read(*args, **kw)
        attempts += 1
        if attempts == 16:
            (root / "extra-unexpected").write_bytes(b"changed")
        return plane

    monkeypatch.setattr(session.store, "_read_plane", drift)
    with pytest.raises(ome_zarr.OMEZarrSourceChangedError):
        zarr_display_tiles(session, req)
    assert attempts == 16


@pytest.mark.parametrize(
    "changes",
    [
        {"z": 0},
        {"t": 1},
        {"c": 1},
        {"level": 1},
        {"z_stop": 2},
        {"width": 513},
        {"x": 1},
        {"height": False},
    ],
)
def test_mixed_planes_projections_duplicates_and_invalid_grid_rejected_before_io(view, changes):
    work, _, req = view
    session = work._session(req["source_id"])
    req["selections"] = [req["selections"][0], {**req["selections"][1], **changes}]
    with (
        patch.object(
            session, "region_reader", side_effect=AssertionError("read before validation")
        ),
        pytest.raises(ViewerImageError),
    ):
        zarr_display_tiles(session, req)


def test_trusted_rpc_rechecks_identity_and_limits(view):
    work, _, req = view
    before = research_rpc._ACTIVE
    try:
        research_rpc._ACTIVE = None

        def send(**updates):
            return research_rpc.dispatch_research(
                "research_zarr_display_tiles",
                {"project": str(work.project.root), "request": {**req, **updates}},
            )

        out = send()
        assert [d["selection"] for d in out["tiles"]] == req["selections"]
        for bad in [
            dict(source_sha256="f" * 64),
            dict(selections=[]),
            dict(selections=req["selections"] * 2),
            dict(source_id="wrong"),
            dict(projection="mean"),
            dict(overview=True),
            dict(channels=[]),
        ]:
            with pytest.raises(ValueError):
                send(**bad)
    finally:
        if research_rpc._ACTIVE:
            research_rpc._ACTIVE.close()
        research_rpc._ACTIVE = before

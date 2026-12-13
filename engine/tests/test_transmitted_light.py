"""Instrument-free regression fixtures. Never interpret these as cell accuracy."""

import asyncio
import base64
import copy
import io
import json

import numpy as np
import pytest
import tifffile
from mcp.client.session import ClientSession
from mcp.client.stdio import stdio_client
from PIL import Image
from scipy import ndimage as ndi
from test_agent_policy import make_study, specification
from test_research_mcp import stdio_parameters

from loci_engine.agent_policy import load_policy, write_policy
from loci_engine.quantitative import Geometry, segment_scalar
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_mcp import PolicyAgent, protocol_image_result
from loci_engine.research_project import ResearchProject
from loci_engine.transmitted_light import VERSION, segment_transmitted
from loci_engine.workbench import Workbench

G = Geometry.diagonal((0.4, 0.4), "um")
BUDGET = 64 * 1024**2


def parameters(**kw):
    p = dict(
        method="transmitted_light",
        modality="brightfield",
        polarity="dark",
        diameter_px=32,
        sensitivity=0,
        exclude_border=False,
        add_seeds=[],
        remove_seeds=[],
    )
    return {**p, **kw}


def field():
    y, x = np.indices((157, 237))
    r = np.minimum(np.hypot(y - 62, x - 107), np.hypot(y - 62, x - 135))
    mask = r < 16
    return (29000 + 27 * x - 19000 * mask + 9000 * ((r >= 16) & (r < 19))).astype(np.uint16), mask


def run(a, **kw):
    return segment_transmitted(a, G, parameters(**kw), working_bytes=BUDGET)


@pytest.mark.parametrize("mode", ["phase_contrast", "brightfield"])
@pytest.mark.parametrize("polarity", ["dark", "bright"])
def test_native_illumination_halo_polarity_and_tile_seams(mode, polarity):
    a, mask = field()
    if polarity == "bright":
        a = 65535 - a
    immutable = a.copy()
    settings = parameters(modality=mode, polarity=polarity)
    reference, rec, seeds = segment_transmitted(a, G, settings, working_bytes=BUDGET)
    assert reference.dtype == np.uint32 and rec["count"] == len(seeds) == 2
    assert ((reference > 0) & mask).sum() / ((reference > 0) | mask).sum() > 0.85
    for tile in (64, 111, 1024):
        labels, record, points = segment_transmitted(
            a, G, settings, working_bytes=BUDGET, tile_size=tile
        )
        assert np.array_equal(labels, reference) and record == rec and points == seeds
    np.testing.assert_array_equal(a, immutable)


@pytest.mark.parametrize("kind", ["flat", "noise", "shading"])
def test_no_objects_on_empty_control(kind):
    a = np.zeros((192, 256))
    if kind == "noise":
        a = np.random.default_rng(109).normal(0, 1, a.shape)
    if kind == "shading":
        a += np.arange(256)
    labels, record, points = run(a)
    assert not labels.any() and not points and not record["count"]


@pytest.mark.parametrize("center,radius", [(4, 16), (80, 19.2)])
def test_tied_maxima_produce_one_repeatable_center_per_disc(center, radius):
    y, x = np.indices((160, 160))
    image = (30000 - 15000 * (np.hypot(y - center, x - center) < radius)).astype(np.uint16)
    labels, record, points = run(image)
    assert len(points) == record["count"] == 1
    assert labels[center, center] == 1
    tiled, metadata, seeds = segment_transmitted(
        image, G, parameters(), working_bytes=BUDGET, tile_size=64
    )
    assert points == seeds and record == metadata and np.array_equal(labels, tiled)
    assert not run(image, remove_seeds=points)[0].any()


def test_noisy_corner_and_interior_disc_have_separate_centers():
    y, x = np.indices((160, 160))
    rng = np.random.default_rng(109)
    for _ in range(2):
        image = rng.normal(30000, 500, (160, 160)).astype(np.float32)
        image[(np.hypot(y - 4, x - 4) < 16) | (np.hypot(y - 80, x - 80) < 16)] -= 12000
        labels, record, points = run(image)
        assert record["count"] == len(points) == 2
        assert labels[4, 4] == 1 and labels[80, 80] == 2


@pytest.mark.parametrize("diameter,sigma", [(6, 1.5), (12, 1.5), (32, 3.0)])
@pytest.mark.parametrize("mode", ["phase_contrast", "brightfield"])
def test_empty_correlated_background_and_sensor_impulses(diameter, sigma, mode):
    rng = np.random.default_rng(109)
    background = ndi.gaussian_filter(rng.normal(30000, 300, (256, 256)).astype(np.float32), sigma)
    dead = np.full((128, 128), 30000, np.uint16)
    dead[64, 64] = 0
    impulses = np.full_like(dead, 30000)
    impulses[rng.random(dead.shape) < 0.005] = 0
    for image in (dead, 65535 - dead, impulses, background):
        original = image.copy()
        labels, record, points = run(image, modality=mode, diameter_px=diameter)
        assert not labels.any() and not points and not record["count"]
        np.testing.assert_array_equal(image, original)
    # Rejecting all small objects would also pass the empty controls.
    y, x = np.indices(background.shape)
    background[np.hypot(y - 128, x - 128) < diameter / 2] -= 12000
    background[30, 80] = 0
    labels, record, points = run(background, modality=mode, diameter_px=diameter)
    assert record["count"] == len(points) == 1
    assert labels[128, 128] == 1 and not labels[30, 80]


def test_edits_equal_seed_rerun_and_validate_every_coordinate():
    a, _ = field()
    _, _, points = run(a)
    one, rec, _ = run(a, remove_seeds=[points[0]])
    assert rec["count"] == one.max() == 1
    replace = [points[0][0] + 1, points[0][1]]
    _, rec, observed = run(a, remove_seeds=[points[0]], add_seeds=[replace])
    assert rec["count"] == 2 and replace in observed and points[0] not in observed
    for changes in [
        dict(add_seeds=[[0, 0]]),
        dict(remove_seeds=[[0, 0]]),
        dict(add_seeds=points),
        dict(add_seeds=[[True, 2]]),
        dict(add_seeds=[[237, 0]]),
        dict(add_seeds=[[0, 157]]),
        dict(remove_seeds=points, add_seeds=points),
        dict(remove_seeds=[points[0]] * 129),
        dict(diameter_px=5.99),
        dict(sensitivity=np.inf),
        dict(modality="auto"),
        dict(polarity="guess"),
        dict(exclude_border=0),
        dict(threshold=3),
    ]:
        with pytest.raises(ValueError):
            run(a, **changes)
    with pytest.raises(ValueError, match="budget"):
        segment_transmitted(a, G, parameters(), working_bytes=1024)
    with pytest.raises(ValueError):
        segment_scalar(a, G, parameters())


def test_border_policy_at_native_edge():
    y, x = np.indices((145, 178))
    mask = (np.hypot(y - 74, x - 6) < 16) | (np.hypot(y - 50, x - 84) < 16)
    assert run(~mask)[1]["count"] == 2
    labels, record, points = run(~mask, exclude_border=True)
    assert record["count"] == 1 and labels[50, 84] == 1 and not labels[:, 0].any()
    # Seeds partition before filtering. Even a discarded border marker can
    # influence its neighbour, so the user can still explicitly remove it.
    assert record["diagnostics"]["seed_count"] == len(points) == 2
    (border,) = [p for p in points if not labels[p[1], p[0]]]
    edited, _, remaining = run(~mask, exclude_border=True, remove_seeds=[border])
    assert len(remaining) == 1 and np.array_equal(edited, labels)
    with pytest.raises(ValueError, match="filtered cell"):
        run(~mask, exclude_border=True, add_seeds=[[0, 65]])


def png(data):
    assert data.startswith("data:image/png;base64,")
    return Image.open(io.BytesIO(base64.b64decode(data.split(",")[1], validate=True)))


def test_task_preview_correction_reopen_and_raw_measurement(tmp_path):
    scene = tmp_path / "source.ome.tif"
    a, _ = field()
    raw = np.arange(a.size, dtype=np.uint16).reshape(a.shape)
    tifffile.imwrite(
        scene,
        np.stack([a, raw]),
        ome=True,
        metadata={
            "axes": "CYX",
            "Channel": {"Name": ["Body", "Raw"]},
            "PhysicalSizeX": 0.4,
            "PhysicalSizeY": 0.4,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
        },
    )
    original = scene.read_bytes()
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Transmitted light"))
    source = wb.import_native(str(scene))
    req = {
        "source_id": source["id"],
        "selection": {"x": 31, "y": 15, "width": 155, "height": 96},
        "recipe": {
            "segmentation": parameters(),
            "measurement_channels": [1],
            "working_bytes": BUDGET,
        },
    }
    pre = wb.recipe_preflight(req)
    assert pre["estimated_working_bytes"] == 155 * 96 * 184
    for extra in ({"steps": [{"op": "gaussian", "sigma": 1}]}, {"working_bytes": 1024}):
        with pytest.raises(ValueError):
            wb.validate_recipe({**req, "recipe": {**req["recipe"], **extra}})
    with pytest.raises(ValueError):
        wb.validate_recipe({**req, "selection": {"z": 0, "z_stop": 1}})
    with pytest.raises(ValueError):
        wb.run_recipe({**req, "include_overlay": True})
    with pytest.raises(ValueError, match="Otsu"):
        wb.validate_preview({**req, "include_overlay": True})
    for baseline in (True, False):
        request = copy.deepcopy(req)
        if baseline:
            request["include_overlay"] = True
            request["recipe"]["segmentation"] = {
                "method": "components",
                "threshold": "otsu",
                "polarity": "dark",
            }
        job = submit_job(wb, request, f"test-preview-{baseline}", "preview_recipe")
        prev = run_job(wb, job["id"])
        assert prev["preview"] and not prev["adopted"] and "result" not in prev
        if baseline:
            expected = wb.run_recipe(
                {k: v for k, v in request.items() if k != "include_overlay"}, preview=True
            )
            assert prev["object_count"] == len(expected["measurements"]) > 0
            assert prev["measurements"] == []
            assert prev["provenance"]["measurement_basis"] == "comparison-only-no-measurements"
        assert png(prev["label_image"]).size == png(prev["image"]).size == (155, 96)
        assert png(prev["label_image"]).convert("RGBA").getchannel("A").getextrema() == (0, 255)
    assert len(prev["seed_points"]) == prev["object_count"] == 2
    assert not wb.project.list_results()
    job = submit_job(wb, req, "native-run")
    result = run_job(wb, job["id"])["result"]
    assert (
        result["source_sha256"] == source["sha256"]
        and result["method_label"] == "Transmitted-light segmentation"
    )
    binding = {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    parent = wb.project.result(result["id"])
    assert parent["provenance"]["segmentation"]["algorithm_version"] == VERSION
    labels = wb.project.load_array(parent["arrays"]["labels"])
    assert np.array_equal(labels, run(a[15:111, 31:186])[0])
    for row in parent["provenance"]["measurements"]:
        assert row["intensity"]["2: Raw"]["mean"] == pytest.approx(
            raw[15:111, 31:186][labels == row["label"]].mean()
        )
    info = wb.execute("correction_info", binding)
    child = wb.execute(
        "correct_result",
        {
            **binding,
            "operations": [
                {
                    "op": "merge",
                    "source_labels": [1, 2],
                    "target_label": 2,
                    "expected_input_sha256": info["label_sha256"],
                }
            ],
        },
    )["result"]
    assert child["object_count"] == 1 and child["parent_id"] == parent["id"]
    root = wb.project.root
    wb.close()
    with_workbench = Workbench(ResearchProject(root))
    assert with_workbench.project.result(parent["id"])["revision_hash"] == binding["revision_hash"]
    assert with_workbench.project.result(child["id"])["provenance"]["measurements"][0]["intensity"][
        "2: Raw"
    ]["mean"] == pytest.approx(raw[15:111, 31:186][labels > 0].mean())
    described = with_workbench.execute(
        "describe_result", {"result_id": child["id"], "revision_hash": child["revision_hash"]}
    )
    assert "count" not in {setting["name"] for setting in described["settings"]}
    assert with_workbench.project.result(child["id"])["provenance"]["segmentation"]["count"] == 2
    assert scene.read_bytes() == original
    with_workbench.close()


def test_scoped_stdio_denies_unapproved_and_hides_geometry_and_diagnostics(tmp_path):
    wb, source, req = make_study(tmp_path)
    req["selection"].pop("z_stop")
    req["selection"]["z"] = 1
    req["recipe"]["segmentation"] = parameters(diameter_px=9, polarity="bright")
    root = tmp_path / "exports"
    root.mkdir()
    path = tmp_path / "policy.json"
    write_policy(
        path,
        wb.project,
        specification(wb, source, req, root, disclosures=["previews", "provenance"]),
    )
    agent = PolicyAgent(load_policy(path))
    manual = wb.run_recipe(req, preview=True)
    assert manual["object_count"] == 1
    expected = manual["provenance"]
    restricted = agent._provenance(expected)
    assert "add_seeds" in expected["recipe"]["segmentation"]
    for obj in (restricted["recipe"]["segmentation"], restricted["segmentation"]):
        assert not {"add_seeds", "remove_seeds", "count", "diagnostics"} & obj.keys()

    async def exercise():
        async with (
            stdio_client(stdio_parameters(path)) as streams,
            ClientSession(*streams) as client,
        ):
            await client.initialize()
            denied = copy.deepcopy(req)
            denied["recipe"]["segmentation"]["sensitivity"] = 0.2
            assert (await client.call_tool("preview_recipe", {"request": denied})).is_error
            response = await client.call_tool("preview_recipe", {"request": req})
            assert not response.is_error, response.content[0]
            assert response.structured_content["image"] == manual["image"]
            assert "label_image" not in response.structured_content
            text = json.dumps([b.text for b in response.content if b.type == "text"])
            assert all(
                k not in text
                for k in ["seed_points", "add_seeds", "remove_seeds", "diagnostics", "object_count"]
            )

    asyncio.run(exercise())
    assert not wb.project.list_results()
    wb.close()


def test_plane_specific_seeds_never_enter_reusable_presets_or_batches(tmp_path):
    from loci_engine.research_interchange import _portable_recipe
    from loci_engine.research_jobs import submit_batch

    wb, first, original = make_study(tmp_path)
    path = tmp_path / "second.tif"
    tifffile.imwrite(path, np.eye(32, dtype=np.uint16))
    second = wb.import_native(str(path))
    req = {
        "source_id": second["id"],
        "selection": {"z": 0},
        "recipe": {"segmentation": parameters(diameter_px=9, add_seeds=[[5, 8]])},
    }
    validated = wb.validate_recipe(req)
    with pytest.raises(ValueError, match="one native crop"):
        _portable_recipe(validated)
    with pytest.raises(ValueError, match="one native crop"):
        wb.execute(
            "recipe",
            {
                "id": second["id"],
                "source_id": second["id"],
                "data": {
                    "name": "wrong field",
                    "recipe": req["recipe"],
                    "selection": req["selection"],
                },
            },
        )
    tasks = [
        {"source": {"id": s["id"], "sha256": s["sha256"]}, "operation": "run_recipe", "request": r}
        for s, r in ((first, original), (second, req))
    ]
    with pytest.raises(ValueError, match="one native crop"):
        submit_batch(wb, "a" * 32, tasks)
    assert not wb.project.list_jobs()
    assert not wb.project.list_results()
    wb.close()


def test_exact_seed_grant_requires_matching_plane_and_preview_disclosures(tmp_path):
    wb, source, req = make_study(tmp_path)
    req["selection"].pop("z_stop")
    req["selection"]["z"] = 1
    req["recipe"]["segmentation"] = parameters(diameter_px=9, polarity="bright")
    center = wb.run_recipe(req, preview=True)["seed_points"][0]
    req["recipe"]["segmentation"]["remove_seeds"] = [center]
    export = tmp_path / "exports"
    export.mkdir()
    for i, disclosures in enumerate(
        [
            ["previews", "geometry"],
            ["previews", "measurements"],
            ["previews", "measurements", "geometry"],
        ]
    ):
        spec = specification(wb, source, req, export, disclosures=disclosures)
        spec["sources"][0]["z"] = [1]
        path = tmp_path / f"policy-{i}.json"
        write_policy(path, wb.project, spec)
        agent = PolicyAgent(load_policy(path))
        with pytest.raises(PermissionError, match="exact approved source"):
            agent._validate(wb, {**req, "selection": {**req["selection"], "width": 31}}, "preview")
        preview = agent.preview_recipe(req)
        assert "seed_points" not in preview
        if i < 2:
            assert "label_image" not in preview
        else:
            assert preview["object_count"] == 0
            value = protocol_image_result(preview)
            assert [c.type for c in value.content] == ["text", "image", "image"]
            assert [
                m["json_pointer"] for m in value.structured_content["image_transport"]["images"]
            ] == ["/image", "/label_image"]
    wb.close()


def test_rgb_field_requires_declared_conversion_before_execution(tmp_path):
    path = tmp_path / "rgb.tif"
    img = np.repeat(field()[0][:, :, None], 3, axis=2)
    tifffile.imwrite(path, img, photometric="rgb")
    wb = Workbench(ResearchProject.create(tmp_path / "rgb-study", "RGB"))
    src = wb.import_native(str(path))
    req = {
        "source_id": src["id"],
        "selection": {"level": 0},
        "recipe": {"segmentation": parameters()},
    }
    with pytest.raises(ValueError, match="rgb_intensity"):
        wb.recipe_preflight(req)
    req["recipe"]["input_transform"] = "rgb_intensity"
    assert wb.validate_recipe(req)["recipe"]["measurement_channels"] == []
    preview = wb.run_recipe(req, preview=True)
    assert preview["object_count"] == 2
    assert preview["provenance"]["measurement_basis"].startswith("derived")
    wb.close()

import copy

import numpy as np
import pytest

from loci_engine import research_tiled_store as tiles
from loci_engine.research_project import ResearchProject


def test_bound_regions_keep_geometry_and_reverify_each_shard(tmp_path, monkeypatch):
    project = ResearchProject.create(tmp_path / "source.loci-study", "Source")
    source = np.arange(35, dtype=np.uint16).reshape(5, 7)
    writer = tiles.TiledArrayWriter(project, source.shape, source.dtype, tile_size=3)
    for y in range(0, 5, 3):
        for x in range(0, 7, 3):
            writer.write(y, x, source[y : y + 3, x : x + 3])

    manifest = writer.finish()
    original = copy.deepcopy(manifest)
    read = tiles.region_reader(project, manifest)
    manifest["tiles"].reverse()
    manifest["tiles"][-1]["artifact"]["shape"][0] = 1
    manifest["tiles"][-1]["artifact"]["sha256"] = "f" * 64
    manifest["shape"][0] = 1
    cross_core = read(1, 1, 4, 6)
    np.testing.assert_array_equal(cross_core, source[1:, 1:])
    assert not cross_core.flags.writeable
    np.testing.assert_array_equal(read(3, 6, 2, 1), source[3:, 6:])
    with pytest.raises(ValueError, match="outside the YX grid"):
        read(0, 6, 2, 2)
    with monkeypatch.context() as patch:
        patch.setattr(tiles, "MAX_REGION_BYTES", 8)
        with pytest.raises(ValueError, match="byte budget"):
            read(0, 0, 2, 3)
    first = original["tiles"][0]["artifact"]
    (project.arrays / (first["sha256"] + ".npy")).write_bytes(b"changed since the first read")
    np.testing.assert_array_equal(read(3, 6, 2, 1), source[3:, 6:])
    with pytest.raises(ValueError, match="hash/size verification"):
        read(0, 0, 2, 2)


def test_bound_region_checks_every_declared_core_before_first_read(tmp_path):
    project = ResearchProject.create(tmp_path / "invalid.loci-study", "Invalid")
    writer = tiles.TiledArrayWriter(project, (1, 2), "uint16", tile_size=1)
    writer.write(0, 0, np.zeros((1, 1), dtype=np.uint16))
    writer.write(0, 1, np.ones((1, 1), dtype=np.uint16))
    manifest = writer.finish()
    manifest["tiles"][-1]["artifact"]["bytes"] = 100_000
    with pytest.raises(ValueError, match="geometry or identity"):
        tiles.region_reader(project, manifest)

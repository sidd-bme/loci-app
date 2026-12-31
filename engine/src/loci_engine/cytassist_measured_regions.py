"""Read-only comparison of complete seven-spot neighborhoods on two CytAssist arrays."""

import math
from contextlib import ExitStack
from pathlib import Path

import h5py
import numpy as np
from scipy.sparse import csr_matrix
from scipy.special import rel_entr

from . import cytassist_matrix as matrix
from . import research_cytassist as spatial
from .file_fingerprint import _sha256_stream, open_input, signature
from .research_project import canonical_json, checked_text

SCHEMA = "loci.cytassist-measured-regions/v1"
# Offsets in (array_row, array_col), not histology pixels. Center first.
OFFSETS = ((0, 0), (0, -2), (-1, -1), (-1, 1), (0, 2), (1, 1), (1, -1))
MIN_SHARED = 3
MAX_MATCHES = 5


def _section(project, db, binding, check):
    if not isinstance(binding, dict) or set(binding) != {"id", "source_id", "input_sha256"}:
        raise ValueError("Choose a registered section with all four input fingerprints.")
    section, checksum = spatial.section_metadata(project, db, binding["id"])
    if (
        any(binding[k] != section[k] for k in binding)
        or section["profile"] != "Space Ranger 2 CytAssist FFPE filtered"
        or section["chemistry"] != "Visium V4 Slide"
        or section["unit"] != "UMI"
        or section["observation_type"] != "spot"
        or section["input_sha256"]["histology"] != section["source_sha256"]
    ):
        raise ValueError("Section or assay changed. Reload the registered sections.")
    paths = spatial.verified_input_paths(project, db, section, check=check, rehash=True)
    return section, checksum, paths


def _assay(path, section, check):
    """Legacy catalogs retain IDs but lack genome and probe-set membership."""
    limit = spatial.ROLE_LIMITS["matrix"]
    size = spatial.bounded_int(section["feature_count"], 1, matrix.MAX_FEATURES)
    with ExitStack() as stack:
        stream, before = open_input(stack, path, limit)
        # Check the actual descriptor passed to HDF5, including after a path swap.
        if _sha256_stream(stream, check)[0] != section["input_sha256"]["matrix"]:
            raise spatial.SpatialInputUnavailable("The assay changed before comparison.")
        stream.seek(0)
        with h5py.File(stream, "r", rdcc_nbytes=matrix.CHUNK_CACHE_BYTES) as file:
            config = file.id.get_mdc_config()
            config.max_size = matrix.METADATA_CACHE_BYTES
            config.set_initial_size = 1
            config.initial_size = 2 << 20
            file.id.set_mdc_config(config)
            matrix.audit(file, set())
            features = file["matrix/features"]
            if "genome" not in features or "target_sets" not in features:
                raise ValueError("Both matrices need a declared genome and probe set.")
            genomes = set(matrix.labels(features, "genome", size, check=check))
            targets = features["target_sets"]
            if len(genomes) != 1 or not isinstance(targets, h5py.Group) or len(targets) != 1:
                raise ValueError("Choose single-genome matrices with one matching probe set.")
            panel = next(iter(targets))
            if not panel.strip() or not panel.isprintable() or len(panel) > 128:
                raise ValueError("Invalid probe set name.")
            indices = matrix.labels(targets, panel, size, check=check)
            if set(indices) != {str(i) for i in range(size)}:
                raise ValueError("Every matrix feature must belong to the declared probe set.")
        if before != signature(path, limit):
            raise spatial.SpatialInputUnavailable("The assay changed during comparison.")
    return genomes.pop(), panel


def _windows(barcodes, positions, center=None):
    sites = {tuple(positions[b][1:3]): i for i, b in enumerate(barcodes)}
    if len(sites) != len(barcodes) or set(barcodes) != {b for b, p in positions.items() if p[0]}:
        raise ValueError("Filtered spots disagree with the measured capture positions.")
    if center is not None and center not in barcodes:
        if center in positions:
            raise ValueError("This position is excluded. Select a measured spot.")
        raise ValueError("The selected barcode is absent from the reference section.")
    windows = []
    for (row, col), i in sites.items():
        if center is not None and center != barcodes[i]:
            continue
        neighbors = [sites.get((row + dr, col + dc)) for dr, dc in OFFSETS]
        if None not in neighbors:
            windows.append(neighbors)
    if center is not None and not windows:
        raise ValueError("Choose a spot with six measured neighbors inside the tissue.")
    return np.asarray(windows, dtype=np.intp).reshape(-1, len(OFFSETS))


def _libraries(db, section, checksum, hashes, check):
    totals = spatial.spot_totals(db, section, checksum, hashes, check)
    if np.any(totals > section["feature_count"] * (2**32 - 1)):
        raise ValueError("Invalid registered spot library size.")
    return totals


def _groups(db, section, hashes, check, libraries=None):
    """Decode at most GROUP features at once, validating each stripe before use."""
    nf, ns = section["feature_count"], section["in_tissue_count"]
    group_count = (nf + matrix.GROUP - 1) // matrix.GROUP
    if not hashes or any(len(row) != group_count for row in hashes):
        raise ValueError("Invalid spatial feature groups.")
    observed = np.zeros(ns, dtype=np.uint64)
    for group in range(group_count):
        start = group * matrix.GROUP
        rows = min(matrix.GROUP, nf - start)
        values = np.zeros((rows, ns), dtype=np.uint32)
        last = -1
        for stripe, digests in enumerate(hashes):
            check()
            data = np.frombuffer(
                spatial.block(db, section["id"], stripe, group, digests[group]), dtype="<u4"
            )
            ptr = data[: rows + 1]
            if (
                len(ptr) != rows + 1
                or ptr[0]
                or np.any(ptr[1:] < ptr[:-1])
                or len(data) != len(ptr) + 2 * int(ptr[-1])
            ):
                raise ValueError("Invalid spatial count block.")
            split = len(ptr) + int(ptr[-1])
            cols = data[len(ptr) : split]
            if not len(cols):
                continue
            if int(cols.min()) <= last or int(cols.max()) >= ns:
                raise ValueError("Invalid or repeated spatial column.")
            last = int(cols.max())
            block = csr_matrix((data[split:], cols, ptr), shape=values.shape)
            if not block.has_canonical_format:
                raise ValueError("Repeated or unordered spatial measurement.")
            values[np.repeat(np.arange(rows), np.diff(ptr)), cols] = block.data
        if libraries is not None:
            observed += values.sum(axis=0, dtype=np.uint64)
        yield slice(start, start + rows), values
    if libraries is not None and not np.array_equal(observed, libraries):
        raise ValueError("Measured counts disagree with the registered spot libraries.")


def _pooled(values, windows):
    # Sum seven uint32 counts in uint64, without a features × windows × 7 cube.
    counts = values[:, windows[:, 0]].astype(np.uint64)
    for column in windows[:, 1:].T:
        counts += values[:, column]
    return counts


def _profiles(db, section, hashes, windows, check, libraries=None):
    counts = np.empty((len(windows), section["feature_count"]), dtype=np.uint64)
    for part, values in _groups(db, section, hashes, check, libraries):
        counts[:, part] = _pooled(values, windows).T
    return counts


def _reference(db, section, checksum, barcode, check):
    features, barcodes, pos, hashes = spatial.read_catalog(db, section, checksum, check=check)
    # Keep just the compact reference identity and counts across catalog reads.
    if len(canonical_json(features)) > 2 << 20:
        raise ValueError("The feature labels exceed the region comparison budget.")
    window = _windows(barcodes, pos, barcode)
    libraries = _libraries(db, section, checksum, hashes, check)
    if np.any(libraries[window[0]] == 0):
        raise ValueError("Select a neighborhood with a nonzero library at each spot.")
    counts = _profiles(db, section, hashes, window, check, libraries)[0]
    if np.count_nonzero(counts) < MIN_SHARED:
        raise ValueError("Choose a neighborhood with at least three detected genes.")
    return features, counts, [barcodes[i] for i in window[0]]


def _distances(db, section, hashes, windows, libraries, reference, check):
    """Base-2 Jensen-Shannon distance on pooled gene fractions, no pseudocount."""
    scores = np.zeros(len(windows))
    shared = np.zeros(len(windows), dtype=np.int32)
    totals = libraries[windows].sum(axis=1)
    fractions = reference / reference.sum()
    for part, values in _groups(db, section, hashes, check, libraries):
        # Bound the float64 workspace even with 6,000 complete neighborhoods.
        for start in range(0, len(windows), 512):
            subset = slice(start, start + 512)
            counts = _pooled(values, windows[subset])
            p = fractions[part, None]
            q = counts / totals[None, subset]
            shared[subset] += np.count_nonzero((p > 0) & (counts > 0), axis=0)
            middle = (p + q) * 0.5
            scores[subset] += (rel_entr(p, middle) + rel_entr(q, middle)).sum(axis=0)
    scores /= 2 * math.log(2)
    if not np.isfinite(scores).all() or np.any(scores < -1e-12) or np.any(scores > 1 + 1e-12):
        raise ValueError("Invalid measured expression distance.")
    # Only bound floating-point roundoff at the exact endpoints of divergence.
    return np.sqrt(np.clip(scores, 0, 1)), np.flatnonzero(shared >= MIN_SHARED)


def _rank(db, section, checksum, features, counts, check):
    other, barcodes, pos, hashes = spatial.read_catalog(db, section, checksum, check=check)
    index = {key: i for i, (key, _) in enumerate(features)}
    if (
        len(index) != len(features)
        or len(other) != len(features)
        or {key for key, _ in other} != index.keys()
        or any(features[index[key]][1] != symbol for key, symbol in other)
    ):
        raise ValueError("Both sections must have the same Gene Expression IDs and symbols.")
    order = np.array([index[key] for key, _ in other])
    windows = _windows(barcodes, pos)
    complete = len(windows)
    libraries = _libraries(db, section, checksum, hashes, check)
    windows = windows[np.all(libraries[windows] > 0, axis=1)]
    scores, eligible = _distances(db, section, hashes, windows, libraries, counts[order], check)
    # Greedy suppression keeps neighboring centers from returning the same field.
    selected = []
    used = set()
    for i in sorted(eligible, key=lambda i: (scores[i], barcodes[windows[i, 0]])):
        if used.isdisjoint(windows[i]):
            selected.append(i)
            used.update(windows[i])
            if len(selected) == MAX_MATCHES:
                break
    matches = []
    if selected:
        # Second bounded pass only for the returned raw profiles.
        profiles = _profiles(db, section, hashes, windows[selected], check)
        inverse = np.argsort(order)
        for i, profile in zip(selected, profiles, strict=True):
            matches.append(
                {
                    "distance": float(scores[i]),
                    "barcodes": [barcodes[c] for c in windows[i]],
                    "counts": profile[inverse].tolist(),
                }
            )
    return dict(complete=complete, nonempty=len(windows), eligible=len(eligible), matches=matches)


def find_regions(project, request, check):
    check()
    barcode = checked_text(request["barcode"], "Spot barcode", 64)
    with project.connection() as db:
        spatial.configure_connection(db)
        db.execute("BEGIN")
        ref, ref_sha, ref_paths = _section(project, db, request["reference"], check)
        peer, peer_sha, peer_paths = _section(project, db, request["comparison"], check)
        if (
            any(ref[k] == peer[k] for k in ("id", "source_id", "source_sha256", "library_id"))
            or ref["input_sha256"]["matrix"] == peer["input_sha256"]["matrix"]
        ):
            raise ValueError("Choose two distinct section images and expression libraries.")
        if min(ref["feature_count"], peer["feature_count"]) < MIN_SHARED:
            raise ValueError("Region search needs at least three measured genes in each section.")
        genome, panel = _assay(Path(ref_paths["matrix"]), ref, check)
        if _assay(Path(peer_paths["matrix"]), peer, check) != (genome, panel):
            raise ValueError("Choose sections with the same genome and probe set.")
        features, counts, barcodes = _reference(db, ref, ref_sha, barcode, check)
        ranked = _rank(db, peer, peer_sha, features, counts, check)
        for section, paths in ((ref, ref_paths), (peer, peer_paths)):
            spatial.verify_inputs(project, section, paths, check=check)
        check()
        return dict(
            schema=SCHEMA,
            **request,
            genome=genome,
            panel=panel,
            features=features,
            query=dict(barcodes=barcodes, counts=counts.tolist()),
            **ranked,
        )

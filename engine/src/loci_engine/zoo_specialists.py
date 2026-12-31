"""Closed local registry shared by setup, dry runs, jobs and the assistant.

There is no package discovery. Only these fixed functions can run. Network I/O
and confirmation belong to the desktop, never to a prediction or guide lookup.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import cache
from types import MappingProxyType
from urllib.parse import urlsplit

from .agent_zoo_spec import SPECIMENS as SPECIMENS
from .instanseg_spec import runtime_metadata_status
from .pinned_checkpoint import PinnedCheckpoint


@dataclass(frozen=True, slots=True)
class Specialist:
    id: str
    family: str
    name: str
    domain: str
    artifact_id: str
    version: str
    terms: str
    url: str
    reference: str
    processing: str
    checkpoint: PinnedCheckpoint
    outputs: tuple[str, ...]
    fixed_shape: tuple[int, ...] = ()
    spacing_um: tuple[float, ...] = ()
    min_side: int = 0
    max_side: int = 0
    max_pixels: int = 0
    dtypes: tuple[str, ...] = ("uint8", "uint16", "float32")

    @property
    def rgb_map(self):
        return self.family in {"roots", "collagen"}

    @property
    def kind(self):
        if self.family == "painting":
            return "cell-painting-profiles"
        if self.family == "marker":
            return "marker-scores"
        if self.family == "tracking":
            return "trackastra-comparison"
        if self.family == "histology":
            return "specialist-histology-2d"
        if "labels" in self.outputs:
            return "specialist-detections-2d"
        if self.family in {"restore", "nafnet", "dncnn", "scsplit"}:
            return "specialist-restoration-2d"
        return "specialist-maps-3d" if len(self.fixed_shape) == 3 else "specialist-maps-2d"

    def identity(self):
        return {
            "id": self.id,
            "family": self.family,
            "name": self.name,
            "domain": self.domain,
            "artifact_id": self.artifact_id,
            "version": self.version,
            "license": self.terms,
            "url": self.url,
            "reference": self.reference,
            "processing": self.processing,
            "sha256": self.checkpoint.sha256,
            "size_bytes": self.checkpoint.size,
            "filename": self.checkpoint.filename,
            "outputs": list(self.outputs),
            "kind": self.kind,
            "fixed_shape": list(self.fixed_shape),
            "spacing_um": list(self.spacing_um),
            "min_side": self.min_side,
            "max_side": self.max_side,
            "max_pixels": self.max_pixels,
            "dtypes": list(self.dtypes),
        }


def _profile(model, family, outputs, **bounds):
    path = urlsplit(model.url).path.split("/")
    name = path[-2] if path[-1] == "content" else path[-1]
    spec = PinnedCheckpoint(model.profile_id, name, model.bytes, model.sha256)
    return Specialist(
        model.profile_id,
        family,
        model.name.replace(" · ", " — "),
        model.domain,
        model.artifact_id,
        model.version,
        model.terms,
        model.url,
        model.rdf_url,
        model.processing,
        spec,
        outputs,
        **bounds,
    )


@cache
def registry():
    from . import (
        zoo_biapy,
        zoo_cochlea,
        zoo_collagen,
        zoo_dendrites,
        zoo_dncnn,
        zoo_em,
        zoo_enteric,
        zoo_gel,
        zoo_histology,
        zoo_mgx,
        zoo_mitofluo,
        zoo_myelin,
        zoo_nafnet,
        zoo_nimbus,
        zoo_painting,
        zoo_phase,
        zoo_restore_profiles,
        zoo_roots,
        zoo_scratch,
        zoo_scsplit,
        zoo_subcell,
        zoo_trailmap,
    )
    from .trackastra_native import MODEL, MODEL_ID
    from .zoo_tissue import TISSUES

    models = [
        _profile(
            m,
            "tissue",
            m.outputs,
            fixed_shape=m.shape,
            spacing_um=m.reference_spacing_um,
            dtypes=m.dtypes,
        )
        for m in TISSUES.values()
    ]
    models += [
        _profile(
            m,
            "gel",
            ("labels", "probability"),
            min_side=zoo_gel.MIN_SIDE,
            max_side=zoo_gel.MAX_SIDE,
            max_pixels=zoo_gel.MAX_PIXELS,
        )
        for m in zoo_gel.GELS.values()
    ]
    models += [
        _profile(
            m,
            "biapy",
            ("probability",) if m.channels == 1 else ("labels", "foreground", "boundary"),
            min_side=zoo_biapy.PATCH,
            max_side=zoo_biapy.MAX_SIDE,
            max_pixels=zoo_biapy.MAX_SIDE**2,
        )
        for m in zoo_biapy.BIAPY.values()
    ]
    models += [
        _profile(
            m,
            "restore",
            ("restored",),
            min_side=zoo_restore_profiles.MIN_SIDE,
            max_side=zoo_restore_profiles.MAX_SIDE,
            max_pixels=zoo_restore_profiles.MAX_PIXELS,
        )
        for m in zoo_restore_profiles.RESTORERS.values()
    ]
    models += [
        _profile(
            m,
            "nafnet",
            ("restored",),
            min_side=zoo_nafnet.MIN_SIDE,
            max_side=zoo_nafnet.MAX_SIDE,
            max_pixels=zoo_nafnet.MAX_PIXELS,
        )
        for m in zoo_nafnet.MODELS.values()
    ]
    dncnn = zoo_dncnn.MODEL
    models.append(
        _profile(dncnn, "dncnn", dncnn.outputs, fixed_shape=dncnn.shape, dtypes=dncnn.dtypes)
    )
    for family, profiles in (
        ("myelin", (zoo_myelin.MODEL,)),
        ("phase", (zoo_phase.MODEL,)),
        ("scsplit", zoo_scsplit.MODELS.values()),
        ("cochlea", zoo_cochlea.MODELS.values()),
        ("em", zoo_em.MODELS.values()),
        ("mgx", zoo_mgx.MODELS.values()),
    ):
        models.extend(
            _profile(
                m,
                family,
                m.outputs,
                fixed_shape=m.shape,
                spacing_um=m.reference_spacing_um,
                dtypes=m.dtypes,
            )
            for m in profiles
        )
    models.append(
        _profile(
            zoo_scratch.MODEL, "scratch", ("gap",), fixed_shape=zoo_scratch.SHAPE, dtypes=("uint8",)
        )
    )
    models.append(
        _profile(
            zoo_roots.MODEL,
            "roots",
            ("foreground",),
            min_side=zoo_roots.MIN_SIDE,
            max_side=zoo_roots.MAX_SIDE,
            max_pixels=zoo_roots.MAX_SIDE**2,
            dtypes=("uint8",),
        )
    )
    for m in zoo_enteric.MODELS.values():
        models.append(
            _profile(
                m,
                "enteric",
                m.outputs,
                min_side=m.min_side,
                max_side=m.max_side,
                max_pixels=m.max_pixels,
                dtypes=m.dtypes,
            )
        )
    for family, m in [
        ("trailmap", zoo_trailmap.MODEL),
        *(("collagen", m) for m in zoo_collagen.MODELS.values()),
        *(("subcell", m) for m in zoo_subcell.MODELS.values()),
    ]:
        models.append(
            _profile(
                m,
                family,
                m.outputs,
                fixed_shape=m.shape,
                spacing_um=m.reference_spacing_um,
                dtypes=m.dtypes,
            )
        )
    for module, family, outputs in (
        (zoo_dendrites, "dendrites", ("dendrite", "spine")),
        (zoo_mitofluo, "mitofluo", ("mitochondria",)),
    ):
        for m in module.MODELS.values():
            models.append(
                _profile(
                    m,
                    family,
                    outputs,
                    min_side=module.MIN_SIDE,
                    max_side=module.MAX_SIDE,
                    max_pixels=module.MAX_PIXELS,
                    dtypes=("uint8",) if family == "mitofluo" else ("uint8", "uint16", "float32"),
                    spacing_um=(m.spacing_um, m.spacing_um) if m.spacing_um else (),
                )
            )
    models.append(
        Specialist(
            MODEL_ID,
            "tracking",
            "Trackastra",
            "2D time series with saved cell masks and links",
            MODEL["model"],
            MODEL["version"],
            MODEL["use"],
            MODEL["source"],
            "https://github.com/weigertlab/trackastra-models/releases/tag/v0.3.0",
            "Compare consecutive links without divisions. Keep the original track and masks.",
            PinnedCheckpoint(
                MODEL_ID, "general_2d.zip", MODEL["archive_bytes"], MODEL["archive_sha256"]
            ),
            ("links",),
            dtypes=(),
        )
    )
    models += [
        _profile(
            m,
            "histology",
            ("labels",),
            min_side=zoo_histology.MIN_SIDE,
            max_side=zoo_histology.MAX_SIDE,
            max_pixels=zoo_histology.MAX_SIDE**2,
            dtypes=("uint8",),
        )
        for m in zoo_histology.MODELS.values()
    ]
    models.append(
        _profile(
            zoo_nimbus.MODEL,
            "marker",
            ("cell_scores",),
            min_side=zoo_nimbus.MIN_SIDE,
            max_side=zoo_nimbus.MAX_SIDE,
            max_pixels=zoo_nimbus.MAX_SIDE**2,
            dtypes=zoo_nimbus.MODEL.dtypes,
        )
    )
    models.append(
        _profile(
            zoo_painting.MODEL,
            "painting",
            ("cell_profiles",),
            min_side=zoo_painting.CROP_SIZE,
            max_side=2048,
            max_pixels=2048**2,
            dtypes=zoo_painting.MODEL.dtypes,
        )
    )
    by_id = {m.id: m for m in models}
    if len(by_id) != len(models):
        raise ValueError("Duplicate specialist ID")
    return MappingProxyType(by_id)


def profile(model_id):
    if not isinstance(model_id, str) or model_id not in registry():
        raise ValueError("Select a supported local model by its exact ID.")
    return registry()[model_id]


def status(model_id):
    m = profile(model_id)
    supported = os.name == "nt" or (os.name == "posix" and hasattr(os, "O_NOFOLLOW"))
    runtime = runtime_metadata_status()["ready"]
    if m.family in {"histology", "enteric"}:
        from importlib.metadata import PackageNotFoundError, version

        if m.family == "enteric":
            from .zoo_enteric import SKIMAGE_VERSION

            pins = {"scikit-image": SKIMAGE_VERSION}
        else:
            from .zoo_histology import DEPENDENCIES

            pins = DEPENDENCIES[m.id]
        try:
            runtime = runtime and all(version(name) == pin for name, pin in pins.items())
        except PackageNotFoundError:
            runtime = False
    verified = supported and m.checkpoint.ready()
    return {
        "model_id": m.id,
        "sha256": m.checkpoint.sha256,
        "size_bytes": m.checkpoint.size,
        "platform_supported": supported,
        "runtime_ready": runtime,
        "model_ready": verified,
        "ready": supported and runtime and verified,
    }


def install(model_id, path):
    m = profile(model_id)
    if not isinstance(path, str) or not os.path.isabs(path):
        raise ValueError("Select the original local checkpoint file.")
    try:
        m.checkpoint.install(path)
    except (ValueError, OSError):
        raise ValueError(f"Use the exact published {m.name} checkpoint.") from None
    return status(m.id)


def predict(m, raw, *, invert, check, spacing_yx_um=None):
    if m.family == "painting":
        raise ValueError("Choose a saved nuclear mask and all five Cell Painting channels.")
    if m.family == "marker":
        raise ValueError("Select a saved whole-cell mask to score a marker.")
    if m.family == "tracking":
        raise ValueError("Start Trackastra from a saved track.")
    if m.family == "scratch":
        from .zoo_scratch import predict

        # Stream the multi-run archive and materialize just the selected member.
        return predict(m.id, m.checkpoint, raw, cancel_check=check)
    content = m.checkpoint.read(cancel_check=check)
    if m.family == "collagen":
        from .zoo_collagen import predict

        return predict(m.id, content, raw, spacing_yx_um=spacing_yx_um, cancel_check=check)
    if m.family == "roots":
        from .zoo_roots import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family in {"trailmap", "enteric", "subcell"}:
        if m.family == "trailmap":
            from .zoo_trailmap import predict
        elif m.family == "enteric":
            from .zoo_enteric import predict
        else:
            from .zoo_subcell import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "histology":
        from .zoo_histology import predict

        if invert is not False:
            raise ValueError("H&E prediction requires original RGB samples.")
        return predict(m.id, content, raw, spacing_yx_um=spacing_yx_um, cancel_check=check)
    if m.family == "dncnn":
        from .zoo_dncnn import predict

        return {"restored": predict(m.id, content, raw, cancel_check=check)}
    if m.family == "mgx":
        from .zoo_mgx import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "em":
        from .zoo_em import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "cochlea":
        from .zoo_cochlea import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "myelin":
        from .zoo_myelin import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "scsplit":
        from .zoo_scsplit import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "phase":
        from .zoo_phase import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "nafnet":
        from .zoo_nafnet import predict

        return {"restored": predict(m.id, content, raw, cancel_check=check)}
    if m.family == "restore":
        from .zoo_restore import predict_field

        return {"restored": predict_field(m.id, content, raw, cancel_check=check)}
    if m.family == "gel":
        from .zoo_gel import predict

        return predict(m.id, content, raw, invert=invert, cancel_check=check)
    if m.family == "dendrites":
        from .zoo_dendrites import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "mitofluo":
        from .zoo_mitofluo import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "biapy":
        from .zoo_biapy import predict

        return predict(m.id, content, raw, cancel_check=check)
    if m.family == "tissue":
        from .zoo_tissue import predict

        return predict(m.id, content, raw, cancel_check=check)
    raise ValueError("No local prediction route for this model.")

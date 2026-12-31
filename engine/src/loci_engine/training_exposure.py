"""Metadata-only checks for known overlap inside a study.

The unit is an acquisition, including its known derivatives. Absence of a
record is not evidence of independence outside the study or before import.
"""

from __future__ import annotations

from collections import defaultdict

from .training_splits import _validate_group


class AcquisitionIndex:
    """Resolve recorded origins only, without opening the source or its labels."""

    def __init__(self, project):
        self.project = project
        self.cache = {}

    def fingerprints(self, row):
        key = row["source_id"], row["source_sha256"]
        if key in self.cache:
            return self.cache[key]
        identifiers = set()
        fingerprints = set()
        identity, fingerprint = key
        while True:
            if identity in identifiers or len(identifiers) >= 64:
                raise ValueError("Unverifiable source derivation in the training study")
            identifiers.add(identity)
            source = self.project.source(identity)
            if source["sha256"] != fingerprint:
                raise ValueError("A source fingerprint changed in the training study")
            fingerprints.add(fingerprint)
            derived = source.get("derivation")
            if derived is None:
                break

            from .research_vendor import validate_derivation

            validate_derivation(derived, fingerprint, source["metadata"])
            if derived["schema"] == "loci.vendor-derived-source/v1":
                fingerprints.add(derived["receipt"]["source_sha256"])
                break
            identity = derived["record"]["source_id"]
            fingerprint = derived["record"]["source_sha256"]
        result = frozenset(fingerprints)
        self.cache[key] = result
        return result

    def image(self, row):
        return {
            ("source_id", row["source_id"]),
            ("image_sha256", row["image_sha256"]),
            *(("source_sha256", value) for value in self.fingerprints(row)),
        }

    def field(self, row):
        keys = self.image(row)
        keys.add(("revision_hash", row["revision_hash"]))
        keys.add(("group", _validate_group(row["group"])[1]))
        if row["objects"]:
            keys.add(("labels_sha256", row["labels_sha256"]))
        return keys

    def check_saved_predictions(self, rows):
        """A different mask, crop or review cannot erase a saved prediction."""
        held = {k for r in rows if r["split"] == "test" for k in self.image(r)}
        if not held:
            return
        # Results contain immutable canonical JSON. Narrow by method before
        # decoding potentially large measurement tables. Never open pixel files.
        with self.project.connection() as connection:
            for identifier, payload in connection.execute(
                "SELECT id, record FROM results "
                "WHERE json_extract(record, '$.provenance.segmentation.method') = 'trained_cells'"
            ):
                record = self.project._decode_result(identifier, payload)
                selection = record["provenance"]["cell_model"]["input"]
                if (record["source_id"], record["source_sha256"]) != (
                    selection["source_id"],
                    selection["source_sha256"],
                ):
                    raise ValueError("A saved cell prediction no longer matches its input")
                if not held.isdisjoint(self.image(selection)):
                    raise ValueError(
                        "A saved cell prediction already used this source. "
                        "Choose a different acquisition for the sealed test."
                    )


def check_parent(project, parent, split):
    """Reject validation on an ancestor's training examples.

    Follow hashes, not model names or a single chain of study-local IDs. This
    includes a model re-imported from a package while the corresponding data
    are still present here. Multiple aliases may share a weight hash.
    """
    from . import training_dataset as ds
    from . import training_runs as runs

    index = AcquisitionIndex(project)
    validation = {k for r in split["rows"] if r["split"] == "validation" for k in index.field(r)}
    if not validation:
        return
    versions = defaultdict(list)
    for doc in project.documents(runs.MODEL):
        card = ds.checked(doc["data"], runs.MODEL_SCHEMA)["card"]
        versions[card["weights_sha256"]].append(card)
    outstanding = [parent["weights_sha256"]]
    visited = set()
    partitions = set()
    while outstanding:
        sha = outstanding.pop()
        if sha in visited:
            continue
        visited.add(sha)
        for card in versions[sha]:
            partitions.add(card["split_sha256"])
            if card["parent_sha256"] is not None:
                outstanding.append(card["parent_sha256"])
    for doc in project.documents(ds.DATASET):
        candidate = ds.verify_dataset(doc)["split"]
        if candidate["digest"] in partitions:
            for row in candidate["rows"]:
                if row["split"] == "train" and not validation.isdisjoint(index.field(row)):
                    raise ValueError(
                        "A parent model used this validation field or acquisition for training. "
                        "Choose a new validation group or train from scratch."
                    )


def verify_decisions(project):
    """Recheck saved comparisons, calibration and one-time decisions on Save as."""
    from . import training_dataset as ds
    from . import training_runs as runs

    ds._check_partition_history(project)
    kinds = ("training_review", "training_calibration", "training_selection", "training_evaluation")
    saved = project.documents_by_kinds(kinds)
    if not any(saved.values()):
        return

    from . import training_calibration as calibration
    from . import training_holdout as holdout
    from . import training_models as models

    for doc in saved[models.REVIEW]:
        review = ds.checked(doc["data"], models.REVIEW_SCHEMA)
        run = runs.get_run(project, review["run_id"])
        receipt = runs.return_record(project, run)
        spec = run["plan"]["spec"]
        dataset = ds.load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
        scope = review["request"]["scope"]
        expected = [
            r["id"]
            for r in dataset["split"]["rows"]
            if r["split"] == "validation" or (r["split"] == "train" and scope == "development")
        ]
        if (
            review["run_sha256"] != run["digest"]
            or review["receipt_sha256"] != receipt["digest"]
            or scope not in ("validation", "development")
            or review["request"]["weights_sha256"] != receipt["result"]["model"]["sha256"]
            or [r["id"] for r in review["rows"]] != expected
            or set(review["hashes"]) != set(expected)
        ):
            raise ValueError("A saved comparison no longer matches its training return")
        models.summarize_fields(review["rows"])

    for doc in saved[calibration.KIND]:
        record = calibration.checked_calibration(doc["data"])
        run = runs.get_run(project, doc["id"])
        spec = run["plan"]["spec"]
        dataset = ds.load_dataset(project, spec["dataset_id"], spec["dataset_sha256"])
        chosen = calibration.sample_training_rows(dataset["split"]["rows"], schema=record["schema"])
        if (
            record["run_id"] != run["id"]
            or record["run_sha256"] != run["digest"]
            or record["weights_sha256"]
            != runs.return_record(project, run)["result"]["model"]["sha256"]
            or [row["id"] for row in chosen] != record["field_ids"]
        ):
            raise ValueError("A saved calibration no longer matches its training fields")

    pending = set()
    for doc in saved[holdout.SCORE]:
        ds.checked(doc["data"], holdout.EVALUATION)
        pending.add(doc["id"])
    cohorts = set()
    for doc in saved[holdout.LOCK]:
        lock = ds.checked(doc["data"], holdout.DECISION)
        key = doc["id"]
        choice, rows, _ = holdout._choice(
            project, {"model_id": key, "weights_sha256": lock["choice"]["weights_sha256"]}
        )
        if not choice or lock["choice"] != choice or not cohorts.isdisjoint(choice["cohort"]):
            raise ValueError("Inconsistent test cohort or model selection")
        cohorts.update(choice["cohort"])
        if key in pending:
            result = holdout._read(project, choice)
            expected = [r["id"] for r in rows]
            if (
                not result
                or [r["id"] for r in result["rows"]] != expected
                or set(result["hashes"]) != set(expected)
            ):
                raise ValueError("A saved evaluation no longer matches its test fields")
            pending.remove(key)
    if pending:
        raise ValueError("A saved evaluation is missing its test decision")

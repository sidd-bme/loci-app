"""Lightweight operation names shared by CLI parsing and research execution."""

from __future__ import annotations

OPERATION_CATALOG = {
    "volume_contacts": {"mutates": False, "summary": "Measure shared voxel faces by object ID"},
    "volume_relabel_preview": {
        "mutates": False,
        "summary": "Preview a native box, calibrated sphere or physical brush correction",
    },
    "volume_relabel": {
        "mutates": True,
        "summary": "Save a verified native box, calibrated sphere or physical brush correction",
    },
    "save_volume_view": {
        "mutates": True,
        "summary": "Save exact source-bound 3D presentation with view/display CAS",
    },
    "volume_sphere_inspect": {"mutates": False, "summary": "Measure calibrated sphere membership"},
    "volume_sphere_list": {"mutates": False, "summary": "Read saved physical spheres"},
    "volume_sphere_save": {"mutates": True, "summary": "Append a bound physical sphere"},
    "volume_region_inspect": {
        "mutates": False,
        "summary": "Measure exact native-grid object overlap",
    },
    "volume_region_list": {"mutates": False, "summary": "Read named native-grid result boxes"},
    "volume_region_save": {"mutates": True, "summary": "Append a bound native-grid result box"},
    "volume_labels": {
        "mutates": False,
        "summary": "Read bounded exact native label geometry for GUI display",
    },
    "volume_view_presence": {
        "mutates": True,
        "summary": "Register one exact live GUI scene token and readiness",
    },
    "volume_view_requests": {
        "mutates": False,
        "summary": "Inspect bounded pending policy-owned GUI scene requests",
    },
    "volume_view_request_apply": {
        "mutates": True,
        "summary": "Commit one authorized GUI scene request at the exact live token",
    },
    "volume_view_request_complete": {
        "mutates": True,
        "summary": "Acknowledge actual rendering or deliver a bounded native GUI PNG",
    },
    "volume_view_request_fail": {
        "mutates": True,
        "summary": "Fail one exact pending GUI scene request without adopting an image",
    },
    "annotation_reference_candidates": {
        "mutates": False,
        "summary": "Inspect closed annotation candidates within an exact granted result grid",
    },
    "annotation_evaluation_run": {
        "mutates": True,
        "summary": "Compare exact saved labels against an explicitly declared annotation reference",
    },
    "annotation_reference_run": {
        "mutates": True,
        "summary": "Freeze selected closed source annotations on an exact saved result grid",
    },
    "annotation_evaluation_get": {
        "mutates": False,
        "summary": "Inspect an exact retained annotation agreement report",
    },
    "method_list": {
        "mutates": False,
        "summary": "List registered controlled reusable methods without executing them",
    },
    "method_get": {
        "mutates": False,
        "summary": "Inspect an exact registered method manifest and current authority",
    },
    "method_preflight": {
        "mutates": False,
        "summary": "Bind an exact method to retained labels and ordered raw source channels",
    },
    "method_run": {
        "mutates": True,
        "summary": (
            "Publish controlled method outputs with explicit execution "
            "or external-adoption provenance"
        ),
    },
    "method_result": {
        "mutates": False,
        "summary": "Inspect the exact retained method result and its provenance",
    },
    "method_query": {
        "mutates": False,
        "summary": "Inspect a bounded page of retained method measurements or predictions",
    },
    "method_runtime": {
        "mutates": False,
        "summary": "Inspect actual controlled method runtime eligibility and refusal reasons",
    },
    "task_preview_get": {
        "mutates": False,
        "summary": "Inspect an exact retained durable preview without recomputation",
    },
    "sample_sheet_source_design": {
        "mutates": False,
        "summary": "Read the stored experimental design of one registered image",
    },
    "sample_sheet_template": {
        "mutates": False,
        "summary": "Inspect a stable source-ID sample CSV template",
    },
    "sample_sheet_preview": {
        "mutates": False,
        "summary": "Validate exact sample CSV changes before applying",
    },
    "sample_sheet_apply": {
        "mutates": True,
        "summary": "Apply one current sample CSV preview atomically",
    },
    "experiment_observations_catalog": {
        "mutates": False,
        "summary": "Inspect verified stored raw means for the native Cells table",
    },
    "experiment_observations_create": {
        "mutates": True,
        "summary": "Save exact study observation table",
    },
    "experiment_observations_get": {
        "mutates": False,
        "summary": "Page or locate a saved object observation",
    },
    "experiment_observations_list": {"mutates": False, "summary": "List saved observation tables"},
    "experiment_observations_polygon_preview": {
        "mutates": False,
        "summary": "Evaluate an inclusive polygon on paired raw cell measurements",
    },
    "experiment_observations_polygon_save": {
        "mutates": True,
        "summary": "Save a named paired cell polygon",
    },
    "experiment_observations_polygon_get": {
        "mutates": False,
        "summary": "Replay exact paired polygon members",
    },
    "experiment_observations_polygon_list": {
        "mutates": False,
        "summary": "List polygons for an ordered cell table pair",
    },
    "experiment_observations_contrast_list": {
        "mutates": False,
        "summary": "List saved biological replicate comparisons for one cell table",
    },
    "experiment_observations_contrast_get": {
        "mutates": False,
        "summary": "Reopen a declared paired comparison and its field means",
    },
    "experiment_observations_contrast_preview": {
        "mutates": False,
        "summary": "Calculate within-pair differences between two declared conditions",
    },
    "experiment_observations_contrast_save": {
        "mutates": True,
        "summary": "Retain a verified one-to-one biological replicate comparison",
    },
    "experiment_observations_pca_save": {
        "mutates": True,
        "summary": "Fit and save two exploratory cell principal components",
    },
    "experiment_observations_pca_list": {
        "mutates": False,
        "summary": "List saved cell PCA analyses for a first feature",
    },
    "experiment_observations_pca_get": {
        "mutates": False,
        "summary": "Read verified saved principal component scores",
    },
    "experiment_observations_pair": {
        "mutates": False,
        "summary": "Inspect paired raw features on identical saved cell objects",
    },
    "experiment_observations_plot": {
        "mutates": False,
        "summary": "Inspect bounded cell-table distribution and hierarchical summaries",
    },
    "experiment_observations_population_list": {
        "mutates": False,
        "summary": "List named raw-mean populations for an exact saved cell table",
    },
    "experiment_observations_population_get": {
        "mutates": False,
        "summary": "Reopen a saved cell population and page its exact members",
    },
    "experiment_observations_population_preview": {
        "mutates": False,
        "summary": "Evaluate an inclusive raw-mean range over an exact saved cell table",
    },
    "experiment_observations_population_save": {
        "mutates": True,
        "summary": "Save a named raw-mean population bound to an exact saved cell table",
    },
    "intensity_catalog": {
        "mutates": False,
        "summary": "Inspect stored raw mean-intensity endpoints",
    },
    "intensity_preview": {
        "mutates": False,
        "summary": "Preview equal image and declared replicate intensity means",
    },
    "intensity_save": {"mutates": True, "summary": "Save an immutable exact intensity comparison"},
    "intensity_get": {
        "mutates": False,
        "summary": "Reopen a saved intensity comparison without recomputation",
    },
    "intensity_list": {"mutates": False, "summary": "List saved intensity comparisons"},
    "intensity_export": {
        "mutates": False,
        "summary": "Publish a saved intensity report through a private grant",
    },
    "spatial_density_preview": {
        "mutates": False,
        "summary": "Preview exact phenotype density pooled within donors",
    },
    "spatial_density_save": {
        "mutates": True,
        "summary": "Save an immutable exact donor density report",
    },
    "spatial_density_query": {
        "mutates": False,
        "summary": "Inspect bounded pages of exact density report tables",
    },
    "spatial_density_get": {
        "mutates": False,
        "summary": "Verify and reopen an exact density report",
    },
    "spatial_density_list": {"mutates": False, "summary": "List authorized saved density reports"},
    "spatial_density_export": {
        "mutates": False,
        "summary": "Publish a density report through a private native grant",
    },
    "wound_closure_preview": {
        "mutates": False,
        "summary": "Preview declared filled-wound areas over actual elapsed seconds",
    },
    "wound_closure_save": {
        "mutates": True,
        "summary": "Save an immutable exact-mask wound closure report",
    },
    "wound_closure_get": {"mutates": False, "summary": "Verify and reopen an exact wound report"},
    "wound_closure_list": {"mutates": False, "summary": "List authorized saved wound reports"},
    "wound_closure_query": {
        "mutates": False,
        "summary": "Inspect bounded exact wound frame, interval and selected-label pages",
    },
    "wound_closure_export": {
        "mutates": False,
        "summary": "Publish an exact-mask wound report through a private native grant",
    },
    "remote_analysis_cancel": {
        "mutates": True,
        "summary": "Cancel a remote analysis bound to the current study",
    },
    "remote_analysis_plan": {
        "mutates": False,
        "summary": "Inspect an exact normal-analysis transfer and compute plan",
    },
    "remote_analysis_start": {
        "mutates": True,
        "summary": "Start one authorized normal analysis on a saved compute target",
    },
    "remote_analysis_advance": {
        "mutates": True,
        "summary": "Recover or advance one authorized remote analysis step",
    },
    "action_guide": {
        "mutates": False,
        "summary": "Discover shared research action schemas and execution contracts",
    },
    "describe_result": {
        "mutates": False,
        "summary": "Inspect saved analysis context for an exact result revision",
    },
    "review_history": {
        "mutates": False,
        "summary": "Read the ordered revision-bound review decisions",
    },
    "organoid_positions_preview": {
        "mutates": True,
        "summary": "Detect nuclear centers in a registered 3D organoid movie region",
    },
    "spotiflow_preview": {
        "mutates": True,
        "summary": "Preview registered subpixel centers with the selected Spotiflow detector",
    },
    "mindgrab_preview": {
        "mutates": False,
        "summary": "Preview the MindGrab brain mask on the native MRI",
    },
    "dynacell_preview": {
        "mutates": False,
        "summary": "Preview predicted nuclear signal on the native phase grid",
    },
    "tapenade_preview": {
        "mutates": False,
        "summary": "Preview tapenade instance labels on a native region",
    },
    "tapenade_segment": {
        "mutates": True,
        "summary": "Run the verified Tapenade StarDist3D CPU model on a calibrated native volume",
    },
    "care_planaria_preview": {
        "mutates": False,
        "summary": "Preview raw and restored planes in a native Planaria volume",
    },
    "embryo_boundary_preview": {
        "mutates": False,
        "summary": "Preview cell-boundary probability on a confirmed native live mouse embryo crop",
    },
    "embryo_boundary_predict": {
        "mutates": True,
        "summary": "Retain mouse embryo boundary probabilities and original detector voxels",
    },
    "care_planaria_restore": {
        "mutates": True,
        "summary": "Restore a confirmed native Planaria nuclear fluorescence volume crop",
    },
    "plantseg_preview": {
        "mutates": False,
        "summary": "Preview plantseg instance labels on a native region",
    },
    "plantseg_segment": {
        "mutates": True,
        "summary": "Segment cells with PlantSeg on a calibrated native cell-wall volume crop",
    },
    "microsam_prompts": {
        "mutates": False,
        "summary": "List cached boxes drawn by the researcher for this µSAM model and image",
    },
    "microsam_preview": {
        "mutates": False,
        "summary": "Preview microsam instance labels on a native region",
    },
    "microsam_segment": {
        "mutates": True,
        "summary": "Segment one object on a native plane using a drawn µSAM box prompt",
    },
    "instanseg_preview": {
        "mutates": False,
        "summary": "Preview instanseg instance labels on a native region",
    },
    "instanseg_segment": {
        "mutates": True,
        "summary": "Segment paired nuclei and cells on selected native fluorescence channels",
    },
    "specialist_predict": {
        "mutates": True,
        "summary": "Save a model prediction on one native channel or a declared H&E image",
    },
    "cell_painting_profile": {
        "mutates": False,
        "summary": "Compare Cell Painting features around saved nuclei in one five-channel field",
    },
    "nimbus_score": {
        "mutates": False,
        "summary": "Score one marker on registered cell masks in a complete single-field dataset",
    },
    "trackastra_compare": {
        "mutates": False,
        "summary": "Compare Trackastra links with a saved 2D track without changing assignments",
    },
    "livecell_preview": {
        "mutates": False,
        "summary": "Preview LIVECell cell labels on a phase-contrast region",
    },
    "livecell_segment": {
        "mutates": True,
        "summary": "Save LIVECell cell labels and raw phase-contrast measurements",
    },
    "stardist2d_preview": {
        "mutates": False,
        "summary": "Preview the verified StarDist 2D fluorescence nuclei CPU model on a plane",
    },
    "stardist2d_segment": {
        "mutates": True,
        "summary": "Run the verified StarDist 2D fluorescence nuclei CPU model on a plane",
    },
    "labels_import": {
        "mutates": True,
        "summary": (
            "Adopt a checked external scalar TIFF label plane or ZYX volume on its "
            "declared native grid"
        ),
    },
    "workflow_validate": {"mutates": False, "summary": "Validate a typed linear workflow"},
    "workflow_save": {"mutates": True, "summary": "Save a source-independent workflow revision"},
    "workflow_list": {"mutates": False, "summary": "List saved visual workflows"},
    "workflow_get": {"mutates": False, "summary": "Inspect an exact saved workflow"},
    "workflow_preflight": {
        "mutates": False,
        "summary": "Validate exact workflow/source bindings and resources",
    },
    "workflow_preview": {"mutates": False, "summary": "Preview a typed workflow processing prefix"},
    "workflow_run": {
        "mutates": True,
        "summary": "Publish a durable workflow result and run receipt",
    },
    "workflow_status": {
        "mutates": False,
        "summary": "Inspect exact workflow run review and export state",
    },
    "spotiflow3d_run": {
        "mutates": True,
        "summary": "Save fractional Spotiflow centers on one calibrated native stack",
    },
    "puncta_preview": {
        "mutates": False,
        "summary": "Preview declared bright-blob candidates on an explicit physical grid",
    },
    "stack_spots_outline": {
        "mutates": False,
        "summary": "Locate an object and draw its exact pixel edges in a counted label grid",
    },
    "stack_spots_count": {
        "mutates": False,
        "summary": "Count saved peaks by exact 3D labels or explicitly selected XY footprints",
    },
    "stack_spots_compare": {
        "mutates": False,
        "summary": "Compare two saved 3D peak lists on the same acquired voxel grid",
    },
    "puncta_run": {
        "mutates": True,
        "summary": "Adopt puncta candidates with raw intensities, scale, controls and assumptions",
    },
    "associate_results": {
        "mutates": True,
        "summary": "Associate exact declared nucleus and cell revisions with overlap ambiguity",
    },
    "spatial_distance_run": {
        "mutates": True,
        "summary": "Measure physical distance bands and sampled compartment density on exact masks",
    },
    "morphometrics_run": {
        "mutates": True,
        "summary": "Add exact-parent digital boundary and sample-center shape measurements",
    },
    "perinuclear_run": {
        "mutates": True,
        "summary": "Measure raw nuclear-to-perinuclear-ring enrichment on an exact native 2D grid",
    },
    "colocalisation_run": {
        "mutates": True,
        "summary": "Persist descriptive raw-channel correlation and thresholded Manders measures",
    },
    "field_assay_preview": {
        "mutates": False,
        "summary": "Preview nuclear segmentation, effective mask and field metrics",
    },
    "field_assay_run": {
        "mutates": True,
        "summary": "Adopt reviewed field assay with signed integral and provenance",
    },
    "batch_channel_colors": {
        "mutates": True,
        "summary": "Apply channel colors across selected or all loaded sources",
    },
    "surface_view": {
        "mutates": False,
        "summary": "Inspect a bounded display isosurface in calibrated world coordinates",
    },
    "channel_metadata": {
        "mutates": False,
        "summary": "Inspect original acquisition names and explicit channel declarations",
    },
    "channels": {
        "mutates": True,
        "summary": "Save declared channel identities independently of display or raw metadata",
    },
    "registration_preview": {
        "mutates": False,
        "summary": "Estimate a physical transform with exact result bindings and quality gates",
    },
    "registration_run": {
        "mutates": True,
        "summary": "Adopt only an exact registration preview into a derived output grid",
    },
    "resample_grid": {
        "mutates": True,
        "summary": "Crop and resample an immutable result onto a declared physical grid",
    },
    "track_results": {
        "mutates": True,
        "summary": "Track exact timed object revisions with explicit missing observations",
    },
    "spotiflow_object_counts": {
        "mutates": False,
        "summary": "Page registered Spotiflow counts for an exact reviewed 2D label revision",
    },
    "organoidtracker_links": {
        "mutates": False,
        "summary": "Read original or pinned reviewed OrganoidTracker links with full source access",
    },
    "tracking_result": {
        "mutates": False,
        "summary": "Inspect temporal associations, uncertainty and trajectories",
    },
    "correct_tracks": {
        "mutates": True,
        "summary": "Correct temporal associations in a new immutable revision",
    },
    "correction_info": {
        "mutates": False,
        "summary": "Inspect the exact label revision for editing",
    },
    "correct_result": {
        "mutates": True,
        "summary": "Correct labels and recompute measurements in a new revision",
    },
    "remeasure_labels": {
        "mutates": True,
        "summary": "Measure explicit raw scalar channels on an exact saved label revision",
    },
    "roi_add": {
        "mutates": True,
        "summary": "Add a calibrated source-intensity ROI in a new revision",
    },
    "roi_import": {
        "mutates": True,
        "summary": "Import exact-grid GeoJSON or ImageJ polygon annotations into a new revision",
    },
    "select_result": {
        "mutates": True,
        "summary": "Persist an existing result selection for undo or redo",
    },
    "model_list": {
        "mutates": False,
        "summary": "Inspect explicitly imported project model packages",
    },
    "model_preview": {
        "mutates": True,
        "summary": "Qualify a source-chosen preview before model adoption",
    },
    "model_run": {"mutates": True, "summary": "Adopt only an exact verified model preview"},
    "classical_run": {
        "mutates": True,
        "summary": "Run the established adaptive 2D baseline on an exact selected source plane",
    },
    "cellpose_model_status": {
        "mutates": False,
        "summary": "Inspect verified local Cellpose-SAM checkpoint and CPU runtime readiness",
    },
    "cellpose_preflight": {
        "mutates": False,
        "summary": "Estimate Cellpose memory for one registered plane without loading a model",
    },
    "cellpose_preview": {
        "mutates": True,
        "summary": ("Preview an exact local Cellpose-SAM segmentation without publishing a result"),
    },
    "cellpose_adopt": {
        "mutates": True,
        "summary": "Recompute, verify and adopt only an exact persisted Cellpose preview",
    },
    "cellpose_run": {
        "mutates": True,
        "summary": "Run an exact provisioned Cellpose profile on a selected 2D source plane",
    },
    "study_summary": {
        "mutates": False,
        "summary": "Summarize declared biological replicates using exact result revisions",
    },
    "study_compare": {
        "mutates": True,
        "summary": (
            "Compare and save two compatible reviewed runs without treating objects as independent"
        ),
    },
    "study_correction_effect": {
        "mutates": True,
        "summary": "Save exact paired correction effects with equal biological-replicate weighting",
    },
    "tissue_preview": {
        "mutates": False,
        "summary": "Preview a declared bounded tissue-region mask",
    },
    "tissue_run": {
        "mutates": True,
        "summary": "Create calibrated tissue-region masks and measurements",
    },
    "histology_preview": {
        "mutates": False,
        "summary": "Preview a declared stain separation and region analysis",
    },
    "histology_run": {
        "mutates": True,
        "summary": "Adopt a declared stain analysis on a bounded native slide region",
    },
    "inspect": {"mutates": False, "summary": "Inspect registered native geometry and capabilities"},
    "view": {"mutates": False, "summary": "Render selected biological channels/plane or region"},
    "volume_view": {"mutates": False, "summary": "Linked orthogonal and bounded volume display"},
    "recipe_preflight": {
        "mutates": False,
        "summary": "Preflight recipe resource estimation and validation without executing",
    },
    "validate_recipe": {
        "mutates": False,
        "summary": "Validate an explicit processing/analysis recipe",
    },
    "preview_recipe": {
        "mutates": False,
        "summary": "Run a bounded preview without adopting a result",
    },
    "run_recipe": {"mutates": True, "summary": "Create an immutable derived image or label result"},
    "large_components_preflight": {
        "mutates": False,
        "summary": "Validate a bounded large scalar analysis",
    },
    "large_components_run": {
        "mutates": True,
        "summary": "Segment a calibrated plane with global component identity",
    },
    "large_result_view": {
        "mutates": False,
        "summary": "Inspect a bounded region of a large result",
    },
    "large_result_pick": {
        "mutates": False,
        "summary": "Read a native label and quantitative object",
    },
    "large_result_locate": {
        "mutates": False,
        "summary": "Find an actual native pixel of an exact quantitative object",
    },
    "large_result_delete": {
        "mutates": True,
        "summary": "Remove one complete object in an immutable revision",
    },
    "large_result_adopt": {
        "mutates": True,
        "summary": "Verify and adopt an uncorrected large-components result bundle",
    },
    "scientific_data_export": {
        "mutates": False,
        "summary": "Publish a planned scientific CSV package through a private destination grant",
    },
    "large_result_export": {
        "mutates": False,
        "summary": "Stream reviewed large result to an absent destination directory",
    },
    "result": {"mutates": False, "summary": "Inspect exact revision and linked measurements"},
    "population_locate": {
        "mutates": False,
        "summary": "Find the nearest owned pixel of an exact measured object",
    },
    "population_query": {
        "mutates": False,
        "summary": "Explore a bounded exact object population with descriptive metrics",
    },
    "result_view": {"mutates": False, "summary": "Render an exact derived image or label revision"},
    "result_label_at": {
        "mutates": False,
        "summary": "Lookup the exact discrete integer label at a result pixel coordinate",
    },
    "sample": {"mutates": True, "summary": "Set explicit study/sample/replicate metadata"},
    "display": {
        "mutates": True,
        "summary": "Save display mapping separately from scientific input",
    },
    "recipe": {
        "mutates": True,
        "summary": "Save a reusable validated recipe with optimistic revision",
    },
    "colocalisation": {
        "mutates": False,
        "summary": "Declared descriptive two-channel spatial association",
    },
}


REMOTE_PROFILE_KEYS = {
    "alias",
    "known_host",
    "known_hosts_file",
    "host_key_sha256",
    "runtime_python",
    "remote_project_root",
    "remote_output_root",
    "scheduler",
    "scheduler_bin_dir",
    "identity_file",
    "queue",
    "account",
    "pbs_gpu_resource",
    "allow_direct_compute",
    "remote_input_roots",
    "connect_timeout_seconds",
    "resources",
    "expected_revision",
}
REMOTE_RESOURCE_KEYS = {"cpus", "memory_mb", "wall_minutes", "gpus"}
REMOTE_STAGE_KEYS = {"alias", "request_key", "sources", "tasks", "transfer_authority"}

for _remote_name, _remote_summary in {
    "profile_save": "Save a declared SSH connection, host key and resource policy",
    "profile_list": "List saved remote connections with private paths redacted",
    "profile_test": "Verify an explicitly configured SSH host identity",
    "readiness": "Verify the configured remote worker runtime and permitted roots",
    "run_list": "Inspect persisted remote run identities and recovery states",
    "stage": "Stage only the exact sources covered by explicit transfer authority",
    "submit": "Submit one staged request without duplicating a recovered job",
    "status": "Reconnect and inspect the exact server job identity",
    "cancel": "Cancel the explicitly selected server job",
    "retrieve": "Retrieve and verify an explicitly authorized result archive",
    "attach": "Validate and atomically attach unreviewed remote results",
    "logs": "Read bounded path-redacted logs from an exact remote run",
    "remove_owned": "Remove only verified Loci-owned remote run files after exact attachment",
}.items():
    OPERATION_CATALOG["remote_" + _remote_name] = {
        "mutates": _remote_name not in {"profile_list", "run_list", "logs"},
        "summary": _remote_summary,
    }


for _name, _mutates, _summary in (
    ("exploration_list", False, "List saved source-bound parameter comparisons"),
    ("exploration_get", False, "Read an exact saved parameter comparison record"),
    ("exploration_preview", False, "Preview bounded unsaved classical settings on an exact ROI"),
    ("exploration_compare", True, "Compare bounded ROIs/settings and retain the context receipt"),
    ("exploration_run", True, "Adopt exact preview settings as a provenance-bound result"),
    (
        "population_gate_evaluate",
        False,
        "Evaluate a rectangle or polygon against every measurement row",
    ),
    ("population_group_save", True, "Save immutable exact-revision population membership"),
    ("population_group_list", False, "List durable population groups"),
    ("population_group_get", False, "Verify exact saved population membership"),
    ("population_group_export", False, "Export a saved group as exact server-canonical JSON"),
    ("population_gate_export", False, "Export exact evaluated gate membership JSON"),
    ("population_gate_apply", True, "Evaluate a saved gate on a compatible result as a new group"),
    ("population_group_combine", True, "Save union, intersection or unclassified membership"),
):
    OPERATION_CATALOG[_name] = {"mutates": _mutates, "summary": _summary}


for _name, _mutates, _summary in (
    ("workflow_graph_validate", False, "Validate a bounded v2 workflow graph"),
    ("workflow_graph_save", True, "Save an exact bounded v2 workflow graph definition"),
    ("workflow_graph_get", False, "Inspect an exact saved bounded v2 workflow graph"),
    ("workflow_graph_list", False, "List saved bounded v2 workflow graphs"),
    ("workflow_graph_preflight", False, "Plan exact inputs for a bounded v2 workflow graph"),
    ("workflow_graph_start", True, "Start a durable bounded v2 workflow graph coordinator"),
    ("workflow_graph_advance", True, "Advance a bounded v2 workflow graph coordinator"),
    ("workflow_graph_status", False, "Inspect an exact bounded v2 workflow graph coordinator"),
    ("workflow_graph_cancel", True, "Cancel future scheduling for a bounded v2 workflow graph"),
    (
        "workflow_graph_save_from_run",
        True,
        "Save the exact definition of a successful workflow run",
    ),
    (
        "workflow_graph_continuation",
        False,
        "Inspect proven completed work and remaining workflow steps",
    ),
    (
        "workflow_graph_continue",
        True,
        "Continue unfinished steps with fresh authority and exact approval",
    ),
    (
        "workflow_graph_prepared_previews",
        False,
        "List exact prepared tissue previews for workflow inputs",
    ),
):
    OPERATION_CATALOG[_name] = {"mutates": _mutates, "summary": _summary}


OPERATION_CATALOG.update(
    {
        "tissue_model_profiles": {
            "mutates": False,
            "summary": "Discover tissue contracts and path-free runtime/store metadata",
        },
        "tissue_model_status": {
            "mutates": False,
            "summary": "Inspect declared H&E tissue-model source and metadata status",
        },
        "tissue_model_preview": {
            "mutates": False,
            "summary": "Preview exact candidate PUMA tissue classes without adoption",
        },
        "tissue_model_run": {
            "mutates": True,
            "summary": "Repeat and retain an exact candidate tissue preview",
        },
    }
)

for _name, _mutates, _summary in (
    ("training_original", False, "Verify the local April 2025 weights for private adaptation"),
    ("training_library", False, "List saved cell training sets, runs and private models"),
    ("training_detail", False, "Inspect the exact native pixel grid of a current preview"),
    ("training_release", False, "Discard one ephemeral preview in this worker"),
    ("training_field", False, "Check one native label field and its human review"),
    ("training_freeze", True, "Freeze approved fields and group-level partitions"),
    ("training_dataset", False, "Read one exact frozen training set"),
    ("training_advisors", False, "Check planning sessions and the shared training proposal"),
    ("training_share", True, "Invite one active assistant to propose bounded training settings"),
    ("training_unshare", True, "Withdraw one training invitation"),
    ("training_plan", False, "Estimate an explicit cell training budget and scope"),
    ("training_start", True, "Start an approved private training run"),
    ("training_resume", True, "Resume verified cell training without changing its plan"),
    ("training_compare", True, "Compare paired predictions on development fields"),
    ("training_reviews", False, "List saved development comparisons"),
    ("training_review", False, "Inspect one comparison and ranked correction candidates"),
    ("training_view", False, "Reproduce one linked field from a saved comparison"),
    ("training_adopt", True, "Save a verified comparison as a private model in this study"),
    ("training_predict", False, "Preview one adopted cell model on an exact native plane"),
    ("training_save", True, "Segment and measure raw channels directly or reproduce a preview"),
    ("training_calibration", False, "Read measured detection settings on training fields"),
    ("training_calibrate", True, "Measure operating points using only training examples"),
    ("training_holdout", False, "Check eligibility and read a saved final evaluation"),
    ("training_evaluate", True, "Lock one adopted model and score reviewed test fields"),
    ("training_remote", True, "Reconnect, cancel, retrieve or clean an exact scheduler attempt"),
    ("training_status", False, "Inspect saved training progress without contacting a target"),
):
    OPERATION_CATALOG[_name] = {"mutates": _mutates, "summary": _summary}


TASK_OPERATIONS = frozenset(
    {
        "training_start",
        "training_resume",
        "training_compare",
        "training_evaluate",
        "training_calibrate",
        "training_save",
        "tissue_model_preview",
        "tissue_model_run",
        "workflow_run",
        "exploration_preview",
        "exploration_compare",
        "exploration_run",
        "workflow_preview",
        "run_recipe",
        "organoid_positions_preview",
        "spotiflow_preview",
        "tapenade_segment",
        "embryo_boundary_preview",
        "care_planaria_preview",
        "dynacell_preview",
        "mindgrab_preview",
        "tapenade_preview",
        "instanseg_preview",
        "plantseg_preview",
        "microsam_preview",
        "stardist2d_preview",
        "specialist_predict",
        "livecell_segment",
        "livecell_preview",
        "stardist2d_segment",
        "instanseg_segment",
        "microsam_segment",
        "plantseg_segment",
        "embryo_boundary_predict",
        "care_planaria_restore",
        "labels_import",
        "large_components_run",
        "large_result_delete",
        "large_result_adopt",
        "large_result_export",
        "scientific_data_export",
        "intensity_export",
        "spatial_density_save",
        "spatial_density_export",
        "wound_closure_save",
        "wound_closure_export",
        "preview_recipe",
        "histology_run",
        "histology_preview",
        "tissue_preview",
        "tissue_run",
        "model_run",
        "cellpose_preview",
        "cellpose_adopt",
        "cellpose_run",
        "classical_run",
        "model_preview",
        "correct_result",
        "remeasure_labels",
        "roi_add",
        "roi_import",
        "track_results",
        "correct_tracks",
        "registration_preview",
        "registration_run",
        "resample_grid",
        "puncta_preview",
        "puncta_run",
        "spotiflow3d_run",
        "field_assay_preview",
        "field_assay_run",
        "associate_results",
        "perinuclear_run",
        "spatial_distance_run",
        "morphometrics_run",
        "annotation_evaluation_run",
        "annotation_reference_run",
        "method_run",
        "colocalisation_run",
    }
)
PREVIEW_OPERATIONS = frozenset(
    {
        "organoid_positions_preview",
        "spotiflow_preview",
        "tissue_model_preview",
        "exploration_preview",
        "exploration_compare",
        "workflow_preview",
        "tissue_preview",
        "preview_recipe",
        "histology_preview",
        "model_preview",
        "cellpose_preview",
        "registration_preview",
        "puncta_preview",
        "field_assay_preview",
        "embryo_boundary_preview",
        "care_planaria_preview",
        "livecell_preview",
        "dynacell_preview",
        "mindgrab_preview",
        "tapenade_preview",
        "instanseg_preview",
        "plantseg_preview",
        "microsam_preview",
        "stardist2d_preview",
    }
)

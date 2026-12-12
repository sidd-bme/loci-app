import type { ModelLibraryId } from "./model-library";

/** Completed package checks describe the named build and fixture only. */
export interface ModelWorkflowCoverage {
  readonly macosArm64: string;
  readonly windowsX64: string;
  readonly linux: string;
  readonly testedUse: string;
  readonly currentQualification?: string;
}

const macOnly = "Local inference requires the Apple silicon runtime.";
const linuxCPU = "Requires the pinned CPU runtime. A packaged Linux run is unverified.";
const windowsLabels = "Native runtime unavailable. Previously computed label TIFFs can be imported.";

export const MODEL_WORKFLOW_COVERAGE: Readonly<Record<ModelLibraryId, ModelWorkflowCoverage>> = {
  "cellpose-sam-v2": {
    macosArm64: "Build 97 verified a desktop preview and saved segmentation against a separately approved connected-agent prediction on BBBC034.",
    windowsX64: "CPU runtime included. A complete Windows v2 checkpoint and prediction journey is unverified.",
    linux: linuxCPU,
    testedUse: "Both routes produced six matching masks on one optical section. Raw-channel measurements, calibrated areas and centroids matched, including after reopening. This check used the pinned v2 CPU checkpoint.",
  },
  "micro-sam-vit-b-lm": {
    macosArm64: "Build 96 exercised local checkpoint selection and download in separate packages, box prediction, cancellation, save and cold reopen.",
    windowsX64: "The native checkpoint store and standalone handoff need POSIX directory support.",
    linux: linuxCPU,
    testedUse: "One box-prompted mask on the published DAPI section. Preview the boundary before saving it to the study.",
  },
  "stardist-2d-versatile-fluo": {
    macosArm64: "Build 94 installed the shared runtime and checkpoint, previewed a crop, saved nuclear labels and reopened the study.",
    windowsX64: windowsLabels, linux: macOnly,
    testedUse: "The fluorescence example reproduced 48 nuclear instances. Each object was measured on the selected raw channel.",
  },
  "bioimageio-nuclei-boundary-onnx": {
    macosArm64: "Build 92 imported the offline model, previewed, saved and reopened the result.",
    windowsX64: "Build 76 installed from the catalog, ran offline, corrected labels and reopened the study on hosted Windows x64.",
    linux: "Requires a compatible ONNX Runtime CPU package. A packaged Linux run is unverified.",
    testedUse: "The Windows BBBC039 field produced 66 initial nuclei and 65 after correction. The exported rows matched independent measurements.",
  },
  "puma-tissue-cpu": {
    macosArm64: "Build 97 imported the publisher archive, previewed the tissue prediction, saved it and reopened the study.",
    windowsX64: "The two-file model store needs POSIX directory support.", linux: linuxCPU,
    testedUse: "The six outputs on an H&E melanoma training tile matched the retained reference byte for byte.",
  },
  "livecell-phase-contrast": {
    macosArm64: "Build 97 tested publisher download and local file setup, preview, saved cell labels and cold reopen without weights.",
    windowsX64: macOnly, linux: macOnly,
    testedUse: "One A172 crop matched 43 of 97 reference cells at IoU ≥ 0.50. The independent CHO-K1 crop produced 160 predictions and zero matches to eight annotated cells at that threshold.",
    currentQualification: "All 139 reference objects and their original-channel measurements matched on the 512 × 512 test field.",
  },
  "mouse-embryo-live-3d": {
    macosArm64: "Build 97 tested publisher download and local file setup, then previewed, saved and reopened the 3D probability volume without weights.",
    windowsX64: "The managed checkpoint store needs POSIX directory support.", linux: linuxCPU,
    testedUse: "One light-sheet block showed a maximum absolute probability difference below 0.000046 from the publisher. The TIFF has unknown spacing. The output describes membrane likelihood at each voxel.",
    currentQualification: "The saved study preserved all 524,288 original detector values. The three inspected sections matched the registered source and probability displays after reopening.",
  },
  "plantseg-ovules-ds1x": {
    macosArm64: "Requires macOS 14 or later. Build 95 installed the decoder and reopened a saved run from local weights. The managed checkpoint transfer returned HTTP 403.",
    windowsX64: windowsLabels, linux: macOnly,
    testedUse: "On the N590 ovule crop, 18 of 24 reference cells matched at IoU ≥ 0.50. Objects touching the crop face have partial volume measurements.",
  },
  "instanseg-fluorescence": {
    macosArm64: "Build 94 downloaded the checkpoint, cancelled a running task, saved both compartments and reopened their results.",
    windowsX64: "The packaged Windows Torch build differs from the model’s exact version check. Existing compartment labels can be imported.",
    linux: linuxCPU,
    testedUse: "A two-channel reference field reproduced all labels for 25 nuclei and 30 whole cells. Object IDs are local to each compartment.",
  },
  "mesmer-multiplex-tissue": {
    macosArm64: "Build 92 exercised the catalog and generic registered-label return. A Mesmer-specific cold reopen remains unverified.",
    windowsX64: "External label import only. A Windows Mesmer return is unverified.",
    linux: "External label import only. A Linux Mesmer return is unverified.",
    testedUse: "DeepCell runs externally under its academic-use conditions. Import the matching YX nuclear or whole-cell layer on the original channel.",
  },
  "dynacell-ipsc-nucleus": {
    macosArm64: "Build 97 saved and reopened the predicted nuclear signal and measured phase volume using a locally imported checkpoint.",
    windowsX64: "Fixed local NTFS output is supported. Full model inference and cold reopen on Windows remain unverified.",
    linux: linuxCPU,
    testedUse: "Reference checks used calibrated WTC-11 Phase3D acquisitions. Predicted nuclear signal and the measured phase channel remain distinct.",
  },
  "care-planaria-3d": {
    macosArm64: "Build 97 tested the shared CPU runtime, publisher download and local archive setup, native preview, save and model-free reopen.",
    windowsX64: "Native runtime unavailable. An external restored volume can be opened.",
    linux: "Native runtime unavailable. An external restored volume can be opened.",
    testedUse: "One low-light planarian crop with the authorized demo ZIP. Preserve detector values for measurements. The model returns a normalized Laplace location and scale.",
    currentQualification: "All 119,808 values per layer matched the independent reference. Nine displayed planes covering original signal, restored intensity and predicted scale were checked again after reopening.",
  },
  "organoidtracker-2": {
    macosArm64: "Native v3 CPU nuclear center detection. Build 77 also checked importing and reopening the separate published lineage.",
    windowsX64: "External graph import only. A Windows graph return is unverified.",
    linux: "External graph import only. A Linux graph return is unverified.",
    testedUse: "All 15 native positions matched the reference on one H2B-mCherry intestinal organoid crop. The separate imported organoid graph contained 6,802 positions and 6,665 links.",
    currentQualification: "One reference crop checks center coordinates. The app samples original detector values at those centers. Review the centers on each specimen.",
  },
  "mindgrab": {
    macosArm64: "Requires macOS 13.2 or later. Build 97 downloaded the publisher runtime, previewed, extracted and reopened both derived NIfTI images.",
    windowsX64: macOnly, linux: macOnly,
    testedUse: "One MNI152 template with native affine and mask-volume checks. Inspect the actual MRI and brain boundary before using the mask.",
  },
  "stardist-tapenade-3d": {
    macosArm64: "Build 92 checked local setup, running cancellation, save and cold reopen. Build 95 repeated the prediction.",
    windowsX64: windowsLabels, linux: macOnly,
    testedUse: "The 0.7 µm isotropic gastruloid crop reproduced 951 nuclei and their original-channel measurements. Checkpoint download has separate qualification from shared runtime installation.",
  },
  "n2v2-sem": {
    macosArm64: "Build 92 opened the externally restored SEM field and reopened the image pair.",
    windowsX64: "External image opening only. A Windows N2V2 return is unverified.",
    linux: "External image opening only. A Linux N2V2 return is unverified.",
    testedUse: "The return uses the published noisy and restored training field. Opening the file does not run denoising.",
  },
  "spotiflow-fluo-live": {
    macosArm64: "Build 94 installed the runtime and detector, previewed, saved and cold-read the detected centers.",
    windowsX64: "Native runtime unavailable. Registered point CSVs can be imported.",
    linux: "Native runtime unavailable. Registered point CSVs can be imported.",
    testedUse: "The HeLa fluorescence field yielded 921 centers. The CSV import separately retained fractional positions and source measurements.",
  },
};

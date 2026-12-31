# Epidermis tissue model

**Analyze → Epidermis model** uses fold 4 of the nnU-Net tissue baseline from
the PUMA melanoma challenge. Loci's CPU implementation of PlainConvUNet
predicts six tissue classes in an explicitly declared H&E image and extracts
class 4 as candidate epidermis. A basal boundary, dermis definition or
tissue-thickness measurement requires separate evidence. The retained class
scores are uncalibrated. [Upstream inference code](https://github.com/tueimage/PUMA-challenge-baseline-track1/tree/211782054387f0d28e170ed565cdfb6e8b53d1a7) · [PUMA study](https://doi.org/10.1093/gigascience/giaf011)

## Provision and preview

Download `checkpoints.zip` (2,515,424,261 bytes) from the PUMA release, then
choose **Import original PUMA archive…** in the Epidermis model panel. Loci
checks the entire archive, reads only the registered fold-4 nnU-Net checkpoint
and copies its 148 verified tensor storages into the network-only artifact. The
ZIP and training checkpoint are treated as data throughout conversion.
The independently validated reference receipt and generated weights must match
the same exact identities required by **Import weights & receipt…**. Both routes
publish the pair atomically in the managed model store. The picker can be
cancelled until import begins. The CPU runtime is checked separately when
running the model. [Publisher checkpoint archive](https://zenodo.org/records/14651631)

The optional execution profile requires Python 3.12, PyTorch 2.13.0, NumPy 2.4.6
and SciPy 1.18.1, plus the exact Torch build and numerical contract recorded by
the profile. Catalogue discovery inspects distribution metadata without loading
Torch or weights. Metadata agreement alone does not establish compatibility;
execution verifies the runtime, tensor schema and file identities again.

Inputs must be native level-zero uint8 RGB or RGBA planes, no larger than
1024 × 1024 pixels. For RGBA, the first three samples are used directly; alpha
is discarded without compositing. RGB components never identify biological
channels or a stain. The user declares H&E preparation from acquisition records.

Normalization uses the complete native image context. An output ROI restricts
the retained prediction while preserving that context and its original tile
grid. It is not a replacement input image. There is no implicit resampling.
Physical calibration comes from registered source metadata, never from model
grid spacing. Uncalibrated sources retain pixel units.

Preview creates a durable job and retains an exact proposal token. Creating a
result reruns inference and requires the same prediction identity before atomic
publication. Changing source, region, declaration, profile or runtime state
invalidates the UI preview. Changing **Memory allowance** also requires a new preview.

The default is 4 GiB on Windows and 2 GiB on Mac. Windows enforces committed
memory for the disposable process, including the CPU runtime. A 2 GiB Windows
job can stop before returning a preview. Try 4 GiB first. On macOS the allowance
is checked against the estimated work before processing.

Larger machines offer additional choices above 8 GiB. Loci leaves the greater of
2 GiB or 10% of installed RAM outside those choices and rounds down to whole GiB.
The last free RAM reading is advisory. The allowance reserves no memory and
does not raise the 1,024-pixel context limit, change the model or increase
parallelism. Each preview and result records the exact allowance. The original
contract remains available for existing records up to 8 GiB. Larger allowances
use a distinct resource contract with the same weights and numerical settings.
A smaller computer can inspect a saved prediction even if it cannot rerun the job
at the saved allowance.

Cancellation and ordinary supervisor termination clean up the disposable worker.
The child checks that its supervisor is still alive before publication.

## Inspect, correct and export

The result retains the six-class label image, original epidermis scores,
selected class-4 connected regions, source/context/output geometry, runtime and
model contracts, array identities and measured region rows. Loci does not retain
original logits. Inspection distinguishes **Original tissue classes**,
**Original epidermis score**, and the current compartment-region labels.

Compartment corrections create immutable derived revisions and require a new
review. They preserve the original class predictions and scores, with ancestry
and correction history. Source-derived geometry and retained-array checks run
across inspection, review, export and portable import; a consistently rehashed
but false calibration is refused. Retained reads can use verified saved arrays
without the original image or model present. Scientific export still verifies
the source and requires exact-revision review and an explicit destination grant.

## Agent authority and evidence

To let an assistant preview and save a PUMA prediction, first install the
verified model in Loci. Choose a single native RGB or RGBA plane and select
the whole plane in **Analysis region**. In **Agent**, choose **Analyze**,
open **Share an image model** and select **PUMA tissue nnU-Net (fold 4)**.
Set the prediction width, height and zero-based X and Y offsets in pixels.
Confirm the H&E preparation from the acquisition record with **Confirm H&E
and add PUMA**. Check **Source and scope** before choosing **Grant selected
access**. Changing the image or its selection clears this confirmation.

The assistant's source access covers the **whole selected plane**, including
pixels outside a smaller PUMA output. Other enabled actions can use that
plane too. Keep the source cropped if those pixels must stay private. Loci
will decline PUMA access on that crop. Analyze alone grants no PUMA execution.
The grant requires preview and run permissions, all response disclosures,
source-scoped results and an agent memory limit of 2–8 GiB. Setup checks both
managed files and the CPU package versions. Execution verifies the runtime.

`tissue_model_profiles` discovers the fixed catalogue. `tissue_model_status` and
`tissue_model_preview` take the exact source, full normalization context, output
selection, declared preparation, model/runtime hashes and working-memory budget.
`tissue_model_run` takes the retained `{preview_id, preview_hash}` token. Preview
and run are durable jobs, with the normal job ownership and replay rules.
Model import is native-only; an agent cannot supply arbitrary model paths.
Agent grants must cover both the full normalization context and output region,
plus the exact model/runtime and the requested operation. A small output ROI
does not narrow the pixels read for normalization.

Desktop PUMA grants use policy version 6 with one exact `tissue_outputs` entry.
Adding a separately authorized saved Cells table retains that entry in v9.
Each entry binds a source ID and fingerprint to the full
output selection, including channel, time, depth and pyramid level. The existing
source grant still authorizes the normalization context. Preview, token adoption
and access to retained tissue results must satisfy both grants. Earlier policy
versions retain their documented source-region authority; they do not promise
this additional exact-output restriction.

Check `analysis_context.zoo` and the paginated `analysis_context.tissue_outputs`.
The private setup guide includes the exact status and preview request. After
the preview job succeeds, call `inspect_action` with `task_preview_get` and
its job ID to inspect the overlay. Use the returned preview ID and hash for
adoption. Saving a prediction leaves scientific review pending.

The source profile records pinned upstream code, checkpoint and dataset
identities and their declared licences. Model weights are not bundled or
downloaded by this feature; redistribution review remains incomplete. The
public training examples used for engineering checks are not independent
holdout data. Numerical reproducibility, packaged UI behavior, independent
accuracy, researcher review and biological validity are separate evidence
categories. See the [capability matrix](CAPABILITY_MATRIX.md) for source scope;
published downloads retain their own exact release identities.

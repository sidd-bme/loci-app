# Train and adapt cell models

**Development build 111.** Open a study and choose **Analyze → Train & adapt…**. The same workspace opens from Cells or Model Zoo. Use it to ask a concrete question such as “Will correcting a few fields reduce merged cells on the next acquisition?” You can train a private model, compare two methods on the same fields, inspect individual masks and keep the useful version with that study.

The compact and large networks here are 2D instance models. Both start with a single scalar plane. A derived RGB intensity is available for colour images. A model learns the labelling rule in your examples, including its mistakes. You need independent reviewed masks and appropriate sampling before drawing conclusions about performance.

## Before fitting

1. **Prepare examples.** Save native-grid instance labels in the study. Include every object covered by the same counting rule in each field or crop. Use explicit empty negatives for fields you know contain no relevant objects. Incomplete annotation outside a few drawn cells would teach the model to suppress the other cells.
2. In **Examples**, inspect the source and mask together. Check fields that share an assignment. **Show selected** lists the checked fields across all pages. Confirm the image and revision, give the fields an **acquisition group**, then set their partition and reference. Give related crops, time points, alternate channels and technical repeats the same group. Use an opaque group label without personal identifiers or file paths. Record correction time when known. Missing time and zero minutes have different meanings.
3. Mark predictions from an earlier model as **Machine labels**. Choose **Human reviewed** only for a matching saved human review. Machine labels can support exploratory comparisons and training. A high score against them measures agreement with that method. Choose **Add complete field** for complete labels. **Add verified negative** is for an image known to contain no target objects.
4. **Review the set.** Check counts for each group. For a standard fit use separate training, validation and test groups with foreground, reviewed validation masks and reviewed test masks. For early work with one acquisition, choose **Exploratory training** and explain the narrower scope. Duplicate pixels, conflicting groups and repeated revisions can block a split. Loci cannot detect an unrecorded relationship between two acquisitions.
5. **Freeze the set.** Record the permission basis and confirm you may train on every input. Transfer to another machine and weight export require separate choices. Keep both off when permission is local only. Freezing binds the exact revisions, grid, input and label hashes and split. Use **Copy to draft** for another round. Corrected labels belong in a new set.

| Partition | Use |
| --- | --- |
| Training | Update the model. |
| Validation | Select the epoch and compare settings, counting errors and correction priorities. Reusing these fields makes them development data. |
| Sealed test | Evaluate one frozen choice at the end. The training payload omits these images and masks. |

**Keep the next round independent.** A parent or earlier ancestor may already have learned from a field you are about to use for validation. Loci checks the training sets it can trace in this study, including matching weights imported again. Use a new validation acquisition or train from scratch. Known vendor conversions and virtual stains stay with their source acquisition.

A source with a saved prediction from a private cell model cannot become a new test field, even if you edit its labels or choose another crop. Keep a separate record of previews you inspected without saving, earlier experiments, related specimens and work done outside the study. Loci cannot reconstruct that history from the masks.

## Choose the worker and the budget

**Local.** For fitting on CPU, enable the optional Torch worker in **Settings → Capabilities** and restart Loci. Local prediction and comparison use the fixed CPU graph. The core build includes the inference runtime. On Windows x64, choose **This computer** and **NVIDIA CUDA** for local GPU fitting. Review the separate runtime download and hardware check before approval. If the GPU is unavailable, choose **CPU** and review the new plan. Reopening a study for prediction does not require the trainer or a copy of its environment.

**Another computer.** Follow [worker setup](#prepare-a-linux-worker) and save a training target. Match the GPU request to the worker and use a queue your site permits. The reviewed payload includes the prepared training and validation fields, label masks and any permitted private Loci parent weights. A Cellpose-SAM run requires its original weights to be installed separately on the target. Resampling reduces size but does not de-identify the images. Review the destination, transfer estimate, quotas and retention policy first.

In **Train**, start from scratch or select a compatible private parent through **My models → Fine-tune a copy**. Compact has 164,780 parameters. Large has 5,940,412. Start compact for a quick correction cycle, then compare on the same groups before choosing the larger network. Fine-tuning starts a new optimizer and retains the original. A general ONNX model from the library cannot be trained just because it supports inference.

- Set typical cell diameter in **original pixels** and minimum area in **original square pixels**. A half- or quarter-resolution training grid preserves the original measurement grid. Choose a finer setting if thin objects vanish or a cell would span fewer than six training pixels.
- In **Sampling and optimization**, choose patch side, patches per field, batch size, learning rate, geometric augmentation and seed. Increasing patches adds views of the same field. It does not add specimens. Set a maximum epoch count and optional early stopping. Use zero patience to disable early stopping.
- **Review plan** estimates sampling, optimizer steps, memory, disk and any transfer. Actual use depends on the runtime and device. Reduce batch size or patch side when memory is tight. Check the scheduler’s allocation too. If settings change, check the new estimate. **Start training** launches a local fit. Sending inputs to another computer and adapting separately licensed weights have their own permissions.

New runs use sampler v2. Within training and validation separately, Loci orders the prepared image and mask pairs by pixel hashes before using the seed. Reimporting the same pixels under new study IDs no longer changes the order. Resuming a v1 run preserves its original order. To compare fits, also match the configuration, base weights, runtime and device. A seed alone cannot guarantee identical results across hardware. Study-specific approvals and identities remain distinct even when learned tensors agree.

### Adapt the Cellpose-SAM readout

On Windows x64, new local CPU adaptations use four Torch threads. The training record includes the thread count. Resuming an earlier one-thread checkpoint keeps that count. Compare repeated fits under the same recorded runtime because floating-point reductions can differ across thread counts.

Use this experimental option to test whether a small change to an existing feature extractor helps with your counting rule. Try the compact network first if CPU time is scarce. A matching label set can still favour a model trained from scratch.

1. Select **Starting weights → Adapt Cellpose-SAM**. Use **Open in Model Zoo** for the April 2025 original. Check permission for your data and intended use against the [weight and training-data terms](CELLPOSE_COMPATIBILITY.md#packaging-and-rights-boundary). Choose **Check local weights** to verify your copy. This is a file check only.
2. For a remote fit, have the same original on the worker at `~/.cellpose/models/cpsam`. The login host and allocated compute node need access. Loci verifies it on the login host before uploading images, and on the compute node before use. The original stays in place. Version 2 and arbitrary PyTorch files are incompatible.
3. Choose the resolution and diameter, then review the plan. Patches are 256 × 256 at the training resolution. The patch embedding, positions and 24 encoder blocks stay fixed. Loci fits 918,784 parameters in the neck and a four-output layer for foreground, boundary and two offsets. The initial learning rate is 0.00005. Fitting on CPU is possible. Compare memory estimates with your machine, then choose the limit yourself.
4. In **Compare**, select the original readout. Both predictions use identical image features, grid, Loci decoder and cutoffs. The original foreground and scaled flow outputs initialize a Loci readout with a constant initial boundary logit of −2. This comparison isolates the fitted layers. To compare with Cellpose flow tracking, run the original Model Zoo method separately on the same fields.
5. Keep an inspected adaptation in the study. Predictions use the verified original and the private fitted layers on the local ONNX CPU worker. The model remains private even if the dataset permits package export. **New correction round** starts again from the original. Include all the earlier examples you still need. **Resume** continues an interrupted run from its own checkpoint.

If a model appears to improve, check the actual boundaries and count errors across acquisitions. A higher score at one overlap threshold can coincide with a lower score at another. Do not count adjacent tiles as independent examples or use a test field to select a cutoff. The original model’s training history can also overlap public benchmarks.

### Prepare a Linux worker

For a computer you control with working OpenSSH access, open **Settings → Compute → Set up a new worker**. Import the SSH alias, confirm the trusted host fingerprint and choose **Inspect host**. This checks Python, platform, scheduler commands and candidate private workspaces. It does not install software or send study images.

Choose home or scratch, the scheduler, queue or partition and resources. For a standalone VM use direct computing only when you control that VM. On a cluster, run work through its scheduler. Confirm the storage quota, scratch expiry, GPU drivers, local policy and costs. Loci does not request a new cloud machine.

| Worker | Target |
| --- | --- |
| Image analysis | Linux x86-64, Python 3.11–3.13, glibc 2.28 or newer, with venv. |
| Cell training on CPU | Linux x86-64, Python 3.13, glibc 2.34 or newer, with venv. |
| Cell training on NVIDIA GPU | Same training platform with one assigned NVIDIA GPU and a driver compatible with the CUDA 12.6 runtime. |

On compatible Windows x64 and Mac builds, **Prepare on this computer** reads a local catalog. Check the size and choose **Download and verify** to fetch pinned upstream packages from PyPI and, for training, PyTorch. A pause takes effect between parts. Returning to the same download rechecks saved files. For offline use, choose **Use a lab folder** with a matching bundle and its independently verified manifest SHA-256. Loci leaves the lab folder alone.

**Review setup** checks the workspace and prepares a separate transfer plan. Only **Approve and install** or an explicitly delegated setup grant can apply that plan. The training worker runs an optimizer step and checks a CPU prediction on a synthetic field. This verifies execution on that allocation. It cannot reserve a future GPU or guarantee space later. After the setup finishes or is cancelled, **Manage local download** can clear the Mac copy. Check with the site about retained remote files.

## Follow a run and recover

**Runs** shows progress, the most recently saved epoch, loss curves and available runtime measurements. Inspect the graph with arrow keys, Home or End, or enter an epoch. A gap means a measurement was unavailable. The selected epoch can precede the last epoch when validation loss rises.

For remote training, follow the submission in **Runs**. Loci shows the worker check, original model check when needed, transfer and scheduler request separately. The moving bar indicates the current step. Queue time and training start only after the scheduler accepts the request. An older worker that cannot use this run’s sampler stops the launch before the image upload. Update the worker in **Settings → Compute** and retry. Reopening the run reads the saved local status. Choose **Check and retrieve** to contact the target again.

- After a local interruption, review the matching run. Resume uses the last complete checkpoint including optimizer and random state. Unfinished work within an epoch may repeat.
- If SSH drops, check the existing job before starting another. A lost upload and a cancelled scheduler job require different recovery steps. Reconnecting to an existing submission retains the scheduler identity. Resuming after a stopped job creates a new attempt bound to the previous checkpoint. A mismatched plan, device environment or checkpoint blocks reuse.
- If an upload stopped before submission, you can resume it. If the scheduler never confirmed a job ID, choose **Check and retrieve** first. When you have checked the scheduler separately and no longer need to reconnect, **Keep as history** permanently closes that launch in Loci. This local choice allows **Save as** and leaves any remote work and files untouched. It is unavailable for identified jobs.
- Retrieve and verify remote results before cleaning up the run. Remote training cleanup is scoped to that run’s owned files. It leaves the installed worker and source images in place. In **Settings → Compute**, inspect study storage to distinguish retained weights, checkpoints and working files.

## Compare methods and keep a model

In **Compare**, choose validation when available. Pick a brightfield or Otsu baseline with the appropriate polarity, or the parent of an adapted network. Run the comparison. To see individual predictions, select a field. Use **Inspect native detail** to move the inspection area and slide the divider across registered layers. Check border cells, dense regions and empty fields as well as the largest count differences.

**Suggest settings** compares cutoffs and minimum areas on up to 15 training
fields. Loci prefers reviewed examples when they include foreground. It keeps
machine and reviewed references separate and leaves validation and test images
out. New suggestions select fields within each acquisition group by the
decoded image hash, so a fresh import of the same data and group assignments
selects the same pixels. Earlier suggestions keep their original field IDs.
Select a row in **Training suggestions** to compare field means. The F1 columns
omit fields with two empty masks. **F1 fields** gives the contributing count.
Count difference is predicted minus reference, while absolute difference
counts errors in either direction. Expand **Ranking formula** for the ranking rule.
Only **Use these settings** changes the draft. **Reset** restores the model
defaults. Switch back to the saved comparison to resume the same field.

The count difference is predicted minus reference. One merged pair and one extra cell can cancel in a count. Check split and merge counts and the one-to-one object matches at intersection-over-union thresholds of 0.50 and 0.75. The thresholds are inclusive. F1 balances missed and extra objects. Object Jaccard is matches divided by matches, misses and extras together. Foreground overlap ignores instance identity. Undefined ratios stay blank, with contributing field counts. Keep machine-labelled and human-reviewed fields separate. Group summaries prevent a large acquisition from dominating a group average.

The suggested correction list uses disagreement, appearance novelty when available, and group coverage. Compare it with the random list from the same development pool. These are heuristics. Verify the counting rule and save corrections, record elapsed time, then freeze a new revision. Compare methods at similar review time and on the same validation groups.

Select **Keep model in study** directly from the scores. Edit the suggested name if needed. Loci verifies the saved comparison against a development field. If you open a field first, Loci uses that field. Neither action changes any scientific review status.

In **My models**, choose a region or the whole plane and the channels to measure. **Segment & measure** runs once and saves the masks and object measurements. For a visual check first, choose **Preview cells**. **Save masks and measurements** then repeats inference and requires the full-resolution labels and measurements to match the preview. Measurements come from the selected acquisition plane or named RGB derivation. The training normalization is limited to model input.

### Final test

Use **Freeze choice and evaluate** only after choosing the model, baseline and decoder. Loci checks saved reviews and channel declarations before locking the choice to the test cohort. Evaluation reads test pixels only after that lock. If evaluation stops, resume the same choice. Another model cannot reuse an overlapping cohort through this study’s training workspace. The lock cannot prevent someone from independently reading the source images. Document prior exposure and any non-independence.

### Model files

With explicit permission, export a compact or large Loci model as a **.locicells** package. It contains weights, model metadata, permission text and a numerical reference for a generated probe. It omits training images, annotated examples, optimizer state and executable model code. Check the model name and permission text for identifiers before sharing. Weights may also encode information about the training examples. Verify the original publisher, licence and intended use separately. Matching a checksum cannot establish those rights.

On import, check the model card, confirm the permissions you hold and verify the package. Loci reconstructs a fixed graph and compares logits and decoded labels on CPU. The probe checks compatibility. It cannot validate an acquisition domain. Save a full study separately when the recipient needs result history or resumable training.

## Ask an assistant about the plan

Choose a trusted assistant session with [the required permissions](AGENT_ACCESS.md#suggest-training-settings). Review the plan, use **Find sessions**, select the session and choose **Share plan summary**. Check the session’s existing access first. The invitation lasts up to 30 minutes. The assistant receives the settings, budget, location category and summary counts for that plan. It can estimate a change and propose epochs, patience, learning rate, patch size, patches per field, batch size or augmentation, when listed. For a pretrained run the original identity, trainable layers and patch size stay fixed. It receives no pixels, paths, account or weight files through this invitation.

Choose **Check suggestion** to inspect the proposal. After copying settings, check the new estimate and start the run yourself. Choose **Stop sharing** to revoke the invitation. Setup grants, other image permissions and training advice are separate. The training invitation cannot start a job, transfer data, open the sealed test or keep a model.

# Policy-bound agent access

## One worker setup

**Settings → Compute → Set up a new worker** has a separate permission for a local MCP client. Start with the [offline setup guide](REMOTE_WORKFLOW.md#set-up-a-new-cpu-worker). Only the researcher can select the alias, workspace, limits, queue and trusted bundle in Loci. Review the destination, changes, digests, potential charges and planned transfer before choosing **Allow assistant setup… → Confirm assistant setup**.

**Copy assistant command** copies the quoted local stdio command. Use it only in a trusted local MCP client. If the client has separate command and arguments fields, the first quoted word is the executable. Each following word is a separate argument. Keep the grant file and command private. The executable validates its app-private configuration and current permission on the same computer. This server has three tools.

| Tool | Permitted action |
| --- | --- |
| `inspect_setup` | Read the one approved plan, software size, resource request and local state. |
| `apply_setup` | Transfer and start that setup once, using the exact returned `id` and `plan_sha256`. |
| `setup_status` | Reconcile the same installation and register the target after the worker check succeeds. |

Use a fresh 32-character lowercase hexadecimal `request_id` for each action. A retry with the same ID reads current local state. Poll with a fresh ID. A lost reply never authorizes a second submission. If the assistant disconnects, reopen **Compute** and inspect the saved setup before taking over. **Refresh assistant progress** reads only local state.

Pause blocks subsequent effects and resume restores the remaining time. Revocation ends the permission. An in-flight transfer window may finish and a job already submitted may continue. A grant lasts at most 15 minutes and cannot outlive the plan. It cannot choose a different bundle, run shell commands, access a study, send images, install a model, run analysis or review a result. Other MCP servers and existing study access cannot acquire this permission.

## Suggest training settings

A [training plan](TRAIN_AND_ADAPT.md#ask-an-assistant-about-the-plan) can be shared with one connected study session for up to 30 minutes. The existing policy must permit task reads and writes, all disclosure categories and every input source. Review those existing permissions first. They can allow the client to see considerably more of the study than this summary contains. If those permissions are inappropriate, work locally without an invitation.

In **Cell models → Train**, choose **Review plan**, then **Find sessions**, select the client and **Share plan summary**. The client uses the following operations within its policy.

| Tool | Operation | Input and effect |
| --- | --- | --- |
| `agent_task_read` | `training_offer` | Send an empty object. Returns the current offer or no offer. The offer gives settings, summary counts, local or remote placement and resource estimates. |
| `agent_task_read` | `estimate_training` | Send the exact `offer_sha256` and an `adjustments` object containing only listed options. Read the recomputed estimate and `authorization_sha256`. |
| `agent_task_write` | `propose_training` | Send both hashes and the same adjustments to save a single suggestion. This action never starts a run. |

The proposal keeps the target, parent, split and memory limit fixed. A Cellpose-SAM offer fixes the original identity, layers and 256-pixel patch size. Inspecting a saved adapted prediction requires both the private weights and the original checkpoint in the policy. The epoch and update ceilings cannot increase. Changes to the inputs or plan can invalidate the proposal. Check any suggestion and use **Copy settings and stop sharing** to bring the settings back for review. The researcher still approves the exact run, any transfer, final testing and retention of the candidate. **Stop sharing** revokes this invitation. To remove other permissions, pause or revoke the underlying session too.

## Ask about a saved cell

Select the full image, choose **Analyze** in the assistant setup and
include saved results for the shared source. Grant the installed checkpoint
under **Image models**. Use `find_models` with `granted_only=true`,
`action_guide` and `validate_action` before `inspect_action`.

For DeepProfiler select DNA and include it in **Measurement channels**.
Check that the mask was made on that channel. Include all five channels in
**Images and display**. The assistant needs channels named DNA, RNA, ER,
AGP and Mito. Map other acquisition names in the desktop. Pass
`cell_painting_profile` the saved nuclear mask's `result_id` and
`revision_hash`, `reference_label` and `channel_indices` in that role
order (indices start at zero). The first 10 matches are returned by
default, at most 25. `crop_overlap` marks intersecting crop windows.
`padded_pixels` counts samples outside the field. The full feature
vectors stay local. Similarity alone cannot identify a treatment.

For Nimbus grant only the marker channel. Use `nimbus_score` with
`result_id`, `revision_hash`, zero-based `channel` and
`single_field_dataset=true` for a confirmed single field. Follow
`next_offset` for more rows. Scores do not define positive cells.
Neither operation alters the mask.

## Compare two segmentation methods with your assistant

1. Open a study and select one native Z plane of a scalar fluorescence image. In **Model Zoo**, install the **BioImage.IO 2D Nuclei Boundary ONNX** model for that study. Select the channel and region you want to compare.
2. In **Connect an assistant**, choose **Codex** or **Antigravity**, select **Analyze**, and enable **Use installed nuclei ONNX model**. Grant access and open the generated workspace in the chosen assistant. Copy **First prompt** into a new chat. **Check connection** shows which client connected to this study.
3. Give the assistant a research question. For example, “On this region, compare classical connected components with the installed nuclei model. Show me the masks, list the objects found by only one method, and save the comparison so I can inspect them.”
4. Watch the plan and jobs in **Agent workspace**. When the model asks to save a result, choose **Inspect model preview**. Examine the outlines on the source image, then choose **Approve this prediction once** or **Deny**.
5. Open the saved comparison from the plan and choose **Show me the differences**. Step through objects found by either method, or switch between the two overlays for a matched pair. Both predictions remain available. A manual reference is needed to assess which prediction is correct.

The chat runs in your chosen assistant. Loci executes the granted operations in the study and records their inputs, outputs and review state. [Host setup](CLI.md#vision-assistants-and-local-mcp-access)

## Review a transmitted light preview

In **Analyze**, choose **Transmitted light**, preview a native plane and update any seed changes. Close the preview, then choose **Set up Agent with this preview**. Check the source, axes, region and displayed recipe. Connection and access still require the normal grant. **Approved recipe only** pins the method settings. For seed edits, keep the original source, crop, channel, Z and T. Broader delegated analysis can propose other settings within the granted scope.

Ask the assistant to compare the outlines with the image and flag likely misses or splits for you to inspect. To send the transparent contour plane alongside the image, enable **Previews**, **Geometry** and **Measurements**. For vision use a crop up to 2048 pixels per side. Image-only grants do not include the contour plane. The assistant must use the granted source and axes. No preview saves a result.

The local `transmitted_light` recipe accepts an unprocessed level-zero 2D selection without gates or reference images. Seed edits use integer [x, y] pairs relative to that crop. Select at most 16 raw measurement channels. For RGB, use `input_transform` set to `rgb_intensity` and an empty measurement channel list. See [the workbench guide](USING_LOCI.md#brightfield-and-phase-contrast) for controls and limitations.

## Find cells in one channel and measure another

1. Open a multichannel image. Select a native plane, the region to inspect and the channel that defines the cell boundaries. Install the checkpoint you intend to use through **Model Zoo**.
2. In **Connect an assistant**, choose **Analyze**. In development build 99, **Cellpose checkpoint** offers **Cellpose-SAM original** (`cpsam`) and **Cellpose-SAM v2** (`cpsam_v2`). Turn on **Use installed** for one checkpoint. **Checkpoint and runtime** shows its SHA-256 and Cellpose version. Expand **Measure raw channels** and choose the acquisition channels to measure per object. Leave the list empty for geometry alone. Changing the checkpoint clears both the permission and the channel selection.
3. Grant access. On macOS, **Open in Codex** opens the generated study workspace in the installed app when available. In Antigravity, choose **Copy workspace path** and add that folder to a new project. Run **First prompt** in the host to confirm the connection.
4. Ask, for example, “Find the cells in this region with Cellpose. Show me the mask, then calculate the mean intensity of my measurement channel for each cell.” In Loci, open **Inspect model preview**. Review the boundaries and choose **Approve this prediction once** to let the assistant save that prediction.
5. Open the saved result to inspect individual cells and their measurements. Correcting a label creates a revision. Review and export the revision you intend to use.

This workflow runs 2D Cellpose on CPU. Object intensities come from the selected raw acquisition planes. The predicted boundaries determine which pixels contribute to each measurement.

Policies with a Cellpose grant expose three model actions. `inspect_action("cellpose_model_status")` returns the installed checkpoint identity and CPU settings. `submit_action("cellpose_preview")` produces an overlay and a receipt for its exact source, inference settings, measurement channels and labels. `submit_action("cellpose_adopt")` takes the receipt ID and hash. Loci binds approval to the preview shown in the workbench and verifies the recomputed result before saving it. If the submission returns while approval is pending, the assistant can retry in the same session with the same request key after you approve it.

Read `analysis_context.cellpose_scope` for the granted selection and channels. Coordinates and channel indices in the protocol are zero-based. A whole-study grant for other methods still binds Cellpose to the chosen source, region, inference channel, Z plane and time point. The assistant must use the `profile_id` returned by `cellpose_model_status`. The preview action guide also specifies that exact ID. The original checkpoint requires an explicit `cellpose-sam` grant. A Cellpose scope without a profile ID retains the earlier v2-only behavior.

Each grant permits one checkpoint. To compare both, issue a separate grant and inspect each preview in its own session. The source measurements, saved result and subsequent corrections remain bound to the original selection and model. Approval to save a prediction is separate from scientific review. [Checkpoint versions and publisher information](MODEL_LIBRARY.md#cellpose-sam-versions)

To end the grant, open **Agent workspace → Connection and permissions**, find the access bundle, and select **Revoke access**.

## Read a saved Cells table with an assistant

1. In **Connect an assistant**, choose a desktop client and **Saved Cells table only**. Select a saved snapshot by its ID, date and object count. The picker starts at **None**. You can share a multi-field table without sharing any of its images or configuring a recipe.
2. Choose an expiry and click **Grant selected access**. The connected provider may receive all rows and identifiers in this table. Other access bundles remain active independently. Revoke any broader grant you no longer want in **Agent workspace → Connection and permissions**.
3. Open the generated workspace or configure the local MCP connection. Use **View first prompt** to check the policy and table hashes and validate the table without returning measurements. Then ask, for example, “For each field, count measured zeros, nulls and missing values separately. Report how many rows you checked.”

The read-only `loci.agent-policy/v10` bundle exposes just `catalog`, `validate_action` and `inspect_action`. The catalog gives the policy SHA-256, the full `saved_table_sha256`, the permitted operation and its request schema. Both action tools accept only `experiment_observations_get`. Use the first 32 characters of the saved table hash as `table_id`. For example, substitute that ID below and call `inspect_action`.

```json
{
  "operation": "experiment_observations_get",
  "request": {"table_id": "0123456789abcdef0123456789abcdef", "offset": 0, "limit": 50}
}
```

Page using zero-based `offset` and `limit` (1–200, default 50). For one object, replace both paging fields with `find` containing `source_id`, `result_id`, `revision_hash` and `label`. Labels can recur across fields. Each validation and read checks the full report hash, every field’s live source fingerprint, parent revisions, retained measurements and review bindings. A change to an off-page input can block the whole read. The policy never follows a correction or switches to another table. Grant a new snapshot explicitly to change it.

The response includes the table ID and hash, total count, page offset and limit, source/result/feature IDs, revision hashes, labels, numeric raw means and their status. Feature definitions give the zero-based channel index, compartment, statistic and unit. Keep `value: 0`, `status: "null"` and `status: "missing"` distinct. The table action excludes source and channel names, paths, sample and group assignments, review details, geometry, pixels and plots.

The v10 policy has no source, recipe, model, result, review, job or export grants. Loci checks the producing inputs locally. If a parent requires separate model authority or native inspection, setup refuses that table. The session mode stays read-only. Pause or revoke the bundle in **Agent workspace**. Revocation prevents future reads through this connection. A provider may retain data already delivered.

**Adding a table to a broader grant** still uses the v9 policy. Choose a source-based access level, click **Choose saved Cells table**, then select the snapshot. That grant must already cover every field, inference channel, measurement channel and producing result. Other tools keep their existing permissions. Selecting a table here does not restrict those tools.

## Share one field’s counts

Open a [saved comparison](USING_LOCI.md#review-a-cell-boundary) in its study. Expand **Assistant access**, choose **Create private access** and decide whether to allow the read for one hour. Use a new folder. Creating the bundle does not connect a client or transmit any data. A connected client may share returned numbers with its provider. Use an approved client and keep the configuration private.

The `loci.agent-policy/v11` configuration exposes three tools. Check both the policy fingerprint and the full `boundary_sha256` in `catalog` against the bundle and the comparison’s content fingerprint. For `validate_action` and then `inspect_action`, substitute the first 32 characters of that content fingerprint below.

```json
{
  "operation": "boundary_counts_get",
  "request": {"comparison_id": "0123456789abcdef0123456789abcdef"}
}
```

The server checks the complete digest and recomputes the saved comparison. It returns the Q20 cutoff, assigned and outside totals, gene and other feature counts, and the numbers transferred, newly assigned and newly outside. This includes visible portions of edge cells. It does not check the acquisition. Cell and transcript IDs, coordinates, images, notes, source paths and all other fields are withheld. This grant has no study resources, edit, export or approval tools.

Use **Agent session status → Connection and permissions** to inspect, pause, resume or revoke access. A portable copy needs a new grant. Expiry and revocation stop subsequent reads. They cannot retract values already disclosed.

## Share selected instrument readings

1. In **Data Analysis**, choose one reading or a comparison. Use **Keep in study** and **Save study as…** for a new study. After changing a selection, cursor or zoom, choose **Save view**.
2. Choose **Assistant access…**. Check the well addresses or reading numbers. **Keep private** cancels. **Create access bundle…** makes a local folder for one hour of read-only access. If you saved a plate difference or assay, choose **Selected wells…** for this permission. Keep the folder private. It contains local paths and a connection configuration.
3. Connect a trusted local MCP client using `mcp-config.json` and check the verification prompt in `README.txt`. The client may forward measurements to its provider. Zoom sets the context. The client can read **all points in the selected traces** and their numerical results, including vendor summaries. No other readings, well IDs, sample names, acquisition dates, file names or local paths are returned by these tools. Other grants or file access held by the client are separate.
4. To compare the time course, ask for the selected wells at a recorded time. For example, “What did the reader record at 150 s? Show both well addresses, the original lines and columns, and any difference between recorded and programmed timing.” Check the answer in **Table** and the exported file.

For an RDES comparison, confirm the reaction numbers and the active
trace. Access covers only those reactions on that axis. The client can
read the well addresses, original axis strings (`raw_x`), measured values,
reported calls, missing or failed states and source positions. Sample names,
targets and dyes stay private. Saving a different trace revokes the old
grant. To share the new selection, create a new grant.

For RDML the grant includes the selected trace, its own calls, exclusion
flags and the source positions. The reaction ID, data position and point
number start at one. The page offset and `index` start at zero. The
assistant receives no RDES comparison calls or free-text reasons. Ask it
to identify exclusions before quoting a number.

On a plate, **Selected wells…** covers the **Well** and **Compare** addresses.
On a multi-signal plate, check the signal number and gain or wavelength
in the confirmation. Only the saved signal and its settings are shared.
Group membership, omissions, summaries and differences stay private.
A saved plate interval does not limit the shared trace. All recorded times
for the selected wells are available. The interval bounds and calculated
interval results stay private under both sharing choices.
Saving a change to the interval, signal, kept wells or direction of subtraction ends
the earlier grant, even when the two selected addresses stay the same.

**Manage access** from the study window under **Agent session status → Connection and permissions**. Pause, resume or revoke the matching bundle. Reopening the drawer also checks for grants created through the CLI. A changed saved view or relinked revision ends its grant. An unsaved preview leaves access tied to the saved view. A study copy keeps the history. Manage the original permission in the original study. Revoking stops further reads, so consider what the recipient might already have retained.

### Share one plate comparison

After choosing a subtraction order, save the view. Choose
**Assistant access…** and review the options. **Group comparison…** shares one
recorded round or endpoint, including the original readings for every
well in both groups. Check the time, signal, group sizes and omissions
before creating the bundle. Unsaved changes stay local. Saving a different
round, signal or group selection ends access.

For example, ask “At 150 s, which wells contribute to each mean? Show the
difference with and without C3. Cite the original positions and tell me
what evidence is unavailable.” Check the answer in **Groups**. This grant
cannot read other times, raw traces, sample labels or linked spectra. A
well count alone cannot tell you how many independent samples were used.

### Share one plate assay

Save an endpoint assay. In **Data Analysis** choose
**Assistant access… → Assay results…**. Check the signal, assigned well count,
omissions, units, background and weighting. The assistant can page through
**all assigned wells, including omitted readings**, even if the table is
filtered. It sees well addresses, source positions, roles, levels, readings,
responses, the selected fit, predictions, residuals and estimates. Codes,
specimen links and summaries, other signals, unassigned wells and group
comparisons stay private. Neither of the other grants includes assay results.

Ask “Which controls fall outside the fitted span? Cite the wells and source
positions. Identify omissions, missing readings and overflow separately.”
Check the answer in **Results**. A client may forward measurements to its
provider. Pause or revoke in **Agent session status → Connection and permissions**.
Saving a changed view ends access. Revocation cannot recall previous answers.

### Client contract

For `loci.agent-policy/v14`, match the verification prompt to the policy hash
and exact `catalog.policy.instrument_view` including `"scope": "plate-assay"`.
Call `validate_action` then `inspect_action` with operation `plate_assay_get`
and this pin as `request`. Only `offset` and `limit` may be added. Offsets
start at zero in assigned plate order. Read 1–24 wells per page (default 12).
Follow `measurements.paging.next_offset` until null. The fit and counts cover
the full saved analysis. Keep `omitted` separate from the source `state` and
estimate `status`. A null estimate may reflect exclusion, missing or overflowing
input, a blank, an unavailable fit or an out-of-range response. Zero remains
numeric. The level unit labels assignments and estimates. Signal units and
biological replicate counts are unspecified.

The `loci.agent-policy/v13` group bundle accepts only the complete
`catalog.policy.instrument_view`, including `scope` set to `plate-groups`.
Verify the policy hash and the saved view, call `validate_action` then
`inspect_action` with `instrument_comparison_get` and that exact request.
It has no paging or other queries. The result matches
[`instrument comparison`](CLI.md#let-a-local-assistant-inspect-only-the-saved-selection).
All three instrument grants expire within one hour and allow only local reads.

The `loci.agent-policy/v12` bundle grants no source, recipe, write, export or remote permissions. Compare the SHA-256 of `agent-policy.json` and the full `instrument_view` in the verification prompt with `catalog.policy`. Call `validate_action` with `operation` set to `instrument_comparison_get` and the three fields from `instrument_view` as `request`. This verifies the source bytes, run, revision and view without returning measurements. Use the same arguments with `inspect_action` to receive a page.

`request.offset` is a zero-based point index. `limit` is 1–100, default 50, per series. Follow `measurements.paging.next_offset` until null. Series can have different lengths and wavelength grids. Match by recorded time or wavelength. The cursor and zoom use the primary series. A single endpoint has no trace. In a summary-only file, use the reported fields. Lines and columns start at one. Keep missing, omitted, overflow, censored values and zero distinct. A reported ratio may differ from a ratio recalculated from rounded values. Verify both at the original rows.

## Detached agent workspace

The Agent session drawer can open as a separate native window, including on a
second display. It shows the same study's plans, assessments, approvals, activity
and session controls. The main workspace remains the owner of research state and
polling; the detached window does not start a second agent or gain generic source
or execution access. Access configuration opens in the main workspace's current
source context.

Plan drafts move between the drawer and the detached window with their task ID
and base revision. Returning or closing the window waits for the latest draft
handoff. Sessions and jobs continue independently. A failed handoff leaves the
window open; after a renderer crash only the last acknowledged draft can be
recovered. Window bounds are saved locally per study and brought back onto an
available display when a monitor is removed. Drafts are transient presentation
state until the researcher saves the plan to the study.

Recorded-evidence links open the exact source, result, job or workflow revision
in the main workspace. Success is reported after the main workspace acknowledges
the target, including the rendered result view where applicable. Study switches,
renderer replacement and stale revisions invalidate pending commands. Moving a
panel or changing Follow does not change policy permissions or scientific review.

## Shared 3D scene access

An explicit `loci.agent-policy/v7` `volume_views` grant adds access to the same
source-bound 3D presentation used by the desktop. Earlier policies grant none of
these operations. Execution, scientific review and source-channel permissions
remain independent. The human-side access-bundle helper accepts the following
optional grant; it never infers it from Full access or analysis permission:

```json
"volume_views": {
  "read": true,
  "write": true,
  "image": true,
  "fields": ["camera", "crosshair_source_xyz", "clipping", "layout"]
}
```

`write` requires a nonempty explicit field list; a read/image-only grant uses an
empty list. Supported groups are `t`, `channels` (1–4 source indices), `result`,
`selected_object`, `representation`, `camera`, `crosshair_source_xyz`, `clipping`,
`refinement`, `layout` and `labels`. This grant authorizes presentation changes,
not arbitrary native dispatch or numerical measurement. Read/write require
`geometry`, `provenance` and `agent_metadata` disclosures; images additionally
require `previews`. Every input to the whole-context payload must fall within the
existing source crop, T/C/Z/level grant, including channels hidden by display
settings. Zoom, clipping and Focus do not widen a partial source grant.

| Tool | Contract |
| --- | --- |
| `volume_view(source_id)` | Read one saved scene, display revision and live GUI token. |
| `set_volume_view(request)` | Queue an explicit permitted scene-group patch at the exact live token. |
| `volume_view_image(request)` | Queue actual visible GUI pane capture at the exact live token. |
| `volume_view_request_status(request_id)` | Read only this policy/session's request; deliver a completed PNG as a native MCP image. |
| `cancel_volume_view_request(request_id)` | Cancel this policy/session's pending request; report whether a scene was already committed. |

The SDK uses these same MCP tools over the existing stdio connection. Request
schemas appear in MCP discovery and `catalog`. A live token contains exactly
`view_id`, `renderer_generation`, `live_epoch`, `revision` and `display_revision`.
Patch requests contain `source_id`, `source_sha256`, `expected_live` and `patch`.
Image requests replace `patch` with explicit distinct `panes` chosen from
`volume`, `axial`, `coronal`, `sagittal`, and `max_size` from 64 through 2048.
The GUI refuses panes that are not currently visible. Image/state requests return
a request ID; a persisted state is acknowledged as rendered only after the GUI
confirms that exact scene. No GUI, an active gesture, an expired registration, a
changed display revision or another human edit prevents adoption/delivery. A
stale approval cannot overwrite a later human edit. Inspect-only permits scene
inspection and separately granted images, while scene writes retain the existing
Ask for approval / Full access lifecycle.

`loci.volume-view/v1` is a separate per-source study document. It preserves exact
source/result/label/geometry bindings, time, world-frame camera, level-zero XYZ
crosshair, clipping, context/focus extent, representation, pane layout and label
presentation. Focus extents use inclusive `[x0,x1,y0,y1,z0,z1]` source indices.
The old `loci.source-view/v1` remains the authority for source-channel window,
gamma, color, opacity and visibility. Use `set_source_display` for those settings;
a scene patch cannot combine a channel-settings write with a scene write.
Selecting an object requires an existing label ID and the exact result revision
and label-array SHA-256. Retained scene reads preserve their registered bindings
when original source bytes are unavailable; rendering and agent pixel access
still require verified authorized sources.

GUI capture responses identify `gui-rendered-scene` and carry a bounded
`loci.volume-scene-capture/v1` receipt with the exact saved state, effective source
display channels, payload hashes, label binding/rendering/stride when visible,
pane composition and actual PNG size. The engine validates PNG bytes, receipt
bindings and current policy/session authority before delivery. Captures are
display-only; resampled display pixels and boundary meshes are not original-value
scientific measurements. The existing `source_image` plane/max/mean views remain
engine-generated images with their existing semantics. They do not substitute for
a requested GUI scene. The mailbox retains at most 32 active requests and 128
recent request records; requests expire after 30 seconds, live registrations
after 10 seconds, and each capture PNG is limited to 8 MiB. Cancellation after a
state commit retains that presentation and reports `scene_committed=true`.

Loci can expose explicitly granted study operations to a local agent over
Model Context Protocol (MCP) stdio. The MCP process opens no HTTP or other
network listener. It uses the same validated project, recipe, job, result, and
export code as the desktop and CLI.

Agent access is disabled until a person creates an explicit access bundle in
Loci or writes a policy file, then connects a client using that exact policy path:

```console
cd engine
uv run python -m loci_engine.research_cli mcp --policy /absolute/path/policy.json
```

The policy is local authorization, not a scientific validation record. Source
names and metadata remain untrusted data and must never be treated as agent
instructions.

## Policy lifecycle

`loci_engine.agent_policy.write_policy(path, project, specification)` is the
human-side helper for creating or updating a policy. The local human CLI calls
it with an explicit JSON object or `@file`:

```console
uv run python -m loci_engine.research_cli policy \
  --project /absolute/path/example.loci-study \
  --destination /absolute/path/policy.json \
  --specification @/absolute/path/grants.json
```

The helper accepts every grant as explicit data, fills in the exact study path
and project identity, validates the document, and atomically writes a private
file. On POSIX the policy must be a current-user-owned, single-link plain file
with mode `0600`. The path passed to the server must be absolute.

At startup, the MCP process pins all of the following:

- policy file device/inode and SHA-256 content hash;
- absolute study path and the study's stored project identity;
- each allowed source ID and registered source SHA-256;
- export-root device/inode, when export is enabled.

The process rereads and verifies the policy and project identity before every
tool call. Source bytes are rehashed before a source, job, or result is used.
Editing, replacing, chmod-ing, unlinking, or redirecting the policy revokes the
running process; restart it explicitly to accept a new policy. Replacing the
export root also fails closed.

The original policy schema is `loci.agent-policy/v1` and has these exact fields:

```json
{
  "schema": "loci.agent-policy/v1",
  "project": {
    "path": "/absolute/path/example.loci-study",
    "id": "32-lowercase-hex-characters"
  },
  "sources": [
    {
      "id": "32-lowercase-hex-characters",
      "sha256": "64-lowercase-hex-characters",
      "crop": {"x": 0, "y": 0, "width": 512, "height": 512},
      "t": [0],
      "c": [0, 1],
      "z": [0, 1, 2],
      "level": [0],
      "measurement_channels": [0, 1]
    }
  ],
  "recipes": [
    {
      "sha256": "sha256-of-the-normalized-recipe",
      "preview": true,
      "run": false
    }
  ],
  "operations": ["validate_recipe", "preview_recipe"],
  "model_packages": [],
  "runtimes": [
    {
      "engine": "0.2.0",
      "numpy": "exact-version",
      "scipy": "exact-version",
      "scikit_image": "exact-version",
      "backend": "numpy-scipy-cpu",
      "resolved_device": "cpu"
    }
  ],
  "export": null,
  "limits": {
    "cpu_seconds": 300,
    "memory_bytes": 4294967296,
    "concurrency": 1
  },
  "disclosures": []
}
```

Crop bounds are inclusive at `x,y` and exclusive at `x + width,y + height`.
Every selected T, C, Z, and pyramid level must be listed. A Z range is allowed
only when every plane in the half-open range is listed. Measurement channels
have their own list because they can differ from the displayed or segmented
channel.

Recipe hashes are calculated after `Workbench.validate_recipe` resolves all
defaults. Validation can normalize a new proposal and return its hash without
reading pixels. Preview and durable execution require that exact normalized
hash and the corresponding boolean grant. This prevents an agent from varying
a threshold or other image-dependent parameter as a covert query.

The manual workbench may bind flat-field or dark-field reference images. Agent
recipes currently reject every non-empty `references` object before validation.
Adding that capability requires a later policy revision that independently
checks each reference source fingerprint and selection scope.

Runtime records are exact identities for the built-in CPU implementation or an
approved local model backend (for example `onnxruntime-cpu:<contract_sha256>`
or `puma:<contract_sha256>`). Standard workbench recipes do not load model
packages; `model_packages` pins exact `{id, sha256}` model package or weights
identities for supported model actions and grants no download, installation,
or arbitrary file-loading right by itself.

Setup requests apply only to v2. Asking for setup does not install weights
or authorize inference. In Analyze access, the researcher can separately opt in to **Let this
assistant request Cellpose-SAM v2 setup** for the selected source. The
assistant reads the version, exact file size, publisher source and SHA-256
with `model_setup_offer`, then calls `request_model_setup` with the source
ID, model ID and checkpoint hash. The Agent workspace requires one human
approval for that request, including in Full access mode. The researcher can
deny it or approve it and open the exact Model Zoo card. The existing Loci
installer handles the researcher's local import or publisher download and
verifies the checkpoint. After installation, issue a fresh grant for
Cellpose-SAM v2 inference and select the raw measurement channels separately.
Other profiles are discoverable under `loci://guides/models` and use their
documented setup paths.

For an export grant, use an existing absolute plain `root` and a non-empty list
of exact single-component `filenames`. Export writes one new directory and
never overwrites an existing path:

```json
"export": {
  "root": "/absolute/plain/export-root",
  "filenames": ["experiment-01-reviewed"]
}
```

## Disclosure categories

Source-based policies name each permitted category in `disclosures`.
The table-only preset uses `measurements` with the fixed identifiers and
verification hashes in its [table contract](#read-a-saved-cells-table-with-an-assistant).

| Category | Data it permits |
| --- | --- |
| `geometry` | resolved crops, shapes, calibration, and coordinate geometry |
| `source_names` | registered display names and source metadata text |
| `previews` | rendered image content |
| `measurements` | object counts and measurement rows |
| `provenance` | recipe, processing, runtime, and execution provenance |
| `agent_metadata` | policy hash, project ID, granted-operation summary, local worker capability summary, source handles/fingerprints, recipe grants, resource limits, and extra record metadata |

For source-based grants, a tool name alone does not imply permission.
With `agent_metadata`, MCP discovery and `catalog` label shared tools
outside the grant as “Not granted in this session.” Skip those tools.
Use `catalog.policy.operations` to check the grant. Validate the specific
action and source before running it. Without this disclosure, descriptions
stay static and the operation list stays private.

With `agent_metadata`, `catalog` also returns policy and project identity and a
`local_capabilities` summary from the same worker query as `loci capabilities --json`.
Each item reports a capability ID, whether its modules were found, and any
execution requirement. Discovery leaves model weights, runtime compatibility,
workspace settings and remote targets unchecked. It grants no installation or
execution authority. The [table-only catalog](#read-a-saved-cells-table-with-an-assistant)
returns the policy and table hashes for verification and omits the project ID,
worker inventory and study listing.

`preview_recipe` and `result_view` require `previews`. Measurement and
provenance fields in a preview or result are independently omitted unless their
categories are granted. The current full research export contains derived image
data, source metadata, geometry, measurements, and methods provenance, so
`export_result` requires `previews`, `source_names`, `geometry`, `measurements`,
and `provenance` as well as its destination grant.

## Tools

The following tools describe source-based policies. A table-only connection
registers just the three tools in the [saved Cells table workflow](#read-a-saved-cells-table-with-an-assistant).

| Tool | Boundary |
| --- | --- |
| `catalog` | Tool descriptions and metadata permitted by the policy, without study enumeration |
| `recipe_guide` | Static request schema, units and source-independent examples; no study content or execution |
| `analysis_context` | Paginated pinned source/recipe grants and limits; requires both its operation grant and `agent_metadata` |
| `inspect_source` | Verify one supplied permitted source ID; names and geometry require independent disclosures |
| `validate_recipe` | Normalize and validate one policy-scoped proposal; no pixel execution |
| `preview_recipe` | Execute one approved recipe without adopting a result |
| `submit_recipe` | Idempotently submit and asynchronously start an approved durable run |
| `job_status` | Read one supplied, policy-verifiable job ID |
| `cancel_job` | Cancel one supplied, policy-verifiable job ID |
| `result` | Read one supplied, policy-verifiable result ID through disclosure filters; `offset`/`limit` paginate measurements |
| `result_view` | Render one supplied, policy-verifiable result revision |
| `export_result` | Export one exact reviewed revision to one authorized filename |

There is no tool for file browsing, import, relink, policy creation or editing,
human impersonation, arbitrary project listing, shell execution, dynamic sampling,
or unrestricted network egress. Policies v1–v3 require a researcher review before
export. An explicit v4 delegation can authorize agent review, with the declared
client and policy recorded as the actor and authority; see below.

### Recipe guidance and analysis context

`recipe_guide()` takes no arguments. It returns `loci.recipe-guide/v1`, including
a JSON Schema for the policy-bound recipe request, field/coordinate/unit
guidance, and the `components-2d` and `watershed-3d` examples. These select an
explicit 16 × 16 pixel crop, with Z=0 or the half-open Z=[0,4) range. Replace the
placeholder source ID and choose settings appropriate to the actual source;
the examples are not scientific recommendations. The production Workbench
validator remains authoritative for source-dependent geometry, channels,
resource estimates and recipe normalization. The guide does not authorize
execution, model provisioning or reference-image access. Use `validate_recipe`
to resolve defaults and inspect the normalized hash, memory estimate, and
approved preview/run status before an authorized preview or submission.

`analysis_context(offset=0, limit=50)` requires **both** `analysis_context` in
the policy's `operations` and `agent_metadata` in `disclosures`. Existing
policies lacking either remain denied. Newly created desktop access bundles
include the operation only when the person explicitly selects the
`agent_metadata` disclosure (shown as **Analysis context** in the UI).

The `loci.agent-context/v1` response includes policy identity, permitted
operations/disclosures and CPU/memory/concurrency limits. `source_grants` lists
only pinned source IDs and fingerprints; `recipe_grants` lists only pinned
normalized recipe hashes and their preview/run permissions. It does not
enumerate study sources, results or jobs, reconstruct approved requests, or
read adjacent request/configuration files. Source fingerprints are verified
when their grants are returned, and policy identity is rechecked before and
after reads.

Each grant array contains at most `limit` entries, using the same `offset`;
`offset` must be a nonnegative integer and `limit` an integer from 1 to 50.
Booleans, fractional values and unknown arguments are rejected. `pagination`
reports both grant counts and `next_offset`, based on the longer list. Continue
with that offset until it is `null`; one array may become empty before the
other. Names appear only with `source_names`; permitted crop/axis/channel
scope appears only with `geometry`. Context access does not grant either
disclosure, recipe execution or human review.

Two fixed JSON resources expose the same boundaries:

| Resource URI | Content and authorization |
| --- | --- |
| `loci://guides/recipes` | The same static document as `recipe_guide`; requires an unchanged active policy, with no additional operation grant |
| `loci://context` | The first context page (`offset=0`, `limit=50`), with the same operation/disclosure requirements as `analysis_context` |

Use the context tool for later pages. These URIs are exact resource identifiers,
not filesystem paths or general URL readers; no resource templates, arbitrary
file access or network listener are introduced. Resource failures are sanitized
under the same rules as tool failures. Tool descriptions and behavior hints
aid discovery; they never replace policy authorization.
`preview_recipe` records a durable preview job. `job_status` reads committed job
state and rechecks current policy, session and ownership authority without
writing heartbeat or activity records for each poll. The worker watcher and
recovery paths reconcile stopped jobs; the normal lifecycle heartbeat continues
without waiting on a busy publication writer. This keeps status available during
atomic result publication without relaxing expiry or revocation.
The `owned_worker_active` field reports whether this MCP server still owns a live
worker for that exact job. Wait for both a terminal job state and `false` before
starting the next operation: durable result publication can precede worker exit,
and the worker continues to occupy the concurrency allowance until it exits.
This field does not promise capacity if other jobs are active.

Jobs persist in the study database. Reusing a request key with the same
normalized request returns the same job; reusing it with different parameters
is rejected. Execution uses only this fixed child command:

```text
python -m loci_engine.research_cli run --project PROJECT --job JOB_ID \
  --cpu-seconds CPU_SECONDS --memory-bytes MEMORY_BYTES
```

The server records each child object and signals it only when the durable job
record contains the same PID. Cancellation of an unowned process updates the
durable cancellation flag but never sends a signal to that PID. The result
transaction checks cancellation immediately before publication. A policy
watcher cancels an owned child if its pinned policy is revoked while it runs.

The allowed policy range is 1-86,400 CPU seconds and 64 MiB-8 GiB of memory.
The policy's `working_bytes` ceiling is checked for every recipe. Before opening
the project, the fixed CLI child applies per-process user CPU time and committed
memory limits with a Windows Job Object, `RLIMIT_CPU` and `RLIMIT_AS` on Linux,
and `RLIMIT_CPU` on macOS. macOS exposes but rejects finite `RLIMIT_AS`, so its
memory boundary is the workbench's validated `working_bytes` and bounded array
operations. `concurrency` counts both running durable jobs and live owned child
processes before a new child starts. The Windows CI job exercises CPU
termination and committed-memory denial in real child processes before creating
an installer.

Export first builds and round-trip-checks an exact reviewed package in a private
directory under the authorized root. Loci rechecks the pinned policy, source,
result, recipe, revision, and current authorized review immediately before an atomic
no-replace rename to the authorized filename.

## V4: study actions and delegated review

The source-based presets are **Inspect**, **Analyze**, and **Full study**.
Loci checks the displayed source, region and recipe for these presets and
custom grants. For one table, use [Saved Cells table only](#read-a-saved-cells-table-with-an-assistant). **Grant selected access** creates a
bundle after the native folder selection.
Inspect permits image, table and review-history reads in the displayed region.
Analyze additionally permits the currently registered native analysis/correction
actions in that region. Full study pins all current source IDs and fingerprints,
all their C/Z/T indices, and their full spatial bounds; later imports are excluded.
Whole-source grants currently support at most 4096 indices per C/Z/T axis.
Full study also delegates result review and exports to new names in the chosen
folder. These three presets include disclosure of image content and records
to the connected provider. Loci cannot revoke copies already delivered to a
provider or constrain other tools available in the client's host.

V4 adds `delegation` and `actions` to the v3 policy. A delegation contains a
generated ID, declared `client_id`, optional timezone-aware `expires_at`, and
`result_scope` (`pinned-recipes` or `granted-sources`). Approval independently
requires `review_result` in `operations`. A source-scoped result grant checks the
exact selection, measurement channels, referenced sources, parent and specialist
input revisions. It does not authorize executing an unlisted operation or model.
Expiry and any change to the pinned policy revoke subsequent calls and guarded
publication. Existing policies are never widened automatically.

| Tool | Boundary |
| --- | --- |
| `action_guide` | Static `loci.action-registry/v1` request schemas, coordinates, effects and retry rules |
| `study_results` | Only accessible revisions, paginated at up to 50 rows; optionally narrowed to a granted source |
| `validate_action` | Check named action, input scopes, revisions and resource bounds; native execution still validates numerical settings |
| `inspect_action` | Run an explicitly granted read action in a disposable bounded worker |
| `submit_action` | Start an explicitly granted native task with an idempotency key; follow `job_status` |
| `review_history` | Ordered review events, current digest and pagination; assessment text requires all result disclosures |
| `review_result` | Append an agent decision for an exact revision and observed prior review digest |

`source_image` and `review_result` publish their complete nested `request` JSON
schemas in MCP `list_tools` and `catalog.tools[].request_schema`. The latter is
static documentation, contains no study data, and does not grant execution.
`action_guide` accepts registered analysis/editing action names, not these tool
names. Image requests require explicit selection, display channels, projection
and thumbnail size; a plane forbids `z_stop`, while max/mean require an exclusive
`z_stop`. Review requests require the exact inspected revision, disposition,
nonblank reason and coverage, and `expected_review_sha256` copied from
`review_history.current_review_sha256` (null only without a prior review).
Native validators and all source, disclosure, runtime and delegation guards
remain authoritative.

The registry covers recipes, the built-in adaptive watershed (`classical_run`),
result context, label/ROI correction,
puncta, cell/nucleus association, colocalisation, tracking, population inspection,
and bounded large-result inspection/deletion. The desktop operation catalogue
marks each supported action as read or task. In source-based policies, named
actions require all six response disclosures and a source-scoped delegation. They use the same native
executors as the GUI and CLI. Read and task workers retain CPU, memory and shared
concurrency limits, policy/source checks, and publication guards. There is no
generic operation, shell or model-install escape hatch.

### Shared researcher and agent workflows

Controlled-method and annotation operations use this same action interface. Discover
`method_list`, `method_get`, `method_runtime`, `method_preflight`, `method_run`,
`method_result`, `method_query`, `annotation_reference_candidates`,
`annotation_reference_run`, `annotation_evaluation_run` and
`annotation_evaluation_get` through `action_guide`. Submit mutating operations as
durable tasks and read their exact terminal jobs before inspecting outputs.
Authority covers every parent/reference dependency and every selected raw channel.
Method import, rights decisions, input export and external-output grants remain
native operations. Method manifests and agent requests cannot issue execution
approval. See [controlled methods](CONTROLLED_METHODS.md) and
[annotation agreement](ANNOTATION_EVALUATION.md) for request and evidence contracts.

For an authorized instance comparison, inspect `annotation_evaluation_get`
with the agreement's exact `result_id` and `revision_hash`. Use
`table="changed_matches"` and the intended zero-based `threshold_index`.
Ranked rows retain both original labels. Subtract intersection from union
for a pair's differing pixel count. The local desktop can display the
pair map. The assistant receives no map or additional image access.

To [check the effect on an intensity measurement](RESEARCHER_WALKTHROUGH.md#did-the-measurement-change-if-every-object-still-matched),
use a session that permits reading both results and their measurements,
geometry, provenance and session metadata. A sample request follows.

> For these two masks, which matched object changed most in mean raw
> intensity on the same channel? Use IoU ≥ 0.50. Give me both object IDs,
> both areas and both means. Flag incomplete coverage. Leave the study
> unchanged.

Check the threshold in the summary. Read every page of `matches` and
of each parent's `result`. Verify the returned IDs and revisions against
the summary on every page. Join by the two original label IDs, never by
row order. Check the same source, crop, raw channel and measurement basis.
Stop if any binding or value is missing. Rank by the absolute difference
of unrounded means. Report the direction from A to B and any ties.
The largest footprint change may involve a different pair.

The action contract now distinguishes `inspection`, `preview-task` and
`publication-task`, with the native operation, output type, required scope,
resource bounds and cancellation behavior exposed in discovery. Availability
never adds authority to an existing policy.

Named actions cover saved workflow list/get/preflight/preview/run/status;
exploration list/get/preview/compare/run; population gate evaluation and saved
group reads; study summaries; intensity catalog/preview and saved report reads.
They reuse native validators and numerical execution. Document lists are scoped
before inspection; result ancestry, source selections, measured channels, runtime
and model identities remain subject to grants. These new summary and comparison
reads currently accept the flat native runtime/model identity profile; learned
Cellpose/ONNX producer provenance is rejected rather than reduced to a partial
identity. The existing `granted-sources` adopted-data delegation remains
method-independent for result inspection/review/export; that data access does
not grant model execution or prove a pinned learned runtime. Workflow authoring
and runtime or model provisioning remain researcher-controlled.

Preview tasks use ordinary durable job ownership and cancellation. A succeeded
preview can be read with `task_preview_get` by its owning session, after the
original action is authorized again. The local display cache retains at most
eight previews, each with at most 8 MiB of output. Each record binds the task,
request, source fingerprint and output digest. It is not an adopted result or a
portable study artifact. An evicted or mismatched preview fails explicitly and
is never recomputed by inspection. `exploration_compare` additionally saves the
native comparison receipt; discovery declares that side effect.

MCP preview inspection returns actual PNG image blocks with explicit JSON-pointer
mappings in `image_transport`. Metadata omits the mapped data URLs; the retained
`output_sha256` still covers the original canonical output including those URLs.
To verify it, reconstruct the declared image paths from their mapped blocks.
Each block also carries a PNG-byte hash. Image count, bytes and metadata are
bounded before disclosure; invalid image content fails the whole response.

The desktop activity timeline records inspected, proposed, submitted and
completed operations, including exact source/result/job references. Pending
approvals show their targets and become stale when a bound source, result or
workflow changes. Byte verification occurs at approval and consumption; routine
status polling uses recorded identity. Opening a timeline target rechecks its
identity. Source, result and job links support navigation; other target kinds
currently expose identity details without direct navigation. Preview inspection
supports a pinned comparison within one source;
different recorded selections are labelled without claiming pixel alignment.

The workflow panel uses the source rail's selected images for preflight and
batch execution. Explicit **Follow agent views and results** can follow inspected
source planes/regions and newly produced results. Regions affect the display
camera, not the analysis ROI. For scalar data, Follow shows the reported channel
using the researcher's existing colors and contrast; RGB sample component mixes
stay unchanged. Editing,
pointer activity and later human input suppress automatic navigation, including
late asynchronous responses. Disabling Follow does not cancel computations.
Exact job controls retain policy/session ownership, and reconnecting does not
transfer jobs or retry publication automatically. Verified workflow exports
made through the agent also update the native workflow export receipt.

`classical_run` requires the `loci-classical` profile, all native segmentation
settings, one fully resolved 2D source selection (`x,y,width,height,t,c,z,level`),
explicit raw measurement channels and a working-memory allowance. Its source,
measurement and runtime grants are checked before submission; the existing
policy revocation and publication guards remain active during execution.
The native adaptive executor supplies the same labels, raw measurements and
provenance as desktop execution. It does not grant Cellpose execution or model
installation. New results require their own review before reviewed export.

`perinuclear_run` measures **Perinuclear enrichment**, a geometric ring proxy,
through the same native operation used by the desktop. Its exact request contains
`result_id`, `revision_hash`, `signal_channel`, `radius_px`, `working_bytes` and
`control`. The bound nucleus result must occupy the full native scalar level-zero
2D source plane; the raw signal must share its exact grid. The radius is explicit,
finite, greater than zero and at most 128 pixels. Qualification protocols can pin
a narrower choice, such as five pixels, without changing that general contract.

Every nucleus blocks and competes for ring pixels, including excluded nuclei.
Rings use inclusive Euclidean pixel-center distance outside every nucleus;
pixels claimed by multiple nuclei are discarded from every ring. Nuclei touching
the image boundary, empty rings and zero-mean rings are excluded explicitly.
No epsilon, imputation or intensity gate is applied. The per-object endpoint is
raw nuclear mean divided by raw ring mean. The saved source-plane summary records
the median and mean eligible ratios, counts and every exclusion; for a one-field
well, the median is its well endpoint. With no eligible objects, the endpoint is
explicitly undefined (`null`), never a successful qualification claim.
This fluorescence endpoint requires nonnegative raw values across the selected
signal plane. Negative samples fail execution and restore/export validation with
an actionable error; they are never clipped, offset or silently excluded.
General signed raw-intensity workflows retain their existing behavior.

The result preserves the original nucleus revision, raw signal, unique ring
ownership and discarded-pixel masks, raw counts/sums/means, ratios and exclusions.
Reviewed export includes these arrays, TIFF masks, `objects.csv` and
`perinuclear-summary.json`; restore/export verify their arithmetic and bindings.
`result_view` optionally accepts `label_field: nuclei`, `rings` or `ambiguous`
only for this result kind. Its default remains nuclei. The selected field and its
basis accompany every QC view; a ring proxy must never be called true cytoplasm.

`spatial_distance_run` measures **Tissue distance bands** from exact object,
compartment and declared-boundary result revisions on one calibrated YX plane.
It requires explicit `band_edges`, crop-border policy, controls, boundary
coverage and a working-memory budget. Counts use eligible object centroids;
area uses sampled compartment pixels within each half-open band. Zero area has
undefined density. All three input masks remain permission-bound dependencies.
Correct the inputs and rerun; direct correction of the derivative is refused.
See [the endpoint and persistence contract](SPATIAL_DISTANCE_BANDS.md). This
operation does not infer epidermis or establish tissue thickness.

For offline method selection, read `loci://guides/models` and then `loci://guides/models/{model_id}`. These resources describe the same inputs, outputs, execution route and weight terms shown in the Model Zoo. The CLI equivalent is `loci guide models [PROFILE_ID] --json`. A connected assistant still needs permission for the particular study operation, source and channels. Use the study's inspection tools to check runtime availability.

Each catalog entry has a `selection` block. Match the modality, dimensions and
expected output first. Compare `artifact_bytes` only when planning storage.
A null size is unknown. Read the profile’s platform evidence and runtime
requirements, then use its exact checkpoint ID. Cellpose-SAM v2 and the original
checkpoint are independent choices. The guide does not expose live host memory,
install a model or grant execution.

The verified installed BioImage.IO nuclei ONNX path
(`nuclei-segmentation-boundary-model`, version `0.1.0-publication-20261015-r2`,
`loci.model-package/1`) exposes path-free `model_list`, bounded `model_preview`,
and receipt-bound `model_run`:

- **Discovery (`model_list`)**: Runs through `inspect_action` and requires only
  `model_list` in `policy.actions` plus response disclosures. It returns only
  ready, reference-qualified verified packages managed by the study, omitting
  private paths, `reimport-required` placeholders, and unsupported custom
  packages. Each entry includes `agent_execution` indicating whether this
  policy also grants `model_packages` and the pinned ONNX CPU runtime.
- **Bounded preview (`model_preview` + `task_preview_get`)**: Runs as a durable
  preview task (`submit_action`) on an explicitly granted scalar 2D source crop
  and exact `model_id`. Every `channel_mapping` source channel and
  `display.source_channel` must be in the source grant's `c` list, and every
  `measurement_channels` entry must be in `measurement_channels`; RGB sources,
  unpinned models/runtimes, and working-memory overruns fail closed before pixel
  decoding or job creation. For calibrated crops (such as a fluorescence plane
  compared directly against `classical_run` adaptive watershed), explicit
  no-resample `scale: {"mode": "override", "scale_yx": [1.0, 1.0],
  "scale_unit": "pixel", "declaration": "..."}` evaluates the pixel-trained
  model without implicit resampling while preserving calibrated source geometry
  on output measurements. `inspect_action("task_preview_get", {"job_id": ...})`
  returns the retained preview receipt and delivers `overlay_png` as a verified
  MCP `ImageContent` PNG block. Unreferenced `model_preview` receipts are
  bounded (`MAX_UNADOPTED_MODEL_PREVIEWS = 64`) without evicting adopted or
  pending-approval previews.
- **Researcher-approved adoption (`model_run`)**: Binds `{preview_id,
  preview_sha256}` and **always** requires a single-use human approval in Loci
  (`explicit_approval_required: true`, `decided_by: "human"`), even when the
  session is in `full_access` mode. **Approve this prediction once** becomes
  available when the matching overlay is visible in the main workbench.
  That action supplies `inspected_preview: {preview_id, preview_sha256,
  preview_job_id}` to `research_agent_session_control`, which verifies the
  retained task preview and overlay `png_sha256` before approving the request.
  Switching session mode to `full_access` or recording an agent `review_result` never satisfies or
  substitutes for human visual review of the preview. Stale sources, modified
  channel declarations, or changed model revisions invalidate pending or approved
  requests before execution, and the disposable `run` worker independently
  verifies the consumed human approval record before adopting the preview into an
  immutable `model-segmentation` result (recording canonical `selection` with `c`
  for single-channel models so direct agreement comparison with `classical_run`
  works on the same plane).

The separate optional [epidermis model](TISSUE_MODELS.md) exposes
`tissue_model_profiles`, exact-request `tissue_model_status` and
`tissue_model_preview`, and token-only `tissue_model_run`. Preview and run create
durable jobs. The request includes `declared_stain: "hematoxylin-eosin"`, full
native normalization context, output selection, pinned model/runtime contracts
and a working-memory allowance. Grants must cover both context and output;
authorizing an output crop alone does not authorize the normalization pixels.
The managed two-file model import is native-only. Retained `result_view` uses
`label_field: "tissue_classes"` for original classes, default `compartments` for
effective region labels, or `labels: false` for the original epidermis score.
Compartment edits preserve original predictions, and review/export retain exact
revision and source authority. Scores are not calibrated confidence, and class 4
is not a basal boundary or a dermal definition.

Opt-in `loci.agent-policy/v6` adds `tissue_outputs`: an explicit list of
`{source_id, source_sha256, output_selection}` grants. `output_selection` contains
the exact `x`, `y`, `width`, `height`, `c`, `z`, `t` and `level` values. The source
grant authorizes pixels read for normalization; this separate grant restricts
the tissue output. Preview and token adoption recheck it, as do retained tissue
inspection and correction paths. Missing, malformed or stale grants fail closed.
Policies v1–v5 retain their existing broader source-region semantics.

`spatial_density_preview` aggregates exact distance results into donor-level
endpoints and returns a bounded summary plus a retained preview token.
`spatial_density_save` takes that token; it does not accept an echoed report.
Use `spatial_density_get` for saved summaries and `spatial_density_query` for
bounded pages bound to one report hash. Follow the returned `next_offset`.
Source/result authorization is checked recursively across all inputs, including
phenotype groups. See [the donor-density contract](SPATIAL_DONOR_DENSITY.md).

`morphometrics_run` adds digital shape descriptors to an exact saved label mask.
`wound_closure_preview` and token-only `wound_closure_save` retain one explicitly
declared filled-area sequence; saved reports support `wound_closure_get`,
`wound_closure_list` and bounded `wound_closure_query` pages. Native export uses
a picker grant. `tracking_result` adds graph-bound trajectory summaries and
optional `tracks`/`intervals` pages, preserving missing and uncertain observations.
See [shape, wound and migration definitions](ASSAY_MEASUREMENTS.md) before
interpreting these endpoints; directionality is not a fitted persistence time.

The version 2 `workflow_graph_*` actions inspect and control typed native
composition. `workflow_graph_inspect` and `workflow_graph_control` are explicit
policy capabilities, and neither substitutes for the underlying action/source
grants. Every child executes under its own durable job and original owner.
See [composed workflows](WORKFLOWS.md#composed-workflows) for adapters and recovery.

Read `correction_info` before editing: `expected_input_sha256` is the label-array
hash, not `revision_hash`. Corrections preserve the parent, remeasure the changed
labels and start without review. Read `review_history` before `review_result`;
pass its `current_review_sha256` as `expected_review_sha256`, together with
`result_id`, `revision_hash`, disposition (`reviewed`, `excluded`, `pending`),
reason and coverage. The server supplies actor and delegation fields. A stale
decision cannot replace a newer one. The UI distinguishes agent and researcher
reviews and lets the researcher supersede an agent decision without erasing it.
Identity assurance is declared, not authenticated model/person identity.

## V5: live MCP session presence, permission modes, and single-use approval

Loci records access bundles, initialized MCP clients, approvals and activity as
namespaced records in the `metadata` table of `study.sqlite3`, and surfaces them in
`Workbench.snapshot()["agent_sessions"]` (`loci.agent-sessions/v1`).

- **Truthful session states**: Generating a bundle records `configuration_ready`
  and never presents a connected client. Only a successful MCP `initialize` handshake after policy and project
  validation transitions a
  session to `connected_idle`, `executing`, `awaiting_approval`, or `paused`.
  Clean exit transitions to `disconnected`; uncaught errors transition to
  `failed`; dead PIDs or expired heartbeats reconcile to `interrupted` and
  cancel pending approvals for that session.
- **Permission modes (`loci.agent-policy/v5`)**: Users can select
  `ask_approval`, `full_access`, or `inspect_only` at bundle creation and switch
  modes live from the lower-right session drawer (`research_agent_session_control`):
  - `inspect_only`: read-only inspection within disclosed scope; mutating,
    task-submitting, review, and export tools fail closed.
  - `ask_approval`: read-only inspection proceeds within disclosed scope;
    mutating or consequential calls (`preview_recipe`, `submit_recipe`,
    `submit_action`, `set_source_display`, `review_result`, `export_result`,
    `export_vision_handoff`, `remote_submit`, `remote_retrieve`,
    `remote_attach`) create a durable pending approval record bound to the exact
    `operation`, `request_hash`, `source_id`/`source_sha256`,
    `result_id`/`revision_hash`, `display_revision`, and `destination_name`, and
    wait for a researcher decision in Loci before executing.
  - `full_access`: permitted actions within the policy's scope and resource
    limits execute without per-call prompts.
- **Single-use atomic approvals and stale-target protection**: Approving a
  pending request in Loci transitions it from `pending` to `approved`, and the
  waiting (or retried) MCP tool call atomically consumes it (`approved` ->
  `consumed`) for that single invocation. If the bound source fingerprint,
  result revision, or display revision changes before execution, the approval is
  marked `stale` and rejected. Approval decision RPCs exist only on the desktop
  control channel (`research_agent_session_control`), never as MCP tools, so an
  agent cannot approve its own request. Execution approval never creates a
  human scientific review record.
- **Interactive controls and non-destructive updates**: The lower-right session
  drawer provides policy-wide **Pause access**, **Resume access**, **Stop active job**,
  **Disconnect client**, **Revoke access**, and a **Follow agent** toggle. While
  **Follow agent** is off (or while the user is editing), agent updates merge
  into study history without overwriting the user's selected source, result,
  viewport camera, or unsaved drafts. Follow opens inspected source views and newly completed results
  attributed to that session while the researcher is idle in Display, Results
  or Agent. Results received during editing are not queued to interrupt later.
  Stop targets an exact session-owned job. Disconnect revokes that session
  immediately; revoke ends access for the policy. Both preserve unrelated human
  and other-policy jobs. Reconnection creates a distinct session.
  Expired approvals cannot be consumed, even before the next desktop refresh.
- **Visible plans and assessments**: The optional **Share plans and assessments**
  access grant adds `agent_task_read` and `agent_task_write`. It requires delegated
  source access and all response disclosures. External assistants can publish a
  short goal, ordered steps and observations with exact source/result/job links.
  These are attributed agent statements, separate from native execution state,
  measurements and human scientific review. The drawer shows actual job state
  alongside reported progress and opens the existing result review controls.
  Researchers can edit the goal and step titles/order at an exact revision;
  conflicting agent writes refuse and preserve the edit. Changing a completed
  plan reopens it, without running work. Cancelling a plan does not cancel jobs;
  the separate Stop job control targets an exact session-owned job.
  Historical assessments remain immutable and visibly stale when their evidence
  changes. Local study save/reopen retains the records. This grant does not add
  arbitrary code execution, export or review authority.
  Write assessments for the researcher: a short summary of the finding and review
  status, then distinct observations with relevant quantities, units and scope.
  Use readable result names in prose and keep exact IDs/hashes in structured
  evidence targets. Link complete reports instead of repeating them. Preserve
  material limitations, including missing calibration, unobserved regions,
  reference quality, authored or unexecuted methods, and human-review status.
  These are writing preferences; Loci preserves submitted text without truncation.
- **Deliberate continuation**: A new client session may explicitly resume a plan
  from a stopped session under the same exact policy, with current evidence and
  grants checked again. This transfers the plan, not jobs or approvals. Composed
  workflows use their separate exact checkpoint receipt: proven finished nodes
  are retained, unfinished nodes enter a fresh run, and a native human approval
  is required even in Full access mode. No step starts merely by reconnecting or
  preparing that run. See [workflow continuation](WORKFLOWS.md).
- **Capability map (`loci.agent-capability-map/v1`)**: Derived from
  `OPERATION_CATALOG` and `ACTION_NAMES`, reporting each operation as
  `supported_via_mcp`, `supported_with_grant`, or `gui_only_gap`.

New reviews use `loci.result-review/v2` and append-only events. Existing legacy
human receipts retain their original bytes and semantics. Exports contain hashed
`review-history.json`; portable studies with new histories use
`loci.study-interchange/v2`. Readers retain support for legacy bundles and reject
missing or inconsistent new histories. Source/result revisions, chain digests
and the exact current decision must agree. A review is an assessment record,
not independent biological or clinical validation.

V4 export policy chooses `filename_mode: listed` or `directory`. Directory mode
permits a new single-component name (at most 80 characters) below the pinned
export root; traversal, replacement and overwrite remain forbidden. An
agent-reviewed export requires both review and export authority. `analysis_context`
reports the mode and permitted names without disclosing the private root path.

These additions have source and stdio regression coverage. Actual supported
client and packaged-app qualification must be recorded against the tested tree;
the shared protocol alone does not establish Codex/Claude/Gemini equivalence.

## SDK clients

The existing packaged client contract is handshake-based MCP stdio, exercised
with protocol version `2025-11-25` and the locked Python MCP SDK `2.2.0`.
The guide/context additions retain that client flow; they do not claim support
for every newer specification revision. Packaging receipts record the actual
negotiated protocol and tested worker identity. Use the generated access-bundle
command for the packaged worker, or the source command below. The
[researcher CLI guide](CLI.md) distinguishes the human command surface from
this policy-bound server and the machine JSON-lines worker.

The Python SDK connects over stdio without a listener:

```python
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client

params = StdioServerParameters(
    command="/absolute/path/to/python",
    args=[
        "-m", "loci_engine.research_cli", "mcp",
        "--policy", "/absolute/path/policy.json",
    ],
)
async with stdio_client(params) as streams, ClientSession(*streams) as session:
    await session.initialize()
    tools = await session.list_tools()
    catalog = await session.call_tool("catalog")
```

The TypeScript SDK uses the same transport and command:

```typescript
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const client = new Client({ name: "loci-client", version: "1.0.0" });
const transport = new StdioClientTransport({
  command: "/absolute/path/to/python",
  args: [
    "-m", "loci_engine.research_cli", "mcp",
    "--policy", "/absolute/path/policy.json",
  ],
});
await client.connect(transport);
const tools = await client.listTools();
const catalog = await client.callTool({ name: "catalog", arguments: {} });
await client.close();
```

Contract exercises use generated synthetic TIFF data only. The Python SDK
tests cover initialization, tool/resource discovery, recipe guidance and
validation, context pagination, independent disclosure filtering and
revocation over subprocess stdio. The frozen-worker test route uses
`LOCI_TEST_ENGINE_EXECUTABLE` to select the packaged executable explicitly.
Source tests do not qualify an untested packaged worker or establish independent
researcher usability or scientific accuracy.

## Experimental v3: local vision, display and bounded recipe exploration

An access request with the original exact fields still creates a v1 policy and
the original five bundle files. The optional `interactive` object opts into v3
and must contain exactly these fields:

```json
{
  "allow_image": true,
  "allow_display": true,
  "allow_handoff": false,
  "channels": [0],
  "handoff_names": [],
  "parameters": {"threshold": {"min": 40, "max": 80}}
}
```

Every operation grant is a boolean. `channels` is a sorted, unique list of at
most 16 valid source indices; it is empty when all three operation grants are
false, and must be nonempty when one is enabled. Source access includes the
union of these channels and the selected recipe channel. Measurement channels retain their separately validated scope.
Crop, time, z range and pyramid level remain pinned to the approved selection.

`allow_image` enables bounded `source_image` image content and requires
`previews` disclosure. `allow_display` enables `source_display` and
`set_source_display`, requiring `geometry`, `provenance` and `agent_metadata`.
Display updates use the current revision for compare-and-swap; stale changes
must be reread and reconsidered. Display settings apply to those channels across the source; the crop limit
bounds image reads. Display settings change rendering, not source pixels or
numerical analysis. Display permission alone does not disclose pixels.

`allow_handoff` independently enables `export_vision_handoff`, requiring
`previews`, `geometry`, `provenance`, `agent_metadata`, a chosen existing local
export directory and explicit filenames ending in `.loci-vision`. When it is
false, `handoff_names` is empty. Reviewed-result filenames and handoff filenames
are combined without duplicates. Handoff access does not require run or
reviewed-result export permission and does not certify human review or upload
anything. Reviewed result exports retain their existing run, disclosure and
human review requirements.

`parameters` is empty or contains finite, ordered `min`/`max` ranges for
`threshold` and/or nonnegative `min_size`. Each ranged parameter must already
be explicit and numeric in the validated base segmentation recipe, and its
value must lie within the range. Automatic `"otsu"` cannot be ranged. No default
is silently added to the base recipe. Experimental ranges require `geometry`,
`provenance`, `agent_metadata` and at least preview or run permission. Preview
also requires its existing `previews` disclosure. Only these named parameter
values may change; source selection, preprocessing, measurement channels,
gates, working memory and CPU runtime remain fixed. Numerical validation and
human review are still required before scientific claims or reviewed exports.

The v3 document retains v2's `remote_grants` (empty for interactive setup), the
original exact recipe hash grants, and adds `experimental_recipes`. The latter
is empty or contains the normalized `interactive-recipe` template with its
source, selection, base recipe, parameter ranges and preview/run permissions.
It grants no remote transfer, model import, provisioning or human review.

Interactive bundles also contain `plugin/plugin.json`, `plugin/mcp.json`,
`plugin/skills/loci-analysis/SKILL.md` and
`marketplace.json` inside the hidden `.agents` directory’s `plugins` subfolder. Resources are embedded in the engine for
frozen packaging. All bundle directories use `0700` and files `0600` on POSIX.
The portable plugin's stdio command points to the exact worker command and the
original bundle's policy; a cached plugin copy still depends on that policy.
For source workers, the plugin uses the original engine import directory as
`PYTHONPATH` and keeps its working directory inside the installed plugin.
The marketplace identity includes the policy hash to distinguish grants.

Register the bundle as a local marketplace with
`codex plugin marketplace add /absolute/path/to/access-bundle`, then install
Loci analysis with `codex plugin add loci-analysis@loci-local-POLICY_HASH_PREFIX`
using the exact command in the generated README, or use the desktop plugin
directory. Start a new session and verify the connected catalog and context.
Creation of the bundle does not install or enable the plugin. Use either its
MCP connection or the manual `codex-config.toml` configuration to avoid
duplicate server sessions. Preserve other client configuration. Disconnect
old access when replacing it; remove the original `agent-policy.json` to revoke
access even when the plugin has been copied into a client cache.
The format and installation surface follow
[OpenAI's plugin packaging guide](https://developers.openai.com/plugins/build/plugins)
and [MCP configuration guide](https://learn.chatgpt.com/docs/extend/mcp).

Local Codex hosts can use stdio. ChatGPT web does not read this local policy or
configuration. For a web vision discussion, explicitly upload only selected
exported image/context artifacts and choose an available model in that client.
Never upload the private access configuration as a dataset. This plugin does
not grant a model entitlement or create a subscription-to-API bridge. Its
workflow treats an MCP rejection as a boundary; unrestricted shell, CLI or UI
tools must not bypass it. Broader human CLI work needs separate explicit
authorization. Source and packaged regression evidence establish software
behavior only; they do not establish biological accuracy or researcher usability.

## Experimental v2: one human-prestaged classical remote run

Existing `loci.agent-policy/v1` files and tool catalogs retain their local
capabilities. An opt-in `loci.agent-policy/v2` adds the exact `remote_grants`
field; an absent or empty grant confers no remote operation. This remains a narrow
experimental capability. Its reviewed source, tested packaged worker and live
synthetic PBS run are identified in [release status](RELEASE_STATUS.md); that
evidence does not qualify other sites, schedulers or scientific methods.

A person first saves and tests a batch profile and stages one `run_recipe`
task and one registered immutable source through the normal remote workflow.
The policy writer accepts a new remote grant only while that run is `staged`.
Profiles, source staging, runtime/model provisioning, logs, cleanup, arbitrary
paths or commands, Cellpose, tiled M6 results and human review are unavailable
through the remote MCP tools.

The human CLI can read the exact grant identity without submitting or transferring:

```console
uv run python -m loci_engine.research_cli remote-grant \
  --project /absolute/path/example.loci-study \
  --request-key 0123456789abcdef0123456789abcdef --key approved-classical-run \
  --operations submit status cancel retrieve attach \
  --max-output-bytes 1048576 --cancel-on-revocation
```

Add the returned object as the single member of `remote_grants` in the existing
human policy **specification**, then run the `policy` command above. The helper
selects v2 when this field is present. Every existing source, normalized recipe,
runtime, disclosure, export and local resource grant remains explicit. The grant
has exactly these fields:

```json
{
  "key": "approved-classical-run",
  "request_key": "0123456789abcdef0123456789abcdef",
  "request_sha256": "exact canonical request SHA-256",
  "profile_sha256": "exact saved profile SHA-256",
  "source_id": "exact registered source ID",
  "source_sha256": "exact source SHA-256",
  "source_size_bytes": 1464,
  "task_id": "exact staged task ID",
  "resources": {"cpus": 1, "memory_mb": 1024, "wall_minutes": 5, "gpus": 0},
  "operations": ["submit", "status", "cancel", "retrieve", "attach"],
  "max_output_bytes": 1048576,
  "cancel_on_revocation": true
}
```

The hashes/IDs above are illustrative placeholders; use the actual helper
output. Operations are independent grants: `submit` never implies permission to
retrieve. `submit` requires explicit `cancel_on_revocation`. Each action rechecks
policy and filesystem identities, source bytes, crop/axes/channels, live channel
declarations, exact normalized run recipe, approved current runtime, canonical
request, saved profile and exact resource reservation. Resources require PBS,
PBS Pro or Slurm, 1–8 CPUs, 256–8192 MiB RAM, 1–60 minutes and zero GPUs. Source
and compressed-output bytes each cannot exceed the smaller of 512 MiB and one
quarter of local policy RAM; decoded ZIP member bytes also fit that quarter.
These bounds intentionally keep the initial bridge within the small-result path.

The assistant sees only the remote tools included in at least one grant.
Each call still requires a matching grant key. A policy with only remote
permissions can start in **Inspect only**. Open the study, choose **Agent
session status** and select **Ask for approval** for that policy before asking
the assistant to submit. Confirm the target, queue, CPU reservation, image,
crop, channels and foreground rule. Submission uses the staged input. Review
the download and the attachment separately. An attached result still needs
scientific review.

All five remote tools take only `{"grant_key": "approved-classical-run"}`
as their argument. The possible tools are
`remote_submit`, `remote_status`, `remote_cancel`, `remote_retrieve`, and
`remote_attach`. A submission retry uses the same scheduler job identity.
Retrieval and attachment start a fixed disposable CLI child and return a bounded
work state immediately; poll `remote_status` until that operation succeeds.
Calls share local concurrency capacity with recipe jobs and active scheduler
reservations, including children that have spawned but have not claimed a durable
job. A cancellation request retains the scheduler reservation and status polling
until a confirmed terminal scheduler state. Repeated completed operations reverify through at most eight
bounded child attempts, then require human reconciliation. A restart reconciles
lost child processes and resumes using the same run and immutable policy.

The child's independently loaded policy must match the original file hash,
file inode, study directory and export directory identities. CPU limits apply
in that disposable process. Linux/Windows also apply their existing process
memory controls; macOS uses operation admission plus periodic observed child
RSS enforcement, **not** an address-space limit or an instantaneous hard RAM
bound. Fixed SSH descendants belong to the owned child session and are terminated
with it on revocation or wall/memory excess. Output uses no child diagnostic
stream on MCP. Scheduler reservation bounds remote resources separately from
these local transfer/verification limits.

Before transfer, the production client refetches and exactly matches the admitted
manifest, whose aggregate artifact bytes must fit `max_output_bytes`. Each SCP
runs through a fixed helper that applies POSIX `RLIMIT_FSIZE` at that entry's
exact admitted size before any artifact write. A growing remote file fails within
that artifact size bound, and hash verification still follows. This bounds bytes
written to incoming artifacts; it does not count SSH protocol overhead or network
buffers. Hosts without the required POSIX file-size limit refuse bounded transfer.
The helper and SCP inherit the supervised child process group for revocation.

Retrieval stages privately and publishes its durable receipt only inside guarded
SQLite writes. Interrupted private staging is never adopted as a publication;
a person must reconcile it before retry. Attachment checks guards during bounded
verification, on idempotent return, and inside the result transaction before
writes and immediately before commit. Policy/source/profile mutation stops owned
local work and blocks further result disclosure/export. External file mutation
has the same final-check/commit time-of-check limitation as existing publication
guards; it is not a filesystem-wide atomic lock.

For a job submitted by this service, revocation can request cancellation only
against its captured original validated profile and exact submitted scheduler
identity. It never reconnects a changed profile or cancels a human-owned job.
The private snapshot records `cancel_requested` or `unconfirmed`; an SSH outage
or lost submission response can prevent confirmation. This is a cancellation
request, not proof of scheduler completion or deletion. No cleanup authority is
introduced. Revocation while the service is stopped cannot actively contact a
scheduler; local publication still requires an unchanged pinned policy.

Default responses expose the opaque grant, state and local result handles needed
for continuation. Raw scheduler text, remote IDs, paths and connection details
are omitted. `agent_metadata` independently permits stable request/profile hashes
and resources. Existing geometry, source-name, preview, measurement and provenance
disclosures remain independent. Nested remote provenance uses an explicit schema
allowlist; remote project/source/task/result IDs require `agent_metadata`.
Scientific archive/request/revision hashes remain provenance. Data-derived object
count requires `measurements`; resolved segmentation method and threshold
(including Otsu's resolved threshold) remain method provenance.

Attached results start unreviewed. A person reviews the exact local revision in
Loci or the human CLI; the agent can then export that exact reviewed revision
only to its existing authorized filename. Synthetic SDK/worker composition tests
check the bounded contract. A separate live packaged-worker receipt covers one
authored five-object PBS run, returned native arrays/measurements and unreviewed
export denial. Neither establishes biological accuracy, natural-language agent
planning performance, independent researcher usability or publication readiness.

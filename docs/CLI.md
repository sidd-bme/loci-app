# Loci from the terminal

The `loci` command uses the same study, recipe, job, review and export operations
as the desktop. It is useful for repeatable analysis, shell pipelines, local
batch orchestration and inspecting saved work without opening Electron.
It does not run arbitrary Python or JavaScript inside a study.

## Find desktop tools from the terminal

```sh
loci guide tools "count nuclei"
loci guide tools MCP --json
loci guide models cellpose-sam-v2
loci guide models spotiflow-smfish-3d
loci operation cellpose_preview --json
```

The first two commands search the same local task index as the desktop. Each entry identifies the panel, requirements for opening it, related model profiles and engine operations. The engine checks the actual source, scope and runtime before execution. Listing a method never grants permission to run it.

Use `loci guide models --find "3D spots"` to search. Paste an exact ID from a
protocol into `loci guide models ID`. A profile ID returns the full profile
(`loci.model-guide-profile/v1`). An individual checkpoint with a separate ID
returns the same instructions as `--find ID` (`loci.model-discovery/v1`).
For example, `spotiflow-smfish-3d` describes a Z stack and links to the parent
profile for terms. Use `--find ID` for a consistent response format in scripts.

Assistant clients with ordinary study access can read `loci://guides/tools`. Check the session catalog for the operations and disclosures actually available. Table-only connections expose no study or guide resources. For failed tool calls, read `isError` first. The optional `_meta["io.lociworkbench/error"]` object contains a stable code, retry eligibility and suggested next step. Only a busy worker suggests retrying the same request. No scientific result is returned on failure.

## Choose a microscope field

List the [native LIF or CZI fields](USING_LOCI.md#browse-a-microscope-acquisition)
without creating a study, then import the selected series into an existing study.

```sh
loci acquisition field.lif --json
loci import --project "$PWD/survey.loci-study" --series 3 field.lif --json
```

Pass the one-based `series` number to `--series`. The corresponding stored
`index` starts at zero. This option accepts a single file. Recheck the list
if the acquisition changes between commands. Each imported field refers
to its original file, so keep that file available.

## Inspect molecular data

Use `loci molecular` on [AnnData, Xenium, Visium HD and saved fields](USING_LOCI.md#explore-molecular-data). It reads the selected file independently of the open study. Only explicit export options write new files. Start with the file alone to see its format, fingerprint and available matrices.

```sh
loci molecular markers.h5ad
loci molecular markers.h5ad --matrix X --search Gad1
loci molecular markers.h5ad --matrix X --feature ENSMUSG00000070880 --json
loci molecular markers.h5ad --matrix layers/counts --feature ENSMUSG00000070570 --barcode GTAGACCTGTCAACCA-1
loci molecular ileum.zip --search Defa5
loci molecular ileum.zip --feature ENSMUSG00000074439 --id jedneilm-1 --json
```

Use the exact feature ID from the search results. If several matrices are available, name one explicitly. Values in `X`, `layers/…` and `raw/X` retain their original units. The AnnData rows include observation, library, section, sample and barcode identifiers when supplied. A barcode can recur across sections.

With `--feature`, use `--id` for an exact observation ID or cell ID. Use `--barcode` for every matching AnnData observation in file order. Check the section and library before choosing a row. In the [two-section example](CYTASSIST_RESOURCES.md#molecular-cross-check), the same barcode gives 101 and 111 UMIs in sections 1 and 2. A missing ID stops the read. A measured zero remains zero. Supply each selector once. The text view quotes IDs with leading or trailing spaces. JSON retains the original strings.

For the small Xenium profile the rows show counts for each original cell, including zeros. Totals separate assigned and unassigned detections at Q ≥ 20 from the lower-quality detections. JSON includes every matching row. For a lookup, `row_filter` records the exact key and `file_totals` keeps the gene totals separate from the selected Xenium cell count. Interactive output previews up to 12 rows. For reproducible reruns, pass `--sha256` with the previous file fingerprint. A mismatch stops the read.

For a [full section](CYTASSIST_RESOURCES.md#full-section-and-boundary-comparison), choose a field by cell ID. A feature lookup returns complete cells only. A named partial cell produces an error. For a saved proposal, `count` and `proposed` refer to the original and edited masks. Inspect every changed assignment with `--changes`, including excluded detections and their native XYZ positions in µm.

```sh
loci molecular brain.zip --center henhpofd-1 --search Gria2
loci molecular brain.zip --center henhpofd-1 --feature ENSMUSG00000033981 --id henhpofd-1
loci molecular comparison.json --feature ENSMUSG00000033981 --id henhpofd-1 --changes --json
loci molecular comparison.json --verify-source brain.zip
```

A comparison opens offline. `--sha256` checks the file you supplied. `--verify-source` checks the linked acquisition and field. `content_sha256` identifies the saved proposal used in a study or a counts-only grant. For a portable study containing field images and molecule records, explicitly choose `loci export-study --project /path/to/Study.loci-study --destination /path/to/Study.zip --include-boundary-fields`. Keep the archive private.

### Compare a Visium HD region

For this [mouse small intestine section](CYTASSIST_RESOURCES.md#visium-hd-regions-and-spatialdata),
find Muc2 and use its exact ID. The four integers are X, Y, width and
height in native 2 µm squares. The rectangle starts at the upper left of
the selected square and excludes the lower and right edges.

```sh
loci molecular feature_slice.h5 --search Muc2
loci molecular feature_slice.h5 --feature ENSMUSG00000025515 \
  --region 1482 1606 185 138 --spatialdata Muc2.zarr --json
loci molecular Muc2.zarr --verify-source feature_slice.h5 --counts-csv Muc2.csv
```

For scripts, pin `--sha256` to the H5 file digest or the saved region's
`content_sha256`, depending on which you open. A saved region includes
measurements and producer identity. Use `--verify-source` to recompute
the region from the identified acquisition. Check `original_verified` and
`levels`. Without tissue bins, `umi` and `positive` are null. With eligible
bins, `umi` is the native tissue count plus `gained` and `off_mask`, minus
`lost`. Use a new destination for each export.

## Start

The local macOS app includes a command at `Loci.app/Contents/Resources/bin/loci`.
In this development checkout, the launcher selects the designated current app:

```sh
./scripts/loci
./scripts/loci --help
./scripts/loci discover
./scripts/loci discover "physical transform"
./scripts/loci operation registration_preview
./scripts/loci capabilities --json
./scripts/loci doctor
./scripts/loci --version
```

To use the shorter command in a shell session, add the installed app's Resources/bin
directory to that session's `PATH`:

```sh
export PATH="/absolute/path/Loci.app/Contents/Resources/bin:$PATH"
loci
```

The app launcher uses its own packaged worker; it needs no separate Python
installation. Keep it inside the app. The repository launcher accepts
`LOCI_APP=/absolute/path/Loci.app` for an explicitly selected test candidate and
fails if that app has no CLI. It never silently chooses an unrelated worker.

For source development, follow [Building Loci](BUILDING.md) to install the
locked environment, then run `uv run --no-sync loci --help` in `engine/`.
The installed Python entrypoint is cross-platform. A frozen worker also accepts
`loci-engine --loci ...` (or `loci-engine.exe --loci ...` on Windows).
Only the recorded host and package are qualified by a local test receipt.

## Inspect measured objects

In an interactive `loci` session, open an existing study and query its measured
objects without writing analysis or review state:

```text
open cells.loci-study
objects --area 500:1000 --spacing 10:30 --limit 5
locate 102
```

Paths resolve relative to the process's current directory. Existing study,
symlink, source fingerprint and artifact checks still apply. These ranges are
illustrative; choose bounds in the selected result's displayed native units.
`--area` applies only to 2D area measurements; use `--volume` for 3D volumes.
`--spacing` means **nearest centroid distance**, not edge-to-edge distance.
Bounds are inclusive, finite and nonnegative. Missing filter values are excluded
and counted explicitly. Rows remain in ascending label order; `--limit` accepts
1 to 200, defaults to 5, and does not change the full matching object count.

`open` selects a result automatically only when exactly one visible,
label-bearing measurable result qualifies. With several results it shows a list
and leaves selection empty. Use `select NUMBER` or `select RESULT_ID` from that
list. A successful open or selection pins the exact result ID and revision for
later `objects` and `locate` commands. Failed or interrupted commands retain the
previous binding. A mismatched revision fails until explicit rebinding; `refresh`
reopens the same selected result and pins its current verified revision. New
correction children never replace the selected immutable parent automatically;
open and select the child explicitly to inspect it.

The same operations work outside a session:

```sh
loci objects --project cells.loci-study --area 500:1000 --spacing 10:30 --limit 5
loci locate 102 --project cells.loci-study
```

Use `--result RESULT_ID` when several results qualify, and `--revision HASH` to
require an exact binding in a one-shot command. `--json` emits the complete,
unchanged underlying `population_query` or `population_locate` receipt. Human
output shows the study, result, review state, units, missing-value accounting and
actual returned rows. Measurements use six significant digits in text; labels
and counts stay exact. These are descriptive objects in one result, not
independent biological samples. Existing `execute` remains the explicit request
route for automation and advanced population options.

### Interactive startup

Run **`loci` with no arguments** in a macOS/Linux terminal to start a session.
Particles form the three-petal Loci mark above a steady wordmark. A gentle
pulse and orbiting points continue while idle and while commands run. Type commands at `loci>`; for example,
`discover segmentation`, `guide recipe`, or `sources --project /path/to/study`.
They run through the same CLI and preserve its explicit requests and receipts.

- **Ctrl-P** pauses/resumes the logo. Its motion represents the Loci identity,
  not analysis progress; the status line names the running command and exit code.
- **Up/Down** recalls session commands; **Left/Right**, Home/End and Backspace edit.
- **Page Up/Down** reads output; **Ctrl-L** clears the visible transcript.
- **Ctrl-C** interrupts a running command, clears unfinished input, or exits an
  idle empty prompt. **Ctrl-D**, `exit`, or `quit` leaves an idle session.

The transcript retains up to 1,000 lines / 256 KiB of characters, and command
history stays in memory only. Use one-shot commands in your normal shell for redirection, complete
output capture and stdin requests; inside a session use `--request @file.json`.
Shell operators and substitutions are never evaluated. MCP and other transport
processes run outside the interactive session.

`loci --plain`, `loci --no-motion`, `NO_COLOR`, a dumb terminal or redirected
output keep the existing one-shot welcome with no terminal control sequences.
Explicit commands such as `loci discover --json` remain one-shot operations.
The persistent screen uses the standard POSIX terminal runtime; Windows retains
the one-shot welcome. This is separate from package/platform qualification.

## Vision assistants and local MCP access

In the app, open **Connect an assistant** to grant a selected source region,
response categories, operations and optional threshold/minimum-size ranges.
Interactive access includes a local Codex plugin and manual MCP configurations.
Choose Antigravity to create a study-specific Antigravity workspace with the
local Loci connection and workflow skill.
The agent cannot import files, download models, review its own results or widen
its policy. Source images return as native MCP image blocks in a v3 connection.
See [Agent access](AGENT_ACCESS.md) for exact grants and installation.

Both setup and image handoff also work without Electron:

```sh
loci agent-access --project "$LOCI_STUDY" --request @access-request.json \
  --destination /absolute/path/new-access-bundle \
  --export-root /absolute/path/permitted-exports
loci vision-handoff --project "$LOCI_STUDY" --request @image-request.json \
  --destination /absolute/path/candidate.loci-vision
```

Omit `--export-root` when neither reviewed-result export nor vision handoff export
is granted. The access request uses the same explicit fields as the native form:
`source_id`, `selection`, `recipe`, `allow_preview`, `allow_run`, `allow_export`,
`export_names`, `disclosures`, `limits`, and optionally the `interactive` object
documented in Agent access. Existing exact-recipe access remains v1 when that
object is absent. Each destination must be new; publication never overwrites it.
Set the optional `"client": "antigravity"` or `"client": "codex"` in the request
to generate that host's workspace. This preference only changes the files in the bundle.
The same policy, limits and disclosures apply in either host.

### Antigravity App and CLI

Add only the generated `antigravity-workspace` folder to a new Antigravity App
project, or start the Antigravity CLI from that folder. Follow the exact
platform-specific command in the bundle's `README.txt` when the pathname has
spaces. The workspace's `.agents` directory contains `mcp_config.json` for the
local server and a `plugins` directory for the Loci skill. Use one workspace per study and
review any local MCP approval in the host.

In a fresh conversation, paste the verification prompt from `README.txt`.
It calls `inspect_source` on the selected source and, when analysis context was
granted, checks the policy fingerprint first. In Loci, open **Agent sessions**
to confirm the client connected and completed the read. If the server is
missing in the CLI, check `/mcp`. Keep the original bundle in place so the
workspace's server continues to reference the same local policy.
[Google MCP setup](https://antigravity.google/docs/mcp) ·
[Customization discovery](https://antigravity.google/docs/customization-discovery/)

### Local Codex

Open the generated `codex-workspace` folder as a local project in Codex, or start
the CLI from that folder. Review `config.toml` in its `.codex` directory and trust the
project when Codex asks. In a fresh conversation, paste the verification prompt
from `README.txt`. Check the connection and read in Loci's **Agent sessions**.
Each workspace uses a policy-specific server name. Save the bundle outside
existing Git projects to keep Codex trust scoped to the generated workspace.

The bundle also provides `codex-config.toml` for manual setup under the
`loci-research` server name. Preserve other server entries and disconnect the
previous study before replacing that entry. Interactive bundles include
marketplace and plugin installation commands in `README.txt`. Choose one
connection method per study.
[Codex configuration and project trust](https://learn.chatgpt.com/docs/config-file/config-basic) ·
[Codex MCP setup](https://learn.chatgpt.com/docs/extend/mcp)

### Headless host verification

The [external host QA helper](../scripts/qa/external-host-setup.py) runs the
selected CLI against an installed Loci worker and a generated synthetic study.
Use an isolated host profile authenticated with a subscription and select a
model available to that profile. The helper retains the host transcript and
compares its MCP tool responses with the Loci session, job and result records.

```sh
PYTHONPATH=engine/src engine/.venv/bin/python scripts/qa/external-host-setup.py \
  --client antigravity --host-bin "$(command -v agy)" \
  --host-home /absolute/path/private-qa-home --model "$QA_SUBSCRIPTION_MODEL" \
  --worker /absolute/path/to/loci-engine --output /absolute/path/new-qa-directory
```

For Codex, pass `--client codex` and the path to the `codex` executable. Use
an output directory outside Git repositories to isolate project trust.

### Image handoff

An image request is an explicit display, for example:

```json
{
  "source_id": "REPLACE_WITH_REGISTERED_32_CHARACTER_SOURCE_ID",
  "selection": {"x": 0, "y": 0, "width": 512, "height": 512,
                "t": 0, "c": 0, "z": 0, "level": 0},
  "channels": [{"channel": 0, "low": 0, "high": 255, "gamma": 1,
                "color": "#ffffff", "opacity": 1, "visible": true}],
  "projection": "plane",
  "max_size": 1536
}
```

Replace the ID, region and display range with values for the actual source.
Indices are zero-based. Crops have at most 2048 pixels per edge; output limits
are 64–2048 pixels. A `max` or `mean` projection requires an explicit exclusive
`z_stop` in the selection. Interleaved RGB retains the current single-plane,
8-bit display restriction. These are display renderings, not raw numerical arrays.

The handoff contains `image.png`, `context.json`, `README.md` and a hash manifest.
In the app, **Display → Export vision handoff** creates the same bundle. Upload
the image and context yourself to ChatGPT or another vision client and choose
an available model there. Creation calls no model and uploads nothing. Model
access and usage belong to that client; no subscription quota is transferred.
Keep assistant interpretations provisional and verify numerical analysis in Loci.

For an assistant connected while the app is open, enable **Display → Follow
assistant display**. Local display writes pause while saved channel revisions
are followed. Turning it off resumes local edits; stale revisions fail instead
of overwriting another writer. Camera, analysis selection and source pixels are
not controlled by the assistant's channel patch.

## Find an operation and its invocation

`loci --help` groups study, analysis, connection and terminal commands. Internal
stdio transports and resource-limited children remain callable for the app, but
are omitted from human command help.

```sh
loci discover "physical transform"
loci operation registration_preview
loci operation large_result_export --json
loci examples
```

Search matches all query words against operation names and purposes, ignoring
case. No matches returns an empty catalog. `loci discover --json` with no query
preserves the shared `loci.operations/v1` catalog exactly.

`operation NAME` describes an operation; it never executes it. Its invocation
uses `execute` for direct operations and permitted previews, or
`submit --operation NAME --request-key KEY --run` for a durable task. This route
comes from the engine's task and preview sets. The catalog's `mutates` field
alone does not determine it: `large_result_export` is a durable task, while
`channels` is a direct metadata update. Replace the invocation's `STUDY` with an
absolute study path, provide the operation's exact request, and choose a new key
for an intentional new durable run.

`examples` lists authored editable recipe requests. `operation` shows available
request schemas, including the checked grant for `labels_import`. For remote
compute, `loci operation remote_profile_save` lists the required profile and
resource fields. Use `expected_revision` of 0 to create a profile or the
current revision from `remote_profile_list` to edit one. For `remote_stage`,
put `request_key` inside the JSON request and keep the same key when retrying
the same job. See [Remote compute](REMOTE_WORKFLOW.md) for the transfer and
retrieval permissions.
It does not manufacture generic requests for catalog entries. Their documented
contracts and source-dependent validators remain authoritative.

## Diagnose and complete

`loci capabilities` lists the modules found by the local worker, missing
dependencies and what each feature still requires. Use `--json` for the
path-free `loci.capability-inventory/v1` report. The worker reports `core`
without local Torch, `full` with Torch, torchvision and Cellpose, or
`incomplete` if required modules are missing or the Torch stack is partial.
The LIVECell decoder appears separately. This check never loads weights,
tests a remote target or installs anything. Workspace enablement and agent
permission are `null` because they depend on the specific task.

`loci doctor` reports engine version, Python/platform facts and whether a few
backend packages are discoverable. It imports no numerical backend, opens no
study, contacts no network and downloads nothing. Package discovery does not
establish model availability, compatible execution, or scientific readiness.
A missing required core package or unsupported Python version exits 1 and
retains the diagnostic receipt; a missing optional Cellpose package is reported
without claiming that it is required for the core.
`loci --version` reports the engine version; use `--json` for a structured receipt.

Generate a static completion script for the shell you use:

```sh
loci completion bash > loci.bash
source ./loci.bash

loci completion zsh > _loci
# Place _loci in a directory on zsh's fpath, then initialize compinit.

loci completion fish > loci.fish
source ./loci.fish
```

These scripts complete command, flag, operation and authored example names
without starting Loci, opening a study or reading scientific state. Completion
prints script text even when redirected; `completion SHELL --json` returns the
same script in a structured receipt.

## Create a study and inspect its sources

```sh
LOCI_STUDY="$PWD/experiment.loci-study"
loci create --project "$LOCI_STUDY" --title "Experiment"
loci import --project "$LOCI_STUDY" ./image.ome.tiff
loci sources --project "$LOCI_STUDY"
loci snapshot --project "$LOCI_STUDY" --json > snapshot.json
```

The desktop and CLI create schema 2 studies. Both open existing schema 1
studies in their original format. To use indexed tiled results in a legacy
study, run `loci upgrade-study --project "$LOCI_STUDY" --destination "$PWD/upgraded.loci-study"`
and open the verified copy. It retains the original source links, result revisions
and reviews. Importing a portable study preserves the schema recorded in its
archive. [Upgrade and recovery](RESEARCH_INTERCHANGE.md#upgrade-a-local-schema-1-study)

Project and export destination paths must be absolute. The shell variable above
creates an absolute path from the current directory; import image paths may be
relative. Request files use `@file.json` or `--request -` for stdin.

Import registers explicitly selected immutable sources. It does not move or
edit them. `sources` displays the full source ID needed by subsequent commands;
the JSON receipt contains exact fingerprints and complete metadata.

## Replay an instrument comparison

Use an existing study and the exported files. Inspection is read-only.
Reading numbers start at one. `--at` selects an exact exported wavelength
in nm. A targeted read returns only the requested point in each trace.

```sh
loci instrument inspect "$SPECTRA" "$SUMMARY" --reading 1 --compare 2 --at 260
loci --json instrument add --project "$LOCI_STUDY" "$SPECTRA" "$SUMMARY" --expect "$RUN_SHA"
loci instrument list --project "$LOCI_STUDY"
loci instrument read --project "$LOCI_STUDY" --run "$RUN_SHA" --at 260
loci instrument pin --project "$LOCI_STUDY" --run "$RUN_SHA" --revision 1 --reading 1 --compare 2 --at 260
```

Use the full run SHA-256 from inspection. The example assumes a new link
at revision 1. Use the returned revision after every update, including
`relink`. An unchanged view keeps its revision. For a moved pair, provide
both unchanged files to `instrument relink` with the same project, run and
revision flags.

Repeating `add` on the same files returns the saved run. Loci checks any
selection you supply against that view. For a different selection, use
`instrument read` to preview it and `instrument pin --revision` to save it.
The plain run list shows the saved wells or reading numbers.

```sh
loci --json instrument export --project "$LOCI_STUDY" --run "$RUN_SHA" --revision "$REV" --output "$PWD/readings.zip"
loci instrument verify --project "$LOCI_STUDY" --run "$RUN_SHA" --revision "$REV" --input "$PWD/readings.zip" --expect-archive "$ZIP_SHA"
```

Keep the `archive_sha256` receipt separately as `ZIP_SHA`. Verification
rebuilds the comparison from the current linked files and the view in the
ZIP. It checks every byte, including figure output. A later pin or exact
relink can change the current revision. Verification reports whether the
saved view matches. Without `--expect-archive`, reproduction alone cannot
establish the origin or historical revision of a ZIP. Study writes remain
explicit. No command here installs a reader, uploads a file or grants
assistant access.

For [RDES fluorescence](USING_LOCI.md#inspect-amplification-and-melting-traces),
open one TSV or supply both from the same run. A pair requires the same
reaction identities. Verify the run separately. Matching well and sample
labels alone cannot identify an acquisition. Reaction numbers follow the
amplification file when both are present. For a multiplex well use
`--reading` and `--compare` to disambiguate targets.

```sh
loci instrument inspect "$AMP" "$MELT" --well F5 --compare-well F6 --cycle 12
loci --json instrument inspect "$AMP" "$MELT" --well F5 --temperature-c 81.6
loci instrument add --project "$LOCI_STUDY" "$AMP" "$MELT" --well F5 --compare-well F6 --cycle 12
loci instrument pin --project "$LOCI_STUDY" --run "$RUN_SHA" --revision 1 --trace melting
```

Use the SHA and current revision returned by `add`. A cycle selects
amplification and a temperature selects melting. An explicit `--trace`
must agree. Switching trace clears the old coordinate and zoom. Exact
queries use the printed axis. Each point gives the coordinate, value and
source column. `reaction.row` gives the source line. In the comparison
ZIP, `fluorescence.csv` and `calls.csv` preserve the original digits.
The active trace alone is exported.

For [RDML](USING_LOCI.md#compare-reported-calls-with-the-original-run),
use a single zipped 1.3 run. Add one RDES table to compare both sets
of calls. The order of the files on the command line does not matter.

```sh
loci --plain instrument inspect "$RDML" --well B6 --cycle 12
loci --plain instrument inspect "$RDML" "$AMP" --well F5 --compare-well B6 --cycle 12
loci --json instrument inspect "$RDML" "$MELT" --well F5 --temperature-c 81.6
```

RDML reactions follow numeric react ID, then data position within the
well. In the selected reaction, `react_id` identifies the original well,
`data_index` identifies the target record and the third entry in each
point gives the one-based trace position. The `excluded` flag applies
even to a reported number. If present, `reaction.rdes` holds the other
call, its line and agreement state. A failed or unavailable call differs
from a missing result. Both calls keep their original precision.

For a [plate](USING_LOCI.md#inspect-a-plate-and-compare-wells), use the
address printed on the grid. `--seconds` selects a recorded elapsed time
and returns the exact measurement cells for both wells. Omit it on an
endpoint. Use `--clear-compare` with `read` or `pin` to remove the overlay.

```sh
loci instrument inspect "$PLATE" --well B3 --compare-well A3 --seconds 150
loci --json instrument add --project "$LOCI_STUDY" "$PLATE" --expect "$PLATE_SHA"
loci instrument pin --project "$LOCI_STUDY" --run "$PLATE_SHA" --revision 1 --well B3 --compare-well A3 --seconds 150
loci --json instrument read --project "$LOCI_STUDY" --run "$PLATE_SHA" --seconds 150
```

Use the plate SHA-256 and returned revision in the same export and verify
commands. The plate ZIP contains all measured wells and rounds, even when
you select only one well or zoom the trace.

For [SparkControl endpoints](USING_LOCI.md#follow-a-well-across-signals),
`--signal` counts from 1 in file order. New links default to the first
signal. A saved link uses its pinned signal. Preview another with `read`
and save it with `pin`. The JSON lists the settings of the available
signals and returns values for the requested signal only. Each well's
`time_ms` belongs to that signal. Omit `--seconds`.

```sh
loci --json instrument inspect "$SPARK" --signal 5 --well A1 --compare-well A12
loci instrument add --project "$LOCI_STUDY" "$SPARK" --expect "$SPARK_SHA" --signal 5 --well A1 --compare-well A12
loci instrument read --project "$LOCI_STUDY" --run "$SPARK_SHA" --signal 6
loci instrument pin --project "$LOCI_STUDY" --run "$SPARK_SHA" --revision "$REV" --signal 6
```

Use `SPARK_SHA` and `REV` from this file's inspection and link. Export
one signal at a time. Its CSV includes all 96 wells.

To [compare well groups](USING_LOCI.md#compare-well-groups) on the same
plate, specify each group once. This preview leaves C3 out of the second
summary of Group 1 across all recorded rounds. The reference is Group 2.

```sh
loci --json instrument inspect "$PLATE" --well B3 --seconds 150 \
  --group 1=A3,B3,C3 --omit 1=C3 --group 2=A4,B4 --reference-group 2
```

Use the same options with `add`, `read` or `pin`. `read` previews the change.
`pin` requires the current `--revision` to save it. Replacing a group clears
its previous omissions. Adding the same file twice keeps the existing view.
If an explicit selection conflicts with it, use `list` and then `pin`.

`--reference-group 2` subtracts the Group 2 mean from Group 1.
`--reference-group 1` reverses the sign. In `plate.difference`, `all`
uses every selected well and `kept` appears when there are omissions.
A missing or over-range value leaves a null wherever its mean is required.
Use `--clear-reference` with `read` or `pin` to return to group means.
`--clear-groups` also removes both groups. The raw plate remains intact.

To see the [saved group comparison](AGENT_ACCESS.md#share-one-plate-comparison)
as an assistant would receive it, use the saved revision. This reads the
original plate again. It creates no access bundle.

```sh
loci --plain instrument comparison --project "$LOCI_STUDY" --run "$PLATE_SHA" --revision "$REV"
loci --json instrument comparison --project "$LOCI_STUDY" --run "$PLATE_SHA" --revision "$REV" --expect-view "$VIEW_SHA"
```

The result includes the saved endpoint or a single recorded round. With
no cursor it uses the first visible round. Check each well's `omitted`
flag against the two outcomes. `kept` is present only where omissions
apply. A group with no omissions uses its original mean for both outcomes.

### Let a local assistant inspect only the saved selection

Run `loci --json instrument list --project "$LOCI_STUDY"`. Check the
selected wells or readings and copy the exact `sha256`, `revision` and
`view_sha256` from that run. Prepare a JSON file with those values and an
ISO expiry with timezone up to one hour ahead. Replace the placeholders.

```json
{
  "preset": "instrument-view-only",
  "client": "other",
  "instrument_view": {
    "sha256": "<run SHA-256>",
    "revision": 1,
    "view_sha256": "<saved view SHA-256>"
  },
  "expires_at": "<expiry with timezone>",
  "limits": {"cpu_seconds": 60, "memory_bytes": 4294967296, "concurrency": 1}
}
```

```sh
loci --json agent-access --project "$LOCI_STUDY" --request @access.json \
  --destination "$PRIVATE_NEW_FOLDER"
```

Choose a new absolute directory. The resulting [read-only connection](AGENT_ACCESS.md#share-selected-instrument-readings)
can read all points and numeric results for those readings, even outside
the saved zoom. Keep the directory private. A client can forward results.
Revoke from the original study in **Agent session status**.

For **only the group comparison**, preview it first with the JSON command
above. In the request set `preset` to `plate-groups-only` and replace
`instrument_view` with the returned `instrument_view`, including
`"scope": "plate-groups"`. Keep the other access fields as shown. This
separate permission includes omitted readings at the chosen time. The
original reading permission never includes the group comparison.

For **only the [saved endpoint assay](AGENT_ACCESS.md#share-one-plate-assay)**,
preview the numeric pages before granting access. This command creates no bundle.

```sh
loci --json instrument assay-results --project "$LOCI_STUDY" --run "$PLATE_SHA" \
  --revision "$REV" --expect-view "$VIEW_SHA" --offset 0 --limit 12
```

Use `measurements.paging.next_offset` until null. Each page covers 1–24
assigned wells in plate order. A grant covers every page, including omitted
readings. To issue it, use the same `agent-access` command above with
`preset` set to `plate-assay-only` and the complete returned `instrument_view`
including `"scope": "plate-assay"`. Leave paging out of the grant. Only this
permission offers `plate_assay_get`. Keep full local `instrument read` and
`list` output private because they can include assigned codes.

## Convert a study image

Use the source ID and SHA-256 from `loci sources --project "$STUDY" --json` for the selected scalar
series. Choose an output folder that does not yet exist, outside the study and
source store.

```bash
loci convert-image --project "$STUDY" --source "$SOURCE_ID" \
  --source-sha256 "$SOURCE_SHA256" --format ome-zarr \
  --destination "$OUTPUT/converted" --json
```

Choose `ome-tiff` for a tiled OME-TIFF (BigTIFF for large outputs) or
`ome-zarr` for a chunked OME-NGFF 0.4 / Zarr v2 image. Both retain the native
scalar dtype and all level-zero time points, channels and Z planes in the
selected series. Loci reopens the output and compares its pixels, channel
labels and calibration before publishing the folder. `conversion.json` records
source and output fingerprints, coordinate transforms and recognized acquisition
metadata. Keep the source for proprietary metadata, other series and pyramid
levels. RGB, indexed palettes, mixed channel dtypes and non-finite scientific
samples are outside this conversion path. Choose a new output folder on fixed
local NTFS on Windows x64. On macOS or Linux, use a filesystem with directory
descriptor access and atomic no-replace renaming for the completed folder.

## Compare saved spot detections

Start with two saved [3D detections](USING_LOCI.md#compare-two-spot-detections)
on the same voxels. In `pair.json`, replace the placeholders with the exact
result IDs and revision hashes. Use the grid unit recorded by the result
(such as `um` or `pixel`). This example requests exact voxel matches.

```json
{
  "a": {"result_id": "FIRST_ID", "revision_hash": "FIRST_REVISION"},
  "b": {"result_id": "SECOND_ID", "revision_hash": "SECOND_REVISION"},
  "radius": 0,
  "unit": "um"
}
```

```sh
loci execute --project "$LOCI_STUDY" stack_spots_compare --request @pair.json --json > comparison.json
```

Check `rows` and both reviews. Copy the request to `reviewed.json` and add
the returned `comparison_sha256` at the top level. Alternatively, use the
`request` object in a desktop archive's `manifest.json` for an exact replay.

```sh
loci export-spot-comparison --project "$LOCI_STUDY" --request @reviewed.json --destination "$PWD/spots.zip"
```

Both revisions must be reviewed. Loci rechecks the source, detections and
review state before writing a new archive. The CSV and JSON use zero-based
voxel coordinates. Missing sides have empty CSV fields.

## Count spots by object

Use a saved Z detection and a saved label grid from the [same field](USING_LOCI.md#count-spots-by-object).
In `objects.json` replace both IDs and both revision hashes. Set `mode` to
`volume` for matching ZYX labels or `footprint` to use one XY plane for all Z.

```json
{
  "spots": {"result_id": "DETECTION_ID", "revision_hash": "DETECTION_REVISION"},
  "labels": {"result_id": "LABEL_ID", "revision_hash": "LABEL_REVISION"},
  "mode": "volume"
}
```

```sh
loci execute --project "$LOCI_STUDY" stack_spots_count --request @objects.json --json > counts.json
```

Check `objects` (including zeros), `outside` and the per-peak `assignments`.
For `stack_spots_outline`, supply `labels` from the request,
`label_sha256` from the response's `labels`, a positive `object_id` and
a zero-based `z_index`. Use JSON null to locate the largest section of an
object. Coordinates in `edges` follow the source pixel boundaries.

Once both revisions are reviewed, repeat the count and add its
`counts_sha256` at the top level of the request. Save as `reviewed-counts.json`.
For a desktop export, extract `request` from `manifest.json` instead.

```sh
loci export-spot-counts --project "$LOCI_STUDY" --request @reviewed-counts.json --destination "$PWD/counts.zip"
```

The two CSV tables share the original object IDs. `peaks.csv` uses 0 for
background. The ZIP also records settings, fingerprints and review history.
A changed source, grid, result or review requires a fresh check.

## Compare raw intensity across images

Start with the exact result IDs in one study. For sample metadata, request
`sample_sheet_template` with `{}`, edit its `csv_text` and send that field to
`sample_sheet_preview`. Check the rows and `can_apply`. Send the whole preview
under the `preview` key to `sample_sheet_apply`. Leave unknown biological
replicate IDs blank. Conditions without declared replicates have no mean.

Use `loci operation intensity_preview --json` for the request schema.
Run `intensity_catalog` with the same `result_ids` first. Choose the descriptor
for the measured channel and compartment in each result, then map each result
ID to its descriptor ID in `metric_ids`. Record the channel, acquisition
context and rationale for comparing the raw values. Check the
[comparison rules](EXPERIMENT_INTENSITY.md) before pooling any fields.

```sh
loci execute --project "$LOCI_STUDY" intensity_preview --request @comparison.json --json > preview.json
```

Inspect the report, including the images, exclusions and replicate assignments.
Pass the original response back unchanged so `report_json` keeps its precision.

```sh
loci execute --project "$LOCI_STUDY" intensity_save --request @preview.json --json
loci execute --project "$LOCI_STUDY" intensity_list --request '{}' --json
```

Use the saved `report_id` and a new absolute directory name. Run
`intensity_get` with that ID to check `status.current` if inputs have changed.
Export preserves the saved values and records the current status separately.

```sh
loci export-intensity-report --project "$LOCI_STUDY" --report-id "$REPORT_ID" --destination "$NEW_DIRECTORY" --json
```

The local command uses the same package writer and independent Python and R
readers as the desktop. The desktop job `intensity_export` still requires its
own destination grant. Assistant permissions are unchanged.

## Prepare, validate and run

Read the recipe guide and create an editable starter request:

```sh
loci guide recipe
loci example components-2d --source SOURCE_ID > recipe.json
```

Replace `SOURCE_ID` with the registered 32-character ID. The examples declare
their crop, plane/range and demonstration settings. Inspect and edit those
values for your intended analysis; they are not recommended thresholds or a
claim of biological validity. `loci guide recipe --json` includes the request
schema, examples and parameter-unit guidance. Source-dependent validation
remains authoritative.

```sh
loci execute --project "$LOCI_STUDY" validate_recipe --request @recipe.json
loci execute --project "$LOCI_STUDY" preview_recipe --request @recipe.json --json > preview.json
loci submit --project "$LOCI_STUDY" --request @recipe.json --request-key analysis-001 --run
loci jobs --project "$LOCI_STUDY"
loci results --project "$LOCI_STUDY"
```

Validation resolves defaults and checks source/geometry/resource compatibility.
A preview is not adopted as a result. Submission publishes a durable job and,
with `--run`, executes it. Reusing a request key with the same normalized request
returns the same job; changing that request under the same key is rejected.
Use a new key for an intentional new run. Omitting `--run` leaves a queued job;
`loci run --project "$LOCI_STUDY" --job JOB_ID` executes that exact job.

### Repeat a desktop Components result

Select the original result and open **Results → Details & export → Details →
Analysis details**. **Copy CLI recipe JSON** is available for verified local
CPU Components runs on one native scalar plane at full resolution. Loci
checks the registered source, measured channels, processing parameters,
geometry and numerical runtime again when you copy. **Copy analysis request**
includes the operation name and its request for other callers.

Save the copied JSON as `recipe.json`. If you opened images in a managed
session, choose **Save study…** and set `LOCI_STUDY` to that study directory.
Use the CLI from the same app (`Loci.app/Contents/Resources/bin/loci` on
macOS). With its `bin` directory on your `PATH`, run

```sh
loci execute --project "$LOCI_STUDY" recipe_preflight --request @recipe.json --json
loci submit --project "$LOCI_STUDY" --operation run_recipe --request @recipe.json --request-key "$NEW_KEY" --run --json
```

Set `NEW_KEY` to a fresh identifier for a new, unreviewed result. Reuse it to
retry that same job. Preflight reports the normalized recipe, its hash and
the memory estimate. If you change a measured channel or move to another
app version, return to the original result and check its recipe again.

For operations beyond the recipe route, `loci discover` lists the shared
catalog. `execute` handles supported inspection/validation operations;
`submit --operation NAME --request @request.json --request-key KEY --run`
handles durable tasks. The operation catalog is broader than the starter
recipe guide and does not imply every operation accepts a recipe request.

## Adopt external labels

For standalone μSAM, `loci usam-handoff` exports the selected native plane or Z
range. Use `loci import-labels --handoff-manifest` to preview returned instance
labels against the same saved study. See the [μSAM workflow](EXTERNAL_LABELS.md#offline-standalone-μsam-interchange)
for the full commands and TIFF axis requirements.

In the desktop, select one full native source plane, then use **Analyze →
External labels → Import labels**. Inspect the overlay and measurement channel
before **Import on this plane**. The adopted result opens in **Statistics &
objects**; select an object, locate it, then use **Edit selected object** to
correct that exact ID in a new child revision.

The CLI uses the same checked grant and durable operation:

```sh
loci import-labels --project "$LOCI_STUDY" --path /absolute/path/labels.tif \
  --source SOURCE_ID --source-sha256 SOURCE_SHA256 \
  --selection '{"t":0,"c":0,"z":0,"level":0}' --json > labels-preview.json
```

Large native planes can need more memory than the 512 MiB default. If Loci
reports a minimum and the machine has capacity, choose **Memory allowance** in
**External labels** or pass `--working-bytes 1073741824` for 1 GiB. Repeat
the preview so that the grant matches the chosen allowance.

This creates a preview grant, not an adopted result. Use the exact source ID,
fingerprint and selected zero-based plane from the study. Review the returned
overlay and input metadata, then put the returned `grant_id` and source bindings
in `labels-request.json`:

```json
{
  "source_id": "SOURCE_ID",
  "source_sha256": "SOURCE_SHA256",
  "grant_id": "GRANT_ID_FROM_PREVIEW",
  "alignment": "same-native-yx-grid"
}
```

```sh
loci submit --project "$LOCI_STUDY" --operation labels_import \
  --request @labels-request.json --request-key labels-001 --run
```

Alignment is an explicit declaration by the researcher. Matching dimensions
alone do not establish alignment. This initial profile accepts a single scalar
YX TIFF plane with uint8/uint16/uint32 labels on the complete level-0 source
grid. It preserves sparse IDs and uses the selected raw source channel for
measurement. Background is zero. Optional `producer` fields `name` and `version`
are user-declared; upstream settings and validation remain unknown. See the
[external-label contract](EXTERNAL_LABELS.md) for calibration, memory and input
restrictions. Review/export gates and assistant policy still apply.

## Review, export and cancellation

### Export measurement tables

Select the result, then **Statistics & objects → Export data**. Check the
revisions, groups and purpose. After **Preview data**, open **Prepared package
identity → Copy CLI request** and save the JSON as `request.json`. Run these
commands with the same saved study and an unused destination.

```sh
loci plan-data-export --project "$LOCI_STUDY" --request @request.json > plan.json
loci export-data --project "$LOCI_STUDY" --plan @plan.json --destination "$PWD/exported-data"
```

Keep the plan unchanged. The [data package](SCIENTIFIC_DATA_EXPORT.md)
contains the requested measurements and source identities. Provisional tables
retain the original review states. A changed revision or stale plan requires a
fresh preview.

### Save image layers at full precision

For a continuous prediction, **Details & export → Export → Export OME-TIFF layers…**
writes the input field and each predicted layer to a new folder. The same
operation is available from the local CLI.

```sh
loci export-working-layers --project "$LOCI_STUDY" --result RESULT_ID --revision REVISION_SHA256 --destination "$PWD/image-layers"
```

Use the exact revision from the saved result. The folder contains detector or
RGB data, so choose a private destination outside the study. Signed predictions,
calibration and layer units are preserved. See `methods.md`, `result.json`
and the file hashes in `manifest.json`. Saving a copy leaves the review record
unchanged. Excluded revisions, object tables and labels are outside this
operation. MCP export permissions still apply only to reviewed results.

### Record a decision and export a result bundle

Use the desktop to inspect the image and result before setting review state.
The human CLI can record that deliberate review of an exact revision:

```sh
loci review --project "$LOCI_STUDY" --result RESULT_ID --revision REVISION_SHA256 --disposition reviewed
loci export --project "$LOCI_STUDY" --result RESULT_ID --revision REVISION_SHA256 --destination "$PWD/reviewed-output"
```

Export remains revision-bound, atomic and non-overwriting. The CLI cannot make
an unreviewed revision satisfy the export contract by omitting review fields.
MCP cannot perform human review at all.

`loci cancel --project "$LOCI_STUDY" --job JOB_ID` requests cancellation of a durable
job. Ctrl-C interrupts a foreground command; it is not evidence that an already
published result was undone. Inspect the job afterward. Interrupted execution
retains the engine's failure/cancellation and atomic-publication behavior.

## Output and terminal behavior

- A terminal gets readable summaries; redirected output, including a no-argument
  invocation, gets JSON. Completion script output is the explicit exception above.
  Ordinary `--help` is text; `--json --help` returns a structured help receipt.
- `example` always prints request JSON, ready to save and edit.
- `--json` explicitly selects machine receipts. `--plain` selects readable text
  without terminal control sequences, including when redirected.
- `--no-motion`, `NO_COLOR`, and `TERM=dumb` disable terminal motion and colour.
  The live work indicator means actual work is running; it invents no percentage.
- `loci logo` prints a procedural three-node ASCII identity. `loci logo --animate`
  plays a three-second orbital reveal; `--duration 0.2` through `--duration 8`
  selects a bounded duration. Ctrl-C and SIGTERM restore the cursor. A no-argument
  invocation in a real input/output terminal gets a short 1.05-second welcome
  reveal before the starter workflow. Narrow or short terminals get a static mark.
  Brand motion represents identity, not analysis progress. JSON, plain, redirected,
  no-motion, `NO_COLOR`, dumb-terminal and internal transport modes remain free of
  terminal controls and animation delay.
- Human text escapes control characters in untrusted names. JSON preserves the
  original values and should be parsed as data.
- Use the JSON receipt for complete numerical rows and full provenance. A
  concise terminal summary is not a new analysis or a replacement data export.
  Default text keeps actionable study/source/result/job IDs and states; revision,
  source, membership and query hashes remain in the exact `--json` receipt.
  `population_query` shows metric units, filters, finite/missing counts, sampling
  accounting and up to five returned objects. Statistics and object values use
  six significant digits for display; JSON retains their full precision.
  `population_locate` shows exact zero-based result-grid YX or ZYX indices.
  The interactive mark yields screen space to longer output; Page Up/Down reads
  earlier lines.
- Errors go to stderr. Input errors exit 2; execution failures exit 1; Ctrl-C
  exits 130. `run` and `submit --run` also exit 1 when an existing job is failed,
  cancelled or interrupted, while retaining its receipt on stdout. `job` and
  `jobs` queries exit 0 when they successfully inspect those same states. A
  queued submission is successful submission, not completed analysis.

The existing `loci-research`, `python -m loci_engine.research_cli` and
`loci-engine --cli` interfaces retain their JSON behavior. MCP stdio and bounded
internal child commands bypass all terminal presentation.

The terminal design follows [Command Line Interface Guidelines](https://clig.dev/):
clear help, composable output, purposeful motion and useful errors. The procedural
three-node mark refers to Loci's existing identity and settles into an ASCII
wordmark. The CLI remains composable and does not become an interactive shell.

## Connect an assistant

Use the workbench's **Connect an assistant** panel to create exact local grants.
The static `recipe_guide` tool and `loci://guides/recipes` resource explain the
request format. When explicitly granted, `analysis_context` and `loci://context`
provide paged source/recipe handles and resource limits. They do not browse
ungranted study contents. See [Agent access](AGENT_ACCESS.md) for independent
disclosure categories, revocation and client setup.

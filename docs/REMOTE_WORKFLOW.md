# Durable remote recipe workflow

`research_remote.execute_remote(workbench, operation, request)` is the shared
backend service for GUI and CLI integration. It composes the fixed SSH/scheduler
transport with strict remote-result attachment. It does not expose a shell,
command string, remote path override, runtime installation, arbitrary egress
destination, or generic worker operation.

The operation catalog is available as `REMOTE_OPERATION_CATALOG`:

| Operation | Request | Result |
| --- | --- | --- |
| `profile_save` | Exact private profile fields below | `{profile}` public DTO |
| `profile_list` | `{}` | `{profiles}` public DTO list |
| `profile_test` | `{"alias": string}` | Tested `{profile}` |
| `readiness` | `{"alias": string}` | Root/runtime-ready `{profile}` |
| `run_list` | `{}` | Resumable public `{runs}` list |
| `stage` | Exact authorized run specification below | Durable staged `{run}` |
| `submit` | `{"alias": string, "request_key": hex32}` | Submitted `{run}` |
| `status` | Same alias/key pair | Refreshed `{run}` |
| `logs` | Alias/key, `stderr` boolean, and byte `limit` | Redacted bounded log text |
| `cancel` | Same alias/key pair | Cancel-requested `{run}` |
| `retrieve` | Alias/key plus `"transfer_authorized": true` | Retrieved `{run}` |
| `attach` | Alias/key; optional `local_job_id` | `{run, attachment}` |
| `remove_owned` | Alias/key/hash plus `"cleanup_authorized": true` | Cleanup receipt and `{run}` |

## Run on a saved compute target

The new CPU worker setup below describes the current source. Check the [download status](RELEASE_STATUS.md) for packaged features.

Supported classical and Cellpose analyses and Study batches offer **Run on: This Mac / saved target**. For an existing installation use **Settings → Compute → Add target**. Import a trusted OpenSSH alias and host key, then save the prepared Linux runtime, separate existing input and result workspaces, scheduler and CPU or Single GPU resources. Import reads local configuration. **Check runtime** contacts the target and may create Loci namespaces under approved roots. To install a new CPU runtime instead, follow [Set up a new CPU worker](#set-up-a-new-cpu-worker). Sign in through your site's SSH tools. Models need separate installation.

Targets can be saved for all studies. Connection paths and credential references remain private; secret key bytes are never copied. Selecting a target binds its exact revision and settings to the study. Edits affect future runs; existing runs retain their immutable target snapshot. Forgetting an application target preserves studies and jobs. Application targets and private connection snapshots are excluded from portable archives; imported historical runs cannot reconnect.

Run authorizes the displayed whole-file transfer, execution, retrieval and attachment. The region limits computation, while transport sends the entire registered file. Classical recipes require CPU targets; GPU targets request CUDA for Cellpose with CPU fallback disabled. The exact runtime/model must already be provisioned and model rights remain an explicit declaration. Workflow-graph remote execution remains outside this route.

Job Center records preparation, queue wait, execution, attachment and connection errors. Reopening recovers the same run; bounded polling and backoff resume its authorized lifecycle. Cancellation intent immediately prevents attachment and persists until scheduler confirmation. Closing Loci does not terminate scheduler work. These mechanisms do not establish live-cluster readiness: check the exact deployed runtime and site resources.

For a supported batch with one task per distinct source, the desktop sets
`fieldwise` to true. The plan covers the complete source list, requested
resources **per field** and one scheduler job per field. All reservations
are saved in one transaction before the first transfer. Job Center advances
one field at a time. Repeated-source tasks retain the single-job contract.
A whole workflow graph cannot run on the remote worker.

Each invocation of `remote_analysis_advance` replays one authorized lifecycle
step. For staged work, **Cancel** prevents submission if dispatch has not
started. After an ambiguous submission Loci saves the cancellation first and
reads the existing remote reservation. It will never submit a new job to
cancel an old one. A missing or uncertain scheduler ID can keep the field
unresolved. Check the target and the scheduler before starting another run.
If a result was already committed, cancelling cannot undo it.

## Set up a new CPU worker

Use **Settings → Compute** on Windows x64, macOS or Linux with a working OpenSSH alias. For a centrally maintained installation choose **Add target**. To prepare an environment on an accessible Linux host, choose **Set up a new worker**. Neither path creates accounts, purchases a VM or holds cloud credentials.

On Windows, use the OpenSSH client with a direct alias in
`%USERPROFILE%\.ssh\config` on a fixed local NTFS drive. Save the file as
UTF-8. Your account must own the config, known_hosts and any selected private
key. Loci rejects files that grant access to other ordinary accounts, including
permissions inherited from a shared folder. If import fails, check **Properties
→ Security → Advanced** with your administrator. Keep the files private.
Loci checks the entire file before opening a connection. It rejects
instructions that select external commands, included files, jump hosts or
connection sharing, even under a different alias. If your institution requires
those settings, ask your administrator for a supported route. Keep the site's
key and connection requirements intact.

1. Follow the site's SSH and VPN instructions. Confirm the destination and host key through the site before importing its alias. Loci uses noninteractive OpenSSH with a pinned key. Complete sign-in in the site's normal tools first. Do not put passwords or key contents in Loci.
2. **Import alias** reads local SSH configuration. **Inspect host** connects to read platform, Python, scheduler commands and available filesystem space. These steps do not stage files or schedule work. A detected scheduler does not establish entitlement to any queue.
3. Choose a private workspace, scheduler, approved queue or partition, account if needed, CPU count, RAM and time. Use a persistent filesystem shared by login and compute nodes. Scratch can expire. The displayed free space may exceed your quota. **Direct** is restricted to an explicitly approved standalone VM without detected scheduler tools. Never select it on a login node. Resource requests for batch jobs go to the scheduler. For a standalone VM the researcher is responsible for host capacity and external billing.
4. Get the bundle directory and its manifest SHA-256 from a trusted provider. Verify the digest independently. Choose the directory containing `manifest.json` and the original wheels. The chooser and plan inspection do not upload files. Review the host fingerprint, Python and bundle digests, destination, exact transfer, allocation and storage estimate. A matching hash alone does not establish trust in a new provider.
5. **Approve and install** stages missing software under the selected workspace. Loci installs in a private environment, with no global changes, shell profile edits or package-index downloads on the compute node. The first job starts the worker and decodes a synthetic 64 × 64 uint16 TIFF. Loci checks the input hash, worker version and every histogram bin, then rechecks the installed inventory. A successful receipt establishes this CPU path only. It has no model, GPU or biological validation.
6. Close Settings and return to **Resume setup** to check a job. After lost contact, use **Check setup status** first. An incomplete upload can continue from a verified byte prefix while the approval is current. A submission with uncertain identity cannot automatically submit again. Ask the scheduler operator to reconcile an unresolved reservation before starting a different setup. A saved target changes only when verification and registration commit together.
7. Choose the saved target in **Analyze**. Review the separate image transfer and job plan. A small region may still require the full source. For an already staged file in an approved input root, use the advanced Remote compute tool with the locally registered file and matching size and hash. Never assume images were uploaded during setup.

### Guided download and training workers

The [worker setup guide](TRAIN_AND_ADAPT.md#prepare-a-linux-worker) covers the Windows and Mac catalogs and offline folder routes. Choose the image analysis worker, a CPU training worker or the CUDA 12.6 training worker before preparing a bundle. Training requires CPython 3.13, x86-64 Linux and glibc 2.34 or later. A GPU worker also needs a compatible NVIDIA driver and one allocated GPU. Scheduler requests must match local rules. Loci never creates a billable instance.

The catalog binds the local engine wheel to exact dependency filenames, lengths and digests. After **Download and verify**, check the host and workspace with **Review setup**. A completed download does not create a setup grant, submit a job or transfer data. Pause retains the verified parts. **Clear download** removes the local copy when no pending setup needs it. It leaves remote installs and study images intact.

Installation runs a separate synthetic check. For training this includes optimization on the requested device and a CPU prediction check. After a pass, review the target and transfer in **Cell models → Train**. A setup grant never authorizes study transfer or fitting. See [training and recovery](TRAIN_AND_ADAPT.md#follow-a-run-and-recover) before cancelling a job or cleaning remote storage.

### Keep and retire installations

The selected home or scratch directory contains a private `.loci-compute-v1` folder. The worker slot contains `manifest.json`, `wheels/`, and `runtime/inventory.json` with the installed file inventory. Each setup has a separate job record. Input and output trees are separate. A recheck of the same installation reuses verified files. If a prior installation cannot be matched to an independent pin, Loci leaves it alone and plans a fresh location. Planning includes space for an expanded installation even if the worker might be reusable.

Cancel stops registration. A submitted job may finish and its files may remain. Forgetting a saved target leaves existing study bindings and remote data intact. Before manual retirement, check the scheduler and every study still using the old target. Preserve results, manifests and recovery records. Have the site owner remove only unused, identified Loci files. There is no automatic remote garbage collection.

### Prepare an offline bundle

An administrator needs a reviewed source revision, uv, the engine development environment and permission to share the selected software. This route supports x86-64 Linux, CPython 3.11 through 3.13, venv, ensurepip and glibc 2.28 or 2.34 baselines. Choose a baseline no newer than the host. The base Python must be accessible under the same absolute path on the allocation. The controlled VM and Slurm routes require separate site testing.

From the repository root, the following example builds for CPython 3.13 with glibc 2.34. The output directory must be new.

```sh
out="$(mktemp -d)"
(cd engine && uv build --wheel --out-dir "$out/engine")
engine/.venv/bin/python scripts/build_compute_bundle.py \
  --engine-wheel "$out"/engine/loci_engine-*.whl \
  --python 3.13 --glibc 2.34 --download --output "$out/bundle"
```

With no training option the explicit download selects the core wheels from the frozen engine lock. For the Python 3.13 and glibc 2.34 baseline add `--training cpu` or `--training cu126` for the matching Torch runtime. The builder checks the selected dependency set, filenames, bounds and SHA-256. Substitute `--wheelhouse /path/to/reviewed/wheels` for `--download` to use local original wheels. Give the recipient the bundle directory and send the printed manifest digest separately through a trusted channel. The desktop checks an independent dependency-set pin as well as this digest. For a dependency update, review the full frozen export and each platform set before updating the constants with the aid of `--print-pins`. The local engine wheel is separately bound by the provider's manifest digest. This core bundle does not include optional inference backends or model weights.

### Ask an assistant to perform setup

Choose **Allow assistant setup…** only after reviewing the plan. Confirm and copy the command to a trusted local MCP client configured for stdio. Keep it private. The [setup-only permission](AGENT_ACCESS.md#one-worker-setup) lasts at most 15 minutes. Study grants do not include this permission.

## Set up remote compute and choose resources

For advanced or preinstalled systems, open **Remote compute** and save a pinned SSH profile for an approved compute
host. A working SSH connection alone does not install Loci's worker or configure
its runtime, roots or scheduler. Obtain the scheduler type, allowed queue/account,
resource rules and trusted host-key fingerprint from the site administrator.
Keep private keys outside the app and never disable host-key verification.

Choose the approved runtime containing a compatible Loci worker. A learned-model
run also requires its exact separately provisioned package/checkpoint. Set existing
owned project/output roots and explicitly approved read-only input roots. Choose
**Save cluster profile**, **Test pinned connection**, then **Check worker readiness**.
Readiness may create Loci-owned namespaces under those approved roots.

Before **Stage & transfer**, check the displayed image count, destination, source
scope, settings and rights declaration. Submission, retrieval and cleanup refer
to that exact run. Editing settings does not approve a new request. Keep CPU
fallback disabled when the protocol requires a GPU run.

Application working allowance, scheduler host RAM and accelerator VRAM are
separate limits. A 64 GiB host reservation does not supply 64 GiB VRAM, and two
GPUs do not automatically combine their VRAM for one inference. GPU batch size
is a separate setting. Preserve changes in provenance.

Remote Cellpose has a 2 GiB working limit. Some source reads and each attached
output array have a 512 MiB limit. Raising the local memory allowance only
affects runs on this computer.
A larger scheduler reservation does not bypass these decoder, computation or
attachment bounds. A successful remote calculation must still produce locally
reviewable, source-bound results. Site readiness and scheduler qualification
need checks against the exact deployed worker, not an older runtime receipt.

## Normal analysis on a saved target

In Analyze and supported Study batches, set **Run on** to **This computer** or a saved target.
The initial route supports native classical recipes and the two registered
Cellpose profiles. **Settings → Compute** saves private application-wide targets;
the existing Remote compute tool remains available for advanced setup, manual
lifecycle steps and diagnostics. Use the setup path above for a core CPU worker. Workflow-graph execution
remains separate. Model runs require a prepared target with the exact runtime
and model. Local checkpoint availability does not gate remote Cellpose execution.

The prepared-target path imports one OpenSSH alias and an already trusted host key, then accepts
the prepared runtime, separate existing input/result workspaces, scheduler and
CPU or Single GPU resources. Import reads local SSH configuration only. It does
not connect, accept an unknown host key, install software or transfer images.
**Check runtime** verifies the connection, scheduler and fixed worker contract;
it may create Loci namespaces under the approved roots. The dated check is not
a guarantee of current queue capacity or GPU availability. Key/agent authentication
is supported; password, MFA and interactive sign-in are not implemented in this
setup path.

An existing study target can be saved for all studies. Private connection paths,
trusted host records and credential references stay in the application store;
secret key bytes are never copied. Choosing a target for a run copies its exact
settings into that study, records the application target ID/revision, and binds
the normal transfer plan. A stale target revision is rejected before planning.
Successful settings/resource and runtime-check changes refresh the open study
automatically, preserving its selected target and rights declaration. They apply
to future runs, while existing runs keep their immutable execution snapshot. Forgetting a target removes the Settings
entry and preserves studies and jobs. Application targets are excluded from
portable study archives; normal remote-history redaction still applies.

The Run button authorizes the displayed whole-file source transfer, execution,
retrieval and attachment. The selected image region bounds the analysis, while
the current transport sends the complete registered file. The interface states
this distinction and shows source sizes and requested host resources. GPU targets
request CUDA for Cellpose with CPU fallback disabled. Classical recipes require
a CPU target. Model rights are an explicit operator declaration.

`remote_analysis_plan` accepts an exact project ID, saved alias, hex request key,
native task list (operation, source ID/fingerprint, native request), device,
fallback choice and rights basis. It performs no network write and returns the
canonical request hash, profile hash, source bytes, model identities and plan hash.
`remote_analysis_start` checks that hash and explicit transfer/retrieval/attachment
authority. A single run saves its request before staging and submission.
For a supported batch with one task per distinct source, the desktop sets
`fieldwise` to true. The plan covers the complete source list, requested
resources **per field** and one scheduler job per field. All reservations
are saved in one transaction before the first transfer. Job Center advances
one field at a time. Repeated-source tasks retain the single-job contract.
A whole workflow graph cannot run on the remote worker.

Each invocation of `remote_analysis_advance` replays one authorized lifecycle
step. For staged work, **Cancel** prevents submission if dispatch has not
started. After an ambiguous submission Loci saves the cancellation first and
reads the existing remote reservation. It will never submit a new job to
cancel an old one. A missing or uncertain scheduler ID can keep the field
unresolved. Check the target and the scheduler before starting another run.
If a result was already committed, cancelling cannot undo it.

Job Center shows preparation while a new remote request is being staged, then
saved remote state, queue wait, execution, result attachment and connection errors. While the study is open, automatic runs advance with bounded
polling and connection backoff. Reopening the study recovers the same request key.
Cancellation intent is saved before contacting the scheduler and immediately
prevents result attachment. Job Center continues polling until the scheduler
confirms a terminal outcome, retrying a cancellation whose response was lost.
The analysis then shows Cancelled while retaining the actual remote outcome;
a job that already finished is not described as having been killed. PBS terminal
records with a nonzero exit status are failures, not successful computations.
Closing Loci leaves scheduler execution independent; retrieval resumes when the
study opens again. Normal analyses retain a private, hash-bound snapshot of the
original target, so later profile edits cannot redirect or strand an existing run.
The snapshot is omitted from public payloads and portable archives; imported
historical runs cannot reconnect. Manual runs never acquire automatic transfer
authority merely because they appear in Job Center and retain their original
strict current-profile binding. Status remains available with a detached source disk; attachment
requires the exact source and verifies cancellation at atomic publication.

The packaged worker uses a separate transport process so remote calls do not
block local control or image viewing. Late responses cannot replace another
study's UI. These changes require current packaged and live-cluster qualification;
the earlier qualification records below remain bound to their original builds.

### Check a batch after reconnecting

Open the original study and look in Job Center for the field number and
source name. Leave the study open to continue. Check the connection on an
unresolved field before moving on. A finished count can include cancellations
and failures. Review the actual attached results and report missing fields.
Each returned result, its receipt and its saved completion state commit
together. A portable copy keeps history without the ability to resume.

### One-job packaged CPU recovery check

Use a locally signed macOS package, a prepared PBS Pro CPU target, and a
case-owned evidence directory on a filesystem that supports atomic no-replace
directory publication, such as APFS. Immediately before the run, confirm on the
trusted scheduler that the operator-approved free CPU queue is enabled,
started and has zero charge for this request. Use the site-approved queue
inspection command (for PBS Pro, `qstat -Qf QUEUE`). Record the approval and
queue facts separately from the private target configuration. The case uses
exactly one CPU, 4096 MiB of host RAM, five minutes, zero GPUs and no account
override.

From `desktop/`, set `LOCI_REMOTE_QA_CASE=classical-recovery`. Provide the queue
name from the independent approval in `LOCI_REMOTE_QA_APPROVED_QUEUE` and the
case-owned JSON in `LOCI_REMOTE_QA_CONFIG`. The JSON supplies `profile`,
`runtime.wheel_sha256`, and `source` with `path`, `sha256`, `dataset_url`,
`license` and `official_split`. Use the [BBBC039 training data](https://bbbc.broadinstitute.org/BBBC039)
(CC0) and the exact image SHA-256 pinned in the driver,
`c118bfba48188ad76d17c36135384f7658bf98c4399d97a037b3cd0623ce78ff`.
The driver checks the profile against the approved queue name and resource
caps. Queue availability and charging remain a separate operator check.

Set `LOCI_PACKAGED_APP` to the signed package, `LOCI_QA_SOURCE_COMMIT` to its
source commit, `LOCI_QA_PYTHON` to the oracle Python with NumPy, SciPy and
tifffile, and `LOCI_QA_OUTPUT_ROOT` to the case-owned evidence directory.

```sh
node tests/compute-workbench.qa.mjs
```

The case uses **Settings → Compute**, **Analyze → Run on** and Job Center. It
checks a cold reopen before retrieval, recovery of the same request key,
request hash and scheduler job ID, and review and export of the same attached
result. The operator authorizes the whole-file transfer of the public fixture,
remote execution, retrieval and attachment through the app. The automated
review exercises the exact-revision review gate. The independent oracle
requires 13 components, 3,476 foreground pixels, a foreground sum of
4,413,713 raw counts and equality of every label and all 208 numerical fields.
Scheduler acceptance applies to the exact prepared site and runtime used in
the run. Numerical agreement and simulated review establish engineering
behavior on this fixture.

Resume a stopped attempt with the same approved profile and output root so
the driver retains the saved request and scheduler identity. Keep the profile,
roots, host information and raw receipts private.

### Check field recovery and keyboard navigation

Use the same verified image, private profile, prepared worker, and approved
free CPU queue as above. Set `LOCI_REMOTE_QA_APPROVED_QUEUE` independently of
the profile. From the repository root, set `LOCI_QA_REMOTE_PLATE` to a fresh
absolute directory. The following **submits two CPU jobs** and cancels a
third field before transfer. It sends three related crops through the local
plan, with only the first two transferred. Each crop is a separate TIFF
made from the same training image. Do not count them as biological replicates.

```sh
"$LOCI_QA_PYTHON" scripts/qa/remote_plate.py \
  --resources "$LOCI_PACKAGED_APP/Contents/Resources" \
  --source-commit "$LOCI_QA_SOURCE_COMMIT" \
  --output "$LOCI_QA_REMOTE_PLATE" --submit
```

The driver stops the local worker after submission and after each verified
return. It checks the resumed identities, native labels, raw measurements,
and the saved results and receipts in SQLite. To recover this exact case,
keep the files and arguments and append `--resume`. Do not start a fresh case
to recover an earlier one.

After the case passes, set `LOCI_QA_OUTPUT_ROOT` to a separate private evidence
directory. Run `node desktop/tests/remote-plate-return.qa.mjs` on macOS with
Node 24. The check opens a local copy through a simulated picker and uses
Enter to select each result in Job Center. It checks the active image, result
revision, review status, and absence of a result action for the cancelled
field. It records both source commits so a new desktop can check the previous
return with the identical worker. No new submission is needed.

## Save and test a fixed profile

`profile_save` accepts exactly these fields. Nullable fields must be present with
`null`; `expected_revision` is `0` when creating a profile and the current public
revision when replacing it.

```json
{
  "alias": "compute-cluster",
  "known_host": "compute.example.org",
  "known_hosts_file": "/absolute/private/known_hosts",
  "host_key_sha256": "SHA256:...",
  "runtime_python": "/approved/loci/runtime/bin/python",
  "remote_project_root": "/approved/project/root",
  "remote_output_root": "/approved/output/root",
  "remote_input_roots": ["/approved/read-only/images"],
  "scheduler": "pbspro",
  "scheduler_bin_dir": "/approved/pbs/bin",
  "identity_file": null,
  "queue": "batch",
  "account": null,
  "pbs_gpu_resource": null,
  "allow_direct_compute": false,
  "connect_timeout_seconds": 10,
  "resources": {
    "cpus": 4,
    "memory_mb": 16384,
    "wall_minutes": 60,
    "gpus": 0
  },
  "expected_revision": 0
}
```

The workflow accepts PBS, PBS Pro, or Slurm profiles. It also accepts `direct`
only when the profile sets `allow_direct_compute: true`; this is an explicit
operator declaration that the SSH alias is a standalone compute host approved
for direct execution. Direct profiles cannot include scheduler bin, queue,
account, or PBS resource fields. A profile may reserve GPUs only for a staged
Cellpose task whose requested device is `cuda`; CPU Cellpose and classical-only
requests require `gpus: 0`. Later
operations accept the saved alias and cannot override roots, runtime, scheduler,
queue, account, SSH identity, or resources.

The full profile is a private project document. Public DTOs contain its alias,
scheduler, fixed resources, revision, readiness timestamps, and the pinned
connection receipt. They omit host lookup names and every local or remote path.
`profile_test` verifies the SSH alias destination, pinned known-host fingerprint,
Linux runtime, scheduler, and approved existing roots, including every permitted
input root. `readiness` repeats those
checks, creates only Loci's private namespaces under the two roots, and verifies
the fixed `remote-worker` CLI contract.

## Stage an explicitly authorized run

`stage` accepts one stable 32-character lowercase hexadecimal request key. The
source list contains registered local source IDs. A source can either be
transferred from its registered local file or mapped to an existing file below
one of the saved permitted input roots.
Each task is either the unchanged fixed `run_recipe` contract or the exact
`run_cellpose` contract and must reference a source in that same list. A request
containing only recipes remains `loci.remote-worker-request/v1`; any Cellpose
task selects v2. This preserves byte-level compatibility for existing recipe
runs.

```json
{
  "alias": "compute-cluster",
  "request_key": "0123456789abcdef0123456789abcdef",
  "sources": [{"source_id": "local-source-id-hex32"}],
  "tasks": [{
    "task_id": "task-id-hex32",
    "source_id": "local-source-id-hex32",
    "selection": {
      "x": 0, "y": 0, "width": 1024, "height": 1024,
      "t": 0, "c": 0, "z": 0, "level": 0
    },
    "recipe": {
      "steps": [],
      "segmentation": {"method": "components", "threshold": 100},
      "measurement_channels": [0],
      "gates": [],
      "working_bytes": 268435456
    }
  }],
  "transfer_authority": {
    "approved": true,
    "scope": "remote-run-recipe",
    "destination_alias": "compute-cluster",
    "source_ids": ["local-source-id-hex32"]
  }
}
```

A Cellpose task contains no path, URL, model bytes, installer, or executable
payload. It binds the registered profile, Cellpose package, checkpoint artifact,
SHA-256, byte size, device, fallback policy, settings, measurement channels,
gates, working budget, and operator-declared rights basis:

```json
{
  "task_id": "task-id-hex32",
  "source_id": "local-source-id-hex32",
  "operation": "run_cellpose",
  "selection": {
    "x": 0, "y": 0, "width": 1024, "height": 1024,
    "t": 0, "c": 0, "z": 0, "level": 0
  },
  "cellpose": {
    "profile_id": "cellpose-sam-v2",
    "package_version": "4.2.1.1",
    "artifact_id": "cpsam_v2",
    "model_sha256": "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667",
    "model_size_bytes": 1233586851,
    "requested_device": "cuda",
    "allow_cpu_fallback": false,
    "rights_basis": "noncommercial-research",
    "settings": {
      "max_edge_px": 1000, "diameter_px": 0.0,
      "flow_threshold": 0.4, "cellprob_threshold": 0.0,
      "min_size_px": 15, "max_size_fraction": 0.4,
      "niter": 250, "batch_size": 8, "resample": true,
      "augment": false, "tile_overlap": 0.1, "normalize": true,
      "percentile_low": 1.0, "percentile_high": 99.0,
      "tile_norm_blocksize": 0, "sharpen_radius": 0.0,
      "smooth_radius": 0.0, "invert": false, "device": "cuda"
    },
    "measurement_channels": [0],
    "gates": [],
    "working_bytes": 268435456
  }
}
```

The only accepted rights declarations are `noncommercial-research` and
`written-commercial-clearance`. Loci records the declaration but does not treat
it as independently verified legal clearance. The checkpoint must already be
installed in the remote runtime's managed Cellpose store. The worker verifies
the exact registered package version, checkpoint size, and checkpoint SHA-256
before inference; it never downloads or stages a model. `requested_device` is
limited to `cpu` or `cuda` and must equal `settings.device`. CUDA requires at
least one scheduler GPU. When `allow_cpu_fallback` is false, a CUDA failure or
any other device fallback aborts before result publication. An authorized
fallback is recorded with the requested device, resolved device, reason, memory
preflight, Python and Torch versions, CUDA runtime, and cuDNN identity.

An existing remote file uses a root index rather than a caller-selected absolute
path. The mapping must repeat the registered source's exact SHA-256 and byte size:

```json
{
  "source_id": "local-source-id-hex32",
  "remote_input": {
    "root_index": 0,
    "relative_path": "cohort/image.ome.tif",
    "source_sha256": "registered-source-sha256",
    "size_bytes": 123456
  }
}
```

The worker requires the saved root to resolve as a plain directory, traverses
each relative component without links, rejects overlap with either managed run
root, and rehashes the file before use. The mapping contributes to the canonical
request hash. Cleanup never touches a permitted input root.

The authority source list must exactly equal the ordered staged source list.
Loci revalidates each local full-file fingerprint, resolves each selection and
recipe or Cellpose contract locally, derives conservative remote filenames, and rejects medical,
OME-Zarr, reference-image, source-path, or resource overrides. Limits are 1,000
sources and 1,000 tasks at this service boundary, 1–16 arrays per attached task,
512 MiB per array, and the saved profile's memory policy per task.
The public run records the fixed transfer scope and authorization timestamp.

Before any remote reservation or transfer, Loci persists a private run document
containing the exact canonical `RemoteWorkerRequest` bytes as base64 and their
SHA-256. The public run DTO exposes the hash, never the bytes or resolved output
root. It also exposes the saved profile revision and profile SHA-256 bound to the
run. Later network operations fail closed if that profile changes; an operator
must restore or explicitly reconcile the profile instead of silently moving an
in-flight run to other roots or a different runtime. Identical retries compare
the complete reconstructed bytes. Reusing the key
with any different profile, project, source, task, selection, recipe, resource,
or output-root binding is rejected.

Staging reconnects through a newly host-verified client, checks the fixed worker
runtime, reserves the two marked run namespaces, transfers only the authorized
source files, then stages the exact request and fixed scheduler script. A failed
or interrupted attempt remains `prepared`; retrying the identical request safely
replays idempotent transport steps.

## Submit, recover, inspect, and cancel

`submit` reconstructs `RemoteRequest` only from the persisted bytes and identity.
The transport's remote `submit.json` makes the request key idempotent. If the
scheduler accepted work but the response was lost, the local record stays
`staged`; retrying the same alias and key reads the same remote submission and
recovers its job ID without another scheduler submission. Any returned request,
hash, or scheduler mismatch fails without advancing durable state.

`status`, `logs`, and `cancel` use only that persisted remote job identity. Direct
status reports success only after the process exits with a verified output
manifest; an exited process without one is failed with a bounded diagnostic.
`logs` reads at most 64 KiB from an owned stdout or stderr file and redacts saved
remote paths before returning renderer-safe text. Cancellation
sets `cancel_requested` locally after the fixed scheduler cancellation succeeds.
Cancelled runs cannot retrieve or attach results. The service accepts bounded
status detail from `RemoteJobStatus` up to 4,096 encoded bytes; it does not expose
a remote log or command reader.

## Retrieve and attach

`retrieve` requires a fresh explicit `transfer_authorized: true`. The destination
is always the private project cache `.remote-results/<request_key>` and cannot be
supplied by a caller. The transport verifies the remote ownership marker and
manifest before and after transfer; the service then rechecks every local file.
The successful authorization time is retained in the run DTO.
If a process stopped after successful transfer but before recording it, an exact
manifest-matching cache is adopted on retry. Any linked, extra, missing, changed,
or mismatched cached entry is rejected.

`attach` reconstructs the verified output manifest and exact original request
bytes from the run document, maps each remote request source back to its same
registered local source ID, and invokes `attach_remote_results`. The strict
attachment checks, measurement reconstruction, atomic SQLite publication,
unreviewed state, and retry semantics are documented in
[`REMOTE_RESULTS.md`](REMOTE_RESULTS.md). An optional local running job ID may be
bound to the same atomic result publication.

The public run state progresses through `prepared`, `staged`, `submitted`, remote
status states, `finished`, `retrieved`, `attached`, and `cleaned`; cancellation records
`cancel_requested`. Profile and run documents use optimistic revisions, so two
processes cannot silently overwrite one another.

## Remove verified owned run data

`remove_owned` requires the exact request SHA-256 and fresh
`cleanup_authorized: true`. It is unavailable until retrieval and attachment are
both present and reverified locally. Before deletion, Loci fetches the remote
manifest again and durably records cleanup preparation. The fixed transport then
checks the saved submission's scheduler, job ID, request key, request hash, and
both ownership markers. It writes an identity-bound tombstone under the fixed
`.loci-cleanups` namespace before removing exactly the staging and output run
directories. A retry after a lost response resumes from that tombstone and can
never accept absence alone as proof of ownership. The final public receipt keeps
the request, scheduler, server job, state, and count of removed owned roots;
remote paths stay private. Attached local results and the verified local archive
remain intact.

## Current boundaries

- Only registered plain native files and the fixed `run_recipe` and
  `run_cellpose` operations are supported. Cellpose is one 2D selected plane;
  the fixed profiles are `cellpose-sam-v2` and website-compatible
  `cellpose-sam`. Existing remote input mapping is limited to a plain file below a
  saved root. Tree-backed OME-Zarr, DICOM series, and external reference images
  need separate manifested transfer contracts.
- The workflow does not provision a runtime, checkpoint, or scientific method.
  A compatible runtime and exact rights-cleared checkpoint must already exist at
  the approved path and managed model location.
- Network interruption recovery relies on the remote ownership markers,
  content hashes, and idempotent submission record. Scheduler/site outages still
  require an operator to restore connectivity before retry.
- Retrieval and structural/measurement verification do not establish biological
  validity, clinical performance, or independence of tiles, planes, or patches.

## Experimental policy-bound agent continuation

The opt-in v2 agent policy can continue exactly one **human-prestaged classical**
run through opaque-grant submit/status/cancel/retrieve/attach tools. The human
retains profile setup, staging/source-transfer approval, exact recipe/runtime
selection and local review. PBS/PBS Pro/Slurm and zero GPUs are required; Cellpose,
M6, direct compute, logs, cleanup, provisioning and arbitrary paths remain outside
this bridge. A separate explicit retrieval grant authorizes output transfer.

Use the read-only human `remote-grant` CLI helper and the existing policy writer
as described in [AGENT_ACCESS.md](AGENT_ACCESS.md#experimental-v2-one-human-prestaged-classical-remote-run).
Scheduler resources and original request/profile/source/task identities are
pinned in that grant and independently rechecked on every operation. Retrieval
and strict attachment run in bounded supervised children, with private staging
and transaction publication guards. Refetched manifests must exactly match the
admitted aggregate output budget; a fixed POSIX helper caps each incoming
artifact write at its admitted size, including a file growing during transfer.
This is an artifact byte limit, not a limit on SSH protocol/network overhead;
unsupported hosts refuse bounded transfer. Pending local children reserve
capacity immediately, and a requested scheduler cancellation retains its
reservation until status confirms a terminal state. Poll `remote_status` for child completion;
only an actual separate human review enables exact revision export. Revocation
requests cancellation only for an exact service-owned job using its original
profile snapshot; failure remains unconfirmed, and no remote cleanup is implied.
Existing human remote callers and v1 agent policies retain their behavior.

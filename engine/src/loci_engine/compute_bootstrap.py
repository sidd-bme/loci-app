"""Fixed, stdlib-only SSH programs for the offline worker setup protocol.

Control data is passed separately as JSON. Only installation and numerical
verification run in the allocation. The login host handles file and queue I/O.
"""

PROBE = r"""
import hashlib, importlib.util, json, os, platform, pwd, shutil, sys
from pathlib import Path

if sys.platform != "linux":
    sys.exit(2)
base = Path(sys.executable).resolve(strict=True)
with base.open("rb") as f:
    fingerprint = hashlib.file_digest(f, "sha256").hexdigest()
user = pwd.getpwuid(os.getuid())
work = {}
for key, path in [
    ("home", Path.home()),
    ("scratch", Path("/scratch") / user.pw_name),
    ("scratch", Path("/scratch/users") / user.pw_name),
]:
    try:
        path = path.resolve(strict=True)
        if (
            key not in work
            and path.is_dir()
            and path.stat().st_uid == os.getuid()
            and os.access(path, os.W_OK)
        ):
            work[key] = [str(path), shutil.disk_usage(path).free]
    except OSError:
        pass
bins = {}
for key, tools in [
    ("pbspro", ("qsub", "qstat", "qdel")),
    ("slurm", ("sbatch", "squeue", "scancel", "sinfo")),
]:
    locations = [shutil.which(binary) for binary in tools]
    if all(locations) and len(set(map(os.path.dirname, locations))) == 1:
        bins[key] = os.path.dirname(locations[0])
libc = os.confstr("CS_GNU_LIBC_VERSION").split()
if libc[0] != "glibc":
    sys.exit(3)
print(
    json.dumps(
        dict(
            arch=platform.machine(),
            python="%d.%d" % sys.version_info[:2],
            base=str(base),
            python_sha256=fingerprint,
            glibc=libc[1],
            bins=bins,
            work=work,
            uid=os.getuid(),
            has_venv=all(
                importlib.util.find_spec(m) is not None for m in ("venv", "ensurepip")
            ),
            has_apptainer=bool(shutil.which("apptainer")),
        )
    )
)
"""

_PRIVATE = r"""
import fcntl, hashlib, json, os, re, stat, sys, shutil
from pathlib import Path

os.umask(0o077)
cfg = json.loads(sys.argv[1])


def require(value):
    if not value:
        sys.exit(43)


def folder(path, create=False, private=True):
    if create:
        path.mkdir(mode=0o700, exist_ok=True)
    st = path.lstat()
    require(
        path.resolve(strict=True) == path
        and stat.S_ISDIR(st.st_mode)
        and st.st_uid == os.getuid()
        and (not private or not st.st_mode & 0o077)
    )


def regular(path, limit):
    st = path.lstat()
    require(
        stat.S_ISREG(st.st_mode)
        and st.st_nlink == 1
        and st.st_uid == os.getuid()
        and st.st_size <= limit
        and not st.st_mode & 0o077
    )
    return st.st_size


def read(path, limit):
    size = regular(path, limit)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as f:
        raw = f.read(limit + 1)
    require(len(raw) == size)
    return raw


def sha(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def lock(path, write):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    fcntl.flock(fd, (fcntl.LOCK_EX if write else fcntl.LOCK_SH) | fcntl.LOCK_NB)
    return fd


def atomic(path, raw):
    tmp = path.with_name("." + path.name + ".tmp")
    with tmp.open("xb") as out:
        out.write(raw)
        out.flush()
        os.fsync(out.fileno())
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    os.fsync(fd)
    os.close(fd)


require(
    os.getuid() == cfg["uid"]
    and Path(sys.executable).resolve() == Path(cfg["base"])
    and sha(cfg["base"]) == cfg["python_sha256"]
)


def digest(value):
    return isinstance(value, str) and re.fullmatch("[a-f0-9]{64}", value)


require(digest(cfg["slot"]) and re.fullmatch("[a-f0-9]{32}", cfg["id"]))
workspace = Path(cfg["workspace"])
folder(workspace, private=False)
home = workspace / ".loci-compute-v1"
root = home / cfg["slot"]
job = home / ("job-" + cfg["id"])
parts = home / ("parts-" + cfg["slot"])
"""

# Partial files are content addressed and never made visible to pip. A resume
# compares the prefix hash with the locally reviewed wheel before sending more.
FILES = (
    _PRIVATE
    + r"""
write = cfg["mode"] == "upload"
wheels = root / "wheels"
for path in [home, root, wheels, parts]:
    if write or os.path.lexists(path):
        folder(path, write)
if root.exists():
    guard = lock(root, write)


def location(rec):
    name = rec["name"]
    require(
        digest(rec["sha256"])
        and 0 < rec["size"] <= (896 if cfg.get("training") in ("cpu", "cu126") else 128) << 20
        and Path(name).name == name
        and (name == "manifest.json" or name.endswith(".whl"))
    )
    return (root if name == "manifest.json" else wheels) / name, parts / rec["sha256"]


def present(rec):
    path, partial = location(rec)
    if os.path.lexists(path):
        require(
            regular(path, rec["size"]) == rec["size"] and sha(path) == rec["sha256"]
        )
        return [rec["size"], rec["sha256"]]
    if os.path.lexists(partial):
        return [regular(partial, rec["size"]), sha(partial)]
    return [0, None]


if write:
    require(shutil.disk_usage(workspace).free >= cfg["required"])
    for rec, offset, prefix, count in cfg["chunks"]:
        path, partial = location(rec)
        require(present(rec) == [offset, prefix] and 0 < count <= rec["size"] - offset)
        fd = os.open(
            partial, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600
        )
        with os.fdopen(fd, "ab") as out:
            while count:
                block = sys.stdin.buffer.read(min(count, 1024 * 1024))
                require(block)
                out.write(block)
                count -= len(block)
            out.flush()
            os.fsync(out.fileno())
        if regular(partial, rec["size"]) == rec["size"]:
            require(sha(partial) == rec["sha256"] and not os.path.lexists(path))
            os.replace(partial, path)
    require(not sys.stdin.buffer.read(1))
    print('{"ok": true}')
else:
    if cfg.get("inspect_slot"):
        # Never adopt a remote ledger when the independent local pin is gone.
        skip = root.exists() and any(
            f.name not in ({"wheels", "manifest.json", "runtime"} if cfg["pinned"]
                           else {"wheels", "manifest.json"})
            for f in root.iterdir()
        )
        print(json.dumps(dict(offsets=None if skip else [present(r) for r in cfg["records"]])))
    else:
        print(json.dumps([present(r) for r in cfg["records"]]))
"""
)

# The job is a one-shot reservation even if the submit program exits without
# returning its id. Status never invokes a scheduler submit command.
JOB = (
    _PRIVATE
    + r"""
import subprocess

submit = cfg["mode"] == "submit"
folder(home)
folder(root)
folder(job, submit)
guard = lock(job, submit)
identity = job / "identity.json"
reservation = job / "reservation"
receipt = job / "receipt.json"
started = job / "started"
scheduler = cfg["scheduler"]
if submit and not os.path.lexists(reservation):
    require(not any(job.iterdir()) and digest(cfg["plan_sha256"]))
    script = sys.stdin.buffer.read(98305)
    require(
        len(script) <= 98304
        and hashlib.sha256(script).hexdigest() == cfg["script_sha256"]
    )
    if cfg.get("records"):
        upload_guard = lock(root, True)
        folder(parts)
        folder(root / "wheels")
        for rec in cfg["records"]:
            name = rec["name"]
            require(
                digest(rec["sha256"])
                and Path(name).name == name
                and (name == "manifest.json" or name.endswith(".whl"))
            )
            target = (root if name == "manifest.json" else root / "wheels") / name
            if not os.path.lexists(target):
                partial = parts / rec["sha256"]
                require(
                    regular(partial, rec["size"]) == rec["size"]
                    and sha(partial) == rec["sha256"]
                )
                os.replace(partial, target)
            else:
                require(
                    regular(target, rec["size"]) == rec["size"]
                    and sha(target) == rec["sha256"]
                )
        os.close(upload_guard)
    for side in ["inputs", "outputs"]:
        folder(home / side, True)
        folder(home / side / ".loci-runs", True)
    folder(home / "inputs" / ".loci-cleanups", True)
    atomic(reservation, cfg["plan_sha256"].encode())
    script_path = job / "install.sh"
    atomic(script_path, script)
    if scheduler == "direct":
        proc = subprocess.Popen(
            ["/bin/sh", str(script_path)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            cwd=job,
            start_new_session=True,
        )
        value = str(proc.pid)
    else:
        try:
            response = subprocess.run(
                cfg["submit"] + [str(script_path)],
                cwd=job,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=45,
            )
            value = response.stdout.decode("ascii").strip()
            if response.returncode or len(value) > 160:
                value = ""
            elif scheduler == "slurm":
                value = value.split(";")[0]
        except (OSError, subprocess.TimeoutExpired, UnicodeError):
            value = ""
    if value:
        atomic(
            identity,
            json.dumps(dict(job_id=value, plan_sha256=cfg["plan_sha256"])).encode(),
        )
require(read(reservation, 64).decode() == cfg["plan_sha256"])
info = {"job_id": None, "plan_sha256": cfg["plan_sha256"]}
if os.path.lexists(identity):
    info = json.loads(read(identity, 512))
require(info["plan_sha256"] == cfg["plan_sha256"])
if os.path.lexists(receipt):
    info["receipt"] = json.loads(read(receipt, 4096))
    info["state"] = "complete"
elif os.path.lexists(started):
    require(read(started, 1) == b"1")
    info["state"] = "running"
elif info["job_id"]:
    info["state"] = "queued"
else:
    info["state"] = "unknown"
def active_state():
    job_id = info["job_id"]
    try:
        if scheduler == "direct":
            require(re.fullmatch("[1-9][0-9]{0,9}", job_id))
            args = Path("/proc", job_id, "cmdline").read_bytes().split(b"\0")
            return "running" if any(cfg["id"].encode() in arg for arg in args) else "unknown"
        require(re.fullmatch(r"[0-9][a-zA-Z0-9_.-]{0,127}", job_id))
        bindir = cfg["binary"]
        if scheduler == "slurm":
            cmd = [bindir+"/squeue","-h","-j", job_id, "-o","%T"]
        else:
            cmd = [bindir+"/qstat","-f",job_id]
        reply = subprocess.run(cmd, timeout=12, stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        if reply.returncode or len(reply.stdout) > 262144:
            return "unknown"
        raw = reply.stdout.decode("ascii", errors="replace")
        if scheduler == "slurm":
            code = raw.strip()
        else:
            matched = re.search(r"\bjob_state\s*=\s*([A-Z])\b",raw)
            code = matched[1] if matched else ""
        if code in {"R","E","RUNNING","COMPLETING"}:
            return "running"
        if code in {"H","Q","W","PENDING","CONFIGURING"}:
            return "queued"
    except (OSError, subprocess.TimeoutExpired):
        pass
    return "unknown"

if (not submit and "binary" in cfg and info["job_id"]
        and info["state"] in {"queued","running"}):
    info["state"]=active_state()
print(json.dumps(info))
"""
)

# No study path or remote string is evaluated as Python. This driver runs in the
# scheduler allocation and calls the installed worker over its actual JSON lines.
NUMERICAL_CHECK = r"""
import json, subprocess, sys, tempfile, hashlib
from pathlib import Path
import numpy as np, tifffile

with tempfile.TemporaryDirectory(dir=".") as tmp:
    p = Path(tmp).resolve() / "two-regions.tif"
    img = np.zeros((64, 64), dtype=np.uint16)
    img[5:12, 18:25] = 200
    img[40:44, 40:52] = 1000
    tifffile.imwrite(p, img)
    digest = hashlib.sha256(p.read_bytes()).hexdigest()
    commands = [
        dict(id=1, method="health"),
        dict(id=2, method="inspect", params=dict(path=str(p), expected_sha256=digest)),
    ]
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-m", "loci_engine.worker"],
        input="".join(json.dumps(c) + "\n" for c in commands),
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=60,
        check=True,
    )
    health, reply = [json.loads(s) for s in result.stdout.splitlines()]
    data = reply["result"]
    source = data["source"]
    bins = data["display_statistics"]["histogram_bins"]
    if (
        health
        != {"id": 1, "result": {"status": "ready", "engine_version": sys.argv[1]}}
        or reply["id"] != 2
        or data["engine_version"] != sys.argv[1]
        or source["sha256"] != digest
        or (source["width"], source["height"], source["dtype"]) != (64, 64, "uint16")
        or len(bins) != 96
        or [(i, n) for i, n in enumerate(bins) if n] != [(0, 3999), (19, 49), (95, 48)]
    ):
        sys.exit(53)
    smoke = dict(device="cpu", shape=[64, 64], histogram=bins)
    if len(sys.argv) == 3:
        import torch
        from loci_engine.training_network import CellNetwork
        from loci_engine.training_graph import create_session

        profile = sys.argv[2]
        device = "cuda" if profile == "cu126" else "cpu"
        if profile not in ("cpu", "cu126") or torch.__version__ != "2.13.0+" + profile:
            sys.exit(54)
        if device == "cuda" and (torch.version.cuda != "12.6" or not torch.cuda.is_available()):
            sys.exit(55)
        torch.manual_seed(37)
        torch.set_num_threads(1)
        model = CellNetwork("compact").to(device)
        value = torch.from_numpy(img.astype(np.float32).reshape(1,1,64,64)/1000).to(device)
        optimizer = torch.optim.AdamW(model.parameters(), lr=0.001)
        before = model.head[-1].weight.detach().clone()
        loss = model(value).square().mean()
        loss.backward()
        if not bool(torch.isfinite(loss)) or not all(
            p.grad is not None and bool(torch.isfinite(p.grad).all()) for p in model.parameters()
        ):
            sys.exit(56)
        optimizer.step()
        if torch.equal(before, model.head[-1].weight.detach()):
            sys.exit(57)
        model = model.cpu().eval()
        reference = model(value.cpu()).detach().numpy()
        session = create_session("compact", {k:x.numpy() for k,x in model.state_dict().items()},
                                 patch_size=64)
        actual = session.run(["logits"], {"image":value.cpu().numpy()})[0]
        if not (np.isfinite(actual).all() and np.allclose(
                actual, reference, rtol=5e-4, atol=5e-5)):
            sys.exit(58)
        smoke.update(training=profile, optimizer="adamw", target=device, cpu_parity=True)
    print(json.dumps(smoke))
"""

ALLOCATED = (
    _PRIVATE
    + r"""
import subprocess

folder(home)
folder(job)
folder(root)
os.chdir(job)
answer = dict(plan_sha256=cfg["plan_sha256"], ok=False)
try:
    if cfg["scheduler"] in ("pbs", "pbspro"):
        require(os.environ.get("PBS_JOBID"))
    if cfg["scheduler"] == "slurm":
        require(os.environ.get("SLURM_JOB_ID"))
    atomic(job / "started", b"1")
    env = dict(
        HOME=os.environ["HOME"],
        PATH="/usr/bin:/bin",
        LANG="C.UTF-8",
        TMPDIR=str(job),
        OMP_NUM_THREADS="1",
        OPENBLAS_NUM_THREADS="1",
        MKL_NUM_THREADS="1",
        CUDA_VISIBLE_DEVICES="",
    )

    def execute(python, code, args, timeout):
        with subprocess.Popen(
            [str(python), "-I", "-B", "-c", code, *args],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        ) as child:
            try:
                output, _ = child.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                # The installer traps TERM, stops its pip process group and removes its
                # private staging directory. Use part of the reserved final minute for
                # cleanup only. A late result must never count as a successful setup.
                if answer["stage"] == "install":
                    child.terminate()
                    try:
                        child.wait(timeout=20)
                    except subprocess.TimeoutExpired:
                        pass
                raise
            finally:
                if child.poll() is None:
                    child.kill()
        require(child.returncode == 0 and len(output) <= 4096)
        return json.loads(output)

    answer["stage"] = "install"
    installed = execute(
        cfg["base"],
        INSTALL,
        [str(root), cfg["bundle_sha256"], cfg["python_sha256"]],
        cfg["timeout"],
    )
    require(
        not installed["reused"]
        or installed["runtime_sha256"] == cfg["approved_runtime"]
    )
    answer["stage"] = "check"
    args = [cfg["engine_version"]]
    training = cfg.get("training")
    if training:
        require(training in ("cpu", "cu126"))
        args.append(training)
        # Preserve scheduler device isolation. An explicitly empty set must
        # never be reinterpreted as permission to use all physical GPUs.
        if training == "cu126":
            if "CUDA_VISIBLE_DEVICES" in os.environ:
                env["CUDA_VISIBLE_DEVICES"] = os.environ["CUDA_VISIBLE_DEVICES"]
            else:
                del env["CUDA_VISIBLE_DEVICES"]
        env["HOME"] = str(job)
        env["XDG_CACHE_HOME"] = str(job)
    smoke = execute(root / "runtime/bin/python", CHECK, args, 180 if training else 90)
    answer.update(ok=True, installed=installed, smoke=smoke)
except subprocess.TimeoutExpired:
    # Return a bounded reason, never the command, output or remote path.
    answer["timed_out"] = True
    sys.exit(1)
finally:
    atomic(job / "receipt.json", json.dumps(answer).encode())
"""
)

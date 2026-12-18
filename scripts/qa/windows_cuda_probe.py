"""Check a reproduced CUDA site on synthetic tensors and a fixed public microscopy field.

The supervising process verifies the complete install before and after execution.
A fresh child gets only the isolated standard library, the verified wheel tree
and this checkout. It must demonstrate real CUDA kernels for every requested test.
"""

import argparse
import json
import re
import tempfile
from pathlib import Path

BOOT = """import runpy,sys
site,engine,script=sys.argv[1:4]
sys.path.extend([site,engine])
sys.argv=sys.argv[3:]
"""
PROBE = (
    BOOT
    + """ns=runpy.run_path(script)
sys.addaudithook(ns['_offline'])
ns['_probe'](sys.argv[1])
"""
)


def _offline(event, _args):
    if event in {"socket.connect", "socket.getaddrinfo"}:
        raise PermissionError("No network access during accelerator verification.")


def _onnx():
    import numpy as np
    import onnx
    import onnxruntime as ort
    from onnx import TensorProto as tp
    from onnx import helper as oh

    ort.disable_telemetry_events()
    if ort.__version__ != "1.29.0" or "CUDAExecutionProvider" not in ort.get_available_providers():
        raise RuntimeError("The pinned CUDA provider is absent")
    shape = [64, 64]
    graph = oh.make_graph(
        [oh.make_node("MatMul", ["x", "y"], ["z"])],
        "check",
        [oh.make_tensor_value_info(k, tp.FLOAT, shape) for k in ("x", "y")],
        [oh.make_tensor_value_info("z", tp.FLOAT, shape)],
    )
    model = oh.make_model(graph, opset_imports=[oh.make_opsetid("", 18)], ir_version=9)
    onnx.checker.check_model(model)
    options = ort.SessionOptions()
    options.add_session_config_entry("session.disable_cpu_ep_fallback", "1")
    options.enable_profiling = True
    session = ort.InferenceSession(
        model.SerializeToString(), sess_options=options, providers=["CUDAExecutionProvider"]
    )
    session.disable_fallback()
    values = np.arange(4096, dtype=np.float32).reshape(shape) % 13 - 6
    data = {"x": values, "y": np.ascontiguousarray(values.T)}
    out = session.run(None, data)[0]
    np.testing.assert_array_equal(out, data["x"] @ data["y"])
    profile = json.loads(Path(session.end_profiling()).read_text("utf8"))
    providers = {
        item["args"]["provider"]
        for item in profile
        if item.get("args", {}).get("op_name") == "MatMul" and item["args"].get("provider")
    }
    if providers != {"CUDAExecutionProvider"}:
        raise RuntimeError("Expected a CUDA MatMul node in the kernel trace")
    return {"ort": ort.__version__, "MatMul": sorted(providers), "exact_elements": out.size}


def _probe(mode):
    # Preload only DLLs from the locked PyTorch wheel, before ORT creates a session.
    import torch
    import torchvision

    if (torch.__version__, torchvision.__version__, torch.version.cuda) != (
        "2.13.0+cu130",
        "0.28.0+cu130",
        "13.0",
    ) or not torch.cuda.is_available():
        raise RuntimeError("Expected the CUDA 13.0 Torch pair and a working graphics driver")
    props = torch.cuda.get_device_properties(0)
    receipt = {
        "torch": str(torch.__version__),
        "torchvision": str(torchvision.__version__),
        "cuda": torch.version.cuda,
        "cudnn": torch.backends.cudnn.version(),
        "gpu": props.name,
        "capability": [props.major, props.minor],
        "total_bytes": props.total_memory,
        "free_bytes": torch.cuda.mem_get_info()[0],
    }
    if mode == "onnx":
        receipt.update(_onnx())
    else:
        x = (torch.arange(1024, device="cuda", dtype=torch.float32) % 13).reshape(1, 1, 32, 32)
        weight = torch.ones((1, 1, 3, 3), device="cuda", requires_grad=True)
        y = torch.nn.functional.conv2d(x, weight)
        y.sum().backward()
        expected = x.cpu().unfold(2, 3, 1).unfold(3, 3, 1)
        if not y.is_cuda or not weight.grad.is_cuda:
            raise RuntimeError("Convolution or gradient left the requested device")
        torch.testing.assert_close(y.cpu(), expected.sum((-1, -2)), rtol=0, atol=0)
        torch.testing.assert_close(weight.grad.cpu(), expected.sum((2, 3)), rtol=0, atol=0)
        kept = torchvision.ops.nms(
            torch.tensor([[0.0, 0.0, 3.0, 3.0], [0.0, 0.0, 3.0, 3.0]], device="cuda"),
            torch.tensor([0.2, 0.7], device="cuda"),
            0.5,
        )
        if not kept.is_cuda or kept.tolist() != [1]:
            raise RuntimeError("CUDA torchvision operator mismatch")
        torch.cuda.synchronize()
        receipt.update(exact_conv_pixels=y.numel(), exact_gradient_elements=weight.numel(), nms=[1])
    print(json.dumps(receipt, allow_nan=False))


def _task_args(mode, site, assets, output, precision):
    script = Path(__file__).resolve()
    engine = script.parents[2] / "engine" / "src"
    executable = site / "python" / "python.exe"
    cmd = [str(executable), "-I", "-B", "-S", "-X", "utf8", "-c"]
    if mode in {"torch", "onnx"}:
        return cmd + [PROBE, str(site / "site"), str(engine), str(script), mode]
    model = {"cpsam": "cellpose-sam", "cpsam_v2": "cellpose-sam-v2"}[mode]
    if not assets or not assets.is_absolute():
        raise ValueError("The public field and checkpoints require an absolute folder")
    return cmd + [
        BOOT + "runpy.run_path(script,run_name='__main__')",
        str(site / "site"),
        str(engine),
        str(script.with_name("cellpose_device_profile.py")),
        str(assets / "bbbc034.ome.tif"),
        str(assets / mode),
        str(output / (mode + "-" + precision)),
        "--profile",
        model,
        "--device",
        "cuda",
        "--precision",
        precision,
        "--threads",
        "2",
        "--repeat",
        "3",
    ]


def main():
    from loci_engine import runtime_windows as runtime
    from loci_engine.remote_compute_windows import (
        MAX_JOB_MEMORY_BYTES,
        WindowsProcessJob,
        run_windows_subprocess,
    )

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path, help="The reproduced cuda/env root")
    parser.add_argument("output", type=Path)
    parser.add_argument("--site-sha256", required=True, help="Independently reproduced tree digest")
    parser.add_argument("--assets", type=Path)
    parser.add_argument("--precision", choices=("float32", "bfloat16"), default="float32")
    parser.add_argument("--test", choices=("torch", "onnx", "cpsam", "cpsam_v2"), action="append")
    args = parser.parse_args()
    if (
        not runtime.supported()
        or not args.site.is_absolute()
        or not args.output.is_absolute()
        or not re.fullmatch("[a-f0-9]{64}", args.site_sha256)
    ):
        parser.error("Select a local Windows x64 site, verified digest and new output directory")

    def verify():
        if runtime.inspect_environment(args.site, cuda=True) != args.site_sha256:
            raise ValueError("CUDA installation differs from the approved reference")

    verify()
    args.output.mkdir(mode=0o700)
    failed = []
    try:
        for mode in args.test or ("torch", "onnx"):
            command = _task_args(mode, args.site, args.assets, args.output, args.precision)
            with tempfile.TemporaryDirectory(dir=args.output) as tmp:
                work = Path(tmp)
                env = {
                    **runtime._environment(work),
                    "CUBLAS_WORKSPACE_CONFIG": ":4096:8",
                    "CUDA_CACHE_DISABLE": "1",
                    "ORT_DISABLE_TELEMETRY": "1",
                    "HF_HUB_OFFLINE": "1",
                    "OMP_NUM_THREADS": "2",
                }
                code, stdout, stderr = run_windows_subprocess(
                    command,
                    cwd=work,
                    executable_resolver=lambda path: path,
                    environ=env,
                    job_factory=lambda: WindowsProcessJob(
                        memory_bytes=MAX_JOB_MEMORY_BYTES, cpu_seconds=1200
                    ),
                    timeout_seconds=600,
                )
            for suffix, data in (("stdout", stdout), ("stderr", stderr)):
                (args.output / (mode + "." + suffix)).write_bytes(data)
            print(mode, code, stdout.decode("utf8", "replace")[-1800:], flush=True)
            if code:
                failed.append(mode)
    finally:
        verify()
    if failed:
        raise RuntimeError(f"Windows CUDA checks failed for {failed}")


if __name__ == "__main__":
    main()

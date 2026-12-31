$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [Parameter(Mandatory = $true)][string[]]$ArgumentList
    )
    & $Command @ArgumentList
    if ($LASTEXITCODE -ne 0) {
        throw "$Command exited with status $LASTEXITCODE"
    }
}

$ScriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $ScriptDirectory
$EngineRoot = Join-Path $ProjectRoot "engine"
$Bundle = Join-Path $EngineRoot "dist\loci-engine"
$Executable = Join-Path $Bundle "loci-engine.exe"
$QaRoot = Join-Path ([IO.Path]::GetTempPath()) ("loci-frozen-qa-" + [guid]::NewGuid().ToString("N"))
$ImsFixture = Join-Path $QaRoot "modern-overview.ims"
$EngineProfile = $env:LOCI_ENGINE_PROFILE
if ($null -eq $EngineProfile) { $EngineProfile = "full" }
if ($EngineProfile -ceq "full") {
    $Extras = @("--extra", "dev", "--extra", "bundle", "--extra", "cellpose", "--extra", "onnx", "--extra", "livecell", "--extra", "cytometry")
    $UvRun = @("run", "--frozen") + $Extras
    $ProfileArguments = @(
        "--collect-all", "bioimage_cpp", "--copy-metadata", "bioimage-cpp",
        "--copy-metadata", "cellpose", "--copy-metadata", "torch",
        "--copy-metadata", "segment-anything", "--copy-metadata", "torchvision"
    )
} elseif ($EngineProfile -ceq "core") {
    # Keep existing developer extras. Even on a full build host the core
    # executable and its companion files must omit the optional runtime.
    $Extras = @("--extra", "dev", "--extra", "bundle", "--extra", "onnx")
    $UvRun = @("run", "--frozen", "--no-sync")
    $ProfileArguments = @(
        "--exclude-module", "torch", "--exclude-module", "torchgen", "--exclude-module", "functorch",
        "--exclude-module", "torchvision", "--exclude-module", "cellpose",
        "--exclude-module", "segment_anything", "--exclude-module", "bioimage_cpp",
        "--exclude-module", "fastremap", "--exclude-module", "fill_voids",
        "--exclude-module", "sympy", "--exclude-module", "mpmath",
        "--exclude-module", "natsort", "--exclude-module", "tqdm"
    )
} else {
    throw "LOCI_ENGINE_PROFILE must be full or core"
}

$PreviousEnvironment = $env:UV_PROJECT_ENVIRONMENT
Push-Location $EngineRoot
try {
    New-Item -ItemType Directory -Path $QaRoot | Out-Null
    if ($EngineProfile -ceq "core") {
        $env:UV_PROJECT_ENVIRONMENT = Join-Path $QaRoot "venv"
    }
    # Keep developer verification tools available after the build; PyInstaller
    # includes only the runtime imports and explicitly collected package data.
    Invoke-Native uv @(@("sync", "--python", "3.12", "--frozen") + $Extras)
    Invoke-Native uv @($UvRun + @(
        "python", "-c",
        "import platform,sys; assert sys.version_info[:2] == (3, 12), sys.version; assert platform.machine().lower() in {'amd64','x86_64'}, platform.machine()"
    ))
    Invoke-Native uv @($UvRun + @(
        "python", "-c",
        "import cv2, SimpleITK, mcp, numcodecs, onnx, onnxruntime, openslide, roifile, yaml, zarr"
    ))
    $OnnxRuntimeRoot = & uv @($UvRun + @(
        "python", "-c",
        "from importlib.util import find_spec; spec = find_spec('onnxruntime'); assert spec and spec.submodule_search_locations; print(next(iter(spec.submodule_search_locations)))"
    ))
    if ($LASTEXITCODE -ne 0) {
        throw "uv exited with status $LASTEXITCODE"
    }
    $OnnxRuntimeRoot = ([string]$OnnxRuntimeRoot).Trim()
    $OnnxRuntimeLicense = Join-Path $OnnxRuntimeRoot "LICENSE"
    $OnnxRuntimeNotices = Join-Path $OnnxRuntimeRoot "ThirdPartyNotices.txt"
    foreach ($Notice in @($OnnxRuntimeLicense, $OnnxRuntimeNotices)) {
        if (-not (Test-Path -LiteralPath $Notice -PathType Leaf)) {
            throw "ONNX Runtime notice is missing: $Notice"
        }
    }

    # Freeze our own fixed entry points with the trusted engine. No GPU
    # libraries, interpreter or weights are included in the application.
    $CudaProgram = Join-Path $QaRoot "gpu-program"
    Invoke-Native uv @($UvRun + @(
        "python", "-I", "-B", (Join-Path $EngineRoot "src\loci_engine\cuda_payload.py"), $CudaProgram
    ))
    # Keep the Linux worker catalog in both profiles. It contains our own
    # pure-Python wheel and vetted download identities, no third-party wheels.
    $ComputeEngine = Join-Path $QaRoot "compute-engine"
    Invoke-Native uv @("build", "--offline", "--wheel", "--out-dir", $ComputeEngine)
    $Wheels = @(Get-ChildItem -LiteralPath $ComputeEngine -Filter "loci_engine-*.whl" -File)
    if ($Wheels.Count -ne 1) { throw "Expected one Loci compute worker wheel" }
    Invoke-Native uv @($UvRun + @(
        "python", "-B", (Join-Path $ScriptDirectory "embed_compute_catalog.py"),
        "--wheel", $Wheels[0].FullName, "--output", (Join-Path $CudaProgram "_loci_compute_catalog.py")
    ))
    # ONNX and ONNX Runtime are statically imported by the bounded model-package
    # path. Normal analysis and the contributed ONNX Runtime hook retain the
    # runtime modules and provider libraries. Avoid --collect-all because it
    # bundles thousands of upstream conformance fixtures and conversion tools.
    $PyInstallerArguments = @(
        $UvRun + @("python", "-m", "PyInstaller",
        "--noconfirm", "--clean", "--onedir", "--name", "loci-engine",
        "--paths", (Join-Path $EngineRoot "src"),
        "--paths", $CudaProgram, "--hidden-import", "_loci_cuda_payload",
        "--hidden-import", "_loci_compute_catalog",
        "--distpath", (Join-Path $EngineRoot "dist"),
        "--workpath", (Join-Path $EngineRoot "build\pyinstaller"),
        "--specpath", (Join-Path $EngineRoot "build\pyinstaller"),
        "--additional-hooks-dir", (Join-Path $ScriptDirectory "pyinstaller_hooks")
        ) + $ProfileArguments + @(
        "--collect-all", "imagecodecs",
        "--collect-all", "SimpleITK",
        "--collect-all", "openslide",
        "--collect-all", "openslide_bin",
        "--add-data", "${EngineRoot}\src\loci_engine\model_guide.json;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\workbench_guide.json;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\puma-conversion-receipt.json;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\spotiflow-macos-arm64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\stardist-macos-arm64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\plantseg-macos-arm64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\plantseg-windows-x64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\spotiflow-windows-x64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\stardist-windows-x64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\cuda-windows-x64.txt;loci_engine",
        "--add-data", "${EngineRoot}\src\loci_engine\plantseg_decoder_worker.py;loci_engine",
        "--collect-all", "zarr",
        "--collect-all", "numcodecs",
        "--hidden-import", "onnx",
        "--hidden-import", "onnxruntime",
        "--add-data", "$OnnxRuntimeLicense;onnxruntime",
        "--add-data", "$OnnxRuntimeNotices;onnxruntime",
        "--collect-all", "yaml",
        "--collect-all", "roifile",
        "--copy-metadata", "flowio", "--copy-metadata", "flowutils",
        "--copy-metadata", "scipy",
        "--copy-metadata", "scikit-image",
        "--copy-metadata", "h5py",
        "--copy-metadata", "SimpleITK",
        "--copy-metadata", "openslide-python",
        "--copy-metadata", "openslide-bin",
        "--copy-metadata", "zarr",
        "--copy-metadata", "numcodecs",
        "--copy-metadata", "roifile",
        "--copy-metadata", "onnx",
        "--copy-metadata", "onnxruntime",
        "--copy-metadata", "PyYAML",
        "--copy-metadata", "mcp",
        "--exclude-module", "PIL.ImageMath", "--exclude-module", "PIL._imagingmath",
        "--exclude-module", "matplotlib",
        "--exclude-module", "pandas",
        "--exclude-module", "tkinter",
        (Join-Path $EngineRoot "loci_engine_entry.py")))
    Invoke-Native uv $PyInstallerArguments

    if (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) {
        throw "Frozen Windows worker is missing: $Executable"
    }

    if ($EngineProfile -ceq "full") {
        Invoke-Native uv @($UvRun + @(
            "python", "-I", "-B", (Join-Path $ScriptDirectory "windows_torch_notices.py")
        ))
    }

    Invoke-Native uv @($UvRun + @(
        "python",
        (Join-Path $ScriptDirectory "create-ims-qa-fixture.py"), $ImsFixture
    ))
    Invoke-Native uv @($UvRun + @(
        "python",
        (Join-Path $ScriptDirectory "verify_frozen_engine_bundle.py"),
        "--bundle", $Bundle,
        "--profile", $EngineProfile,
        "--lock", (Join-Path $EngineRoot "uv.lock"),
        "--platform", "win32",
        "--arch", "x64"
    ))
    Invoke-Native uv @($UvRun + @(
        "python",
        (Join-Path $ScriptDirectory "qa-frozen-engine.py"),
        "--profile", $EngineProfile,
        $Executable, $ImsFixture
    ))
    Invoke-Native uv @($UvRun + @(
        "python",
        (Join-Path $ScriptDirectory "qa/verify_training_worker.py"),
        "--profile", $EngineProfile,
        $Executable
    ))
}
finally {
    $env:UV_PROJECT_ENVIRONMENT = $PreviousEnvironment
    Pop-Location
    if (Test-Path -LiteralPath $QaRoot) {
        Remove-Item -LiteralPath $QaRoot -Recurse -Force
    }
}

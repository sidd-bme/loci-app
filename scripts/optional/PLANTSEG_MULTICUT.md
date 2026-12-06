# PlantSeg ovule Multicut decoder

This optional CPU environment partitions an already verified PlantSeg ds1x native boundary probability field. It accepts the same context, calibration, crop and raw source as the direct decoder. The returned unsigned ZYX grid and per-cell intensity measurements carry the boundary receipt and the fingerprints of the decoder, worker and interpreter. The boundary network and its weights have their own setup.

## Source API

On Apple silicon macOS 14 or later, `plantseg_provision.plan()` reports the storage budget. Calling `plantseg_provision.provision(install_id)` starts the explicit installation and returns the component status. Use a fresh 32-character lowercase hexadecimal identifier. The existing installer exposes `progress(install_id)` and `cancel(install_id)` to a separate caller. It can reuse verified files after an interruption. No runtime starts on catalog discovery.

The full download is 171,476,687 bytes, including CPython 3.12.13, uv and 47 wheels. Reserve 1 GiB for installation. A fresh installed interpreter and environment occupied approximately 484 MiB on the reference machine. Verified downloads remain available for offline replay.

For an existing installation, call `plantseg_decoder_runtime.register_runtime(absolute_env_directory)` with the **env** directory containing `bin/python`. Selection checks the complete importable package tree and the approved interpreter/base before recording the selection. Registration and `plantseg_decoder_runtime.status()` operate offline. Before each decode the engine rechecks these fingerprints. A matching version string alone does not identify the approved build.

Call `plantseg_decoder_runtime.run_plantseg_decoder(prediction, raw_zyx, spacing_zyx_um=..., crop_zyx=..., cancel_check=...)` on the native worker's main thread. Its isolated child receives the bounded native probability field. The engine retains the raw measurements and checks the returned partition on the native grid. The independent boundary-network process can use its own PyTorch version.

## Source and terms

The pinned numerical packages are python-elf 0.9.3, bioimage-cpp 0.10.0, NumPy 2.5.5, SciPy 1.18.1 and scikit-image 0.26.0. Official arm64 wheels supply the native extension. The complete lock covers ELF's declared dependency graph and the directly imported tqdm. The fixed solver calls are adapted from the MIT-licensed PanSeg implementation. [ELF release](https://pypi.org/project/python-elf/0.9.3/) · [bioimage-cpp release](https://pypi.org/project/bioimage-cpp/0.10.0/) · [PanSeg revision](https://github.com/kreshuklab/panseg/tree/805efae6e344d4d0865ec03dc0b576cab1b6d133)

Both decoder wheels ship MIT licenses. The bioimage-cpp wheel also includes the scikit-image BSD-3-Clause notice for its Marching Cubes tables. Each downloaded distribution retains its own notices, including the MPL-2.0 terms in certifi and tqdm, the LLVM exception in llvmlite and GCC Runtime Library Exception terms in SciPy's bundled notices. Loci fetches the original, hash-pinned archives on explicit setup. The source tree ships the wheel manifest. [Wheel lock](../../engine/src/loci_engine/plantseg-macos-arm64.txt) · [SciPy release](https://pypi.org/project/scipy/1.18.1/) · [llvmlite release](https://pypi.org/project/llvmlite/0.50.0/)

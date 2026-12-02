# Can the N2V2 SEM checkpoint reproduce its published test output?

**The documented N2V wrapper and checkpoint fail the deposited reference test.** TensorFlow 2.10.0 produces values within 0.05 recorded intensity units of the deposited output on 3 of 65,536 pixels. Native inference remains unqualified. The existing atlas action imports a separately restored image. Reconsider native execution when the publisher identifies the checkpoint and preprocessing, spatial context and inference invocation that produced `outputs.npy`. [Model, configuration and test tensors](https://doi.org/10.5281/zenodo.7386107)

## Field and published method

Joran Deschamps deposited the float32 SEM test tensors and the BSD-3-Clause checkpoint. The test input matches all samples of `train.tif[1400:1656, 300:556]` in the public SEM dataset. Both tensors have axes BYXC, shape 1 × 256 × 256 × 1 and one scalar per source pixel. Observed values span 0–65,535 on input and 24,145.796875–66,985.125 in the deposited prediction. Their units are recorded SEM image intensity. A physical intensity unit, independent clean target and specimen-level accuracy are unavailable. [Model](https://doi.org/10.5281/zenodo.7386107) · [SEM imagery by T.-O. Buchholz, A. Krull, R. Shahidi, G. Pigino, G. Jékely and F. Jug, CC BY 4.0](https://doi.org/10.5281/zenodo.21028053)

The primary Noise2Void paper describes blind-spot self-supervision. The N2V2 methods preprint describes changing the skip connection, downsampling and masked-pixel replacement to reduce artifacts. The deposited configuration selects the two-level, single-channel U-Net, 32 initial features, batch normalization, blur pooling, `skip_skipone=true`, no residual head and linear output. Its median replacement setting applies in training. The independent implementation uses the checkpoint's fixed 3 × 3 convolutions, stored batch-normalization means and variances, max/blur pooling, nearest-neighbor upsampling and a single retained encoder skip. [Peer-reviewed Noise2Void paper](https://doi.org/10.1109/CVPR.2019.00223) · [N2V2 preprint](https://doi.org/10.48550/arXiv.2211.08512) · [Layer definitions](https://github.com/juglab/n2v/blob/fc6bf3fd8974fc072272ced97a5981d7406c04f9/n2v/nets/unet_blocks.py) · [Blur pooling](https://github.com/juglab/n2v/blob/fc6bf3fd8974fc072272ced97a5981d7406c04f9/n2v/nets/blurpool.py)

The RDF and HDF5 metadata specify TensorFlow and Keras 2.10.0. The package also supplies a config with mean 39,180.38 and standard deviation 18,693.227. N2V 0.3.2 `predict` subtracts that fixed training mean, divides by the fixed standard deviation, then restores the original intensity scale with their inverse after inference. It applies no percentile clipping. The reference ran that original function on the raw YX field in a single tile, with default padding and augmentation off. The 256 × 256 input is already divisible by the model's factor of four. Separate checks used the eight-view test-time augmentation exposed by the wrapper and the napari filtering function's explicitly configured YXC four-by-four tile layout. The deposit specifies neither its napari invocation nor its N2V/CSBDeep versions. N2V 0.3.2 and CSBDeep 0.7.2 are contemporaneous releases used for this audit. [Publisher's prediction wrapper](https://github.com/juglab/n2v/blob/fc6bf3fd8974fc072272ced97a5981d7406c04f9/n2v/models/n2v_standard.py#L348-L412) · [Contemporaneous napari filtering entry point](https://github.com/juglab/napari-n2v/blob/ca9e09ffd5e815559c986d63f88a84841d751a16/src/napari_n2v/utils/prediction_worker.py#L25-L55)

The model RDF separately declares zero-mean, unit-variance normalization across YX in per-dataset mode and supplies no output postprocessing. With the one supplied field as the dataset, the independent graph produces normalized values from −0.8946 to 1.5500. The deposit supplies no acquisition-wide population statistics or RDF inverse transform. Directly comparing that output to the saved intensity field exposes the scale discrepancy. No transform was fitted to the reference. [Model RDF](https://zenodo.org/records/7386107/files/rdf.yaml)

## Pixel comparisons

Signed residual is prediction minus reference at the identical native-grid pixel. MAE, RMSE and maximum absolute error use the input's recorded intensity units, except the separate RDF scale diagnostic above.

| Prediction | Reference | Pixels | MAE | RMSE | Maximum absolute error | Within 0.05 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Original N2V wrapper | Deposited output | 65,536 | 640.1487 | 907.3563 | 10,562.4648 | 3 |
| Same comparison, center 192 × 192 | Deposited center | 36,864 | 542.6063 | 689.0006 | 3,261.3828 | 0 |
| napari four-by-four tiles | Deposited output | 65,536 | 640.1481 | 907.3534 | 10,562.4648 | 3 |
| Optional wrapper augmentation | Deposited output | 65,536 | 893.1182 | 1,167.2962 | 9,171.9023 | 1 |
| Independent NumPy graph | Original wrapper, deposited input | 65,536 | 0.002277 | 0.003369 | 0.027344 | 65,536 |
| Independent NumPy graph | Original wrapper, validation crop | 65,536 | 0.002945 | 0.004558 | 0.054688 | 65,534 |

For the first row, signed residuals span −9,866.5352 to +10,562.4648, with a mean of +20.8923. Absolute error percentiles are 228.7227 (25th), 492.0488 (median), 859.6001 (75th), 1,655.4541 (95th), 2,978.5676 (99th) and 6,922.8287 (99.9th). Persisting disagreement in the interior and with both official wrapper options limits a border-only or default-augmentation explanation. The discrepancy's cause is unresolved.

The second field is `validation.tif[100:356, 400:656]` from the same public dataset. It has a separately computed TensorFlow reference. Two pixels of that crop exceed the preset absolute cross-implementation bound of 0.05. This comparison measures numerical execution on another source image. Neither field has an independent clean target. [Full distributions, source-runtime versions and gate outcomes](comparison.json) · [Every signed residual, float64 YX in source pixel order](signed-residual.npy.gz)

## Reproduce locally

Provide the five model-record files listed in the audit plus the public data record's `validation.tif` in a single local directory. Each is pinned by SHA-256 and length. Model and runtime acquisition is a separate, explicit action. The audit itself operates offline. The publisher command requires Python 3.9, N2V 0.3.2, CSBDeep 0.7.2, TensorFlow/Keras 2.10.0, NumPy 1.23.5 and h5py 3.8.0. This run used the macOS arm64 CPU wheel `tensorflow-macos==2.10.0` and tifffile 2022.10.10. The independent command uses the engine's NumPy, h5py and tifffile. Verified publisher weights are loaded by the original upstream N2V wrapper only in its isolated audit process. The NumPy implementation reads named finite tensors from the exact HDF5 and checks storage layout and links. [Offline numerical audit and file identities](../../../scripts/qa/n2v2_reference.py)

```sh
"$N2V_PYTHON" scripts/qa/n2v2_reference.py publisher --inputs "$INPUTS" --results "$RESULTS"
VECLIB_MAXIMUM_THREADS=1 OPENBLAS_NUM_THREADS=1 "$ENGINE_PYTHON" \
  scripts/qa/n2v2_reference.py compare --inputs "$INPUTS" --results "$RESULTS"
LOCI_N2V2_PUBLIC_INPUTS="$INPUTS" "$ENGINE_PYTHON" -m pytest -q scripts/qa/test_n2v2_reference.py
```

The comparison exits 2 for the observed deposited-reference mismatch and records both reference and array agreement gates. The regression independently reconstructs the original wrapper output from the deposited target and the frozen signed residual field, then checks all 65,536 pixels. SHA-256 of the uncompressed signed residual NPY is `6424c9785459117b07e6b981b8c2a553636c3e3b8927b76e0f807f207a09c670`. The two reference-run NPY identities are `d9c6786f849850ddfdb89a2188649ff71e761c923dd406728e664bb89b62007d` (deposited input) and `a7ee7e7b2620d5af3f553c81bc86f68948584291a6a9f28b12dbe14c3acff457` (validation ROI).

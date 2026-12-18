"""PlantSeg partition kernel shared by the direct and isolated CPU decoders."""

# MIT License
#
# Copyright (c) 2024 European Molecular Biology Laboratory
# Copyright (c) 2019 Heidelberg Collaboratory for Image Processing
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.


def partition(boundary, check):
    import numpy as np
    from elf.segmentation import compute_boundary_mean_and_length, stacked_watershed
    from elf.segmentation.features import compute_rag
    from elf.segmentation.multicut import multicut_kernighan_lin, transform_probabilities_to_costs
    from elf.segmentation.watershed import apply_size_filter, distance_transform_watershed

    supervoxels, _ = stacked_watershed(
        boundary,
        ws_function=distance_transform_watershed,
        n_threads=2,
        threshold=0.5,
        sigma_seeds=2.0,
        sigma_weights=0.0,
        min_size=50,
        alpha=1.0,
        pixel_pitch=None,
        apply_nonmax_suppression=False,
    )
    check()
    supervoxels = supervoxels.astype("uint32")
    rag = compute_rag(supervoxels, n_threads=2)
    if rag.number_of_edges == 0:
        raise ValueError("PlantSeg found no inter-region graph edges for Multicut")
    edges = compute_boundary_mean_and_length(rag, supervoxels, boundary, n_threads=2)
    costs = transform_probabilities_to_costs(edges[:, 0], edge_sizes=edges[:, 1], beta=0.5)
    if not np.isfinite(costs).all():
        raise ValueError("PlantSeg Multicut edge costs are invalid")
    check()
    components = multicut_kernighan_lin(rag, costs)
    # The upstream nifty.tools.take applies this same integer node-to-region lookup.
    merged = np.take(components, supervoxels).astype("uint32")
    partition, _ = apply_size_filter(merged, boundary, 50)
    return partition


def _main():
    import hashlib
    import math
    import os
    import sys
    import threading
    import time
    from pathlib import Path

    site, parent_arg, fingerprint, *dimensions = sys.argv[1:]
    parent = int(parent_arg)

    def require_parent():
        if os.getppid() != parent:
            os._exit(70)

    def monitor_parent():
        while True:
            require_parent()
            time.sleep(0.25)

    require_parent()
    threading.Thread(target=monitor_parent, daemon=True).start()
    if os.name != "nt":
        import resource

        resource.setrlimit(resource.RLIMIT_CPU, (120, 125))
        resource.setrlimit(resource.RLIMIT_FSIZE, (16 << 20, 16 << 20))

    def local_only(event, _args):
        if event in {"socket.connect", "socket.getaddrinfo", "socket.sendto", "urllib.Request"}:
            raise PermissionError("PlantSeg partitioning runs offline.")

    sys.addaudithook(local_only)
    sys.path.append(site)
    import numpy as np

    shape = tuple(map(int, dimensions))
    if len(shape) != 3 or any(
        n < 1 or n > maximum for n, maximum in zip(shape, (64, 224, 224), strict=True)
    ):
        raise ValueError("Invalid native partition dimensions.")
    nbytes = math.prod(shape) * 4
    with Path("probabilities.f32").open("rb") as stream:
        data = stream.read(nbytes + 1)
    if len(data) != nbytes or hashlib.sha256(data).hexdigest() != fingerprint:
        raise ValueError("Native boundary payload changed.")
    boundary = np.frombuffer(data, dtype="<f4").reshape(shape)
    if not np.isfinite(boundary).all() or boundary.min() < 0 or boundary.max() > 1:
        raise ValueError("Invalid boundary probabilities.")
    result = partition(boundary, require_parent)
    if (
        result.shape != shape
        or result.dtype.kind not in "iu"
        or result.min() < 0
        or result.max() > np.iinfo(np.uint32).max
    ):
        raise ValueError("Invalid native partition.")
    require_parent()
    with Path("partition.u32").open("xb") as stream:
        result.astype("<u4", copy=False).tofile(stream)


if __name__ == "__main__":
    _main()

"""DeepD3 0.1.0 numerical storage whitelist. No HDF5 or Keras reader at runtime.

Both releases at each width share the same offsets. Each row gives the absolute
byte offsets of a kernel and, where present, either its bias or the associated
BN gamma, beta, moving mean and moving variance. The independent offline checker
compares every slot to its named dataset in each of the six original files.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    from .zoo_dendrites import DeepD3Profile

_OFFSETS = {
    8: (
        # Encoder
        (918752,),
        (918400, 72556, 72588, 72620, 72652),
        (927504, 72684, 72716, 918688, 918720),
        (919296,),
        (940176, 918784, 918848, 918912, 918976),
        (951840, 919040, 919104, 919168, 919232),
        (1045120,),
        (972832, 919808, 919936, 920064, 920192),
        (998320, 920320, 1038056, 1038184, 1038312),
        (1287824,),
        (1049648, 1038440, 1038696, 1038952, 1039208),
        (1130432, 1039464, 1039720, 1281032, 1281288),
        # Latent
        (1299320, 1281544, 1282056, 1282568, 1597624),
        # Dendrites
        (312328, 757664, 757920, 758176, 758432),
        (763848, 758688, 758944, 759200, 759456),
        (150280, 71532, 71660, 71788, 71916),
        (267976, 72044, 72172, 72300, 72428),
        (99208, 71020, 71084, 71148, 71212),
        (133960, 71276, 71340, 71404, 71468),
        (75736, 70764, 70796, 70828, 70860),
        (89752, 70892, 70924, 70956, 70988),
        (70728, 70760),
        # Spines
        (1847456, 1841752, 1842008, 1842264, 1842520),
        (2296576, 1842776, 1843032, 1843288, 2447800),
        (1683792, 1598808, 1598936, 1599064, 1599192),
        (1801464, 1599320, 1599448, 1841496, 1841624),
        (1633096, 1598296, 1598360, 1598424, 1598488),
        (1667496, 1598552, 1598616, 1598680, 1598744),
        (1609720, 1040008, 1040040, 1040072, 1598136),
        (1623712, 1598168, 1598200, 1598232, 1598264),
        (1039976, 72748),
    ),
    16: (
        # Encoder
        (3273296,),
        (3272592, 72604, 72668, 735608, 735672),
        (3281696, 735736, 735800, 3273168, 3273232),
        (3373008,),
        (3301280, 3273360, 3273488, 3273616, 3273744),
        (3326768, 3273872, 3274000, 3274128, 3274256),
        (3615632,),
        (3377456, 3274384, 3454056, 3454312, 3454568),
        (3460288, 3454824, 3455080, 3455336, 3455592),
        (4530080,),
        (3626304, 3923816, 3924328, 3924840, 3925352),
        (3930320, 4522744, 4523256, 4523768, 4524280),
        # Latent
        (4566152, 5748376, 5749400, 5752472, 5753496),
        # Dendrites
        (895000, 2667440, 2667952, 2668464, 2668976),
        (2673624, 3266088, 3266600, 3267112, 3267624),
        (288536, 72348, 733816, 734072, 734328),
        (740056, 734584, 734840, 735096, 735352),
        (126872, 71324, 71452, 71580, 71708),
        (244568, 71836, 71964, 72092, 72220),
        (75752, 70812, 70876, 70940, 71004),
        (110504, 71068, 71132, 71196, 71260),
        (70744, 70808),
        # Spines
        (6583760, 6424800, 8356128, 8356640, 8357152),
        (8362032, 8357664, 8955080, 8955592, 8956104),
        (5977728, 5795800, 5796056, 6423264, 6423520),
        (6429224, 6423776, 6424032, 6424288, 6424544),
        (5816440, 5794776, 5794904, 5795032, 5795160),
        (5933784, 5795288, 5795416, 5795544, 5795672),
        (5763368, 3455912, 3455976, 3456040, 5794456),
        (5800144, 5794520, 5794584, 5794648, 5794712),
        (3455848, 72732),
    ),
    32: (
        # Encoder
        (12682560,),
        (12681152, 685416, 685544, 3217240, 3217368),
        (12690256, 3217496, 3217624, 12682304, 12682432),
        (12977152,),
        (12737488, 12682688, 12682944, 12814360, 12814616),
        (12820320, 12814872, 12815128, 12815384, 12815640),
        (13891520,),
        (12987744, 12815896, 13285528, 13286040, 13286552),
        (13291760, 13287064, 13884456, 13884968, 13885480),
        (17488896,),
        (13926768, 15109016, 15110040, 15113112, 15114136),
        (15117624, 17479480, 17480504, 17483576, 17484600),
        # Latent
        (17623272, 22344440, 22348536, 22350584, 22352632),
        # Dendrites
        (3221536, 10302392, 10303416, 10306488, 10307512),
        (10310672, 12672568, 12673592, 12676664, 12677688),
        (843552, 684904, 2615936, 2616448, 2616960),
        (2622176, 2617472, 3215704, 3216216, 3216728),
        (237472, 71908, 72164, 72420, 683624),
        (688992, 683880, 684136, 684392, 684648),
        (75760, 70884, 71012, 71140, 71268),
        (193456, 71396, 71524, 71652, 71780),
        (70752, 70880),
        # Spines
        (25510448, 25505512, 32591232, 32592256, 32595328),
        (32599424, 32596352, 34961744, 34962768, 34965840),
        (23132896, 23127760, 23128272, 24905536, 24906048),
        (24911496, 24906560, 24907072, 25504488, 25505000),
        (22527192, 22478200, 22478456, 22478712, 22478968),
        (22976312, 22479224, 23126992, 23127248, 23127504),
        (22363528, 13886120, 13886248, 13886376, 22477560),
        (22483248, 22477688, 22477816, 22477944, 22478072),
        (13885992, 72676),
    ),
}


def _layers(base: int):
    """Kernel sizes and channel counts in file layout order, independent of metadata."""
    inputs = 1
    for level in range(4):
        name = f"enc_layer{level}"
        width = base << level
        yield name + "_identity", 1, inputs, width
        yield name + "_conv1", 3, inputs, width
        yield name + "_conv2", 3, width, width
        inputs = width
    yield "latent_conv", 3, base * 8, base * 16
    for branch in ("dendrites", "spines"):
        for level in range(4, 0, -1):
            name = f"{branch}_dec_layer{level}"
            width = base << (level - 1)
            yield name + "_conv1", 3, 3 * width, width
            yield name + "_conv2", 3, width, width
        yield branch, 1, base, 1


def layout(base: int):
    """Yield only the 133 known little-endian float32 HWIO kernels and vectors."""
    for layer, row in zip(_layers(base), _OFFSETS[base], strict=True):
        name, k, inputs, outputs = layer
        yield name, "kernel", (k, k, inputs, outputs), row[0]
        if k == 3:
            fields = ("gamma", "beta", "moving_mean", "moving_variance")
            for field, offset in zip(fields, row[1:], strict=True):
                yield name + "_BN", field, (outputs,), offset
        elif outputs == 1:
            yield name, "bias", (outputs,), row[1]


def read_state(
    model: DeepD3Profile, checkpoint: bytes, check: Callable[[], None]
) -> dict[str, np.ndarray]:
    """Authenticate the exact immutable byte buffer before any offset read."""
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != model.bytes
        or hashlib.sha256(checkpoint).hexdigest() != model.sha256
    ):
        raise ValueError("DeepD3 requires the selected checkpoint's exact size and SHA-256")
    state = {}
    for name, field, shape, offset in layout(model.filters):
        check()
        data = np.frombuffer(checkpoint, "<f4", math.prod(shape), offset).reshape(shape)
        if not np.isfinite(data).all() or (field == "moving_variance" and (data < 0).any()):
            raise ValueError("Invalid DeepD3 numerical weights")
        if field == "kernel":
            data = data.transpose(3, 2, 0, 1)  # Keras HWIO to PyTorch OIHW
        state[f"{name}.{field}"] = data.copy(order="C")
    return state

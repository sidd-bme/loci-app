"""Verify the native MindGrab outputs and raw preview on the pinned MRI grid."""

import gzip
import hashlib
import json
import struct
import sys

import numpy as np
import SimpleITK as sitk
from PIL import Image


def nifti_frames(path):
    with gzip.open(path, "rb") as stream:
        header = stream.read(348)
    assert len(header) == 348 and header[344:348] == b"n+1\0"
    endian = "<" if struct.unpack_from("<i", header)[0] == 348 else ">"

    def field(fmt, offset):
        return struct.unpack_from(endian + fmt, header, offset)

    assert field("i", 0) == (348,)
    # qform uses qfac, the three pixdims, the quaternion and the offset.
    return {
        "spatial_unit": header[123] & 7,
        "qform_code": field("h", 252)[0],
        "sform_code": field("h", 254)[0],
        "qfac_pixdims": list(field("4f", 76)),
        "quaternion_xyz": list(field("3f", 256)),
        "qoffset_xyz": list(field("3f", 268)),
        "srow_xyz": np.asarray(field("12f", 280)).reshape(3, 4).tolist(),
    }


def affine(image):
    matrix = np.eye(4)
    matrix[:3, :3] = np.asarray(image.GetDirection()).reshape(3, 3) @ np.diag(
        image.GetSpacing()
    )
    matrix[:3, 3] = image.GetOrigin()
    return matrix


def verify_raw_preview(plane, preview_path):
    # This native plane fits the preview unchanged in XY. Map its source DN to
    # display values using the plane's percentiles and compare all RGB pixels.
    values = plane.astype(np.float64)
    low, high = np.percentile(values, [1, 99])
    if low == high:
        low, high = values.min(), values.max()
    assert low < high, "Expected a nonuniform raw MRI section"
    display = np.clip((values - low) / (high - low), 0, 1).astype(np.float32)
    gray = np.rint(display * 255).astype(np.uint8)
    with Image.open(preview_path) as image:
        np.testing.assert_array_equal(
            np.asarray(image.convert("RGB")), np.repeat(gray[:, :, None], 3, axis=2)
        )
    return gray.size


def verify(
    platform, source_path, reference_path, mask_path, stripped_path, preview_path, z
):
    assert platform in {"macos-arm64", "windows-x86_64"}
    native_frame = nifti_frames(source_path)
    assert (
        native_frame["spatial_unit"],
        native_frame["qform_code"],
        native_frame["sform_code"],
    ) == (2, 4, 4)
    for output_path in (mask_path, stripped_path):
        output_frame = nifti_frames(output_path)
        for field, expected in native_frame.items():
            assert output_frame[field] == expected, (
                output_path,
                field,
                output_frame[field],
                expected,
            )
    images = [
        sitk.ReadImage(p)
        for p in (source_path, reference_path, mask_path, stripped_path)
    ]
    source = images[0]
    native_affine = affine(source)
    assert source.GetSize() == (97, 115, 97)
    for image in images[1:]:
        assert image.GetSize() == source.GetSize() and np.array_equal(
            affine(image), native_affine
        )
    original, reference, labels, stripped = [
        sitk.GetArrayFromImage(image) for image in images
    ]
    assert original.dtype == stripped.dtype == np.int16 and labels.dtype == np.uint8
    assert set(np.unique(labels)) == {0, 1}
    keep = labels.astype(bool)
    assert (
        np.array_equal(stripped[keep], original[keep]) and (stripped[~keep] == 0).all()
    )

    reference = reference != 0
    count = int(keep.sum())
    reference_count = int(reference.sum())
    intersection = int(np.count_nonzero(keep & reference))
    dice = 2 * intersection / (count + reference_count)
    mask_hash = hashlib.sha256(labels.tobytes()).hexdigest()
    stripped_hash = hashlib.sha256(stripped.tobytes()).hexdigest()
    if platform == "macos-arm64":
        assert count == 253784
        assert (
            mask_hash
            == "25e970919c711a06abf546f662ce23736c66dbc6c8cbb5453c89e0b488127a4c"
        )
        assert (
            stripped_hash
            == "8523af04fe3fe8dbf4144406f6f0610c76985b4d54627ea84352f428c7c9c4d8"
        )
        assert abs(dice - 0.9533397055699884) < 1e-14
    z = int(z)
    assert z == original.shape[0] // 2
    raw_preview_pixels = verify_raw_preview(original[z], preview_path)

    return {
        "shape_zyx": list(original.shape),
        "affine_lps": native_affine.tolist(),
        "nifti1_frames": native_frame,
        "source_dtype": str(original.dtype),
        "voxel_count": original.size,
        "brain_voxels": count,
        "reference_voxels": reference_count,
        "intersection_voxels": intersection,
        "dice": dice,
        "volume_mm3": count * np.prod(source.GetSpacing()),
        "mask_pixels_sha256": mask_hash,
        "stripped_pixels_sha256": stripped_hash,
        "raw_preview_pixels": raw_preview_pixels,
        "all_voxels_equal_inside": True,
        "all_voxels_zero_outside": True,
    }


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("Enable Python assertions")
    print(json.dumps(verify(*sys.argv[1:])))

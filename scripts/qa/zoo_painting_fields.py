"""Rebuild the public JUMP pilot control. Offline by default. See PAINTING_FIELDS.md."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import platform
import stat
import tempfile
import uuid
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.request import HTTPRedirectHandler, Request, build_opener

import numpy as np
import tifffile

ROOT = Path(__file__).resolve().parents[2] / ".loci" / "control"
PLATE = "BR00117011"
FIELD = f"{PLATE}-A02-1"
OME = f"{FIELD}.ome.tif"
POSITIONS = "A02-1-Nuclei.csv"
CHANNELS = {"DNA": 5, "RNA": 3, "ER": 4, "AGP": 2, "Mito": 1}
PITCH_UM = 0.5979760809567617
COUNT = 45
GALLERY = "https://cellpainting-gallery.s3.amazonaws.com/cpg0000-jump-pilot/source_4"
BATCH = "2020_11_04_CPJUMP1"
IMAGES = f"{GALLERY}/images/{BATCH}/images/{PLATE}__2020-11-08T19_57_47-Measurement1/Images"
ANALYSIS = f"{GALLERY}/workspace/analysis/{BATCH}/{PLATE}/analysis/{FIELD}"
STUDY = (
    "https://raw.githubusercontent.com/jump-cellpainting/2024_Chandrasekaran_NatureMethods_CPJUMP1/"
    "56845c7d4dc322652952783d91dae0ffef47829f"
)
INDEX = "Index.idx.xml.part"
INDEX_RANGE = "bytes 0-1572863/47631311"
# Size and SHA-256 of each original file, or of the specified index prefix only.
SOURCES = {
    "r01c02f01p01-ch5sk1fk1fl1.tiff": (
        1914633,
        "80e5e4cac68e8017046a75d9a97db47fe9913c90530c57f693477abb50d6a96e",
    ),
    "r01c02f01p01-ch3sk1fk1fl1.tiff": (
        2162827,
        "16a22a29e2cca6f768e5cc49da61694bb4f503a7009245fea3a13e05ecc10459",
    ),
    "r01c02f01p01-ch4sk1fk1fl1.tiff": (
        2015567,
        "cb7f3c13b9af939e72d5b11642ad5b988bb49116c3a0457763b1869b6bc7bbc8",
    ),
    "r01c02f01p01-ch2sk1fk1fl1.tiff": (
        2110497,
        "8c6f365582a082a2951b51cec5c250c5380788f6270d7d049020fe31900c465e",
    ),
    "r01c02f01p01-ch1sk1fk1fl1.tiff": (
        2068069,
        "cb7992e3834a886c2bf80e9eb12464790fcfc8bb1f7012f84ecf103304cec820",
    ),
    "Image.csv": (85642, "af9ac4e40085925a66217a0020a9b4b4f77e7d3d7328eaef41d1f82ae620bef2"),
    "Nuclei.csv": (1639868, "18f65f8bd7c340462297520d1dfb0eff8b5f87c87c66fd8a6fb9ac7349afe990"),
    "cpjump1_metadata.csv": (
        3200348,
        "69bfe6d5c29bd9a10d49f81b2dc117900da2b7999df5640c379332c0545b251e",
    ),
    "experiment-metadata.tsv": (
        14162,
        "86d845dc152cbc3569072160e5881d550364dd9caf0336e5daa6adc5b63b1852",
    ),
    INDEX: (1572864, "6bcedf778934aabc9adb922dbab3f00eed01a994a5dfd75faa656549c1ceee46"),
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def pixel_digest(array: np.ndarray) -> str:
    return digest(array.astype("<u2", copy=False).tobytes())


def require(ok: bool, reason: str) -> None:
    if not ok:
        raise ValueError(reason)


def source_url(name: str) -> str:
    if name == INDEX:
        return f"{IMAGES}/Index.idx.xml"
    if name == "cpjump1_metadata.csv":
        return f"{STUDY}/datasplits/{name}"
    if name == "experiment-metadata.tsv":
        return f"{STUDY}/benchmark/output/{name}"
    return f"{IMAGES if name.endswith('.tiff') else ANALYSIS}/{name}"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(name: str) -> bytes:
    size, _ = SOURCES[name]
    headers = {"Range": f"bytes=0-{size - 1}"} if name == INDEX else {}
    request = Request(source_url(name), headers=headers)
    with build_opener(NoRedirect()).open(request, timeout=45) as response:
        if name == INDEX:
            require(
                response.status == 206 and response.headers.get("Content-Range") == INDEX_RANGE,
                "Unexpected instrument index range",
            )
        else:
            require(response.status == 200, f"Unexpected response for {name}")
        return response.read(size + 1)


def linked(path: Path) -> bool:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def local_bytes(path: Path, size: int) -> bytes:
    require(not linked(path) and path.is_file(), f"Missing or unsafe file: {path.name}")
    with path.open("rb") as stream:
        return stream.read(size + 1)


def publish(folder: Path, files: dict[str, bytes]) -> None:
    """Publish a complete directory once. Existing results must match byte for byte."""
    require(not linked(folder), f"Unsafe directory: {folder}")
    if folder.exists():
        for name, data in files.items():
            require(local_bytes(folder / name, len(data)) == data, f"Existing file differs: {name}")
        return
    with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
        staged = Path(tmp) / folder.name
        staged.mkdir()
        for name, data in files.items():
            (staged / name).write_bytes(data)
        staged.rename(folder)


def originals(download: bool) -> dict[str, bytes]:
    folder = ROOT / PLATE
    require(not linked(folder), "Unsafe original directory")
    missing = not folder.exists()
    require(download or not missing, "No cached source. Use --download for the public data.")
    files = {}
    for name, (size, sha) in SOURCES.items():
        data = fetch(name) if missing else local_bytes(folder / name, size)
        require(len(data) == size and digest(data) == sha, f"Source mismatch: {name}")
        files[name] = data
    if missing:
        publish(folder, files)
    return files


def control_metadata(files: dict[str, bytes]) -> dict[str, str]:
    """Confirm control status from the study, independently of the solvent column."""
    wells = csv.DictReader(io.StringIO(files["cpjump1_metadata.csv"].decode()))
    (well,) = (r for r in wells if r["Metadata_Plate"] == PLATE and r["Metadata_Well"] == "A02")
    require(
        well["Metadata_broad_sample"] == "DMSO"
        and well["Metadata_pert_type"] == "control"
        and well["Metadata_control_type"] == "negcon"
        and well["Metadata_cell_line"] == "U2OS"
        and well["Metadata_timepoint"] == "48",
        "Control assignment",
    )
    plates = csv.DictReader(io.StringIO(files["experiment-metadata.tsv"].decode()), delimiter="\t")
    (plate,) = (r for r in plates if r["Assay_Plate_Barcode"] == PLATE and r["Batch"] == BATCH)
    require(plate["Anomaly"] == "none" and plate["Cell_type"] == "U2OS", "Plate metadata")
    (image,) = csv.DictReader(io.StringIO(files["Image.csv"].decode()))
    require(
        image["Metadata_Plate"] == PLATE
        and image["Metadata_Well"] == "A02"
        and image["Metadata_Site"] == "1"
        and image["ImageNumber"] == "10"
        and float(image["Count_Nuclei"]) == COUNT,
        "CellProfiler field identity",
    )
    return image


def read_field(files: dict[str, bytes]) -> tuple[np.ndarray, list[dict]]:
    image = control_metadata(files)
    # The pinned prefix contains complete Image records for this field. The enclosing
    # document continues for other wells, so consume only completed elements.
    parser = ET.XMLPullParser(events=("end",))
    parser.feed(files[INDEX])
    records = {}
    for _, el in parser.read_events():
        if el.tag.endswith("}Image") and el.findtext("{*}URL") in files:
            row = {node.tag.split("}")[-1]: node.text for node in el}
            require(row["URL"] not in records, "Duplicate acquisition record")
            for tag in (
                "ImageResolutionX",
                "ImageResolutionY",
                "PositionX",
                "PositionY",
                "PositionZ",
            ):
                require(el.find(f"{{*}}{tag}").get("Unit") == "m", "Acquisition length unit")
            records[row["URL"]] = row

    planes, metadata = [], []
    grid = set()
    for channel, number in CHANNELS.items():
        name = f"r01c02f01p01-ch{number}sk1fk1fl1.tiff"
        data = files[name]
        row = records[name]
        require(
            row["State"] == "Ok"
            and row["ChannelID"] == str(number)
            and row["ChannelType"] == "Fluorescence"
            and (row["Row"], row["Col"], row["FieldID"]) == ("1", "2", "1")
            and (row["PlaneID"], row["TimepointID"]) == ("1", "0")
            and image[f"FileName_Orig{channel}"] == name
            and image[f"MD5Digest_Orig{channel}"]
            == hashlib.md5(data, usedforsecurity=False).hexdigest(),
            f"Channel assignment: {channel}",
        )
        grid.add((row["PositionX"], row["PositionY"], row["OrientationMatrix"]))
        for axis in "XY":
            require(
                row[f"ImageSize{axis}"] == "1080"
                and float(row[f"ImageResolution{axis}"])
                == float(image[f"Metadata_ImageResolution{axis}"])
                and float(row[f"ImageResolution{axis}"]) * 1e6 == PITCH_UM,
                f"Grid mismatch: {channel}",
            )
        with tifffile.TiffFile(io.BytesIO(data)) as tif:
            (page,) = tif.pages
            require(
                page.axes == "YX"
                and page.shape == (1080, 1080)
                and page.dtype == np.uint16
                and page.photometric == tifffile.PHOTOMETRIC.MINISBLACK,
                f"Invalid plane: {channel}",
            )
            plane = page.asarray()
        planes.append(plane)
        metadata.append(
            {
                "name": channel,
                "file": name,
                "sourceChannel": number,
                "instrumentChannel": row["ChannelName"],
                "acquired": row["AbsTime"],
                "positionXYZMetres": [float(row[f"Position{axis}"]) for axis in "XYZ"],
                "orientationMatrix": json.loads(row["OrientationMatrix"]),
                "excitationNm": int(row["MainExcitationWavelength"]),
                "emissionNm": int(row["MainEmissionWavelength"]),
                "pixelSha256": pixel_digest(plane),
                "min": int(plane.min()),
                "max": int(plane.max()),
            }
        )
    require(len(grid) == 1, "Inconsistent acquisition XY grid")
    return np.stack(planes), metadata


def coordinates(data: bytes) -> bytes:
    """Keep original subpixel decimal strings, including border nuclei, in object order."""
    rows = list(csv.DictReader(io.StringIO(data.decode())))
    require(len(rows) == COUNT, "Wrong number of nuclei")
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\n")
    writer.writerow(["Nuclei_Location_Center_X", "Nuclei_Location_Center_Y"])
    for number, row in enumerate(rows, 1):
        require(
            row["ImageNumber"] == "10" and row["ObjectNumber"] == str(number), "Object identity"
        )
        xy = [row[f"AreaShape_Center_{axis}"] for axis in "XY"]
        for axis, value in zip("XY", xy, strict=True):
            require(
                value == row[f"Location_Center_{axis}"] and 0 <= float(value) < 1080, "Centroid"
            )
        writer.writerow(xy)
    return output.getvalue().encode()


def encode_ome(stack: np.ndarray) -> bytes:
    """Encode C, Y, X with a stable UUID and no intensity or spatial transformation."""
    out = io.BytesIO()
    tifffile.imwrite(
        out,
        stack,
        ome=True,
        byteorder="<",
        photometric="minisblack",
        software="Loci microscopy QA",
        metadata={
            "axes": "CYX",
            "Name": FIELD,
            "UUID": str(uuid.uuid5(uuid.NAMESPACE_URL, f"{ANALYSIS}#{pixel_digest(stack)}")),
            "Creator": "Loci microscopy QA",
            "Channel": {"Name": list(CHANNELS)},
            "PhysicalSizeX": PITCH_UM,
            "PhysicalSizeY": PITCH_UM,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeYUnit": "µm",
        },
    )
    out.seek(0)
    with tifffile.TiffFile(out) as tif:
        (series,) = tif.series
        pixels = ET.fromstring(tif.ome_metadata).find(".//{*}Pixels")
        names = [c.get("Name") for c in pixels.findall("{*}Channel")]
        require(names == list(CHANNELS) and series.axes == "CYX", "OME channel order")
        require(series.dtype == np.uint16 and np.array_equal(series.asarray(), stack), "OME pixels")
        for axis in "XY":
            require(float(pixels.get(f"PhysicalSize{axis}")) == PITCH_UM, "OME pitch")
            require(pixels.get(f"PhysicalSize{axis}Unit") == "µm", "OME units")
    return out.getvalue()


def prepare(files: dict[str, bytes]) -> dict[str, bytes]:
    stack, channels = read_field(files)
    outputs = {OME: encode_ome(stack), POSITIONS: coordinates(files["Nuclei.csv"])}
    manifest = {
        "field": FIELD,
        "dataset": "cpg0000-jump-pilot/source_4",
        "batch": BATCH,
        "study": "https://doi.org/10.1038/s41592-024-02241-6",
        "gallery": "https://doi.org/10.1038/s41592-024-02399-z",
        "dataLicense": "CC0-1.0",
        "licenseSources": [
            "https://broadinstitute.github.io/cellpainting-gallery/citing.html",
            f"{STUDY}/README.md",
        ],
        "condition": "U2OS, DMSO vehicle negative control, 48 h",
        "sources": {
            name: {"url": source_url(name), "bytes": size, "sha256": sha}
            for name, (size, sha) in SOURCES.items()
        },
        "image": {
            "file": OME,
            "axes": "CYX",
            "shape": list(stack.shape),
            "dtype": "uint16",
            "pitchXYMicrometres": [PITCH_UM, PITCH_UM],
            "pixelSha256LittleEndianCYX": pixel_digest(stack),
            "channels": channels,
            "transform": "Stack original scalar planes. Identity XY. No intensity processing.",
        },
        "positions": {
            "file": POSITIONS,
            "count": COUNT,
            "source": "Nuclei.csv",
            "sourceColumns": ["AreaShape_Center_X", "AreaShape_Center_Y"],
            "imageNumber": 10,
            "objectNumber": "1-based CSV data row in source order",
            "coordinates": (
                "CellProfiler X column, Y row in pixels. No shift, rounding or filtering."
            ),
            "method": "Automated nuclear centroids, unreviewed",
        },
        "outputs": {
            name: {"bytes": len(data), "sha256": digest(data)} for name, data in outputs.items()
        },
        "runtime": {
            "python": platform.python_version(),
            "numpy": np.__version__,
            "tifffile": tifffile.__version__,
        },
    }
    manifest["sources"][INDEX]["contentRange"] = INDEX_RANGE
    outputs["manifest.json"] = (json.dumps(manifest, indent=2, allow_nan=False) + "\n").encode()
    return outputs


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--download",
        action="store_true",
        help="Allow one 16 MiB public download if no original directory exists.",
    )
    args = parser.parse_args()
    for folder in (ROOT.parent, ROOT):
        require(not linked(folder), "Unsafe control directory")
        if args.download:
            folder.mkdir(exist_ok=True)
    outputs = prepare(originals(args.download))
    publish(ROOT / "field", outputs)
    for name, data in outputs.items():
        print(digest(data), ROOT / "field" / name)


if __name__ == "__main__":
    main()

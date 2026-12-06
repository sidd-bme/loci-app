"""Manage a private 32 MiB HFS+ test volume for real macOS disk-full journeys."""

import argparse
import errno
import json
import os
import plistlib
import stat
import subprocess
import uuid
from pathlib import Path

SIZE = 32 * 1024**2
BLOCK = 4096


def plist(*args):
    return plistlib.loads(subprocess.check_output(args, timeout=30))


def save(path, record):
    with path.open("x") as stream:
        json.dump(record, stream, indent=2)


def owned_volume(root):
    owner = json.loads((root / "owner.json").read_text())
    mount = Path("/Volumes") / owner["name"]
    if not os.path.ismount(mount) or mount.is_symlink():
        raise ValueError("QA volume is no longer mounted")
    info = plist("diskutil", "info", "-plist", str(mount))
    matches = [
        entity
        for image in plist("hdiutil", "info", "-plist")["images"]
        if Path(image["image-path"]).resolve() == root / "volume.dmg"
        for entity in image.get("system-entities", [])
        if entity.get("dev-entry") == owner["device"]
        and entity.get("mount-point") == str(mount)
    ]
    device = mount.stat().st_dev
    if not (
        len(matches) == 1
        and info["DeviceNode"] == owner["device"]
        and info["MountPoint"] == str(mount)
        and info["VolumeName"] == owner["name"]
        and info["VolumeUUID"] == owner["uuid"]
        and info["TotalSize"] == SIZE
        and device != root.stat().st_dev
        and not (root / "volume.dmg").is_symlink()
    ):
        raise ValueError(
            "Disk image, UUID, mount, size or device does not match the QA owner"
        )
    stats = os.statvfs(mount)
    return {
        **owner,
        "mount": str(mount),
        "image": str(root / "volume.dmg"),
        "mount_dev": device,
        "evidence_dev": root.stat().st_dev,
        "capacity": info["TotalSize"],
        "available": stats.f_frsize * stats.f_bavail,
    }


def recover_attach(image, original_identity, name):
    """A failed create has no caller-owned mount yet. Recover by image and device identity."""
    item = image.lstat()
    if (
        not stat.S_ISREG(item.st_mode)
        or (item.st_dev, item.st_ino) != original_identity
    ):
        raise ValueError(
            f"QA image identity changed; inspect hdiutil info -plist for {image}"
        )
    matches = [
        entry
        for entry in plist("hdiutil", "info", "-plist")["images"]
        if Path(entry["image-path"]).resolve() == image
    ]
    if not matches:
        return
    if len(matches) == 1:
        entities = [
            e for e in matches[0].get("system-entities", []) if e.get("dev-entry")
        ]
        if len(entities) == 1:
            device = entities[0]["dev-entry"]
            actual = plist("diskutil", "info", "-plist", device)
            if (
                actual["DeviceNode"] == device
                and actual.get("VolumeName") == name
                and actual.get("TotalSize") == SIZE
            ):
                subprocess.run(
                    ["hdiutil", "detach", device],
                    check=True,
                    stdout=subprocess.PIPE,
                    timeout=30,
                )
                return
    raise ValueError(
        f"Verify the image {image} and volume {name} in hdiutil info -plist "
        "before detaching the corresponding device"
    )


def create(root):
    root.mkdir(mode=0o700, exist_ok=False)
    name = "LociQA-" + uuid.uuid4().hex[:12]
    image = root / "volume.dmg"
    subprocess.run(
        [
            "hdiutil",
            "create",
            "-size",
            "32m",
            "-fs",
            "HFS+",
            "-layout",
            "NONE",
            "-volname",
            name,
            "-type",
            "UDIF",
            str(image),
        ],
        check=True,
        stdout=subprocess.PIPE,
        timeout=30,
    )
    item = image.lstat()
    image_identity = (item.st_dev, item.st_ino)
    try:
        attached = plist(
            "hdiutil", "attach", "-nobrowse", "-noautoopen", "-plist", str(image)
        )
        mount = Path("/Volumes") / name
        entries = [
            e for e in attached["system-entities"] if e.get("mount-point") == str(mount)
        ]
        if len(entries) != 1:
            raise ValueError("Unexpected QA mount location")
        info = plist("diskutil", "info", "-plist", str(mount))
        if info["DeviceNode"] != entries[0]["dev-entry"] or info["VolumeName"] != name:
            raise ValueError("Unexpected disk image device")
        save(
            root / "owner.json",
            {"name": name, "device": info["DeviceNode"], "uuid": info["VolumeUUID"]},
        )
        state = owned_volume(root)
        (mount / "destinations").mkdir(mode=0o700)
        return state
    except BaseException as original:
        try:
            recover_attach(image, image_identity, name)
        except Exception as recovery:
            instructions = {
                "image": str(image),
                "image_dev_inode": image_identity,
                "volume": name,
                "create_failure": str(original),
                "recovery_failure": str(recovery),
                "instructions": "Run hdiutil info -plist. Verify the image path and volume name "
                "against this record and use diskutil info to verify the device before detaching it.",
            }
            save(root / "create-recovery.json", instructions)
            raise RuntimeError(
                f"Inspect the QA media recovery record {root / 'create-recovery.json'}"
            ) from recovery
        raise


def fill(root, headroom):
    before = owned_volume(root)
    padding = Path(before["mount"]) / "padding.bin"
    with os.fdopen(
        os.open(padding, os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_WRONLY, 0o600),
        "wb",
        buffering=0,
    ) as out:
        if os.fstat(out.fileno()).st_dev != before["mount_dev"]:
            raise ValueError("Padding is outside the QA volume")
        for size in (256 * 1024, BLOCK):
            block = b"Q" * size
            while out.tell() + size <= SIZE:
                try:
                    if not out.write(block):
                        raise ValueError("Empty disk padding write")
                except OSError as error:
                    if error.errno != errno.ENOSPC:
                        raise
                    break
            else:
                raise ValueError("QA volume exceeded its expected capacity")
        out.truncate(out.tell() - headroom)
        os.fsync(out.fileno())
        item = os.fstat(out.fileno())
    after = owned_volume(root)
    save(root / "padding.json", {"inode": item.st_ino, "size": item.st_size})
    if after["available"] != headroom:
        raise ValueError(f"Unexpected free space after padding: {after['available']}")
    return {
        "before": before,
        "after": after,
        "padding_bytes": item.st_size,
        "errno": errno.ENOSPC,
    }


def release(root):
    before = owned_volume(root)
    padding = Path(before["mount"]) / "padding.bin"
    spec = json.loads((root / "padding.json").read_text())
    item = padding.lstat()
    if not (
        item.st_dev == before["mount_dev"]
        and stat.S_ISREG(item.st_mode)
        and item.st_ino == spec["inode"]
        and item.st_size == spec["size"]
    ):
        raise ValueError("Padding no longer matches the file created by this run")
    padding.unlink()
    after = owned_volume(root)
    if after["available"] <= before["available"]:
        raise ValueError("Removing QA padding did not free space")
    return after


def detach(root):
    state = owned_volume(root)
    subprocess.run(
        ["hdiutil", "detach", state["device"]],
        check=True,
        stdout=subprocess.PIPE,
        timeout=30,
    )
    if os.path.ismount(state["mount"]):
        raise ValueError("QA volume is still mounted")
    return {"detached": state["uuid"], "image": state["image"]}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "action", choices=["create", "fill", "check", "release", "detach"]
    )
    parser.add_argument(
        "root", type=Path, help="New private evidence subdirectory for create"
    )
    parser.add_argument("--headroom", type=int, choices=[0, 16384], default=0)
    args = parser.parse_args()
    root = args.root.absolute()
    if root.resolve() != root:
        parser.error("Supply a canonical path with no symlink components")
    actions = {
        "create": create,
        "check": owned_volume,
        "fill": lambda r: fill(r, args.headroom),
        "release": release,
        "detach": detach,
    }
    print(json.dumps(actions[args.action](root)))

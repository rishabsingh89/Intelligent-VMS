"""Copy a quiesced recording root, verify contents, and never delete source data."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def migrate(source, destination, reserve_bytes=0):
    source, destination = Path(source).resolve(), Path(destination).resolve()
    if not source.is_dir() or not destination.is_dir():
        raise ValueError("Both storage roots must exist")
    if source == destination or source.is_relative_to(destination) or destination.is_relative_to(source):
        raise ValueError("Storage roots must be separate, non-overlapping folders")
    entries = sorted(source.rglob("*"))
    files = []
    needed = 0
    for entry in entries:
        if entry.is_symlink() or not (entry.is_dir() or entry.is_file()):
            raise ValueError("Source contains a link or unsupported file; no storage switch performed")
        relative = entry.relative_to(source)
        target = destination / relative
        for part in [target, *target.parents]:
            if part == destination:
                break
            if part.is_symlink():
                raise ValueError("Destination contains links; no storage switch performed")
        if target.exists() and entry.is_dir() != target.is_dir():
            raise ValueError("Destination file/folder conflict; existing files retained")
        if entry.is_file():
            files.append((entry, target))
            if target.exists():
                if entry.stat().st_size != target.stat().st_size or digest(entry) != digest(target):
                    raise ValueError("Destination contains conflicting files; existing files retained")
            else:
                needed += entry.stat().st_size
    if shutil.disk_usage(destination).free < needed + max(0, reserve_bytes):
        raise ValueError("Destination does not have enough free space for existing recordings and reserve")
    for entry in entries:
        if entry.is_dir():
            target = destination / entry.relative_to(source)
            existed = target.exists()
            target.mkdir(parents=True, exist_ok=True)
            if not existed and hasattr(os, "geteuid") and os.geteuid() == 0:
                metadata = entry.stat()
                os.chown(target, metadata.st_uid, metadata.st_gid)
                shutil.copystat(entry, target)
    for entry, target in files:
        if not target.exists():
            # A failed copy may leave a partial file. Keep it distinct so a retry
            # cannot mistake it for an unrelated/conflicting recording.
            partial = target.with_name(target.name + ".vms-migrating")
            if partial.exists() or partial.is_symlink():
                raise ValueError("A partial migration file exists; inspect it before retrying")
            try:
                shutil.copy2(entry, partial)
                if hasattr(os, "geteuid") and os.geteuid() == 0:
                    metadata = entry.stat()
                    os.chown(partial, metadata.st_uid, metadata.st_gid)
                if digest(entry) != digest(partial):
                    raise ValueError("Copied recording verification failed")
                partial.replace(target)
            except BaseException:
                partial.unlink(missing_ok=True)
                raise
        elif digest(entry) != digest(target):
            raise ValueError("Destination changed during verification")
    print(f"Verified {len(files)} storage files. Original files retained.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True)
    parser.add_argument("--destination", required=True)
    parser.add_argument("--reserve-bytes", type=int, default=0)
    args = parser.parse_args()
    migrate(args.source, args.destination, args.reserve_bytes)

"""Install a verified Omnizart source tree without executing upstream setup.py.

Omnizart's pinned setup.py installs build dependencies from inside its own wheel
build. That is not reproducible under isolated PEP 517 builds on Windows. The
drum rescue needs the Python package and its bundled model metadata only, so this
installer copies the exact, clean Git checkout and writes standard distribution
metadata after independently verifying the commit.
"""

from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import io
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

PACKAGE_NAME = "omnizart"
PACKAGE_VERSION = "0.6.3"
REPOSITORY_URL = "https://github.com/Music-and-Culture-Technology-Lab/omnizart.git"


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--site-packages", required=True, type=Path)
    parser.add_argument("--commit", required=True)
    return parser.parse_args()


def run_git(source: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(source), *arguments],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout).strip()
        raise RuntimeError(f"Git verification failed: {detail}")
    return result.stdout.strip()


def sha256_urlsafe(path: Path) -> tuple[str, int]:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    encoded = base64.urlsafe_b64encode(digest.digest()).rstrip(b"=").decode("ascii")
    return f"sha256={encoded}", path.stat().st_size


def tree_sha256(root: Path) -> str:
    digest = hashlib.sha256()
    for file_path in sorted(path for path in root.rglob("*") if path.is_file()):
        relative = file_path.relative_to(root).as_posix().encode("utf-8")
        digest.update(len(relative).to_bytes(4, "big"))
        digest.update(relative)
        with file_path.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
    return digest.hexdigest()


def assert_safe_child(parent: Path, child: Path) -> None:
    try:
        child.relative_to(parent)
    except ValueError as error:
        raise RuntimeError(f"Refusing an install path outside site-packages: {child}") from error
    if child == parent:
        raise RuntimeError("Refusing to replace the site-packages root.")


def extract_package_from_git(source: Path, commit: str, destination: Path) -> Path:
    result = subprocess.run(
        [
            "git",
            "-c",
            "core.autocrlf=false",
            "-C",
            str(source),
            "archive",
            "--format=tar",
            commit,
            PACKAGE_NAME,
        ],
        check=False,
        capture_output=True,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Could not read package bytes from the pinned commit: {result.stderr.decode(errors='replace').strip()}"
        )
    destination = destination.resolve()
    with tarfile.open(fileobj=io.BytesIO(result.stdout), mode="r:") as archive:
        for member in archive.getmembers():
            if member.name == PACKAGE_NAME:
                relative = Path()
            elif member.name.startswith(f"{PACKAGE_NAME}/"):
                relative = Path(member.name).relative_to(PACKAGE_NAME)
            else:
                raise RuntimeError(f"Git archive contained an unexpected path: {member.name}")
            target = (destination / relative).resolve()
            assert_safe_child(destination.parent, target)
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            if not member.isfile():
                raise RuntimeError(f"Git archive contained a non-regular entry: {member.name}")
            target.parent.mkdir(parents=True, exist_ok=True)
            extracted = archive.extractfile(member)
            if extracted is None:
                raise RuntimeError(f"Could not extract pinned package file: {member.name}")
            with extracted, target.open("wb") as output:
                shutil.copyfileobj(extracted, output)
    return destination


def write_distribution_metadata(
    directory: Path,
    *,
    commit: str,
    package_tree_sha256: str,
) -> None:
    metadata = "\n".join(
        [
            "Metadata-Version: 2.1",
            f"Name: {PACKAGE_NAME}",
            f"Version: {PACKAGE_VERSION}",
            "Summary: Pinned Omnizart source for MusiCue drum rescue",
            "Home-page: https://github.com/Music-and-Culture-Technology-Lab/omnizart",
            "License: MIT",
            "Requires-Python: >=3.8",
            "",
        ]
    )
    (directory / "METADATA").write_text(metadata, encoding="utf-8", newline="\n")
    (directory / "WHEEL").write_text(
        "Wheel-Version: 1.0\nGenerator: musicue-pinned-source\nRoot-Is-Purelib: true\nTag: py3-none-any\n",
        encoding="utf-8",
        newline="\n",
    )
    (directory / "INSTALLER").write_text(
        "musicue-pinned-source\n", encoding="utf-8", newline="\n"
    )
    (directory / "top_level.txt").write_text(
        f"{PACKAGE_NAME}\n", encoding="utf-8", newline="\n"
    )
    (directory / "direct_url.json").write_text(
        json.dumps(
            {
                "url": REPOSITORY_URL,
                "vcs_info": {
                    "commit_id": commit,
                    "requested_revision": commit,
                    "vcs": "git",
                },
            },
            separators=(",", ":"),
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
        newline="\n",
    )
    (directory / "musicue_install.json").write_text(
        json.dumps(
            {
                "commit": commit,
                "install_method": "verified-source-copy-v1",
                "package_tree_sha256": package_tree_sha256,
                "repository_url": REPOSITORY_URL,
                "schema_version": 1,
                "version": PACKAGE_VERSION,
            },
            indent=2,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
        newline="\n",
    )


def write_record(site_packages: Path, package: Path, distribution: Path) -> None:
    record_path = distribution / "RECORD"
    files = sorted(
        [path for path in package.rglob("*") if path.is_file()]
        + [path for path in distribution.rglob("*") if path.is_file() and path != record_path]
    )
    with record_path.open("w", encoding="utf-8", newline="") as target:
        writer = csv.writer(target, lineterminator="\n")
        for file_path in files:
            digest, size = sha256_urlsafe(file_path)
            writer.writerow([file_path.relative_to(site_packages).as_posix(), digest, size])
        writer.writerow([record_path.relative_to(site_packages).as_posix(), "", ""])


def main() -> int:
    arguments = parse_arguments()
    source = arguments.source.expanduser().resolve(strict=True)
    site_packages = arguments.site_packages.expanduser().resolve(strict=True)
    expected_commit = arguments.commit.strip().lower()
    if len(expected_commit) != 40 or any(character not in "0123456789abcdef" for character in expected_commit):
        raise RuntimeError("Expected commit must be a full 40-character SHA-1 identifier.")
    if run_git(source, "rev-parse", "HEAD").lower() != expected_commit:
        raise RuntimeError("Omnizart checkout is not at the pinned commit.")
    if run_git(source, "status", "--porcelain", "--untracked-files=no"):
        raise RuntimeError("Omnizart checkout contains tracked modifications.")

    source_package = source / PACKAGE_NAME
    if not source_package.is_dir() or source_package.is_symlink():
        raise RuntimeError("Pinned checkout does not contain a regular Omnizart package.")

    target_package = (site_packages / PACKAGE_NAME).resolve()
    target_distribution = (site_packages / f"{PACKAGE_NAME}-{PACKAGE_VERSION}.dist-info").resolve()
    assert_safe_child(site_packages, target_package)
    assert_safe_child(site_packages, target_distribution)

    with tempfile.TemporaryDirectory(prefix=".musicue-omnizart-", dir=site_packages) as temporary:
        staging_root = Path(temporary)
        staged_package = staging_root / PACKAGE_NAME
        staged_distribution = staging_root / f"{PACKAGE_NAME}-{PACKAGE_VERSION}.dist-info"
        extract_package_from_git(source, expected_commit, staged_package)
        package_hash = tree_sha256(staged_package)
        staged_distribution.mkdir()
        write_distribution_metadata(
            staged_distribution,
            commit=expected_commit,
            package_tree_sha256=package_hash,
        )

        if target_package.exists():
            shutil.rmtree(target_package)
        if target_distribution.exists():
            shutil.rmtree(target_distribution)
        os.replace(staged_package, target_package)
        os.replace(staged_distribution, target_distribution)

    write_record(site_packages, target_package, target_distribution)
    print(
        json.dumps(
            {
                "commit": expected_commit,
                "package_tree_sha256": tree_sha256(target_package),
                "version": PACKAGE_VERSION,
            },
            sort_keys=True,
        )
    )
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"error: {error}", file=os.sys.stderr)
        raise SystemExit(2) from error

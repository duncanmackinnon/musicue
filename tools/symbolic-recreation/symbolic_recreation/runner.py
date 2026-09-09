"""Atomic orchestration around a prepared transcription backend."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from symbolic_recreation.backend import BackendFactory, MuScriptorBackend
from symbolic_recreation.errors import RunnerError
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    RECEIPT_FILE_NAME,
    SCHEMA_VERSION,
    inspect_multitrack_midi,
    sha256_bytes,
    sha256_file,
    validate_receipt,
    validate_receipt_files,
)


def _write_bytes_durably(path: Path, payload: bytes) -> None:
    with path.open("xb") as target:
        target.write(payload)
        target.flush()
        os.fsync(target.fileno())


def _write_text_durably(path: Path, payload: str) -> None:
    with path.open("x", encoding="utf-8", newline="\n") as target:
        target.write(payload)
        target.flush()
        os.fsync(target.fileno())


def run_transcription(
    input_audio: Path,
    output_directory: Path,
    *,
    model_variant: str = "small",
    requested_device: str = "auto",
    backend_factory: BackendFactory = MuScriptorBackend.prepare,
) -> Path:
    input_path = input_audio.expanduser().resolve()
    output_path = output_directory.expanduser().resolve()

    if not input_path.is_file():
        raise RunnerError(f"Input audio file does not exist: {input_path}")
    input_bytes = input_path.stat().st_size
    if input_bytes < 1:
        raise RunnerError(f"Input audio file is empty: {input_path}")
    if output_path.exists():
        raise RunnerError(
            f"Output directory already exists: {output_path}. Choose a new directory so the "
            "result can be committed atomically."
        )

    input_sha256 = sha256_file(input_path)

    # Authentication, model loading, and transcription all happen before any output
    # directory or staging artifact is created.
    backend = backend_factory(model_variant, requested_device)
    midi_payload = backend.transcribe(input_path)
    midi_format, track_count = inspect_multitrack_midi(midi_payload)

    created_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    receipt: dict[str, Any] = {
        "schema_version": SCHEMA_VERSION,
        "status": "complete",
        "created_at": created_at,
        "input": {
            "path": str(input_path),
            "bytes": input_bytes,
            "sha256": input_sha256,
        },
        "model": {
            "family": "MuScriptor",
            "variant": backend.model_info.variant,
            "repository": backend.model_info.repository,
            "license": "CC-BY-NC-4.0",
            "weights_sha256": backend.model_info.weights_sha256,
        },
        "device": {
            "requested": backend.device_info.requested,
            "resolved": backend.device_info.resolved,
            "name": backend.device_info.name,
            "cuda_available": backend.device_info.cuda_available,
            "cuda_runtime": backend.device_info.cuda_runtime,
        },
        "tools": {
            "runner": backend.tool_versions.runner,
            "python": backend.tool_versions.python,
            "muscriptor": backend.tool_versions.muscriptor,
            "torch": backend.tool_versions.torch,
            "huggingface_hub": backend.tool_versions.huggingface_hub,
        },
        "output": {
            "path": MIDI_FILE_NAME,
            "bytes": len(midi_payload),
            "sha256": sha256_bytes(midi_payload),
            "midi_format": midi_format,
            "track_count": track_count,
        },
    }
    validate_receipt(receipt)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staging_path = Path(
        tempfile.mkdtemp(prefix=f".{output_path.name}.staging-", dir=output_path.parent)
    )
    try:
        _write_bytes_durably(staging_path / MIDI_FILE_NAME, midi_payload)
        receipt_json = json.dumps(receipt, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
        _write_text_durably(staging_path / RECEIPT_FILE_NAME, receipt_json)
        validate_receipt_files(receipt, staging_path)
        os.replace(staging_path, output_path)
    except Exception:
        shutil.rmtree(staging_path, ignore_errors=True)
        raise

    return output_path / RECEIPT_FILE_NAME


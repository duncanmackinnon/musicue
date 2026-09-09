"""Strict provenance receipt contract for symbolic transcriptions."""

from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping

from symbolic_recreation import __version__
from symbolic_recreation.errors import ReceiptValidationError

SCHEMA_VERSION = 1
MUSCRIPTOR_VERSION = "0.3.0"
MIDI_FILE_NAME = "transcription.mid"
RECEIPT_FILE_NAME = "receipt.json"

_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_MODEL_VARIANTS = frozenset({"small", "medium", "large"})


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def inspect_multitrack_midi(payload: bytes) -> tuple[int, int]:
    """Return ``(format, tracks)`` after validating the complete SMF container."""
    if len(payload) < 14 or payload[:4] != b"MThd":
        raise ReceiptValidationError("MuScriptor returned an invalid MIDI header.")

    header_length = int.from_bytes(payload[4:8], "big")
    if header_length < 6 or len(payload) < 8 + header_length:
        raise ReceiptValidationError("MuScriptor returned a truncated MIDI header.")

    midi_format = int.from_bytes(payload[8:10], "big")
    track_count = int.from_bytes(payload[10:12], "big")
    if midi_format != 1 or track_count < 2:
        raise ReceiptValidationError(
            "Transcription did not contain a type-1 multi-track MIDI "
            f"(format={midi_format}, tracks={track_count})."
        )

    cursor = 8 + header_length
    for _ in range(track_count):
        if payload[cursor : cursor + 4] != b"MTrk" or cursor + 8 > len(payload):
            raise ReceiptValidationError("MuScriptor returned a malformed MIDI track.")
        track_length = int.from_bytes(payload[cursor + 4 : cursor + 8], "big")
        cursor += 8 + track_length
        if cursor > len(payload):
            raise ReceiptValidationError("MuScriptor returned a truncated MIDI track.")
    if cursor != len(payload):
        raise ReceiptValidationError("MuScriptor returned trailing data after the MIDI tracks.")

    return midi_format, track_count


def _expect_mapping(value: Any, location: str, keys: set[str]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ReceiptValidationError(f"{location} must be an object.")
    actual = set(value)
    if actual != keys:
        missing = sorted(keys - actual)
        extra = sorted(actual - keys)
        raise ReceiptValidationError(
            f"{location} has invalid fields (missing={missing}, extra={extra})."
        )
    return value


def _expect_string(value: Any, location: str) -> str:
    if not isinstance(value, str) or not value:
        raise ReceiptValidationError(f"{location} must be a non-empty string.")
    return value


def _expect_int(value: Any, location: str, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ReceiptValidationError(f"{location} must be an integer >= {minimum}.")
    return value


def _expect_sha256(value: Any, location: str) -> str:
    text = _expect_string(value, location)
    if not _SHA256.fullmatch(text):
        raise ReceiptValidationError(f"{location} must be a lowercase SHA-256 digest.")
    return text


def validate_receipt(receipt: Any) -> None:
    root = _expect_mapping(
        receipt,
        "receipt",
        {
            "schema_version",
            "status",
            "created_at",
            "input",
            "model",
            "device",
            "tools",
            "output",
        },
    )
    if _expect_int(root["schema_version"], "schema_version", 1) != SCHEMA_VERSION:
        raise ReceiptValidationError(f"schema_version must be {SCHEMA_VERSION}.")
    if root["status"] != "complete":
        raise ReceiptValidationError("status must be 'complete'.")

    created_at = _expect_string(root["created_at"], "created_at")
    if not created_at.endswith("Z"):
        raise ReceiptValidationError("created_at must be a UTC timestamp ending in Z.")
    try:
        datetime.fromisoformat(created_at.removesuffix("Z") + "+00:00")
    except ValueError as error:
        raise ReceiptValidationError("created_at is not a valid ISO-8601 timestamp.") from error

    input_data = _expect_mapping(root["input"], "input", {"path", "bytes", "sha256"})
    input_path = Path(_expect_string(input_data["path"], "input.path"))
    if not input_path.is_absolute():
        raise ReceiptValidationError("input.path must be absolute.")
    _expect_int(input_data["bytes"], "input.bytes", 1)
    _expect_sha256(input_data["sha256"], "input.sha256")

    model = _expect_mapping(
        root["model"],
        "model",
        {"family", "variant", "repository", "license", "weights_sha256"},
    )
    if model["family"] != "MuScriptor":
        raise ReceiptValidationError("model.family must be 'MuScriptor'.")
    variant = _expect_string(model["variant"], "model.variant")
    if variant not in _MODEL_VARIANTS:
        raise ReceiptValidationError("model.variant is unsupported.")
    if model["repository"] != f"MuScriptor/muscriptor-{variant}":
        raise ReceiptValidationError("model.repository does not match model.variant.")
    if model["license"] != "CC-BY-NC-4.0":
        raise ReceiptValidationError("model.license must be 'CC-BY-NC-4.0'.")
    _expect_sha256(model["weights_sha256"], "model.weights_sha256")

    device = _expect_mapping(
        root["device"],
        "device",
        {"requested", "resolved", "name", "cuda_available", "cuda_runtime"},
    )
    _expect_string(device["requested"], "device.requested")
    _expect_string(device["resolved"], "device.resolved")
    _expect_string(device["name"], "device.name")
    if not isinstance(device["cuda_available"], bool):
        raise ReceiptValidationError("device.cuda_available must be a boolean.")
    if device["cuda_runtime"] is not None:
        _expect_string(device["cuda_runtime"], "device.cuda_runtime")

    tools = _expect_mapping(
        root["tools"],
        "tools",
        {"runner", "python", "muscriptor", "torch", "huggingface_hub"},
    )
    for key in tools:
        _expect_string(tools[key], f"tools.{key}")
    if tools["runner"] != __version__:
        raise ReceiptValidationError(f"tools.runner must be '{__version__}'.")
    if tools["muscriptor"] != MUSCRIPTOR_VERSION:
        raise ReceiptValidationError(f"tools.muscriptor must be '{MUSCRIPTOR_VERSION}'.")

    output = _expect_mapping(
        root["output"],
        "output",
        {"path", "bytes", "sha256", "midi_format", "track_count"},
    )
    if output["path"] != MIDI_FILE_NAME:
        raise ReceiptValidationError(f"output.path must be '{MIDI_FILE_NAME}'.")
    _expect_int(output["bytes"], "output.bytes", 1)
    _expect_sha256(output["sha256"], "output.sha256")
    if _expect_int(output["midi_format"], "output.midi_format") != 1:
        raise ReceiptValidationError("output.midi_format must be 1.")
    _expect_int(output["track_count"], "output.track_count", 2)


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ReceiptValidationError(f"Duplicate JSON field: {key!r}.")
        result[key] = value
    return result


def load_receipt(path: Path) -> dict[str, Any]:
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReceiptValidationError(f"Could not read receipt: {error}") from error
    validate_receipt(receipt)
    return receipt


def validate_receipt_files(receipt: Mapping[str, Any], directory: Path) -> None:
    validate_receipt(receipt)
    midi_path = directory / MIDI_FILE_NAME
    if not midi_path.is_file():
        raise ReceiptValidationError(f"Missing receipt output: {midi_path}")
    payload = midi_path.read_bytes()
    midi_format, track_count = inspect_multitrack_midi(payload)
    output = receipt["output"]
    if output["bytes"] != len(payload):
        raise ReceiptValidationError("Receipt output byte count does not match the MIDI file.")
    if output["sha256"] != sha256_bytes(payload):
        raise ReceiptValidationError("Receipt output SHA-256 does not match the MIDI file.")
    if output["midi_format"] != midi_format or output["track_count"] != track_count:
        raise ReceiptValidationError("Receipt MIDI metadata does not match the MIDI file.")


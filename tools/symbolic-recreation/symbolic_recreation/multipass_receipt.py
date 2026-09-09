"""Strict receipt contract for source-assisted symbolic transcriptions."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping

from symbolic_recreation import __version__
from symbolic_recreation.errors import ReceiptValidationError
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    MUSCRIPTOR_VERSION,
    inspect_multitrack_midi,
    sha256_bytes,
)

MULTIPASS_SCHEMA_VERSION = 1
MULTIPASS_RECEIPT_FILE_NAME = "receipt.json"
SOURCE_ROLES = ("drums", "bass", "other", "vocals")
OUTPUT_ROLE_BY_SOURCE = {
    "drums": "drums",
    "bass": "bass",
    "other": "accompaniment",
    "vocals": "lead",
}


def _mapping(value: Any, location: str, keys: set[str]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ReceiptValidationError(f"{location} must be an object.")
    actual = set(value)
    if actual != keys:
        raise ReceiptValidationError(
            f"{location} has invalid fields "
            f"(missing={sorted(keys - actual)}, extra={sorted(actual - keys)})."
        )
    return value


def _text(value: Any, location: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ReceiptValidationError(f"{location} must be a non-empty string.")
    return value


def _integer(value: Any, location: str, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ReceiptValidationError(f"{location} must be an integer >= {minimum}.")
    return value


def _number(value: Any, location: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ReceiptValidationError(f"{location} must be numeric.")
    result = float(value)
    if not minimum <= result <= maximum:
        raise ReceiptValidationError(
            f"{location} must be between {minimum} and {maximum}."
        )
    return result


def _sha256(value: Any, location: str) -> str:
    text = _text(value, location)
    if len(text) != 64 or any(character not in "0123456789abcdef" for character in text):
        raise ReceiptValidationError(f"{location} must be a lowercase SHA-256 digest.")
    return text


def _string_list(value: Any, location: str) -> list[str]:
    if not isinstance(value, list) or not value:
        raise ReceiptValidationError(f"{location} must be a non-empty string array.")
    result = [_text(item, f"{location}[]") for item in value]
    if len(result) != len(set(result)):
        raise ReceiptValidationError(f"{location} must not contain duplicates.")
    return result


def validate_multipass_receipt(receipt: Any) -> None:
    root = _mapping(
        receipt,
        "receipt",
        {
            "schema_version",
            "strategy",
            "status",
            "created_at",
            "inputs",
            "tempo_reference_role",
            "decoding",
            "model",
            "device",
            "tools",
            "output",
        },
    )
    if _integer(root["schema_version"], "schema_version", 1) != MULTIPASS_SCHEMA_VERSION:
        raise ReceiptValidationError(
            f"schema_version must be {MULTIPASS_SCHEMA_VERSION}."
        )
    if root["strategy"] != "SOURCE_ASSISTED_MULTIPASS":
        raise ReceiptValidationError("strategy must be 'SOURCE_ASSISTED_MULTIPASS'.")
    if root["status"] != "complete":
        raise ReceiptValidationError("status must be 'complete'.")
    created_at = _text(root["created_at"], "created_at")
    if not created_at.endswith("Z"):
        raise ReceiptValidationError("created_at must be UTC and end in Z.")
    try:
        datetime.fromisoformat(created_at.removesuffix("Z") + "+00:00")
    except ValueError as error:
        raise ReceiptValidationError("created_at is not valid ISO-8601.") from error

    inputs = root["inputs"]
    if not isinstance(inputs, list) or not 2 <= len(inputs) <= 4:
        raise ReceiptValidationError("inputs must contain 2 to 4 role stems.")
    seen_roles: list[str] = []
    total_notes = 0
    for index, value in enumerate(inputs):
        item = _mapping(
            value,
            f"inputs[{index}]",
            {
                "source_role",
                "output_role",
                "path",
                "bytes",
                "sha256",
                "instruments",
                "note_count",
                "decoded_instruments",
            },
        )
        source_role = _text(item["source_role"], f"inputs[{index}].source_role")
        if source_role not in SOURCE_ROLES:
            raise ReceiptValidationError(f"inputs[{index}].source_role is unsupported.")
        if source_role in seen_roles:
            raise ReceiptValidationError("Source roles must not repeat.")
        seen_roles.append(source_role)
        if item["output_role"] != OUTPUT_ROLE_BY_SOURCE[source_role]:
            raise ReceiptValidationError(
                f"inputs[{index}].output_role does not match its source role."
            )
        if not Path(_text(item["path"], f"inputs[{index}].path")).is_absolute():
            raise ReceiptValidationError(f"inputs[{index}].path must be absolute.")
        _integer(item["bytes"], f"inputs[{index}].bytes", 1)
        _sha256(item["sha256"], f"inputs[{index}].sha256")
        allowed = set(_string_list(item["instruments"], f"inputs[{index}].instruments"))
        decoded = set(
            _string_list(
                item["decoded_instruments"],
                f"inputs[{index}].decoded_instruments",
            )
        )
        if not decoded <= allowed:
            raise ReceiptValidationError(
                f"inputs[{index}] decoded an instrument outside its allowlist."
            )
        total_notes += _integer(item["note_count"], f"inputs[{index}].note_count", 1)
    if seen_roles != [role for role in SOURCE_ROLES if role in seen_roles]:
        raise ReceiptValidationError("Input stems must remain in canonical role order.")
    if root["tempo_reference_role"] not in seen_roles:
        raise ReceiptValidationError("tempo_reference_role must name one input role.")

    decoding = _mapping(
        root["decoding"],
        "decoding",
        {
            "beam_size",
            "cfg_coef",
            "batch_size",
            "prelude_forcing",
            "sampling",
            "dtype",
            "tempo_detection",
            "velocity_profile",
        },
    )
    _integer(decoding["beam_size"], "decoding.beam_size", 1)
    _number(decoding["cfg_coef"], "decoding.cfg_coef", 0.1, 4.0)
    if decoding["batch_size"] != 1:
        raise ReceiptValidationError("decoding.batch_size must be 1.")
    if decoding["prelude_forcing"] is not True or decoding["sampling"] is not False:
        raise ReceiptValidationError(
            "Multipass decoding must use deterministic prelude-forced beam search."
        )
    if decoding["dtype"] not in {"float16", "float32", "bfloat16"}:
        raise ReceiptValidationError("decoding.dtype is unsupported.")
    if decoding["tempo_detection"] != "best-effort":
        raise ReceiptValidationError("decoding.tempo_detection must be 'best-effort'.")
    if decoding["velocity_profile"] != "stem-rms-percentile-v1":
        raise ReceiptValidationError("decoding.velocity_profile is unsupported.")

    model = _mapping(
        root["model"],
        "model",
        {"family", "variant", "repository", "license", "weights_sha256"},
    )
    if model["family"] != "MuScriptor":
        raise ReceiptValidationError("model.family must be 'MuScriptor'.")
    variant = _text(model["variant"], "model.variant")
    if variant not in {"small", "medium", "large"}:
        raise ReceiptValidationError("model.variant is unsupported.")
    if model["repository"] != f"MuScriptor/muscriptor-{variant}":
        raise ReceiptValidationError("model.repository does not match model.variant.")
    if model["license"] != "CC-BY-NC-4.0":
        raise ReceiptValidationError("model.license must be 'CC-BY-NC-4.0'.")
    _sha256(model["weights_sha256"], "model.weights_sha256")

    device = _mapping(
        root["device"],
        "device",
        {"requested", "resolved", "name", "cuda_available", "cuda_runtime"},
    )
    _text(device["requested"], "device.requested")
    _text(device["resolved"], "device.resolved")
    _text(device["name"], "device.name")
    if not isinstance(device["cuda_available"], bool):
        raise ReceiptValidationError("device.cuda_available must be boolean.")
    if device["cuda_runtime"] is not None:
        _text(device["cuda_runtime"], "device.cuda_runtime")

    tools = _mapping(
        root["tools"],
        "tools",
        {"runner", "python", "muscriptor", "torch", "huggingface_hub"},
    )
    for key, value in tools.items():
        _text(value, f"tools.{key}")
    if tools["runner"] != __version__ or tools["muscriptor"] != MUSCRIPTOR_VERSION:
        raise ReceiptValidationError("Pinned runner or MuScriptor version does not match.")

    output = _mapping(
        root["output"],
        "output",
        {"path", "bytes", "sha256", "midi_format", "track_count", "note_count"},
    )
    if output["path"] != MIDI_FILE_NAME:
        raise ReceiptValidationError(f"output.path must be '{MIDI_FILE_NAME}'.")
    _integer(output["bytes"], "output.bytes", 1)
    _sha256(output["sha256"], "output.sha256")
    if output["midi_format"] != 1:
        raise ReceiptValidationError("output.midi_format must be 1.")
    _integer(output["track_count"], "output.track_count", 3)
    if _integer(output["note_count"], "output.note_count", 1) != total_notes:
        raise ReceiptValidationError("output.note_count must equal the pass note total.")


def load_multipass_receipt(path: Path) -> dict[str, Any]:
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReceiptValidationError(f"Could not read multipass receipt: {error}") from error
    validate_multipass_receipt(receipt)
    return receipt


def validate_multipass_receipt_files(
    receipt: Mapping[str, Any], directory: Path
) -> None:
    validate_multipass_receipt(receipt)
    midi_path = directory / MIDI_FILE_NAME
    if not midi_path.is_file():
        raise ReceiptValidationError(f"Missing multipass MIDI: {midi_path}")
    payload = midi_path.read_bytes()
    midi_format, track_count = inspect_multitrack_midi(payload)
    output = receipt["output"]
    if output["bytes"] != len(payload) or output["sha256"] != sha256_bytes(payload):
        raise ReceiptValidationError("Multipass MIDI does not match its receipt.")
    if output["midi_format"] != midi_format or output["track_count"] != track_count:
        raise ReceiptValidationError("Multipass MIDI structure does not match its receipt.")

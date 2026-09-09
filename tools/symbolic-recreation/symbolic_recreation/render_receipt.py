"""Strict receipt contracts for deterministic symbolic rendering."""

from __future__ import annotations

import json
import hashlib
import math
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping

import numpy as np
import soundfile as sf

from symbolic_recreation.errors import ReceiptValidationError
from symbolic_recreation.midi_roles import (
    CLASSIFIER_NAME,
    CLASSIFIER_VERSION,
    ROLE_ORDER,
    classifier_source_sha256,
)
from symbolic_recreation.receipt import sha256_file
from symbolic_recreation.synth import FLUIDSYNTH_VERSION, SOUNDFONT_NAME

RENDER_SCHEMA_VERSION = 1
CLASSIFICATION_SCHEMA_VERSION = 2
CLASSIFICATION_RESOLUTION_SCHEMA_VERSION = 1
RENDERER_NAME = "MusiCue deterministic MIDI renderer"
RENDERER_VERSION = "1.0.0"
RENDER_RECEIPT_FILE = "render-receipt.json"
CLASSIFICATION_RECEIPT_FILE = "classification-receipt.json"
CLASSIFICATION_RESOLUTION_FILE = "classification-resolution.json"

_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_TRACK_KEYS = {
    "index",
    "name",
    "note_count",
    "channels",
    "programs",
    "candidates",
    "assigned_role",
    "evidence",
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


def _string(value: Any, location: str) -> str:
    if not isinstance(value, str) or not value:
        raise ReceiptValidationError(f"{location} must be a non-empty string.")
    return value


def _integer(value: Any, location: str, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ReceiptValidationError(f"{location} must be an integer >= {minimum}.")
    return value


def _number(value: Any, location: str, minimum: float = 0.0) -> float:
    if isinstance(value, bool) or not isinstance(value, (float, int)):
        raise ReceiptValidationError(f"{location} must be a finite number >= {minimum}.")
    result = float(value)
    if not math.isfinite(result) or result < minimum:
        raise ReceiptValidationError(f"{location} must be a finite number >= {minimum}.")
    return result


def _sha256(value: Any, location: str) -> str:
    text = _string(value, location)
    if not _SHA256.fullmatch(text):
        raise ReceiptValidationError(f"{location} must be a lowercase SHA-256 digest.")
    return text


def _utc_timestamp(value: Any, location: str) -> str:
    text = _string(value, location)
    if not text.endswith("Z"):
        raise ReceiptValidationError(f"{location} must end in Z.")
    try:
        datetime.fromisoformat(text.removesuffix("Z") + "+00:00")
    except ValueError as error:
        raise ReceiptValidationError(f"{location} is not a valid UTC timestamp.") from error
    return text


def _string_list(value: Any, location: str) -> list[str]:
    if not isinstance(value, list):
        raise ReceiptValidationError(f"{location} must be an array.")
    result = [_string(item, f"{location}[{index}]") for index, item in enumerate(value)]
    if len(result) != len(set(result)):
        raise ReceiptValidationError(f"{location} must not contain duplicates.")
    return result


def _int_list(value: Any, location: str, minimum: int, maximum: int) -> list[int]:
    if not isinstance(value, list):
        raise ReceiptValidationError(f"{location} must be an array.")
    result: list[int] = []
    for index, item in enumerate(value):
        integer = _integer(item, f"{location}[{index}]", minimum)
        if integer > maximum:
            raise ReceiptValidationError(f"{location}[{index}] must be <= {maximum}.")
        result.append(integer)
    if result != sorted(set(result)):
        raise ReceiptValidationError(f"{location} must be sorted and unique.")
    return result


def _validate_input(value: Any) -> Mapping[str, Any]:
    result = _mapping(
        value,
        "input",
        {"path", "bytes", "sha256", "midi_format", "track_count", "ticks_per_beat"},
    )
    if not Path(_string(result["path"], "input.path")).is_absolute():
        raise ReceiptValidationError("input.path must be absolute.")
    _integer(result["bytes"], "input.bytes", 1)
    _sha256(result["sha256"], "input.sha256")
    if _integer(result["midi_format"], "input.midi_format") != 1:
        raise ReceiptValidationError("input.midi_format must be 1.")
    _integer(result["track_count"], "input.track_count", 2)
    _integer(result["ticks_per_beat"], "input.ticks_per_beat", 1)
    return result


def _validate_renderer(value: Any) -> None:
    renderer = _mapping(value, "renderer", {"name", "version"})
    if renderer["name"] != RENDERER_NAME or renderer["version"] != RENDERER_VERSION:
        raise ReceiptValidationError("renderer name/version does not match this implementation.")


def _validate_track(value: Any, location: str) -> Mapping[str, Any]:
    track = _mapping(value, location, _TRACK_KEYS)
    _integer(track["index"], f"{location}.index")
    _string(track["name"], f"{location}.name")
    _integer(track["note_count"], f"{location}.note_count", 1)
    _int_list(track["channels"], f"{location}.channels", 0, 15)
    _int_list(track["programs"], f"{location}.programs", 0, 127)
    candidates = _string_list(track["candidates"], f"{location}.candidates")
    if any(role not in ROLE_ORDER for role in candidates):
        raise ReceiptValidationError(f"{location}.candidates contains an unknown role.")
    assigned = track["assigned_role"]
    if assigned is not None and assigned not in ROLE_ORDER:
        raise ReceiptValidationError(f"{location}.assigned_role is invalid.")
    if assigned is not None and candidates != [assigned]:
        raise ReceiptValidationError(f"{location}.candidates must contain only the assigned role.")
    _string_list(track["evidence"], f"{location}.evidence")
    return track


def _canonical_json(value: Any) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


def classification_subject_sha256(
    *,
    input_data: Mapping[str, Any],
    runner_provenance_sha256: str | None,
    classifier: Mapping[str, Any],
    classification: Mapping[str, Any],
) -> str:
    input_binding = {
        key: input_data[key]
        for key in ("bytes", "sha256", "midi_format", "track_count", "ticks_per_beat")
    }
    return hashlib.sha256(
        b"musicue-midi-classification-review-v1\0"
        + _canonical_json(
            {
                "input": input_binding,
                "runner_provenance_sha256": runner_provenance_sha256,
                "classifier": dict(classifier),
                "classification": dict(classification),
            }
        )
    ).hexdigest()


def _validate_common(receipt: Any, status: str, keys: set[str]) -> Mapping[str, Any]:
    root = _mapping(receipt, "receipt", keys)
    if _integer(root["schema_version"], "schema_version", 1) != RENDER_SCHEMA_VERSION:
        raise ReceiptValidationError(f"schema_version must be {RENDER_SCHEMA_VERSION}.")
    if root["status"] != status:
        raise ReceiptValidationError(f"status must be {status!r}.")
    _utc_timestamp(root["created_at"], "created_at")
    _validate_input(root["input"])
    _validate_renderer(root["renderer"])
    return root


def validate_classification_receipt(receipt: Any) -> None:
    if not isinstance(receipt, Mapping):
        raise ReceiptValidationError("receipt must be an object.")
    version = receipt.get("schema_version")
    if version == RENDER_SCHEMA_VERSION:
        root = _validate_common(
            receipt,
            "needs_review",
            {"schema_version", "status", "created_at", "input", "renderer", "classification"},
        )
    elif version == CLASSIFICATION_SCHEMA_VERSION:
        root = _mapping(
            receipt,
            "receipt",
            {
                "schema_version",
                "status",
                "created_at",
                "input",
                "renderer",
                "runner_provenance_sha256",
                "classifier",
                "subject_sha256",
                "classification",
            },
        )
        if root["status"] != "needs_review":
            raise ReceiptValidationError("status must be 'needs_review'.")
        _utc_timestamp(root["created_at"], "created_at")
        _validate_input(root["input"])
        _validate_renderer(root["renderer"])
        runner_provenance = root["runner_provenance_sha256"]
        if runner_provenance is not None:
            _sha256(runner_provenance, "runner_provenance_sha256")
        classifier = _mapping(
            root["classifier"], "classifier", {"name", "version", "source_sha256"}
        )
        if classifier["name"] != CLASSIFIER_NAME or classifier["version"] != CLASSIFIER_VERSION:
            raise ReceiptValidationError("classifier name/version does not match this implementation.")
        classifier_sha = _sha256(classifier["source_sha256"], "classifier.source_sha256")
        if classifier_sha != classifier_source_sha256():
            raise ReceiptValidationError("classifier source hash does not match this implementation.")
        _sha256(root["subject_sha256"], "subject_sha256")
    else:
        raise ReceiptValidationError(
            f"classification schema_version must be {RENDER_SCHEMA_VERSION} or "
            f"{CLASSIFICATION_SCHEMA_VERSION}."
        )
    classification = _mapping(root["classification"], "classification", {"reason", "tracks"})
    _string(classification["reason"], "classification.reason")
    tracks = classification["tracks"]
    if not isinstance(tracks, list):
        raise ReceiptValidationError("classification.tracks must be an array.")
    indexes = [
        _validate_track(track, f"classification.tracks[{index}]")["index"]
        for index, track in enumerate(tracks)
    ]
    if indexes != sorted(set(indexes)):
        raise ReceiptValidationError("classification track indexes must be sorted and unique.")
    if version == CLASSIFICATION_SCHEMA_VERSION:
        expected_subject = classification_subject_sha256(
            input_data=root["input"],
            runner_provenance_sha256=root["runner_provenance_sha256"],
            classifier=root["classifier"],
            classification=classification,
        )
        if root["subject_sha256"] != expected_subject:
            raise ReceiptValidationError("classification subject fingerprint is stale or invalid.")


def validate_classification_resolution(
    resolution: Any,
    classification_receipt: Mapping[str, Any],
) -> dict[int, str]:
    validate_classification_receipt(classification_receipt)
    if classification_receipt["schema_version"] != CLASSIFICATION_SCHEMA_VERSION:
        raise ReceiptValidationError("Legacy classification receipts cannot be manually resolved.")
    root = _mapping(
        resolution,
        "resolution",
        {
            "schema_version",
            "status",
            "reviewed_at",
            "reviewed_by",
            "subject_sha256",
            "input_sha256",
            "runner_provenance_sha256",
            "classifier_sha256",
            "assignments",
        },
    )
    if root["schema_version"] != CLASSIFICATION_RESOLUTION_SCHEMA_VERSION:
        raise ReceiptValidationError(
            f"resolution.schema_version must be {CLASSIFICATION_RESOLUTION_SCHEMA_VERSION}."
        )
    if root["status"] != "approved":
        raise ReceiptValidationError("resolution.status must be 'approved'.")
    _utc_timestamp(root["reviewed_at"], "resolution.reviewed_at")
    reviewed_by = _string(root["reviewed_by"], "resolution.reviewed_by").strip()
    if not reviewed_by or len(reviewed_by) > 200:
        raise ReceiptValidationError("resolution.reviewed_by must contain 1 to 200 characters.")
    for key in (
        "subject_sha256",
        "input_sha256",
        "runner_provenance_sha256",
        "classifier_sha256",
    ):
        _sha256(root[key], f"resolution.{key}")
    if root["subject_sha256"] != classification_receipt["subject_sha256"]:
        raise ReceiptValidationError("resolution is bound to a different classification subject.")
    if root["input_sha256"] != classification_receipt["input"]["sha256"]:
        raise ReceiptValidationError("resolution is bound to a different MIDI artifact.")
    if root["runner_provenance_sha256"] != classification_receipt["runner_provenance_sha256"]:
        raise ReceiptValidationError("resolution is bound to different runner provenance.")
    if root["classifier_sha256"] != classification_receipt["classifier"]["source_sha256"]:
        raise ReceiptValidationError("resolution is bound to a different classifier implementation.")

    assignments_value = root["assignments"]
    if not isinstance(assignments_value, list):
        raise ReceiptValidationError("resolution.assignments must be an array.")
    assignments: dict[int, str] = {}
    for index, value in enumerate(assignments_value):
        item = _mapping(
            value,
            f"resolution.assignments[{index}]",
            {"track_index", "assigned_role"},
        )
        track_index = _integer(
            item["track_index"], f"resolution.assignments[{index}].track_index", 0
        )
        role = _string(item["assigned_role"], f"resolution.assignments[{index}].assigned_role")
        if role not in ROLE_ORDER:
            raise ReceiptValidationError(
                f"resolution.assignments[{index}].assigned_role is invalid."
            )
        if track_index in assignments:
            raise ReceiptValidationError("resolution track indexes must be unique.")
        assignments[track_index] = role
    if list(assignments) != sorted(assignments):
        raise ReceiptValidationError("resolution assignments must be sorted by track index.")
    return assignments


def load_classification_resolution(
    path: Path,
    classification_receipt: Mapping[str, Any],
) -> tuple[dict[str, Any], dict[int, str], str]:
    try:
        payload = path.read_bytes()
        value = json.loads(payload.decode("utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReceiptValidationError(f"Could not read classification resolution: {error}") from error
    assignments = validate_classification_resolution(value, classification_receipt)
    return value, assignments, hashlib.sha256(payload).hexdigest()


def validate_render_receipt(receipt: Any) -> None:
    root_keys = {
        "schema_version",
        "status",
        "created_at",
        "input",
        "renderer",
        "fluidsynth",
        "soundfont",
        "audio",
        "classification",
        "outputs",
    }
    if isinstance(receipt, Mapping) and "manual_resolution" in receipt:
        root_keys.add("manual_resolution")
    root = _validate_common(
        receipt,
        "complete",
        root_keys,
    )
    synth = _mapping(root["fluidsynth"], "fluidsynth", {"path", "version", "sha256"})
    if not Path(_string(synth["path"], "fluidsynth.path")).is_absolute():
        raise ReceiptValidationError("fluidsynth.path must be absolute.")
    if synth["version"] != FLUIDSYNTH_VERSION:
        raise ReceiptValidationError(f"fluidsynth.version must be {FLUIDSYNTH_VERSION}.")
    _sha256(synth["sha256"], "fluidsynth.sha256")

    soundfont = _mapping(root["soundfont"], "soundfont", {"path", "name", "sha256"})
    if not Path(_string(soundfont["path"], "soundfont.path")).is_absolute():
        raise ReceiptValidationError("soundfont.path must be absolute.")
    if soundfont["name"] != SOUNDFONT_NAME:
        raise ReceiptValidationError(f"soundfont.name must be {SOUNDFONT_NAME!r}.")
    _sha256(soundfont["sha256"], "soundfont.sha256")

    audio = _mapping(
        root["audio"],
        "audio",
        {
            "sample_rate",
            "channels",
            "bits_per_sample",
            "duration_seconds",
            "frames",
            "base_synth_gain",
            "shared_gain",
            "target_peak",
        },
    )
    if _integer(audio["sample_rate"], "audio.sample_rate") != 44_100:
        raise ReceiptValidationError("audio.sample_rate must be 44100.")
    if _integer(audio["channels"], "audio.channels") != 2:
        raise ReceiptValidationError("audio.channels must be 2.")
    if _integer(audio["bits_per_sample"], "audio.bits_per_sample") != 24:
        raise ReceiptValidationError("audio.bits_per_sample must be 24.")
    duration = _number(audio["duration_seconds"], "audio.duration_seconds", 0.001)
    frames = _integer(audio["frames"], "audio.frames", 1)
    if frames != round(duration * 44_100):
        raise ReceiptValidationError("audio.frames does not match duration_seconds.")
    _number(audio["base_synth_gain"], "audio.base_synth_gain", 0.000001)
    gain = _number(audio["shared_gain"], "audio.shared_gain", 0.000001)
    if gain > 1:
        raise ReceiptValidationError("audio.shared_gain must be <= 1.")
    target_peak = _number(audio["target_peak"], "audio.target_peak", 0.000001)
    if target_peak >= 1:
        raise ReceiptValidationError("audio.target_peak must be < 1.")

    classification = _mapping(
        root["classification"], "classification", {"role_order", "tracks"}
    )
    role_order = _string_list(classification["role_order"], "classification.role_order")
    expected_order = [role for role in ROLE_ORDER if role in role_order]
    if role_order != expected_order or not 2 <= len(role_order) <= 6:
        raise ReceiptValidationError("classification.role_order is invalid.")
    tracks = classification["tracks"]
    if not isinstance(tracks, list) or not tracks:
        raise ReceiptValidationError("classification.tracks must be a non-empty array.")
    validated_tracks = [
        _validate_track(track, f"classification.tracks[{index}]")
        for index, track in enumerate(tracks)
    ]
    if any(track["assigned_role"] not in role_order for track in validated_tracks):
        raise ReceiptValidationError("Every classified track must have an output role.")

    manual_resolution = root.get("manual_resolution")
    if manual_resolution is not None:
        resolution = _mapping(
            manual_resolution,
            "manual_resolution",
            {
                "schema_version",
                "status",
                "reviewed_at",
                "reviewed_by",
                "subject_sha256",
                "input_sha256",
                "runner_provenance_sha256",
                "classifier_sha256",
                "assignments",
                "resolution_sha256",
            },
        )
        if resolution["schema_version"] != CLASSIFICATION_RESOLUTION_SCHEMA_VERSION:
            raise ReceiptValidationError("manual_resolution.schema_version is invalid.")
        if resolution["status"] != "approved":
            raise ReceiptValidationError("manual_resolution.status must be 'approved'.")
        _utc_timestamp(resolution["reviewed_at"], "manual_resolution.reviewed_at")
        _string(resolution["reviewed_by"], "manual_resolution.reviewed_by")
        for key in (
            "subject_sha256",
            "input_sha256",
            "runner_provenance_sha256",
            "classifier_sha256",
            "resolution_sha256",
        ):
            _sha256(resolution[key], f"manual_resolution.{key}")
        if resolution["input_sha256"] != root["input"]["sha256"]:
            raise ReceiptValidationError("manual_resolution is bound to a different MIDI input.")
        assignments = resolution["assignments"]
        if not isinstance(assignments, list) or not assignments:
            raise ReceiptValidationError("manual_resolution.assignments must be non-empty.")
        seen_indexes: list[int] = []
        tracks_by_index = {track["index"]: track for track in validated_tracks}
        for index, assignment_value in enumerate(assignments):
            assignment = _mapping(
                assignment_value,
                f"manual_resolution.assignments[{index}]",
                {"track_index", "assigned_role"},
            )
            track_index = _integer(
                assignment["track_index"],
                f"manual_resolution.assignments[{index}].track_index",
            )
            role = _string(
                assignment["assigned_role"],
                f"manual_resolution.assignments[{index}].assigned_role",
            )
            track = tracks_by_index.get(track_index)
            if role not in ROLE_ORDER or track is None or track["assigned_role"] != role:
                raise ReceiptValidationError(
                    "manual_resolution assignment does not match the rendered classification."
                )
            if f"manual review selected {role} from recorded candidates" not in track["evidence"]:
                raise ReceiptValidationError(
                    "manual_resolution assignment lacks its classification audit evidence."
                )
            seen_indexes.append(track_index)
        if seen_indexes != sorted(set(seen_indexes)):
            raise ReceiptValidationError(
                "manual_resolution assignments must be sorted and unique."
            )

    outputs = root["outputs"]
    if not isinstance(outputs, list) or len(outputs) != len(role_order):
        raise ReceiptValidationError("outputs must contain exactly one entry per role.")
    for index, output_value in enumerate(outputs):
        location = f"outputs[{index}]"
        output = _mapping(
            output_value,
            location,
            {"ordinal", "role", "label", "path", "bytes", "sha256", "frames", "peak", "rms"},
        )
        if _integer(output["ordinal"], f"{location}.ordinal", 1) != index + 1:
            raise ReceiptValidationError(f"{location}.ordinal is invalid.")
        if output["role"] != role_order[index]:
            raise ReceiptValidationError(f"{location}.role is out of order.")
        _string(output["label"], f"{location}.label")
        path = Path(_string(output["path"], f"{location}.path"))
        if path.is_absolute() or path.name != str(path) or path.suffix.casefold() != ".wav":
            raise ReceiptValidationError(f"{location}.path must be a relative WAV filename.")
        _integer(output["bytes"], f"{location}.bytes", 45)
        _sha256(output["sha256"], f"{location}.sha256")
        if _integer(output["frames"], f"{location}.frames", 1) != frames:
            raise ReceiptValidationError(f"{location}.frames is invalid.")
        peak = _number(output["peak"], f"{location}.peak", 0.000001)
        if peak > target_peak + (2 / 8_388_608):
            raise ReceiptValidationError(f"{location}.peak exceeds the safe target.")
        _number(output["rms"], f"{location}.rms", 0.00000001)


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ReceiptValidationError(f"Duplicate JSON field: {key!r}.")
        result[key] = value
    return result


def load_render_receipt(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_reject_duplicate_keys)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReceiptValidationError(f"Could not read render receipt: {error}") from error
    validate_render_receipt(value)
    return value


def validate_render_receipt_files(receipt: Mapping[str, Any], directory: Path) -> None:
    validate_render_receipt(receipt)
    expected_names = {RENDER_RECEIPT_FILE, *(output["path"] for output in receipt["outputs"])}
    actual_names = {path.name for path in directory.iterdir()}
    if actual_names != expected_names:
        raise ReceiptValidationError(
            f"Render directory contents differ from receipt "
            f"(missing={sorted(expected_names - actual_names)}, "
            f"extra={sorted(actual_names - expected_names)})."
        )
    audio = receipt["audio"]
    for output in receipt["outputs"]:
        path = directory / output["path"]
        if not path.is_file():
            raise ReceiptValidationError(f"Missing rendered role: {path}")
        if path.stat().st_size != output["bytes"] or sha256_file(path) != output["sha256"]:
            raise ReceiptValidationError(f"Rendered role does not match its receipt: {path.name}")
        info = sf.info(path)
        if (
            info.format != "WAV"
            or info.subtype != "PCM_24"
            or info.samplerate != audio["sample_rate"]
            or info.channels != audio["channels"]
            or info.frames != audio["frames"]
        ):
            raise ReceiptValidationError(f"Rendered role has invalid WAV properties: {path.name}")
        samples, _ = sf.read(path, dtype="float64", always_2d=True)
        if not np.isfinite(samples).all():
            raise ReceiptValidationError(f"Rendered role contains non-finite samples: {path.name}")
        peak = float(np.max(np.abs(samples)))
        if peak <= 0 or peak > audio["target_peak"] + (2 / 8_388_608):
            raise ReceiptValidationError(f"Rendered role is silent or clipped: {path.name}")

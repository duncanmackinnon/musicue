"""Fail-closed adapter for the pinned Omnizart drum-only rescue model."""

from __future__ import annotations

import json
import math
import os
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Protocol

from symbolic_recreation.errors import ReceiptValidationError, RunnerError
from symbolic_recreation.receipt import sha256_bytes, sha256_file

PERCUSSION_RESCUE_PROTOCOL_VERSION = 1
PERCUSSION_RESCUE_PROVIDER = "Omnizart"
PERCUSSION_RESCUE_VERSION = "0.6.3"
PERCUSSION_RESCUE_REPOSITORY = (
    "Music-and-Culture-Technology-Lab/omnizart"
)
PERCUSSION_RESCUE_REPOSITORY_URL = (
    "https://github.com/Music-and-Culture-Technology-Lab/omnizart"
)
PERCUSSION_RESCUE_COMMIT = "bcd8cb44d4da66ce87df10b6abee5c35a8cc2886"
PERCUSSION_RESCUE_LICENSE = "MIT"
PERCUSSION_RESCUE_LICENSE_URL = (
    f"{PERCUSSION_RESCUE_REPOSITORY_URL}/blob/{PERCUSSION_RESCUE_COMMIT}/LICENSE"
)
PERCUSSION_RESCUE_MODEL_NAME = "drum_keras"
PERCUSSION_RESCUE_RELEASE_TAG = "checkpoints-20211001"
PERCUSSION_RESCUE_RELEASE_URL = (
    f"{PERCUSSION_RESCUE_REPOSITORY_URL}/releases/tag/"
    f"{PERCUSSION_RESCUE_RELEASE_TAG}"
)
PERCUSSION_RESCUE_MAPPING_PROFILE = "omnizart-three-class-gm-v1"
PERCUSSION_RESCUE_EVENT_DURATION_SECONDS = 0.05
PERCUSSION_RESCUE_VELOCITY = 100
PERCUSSION_RESCUE_MAX_EVENTS = 10_000
PERCUSSION_RESCUE_TIMEOUT_SECONDS = 20 * 60

PERCUSSION_RESCUE_MODEL_FILES = (
    {
        "path": "configurations.yaml",
        "bytes": 4_183,
        "sha256": "2f7b0b0b7f41f324b8ac38e8cdd53df949a965f09d4ee1f7fb35bd9d76ae6755",
    },
    {
        "path": "saved_model.pb",
        "bytes": 1_829_175,
        "sha256": "6536f2fd67472cf8fcaea89888410eb6c09b4e3ac72664cb9fffe7441aa6559b",
    },
    {
        "path": "variables/variables.index",
        "bytes": 5_018,
        "sha256": "dde6e23dd1a5d2452a8c62cc08ea3e73b8a482d7f285103870587cf0ac958600",
    },
    {
        "path": "variables/variables.data-00000-of-00001",
        "bytes": 31_090_686,
        "sha256": "9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464",
    },
)

PERCUSSION_RESCUE_GM_MAPPING = (
    {"source_class": "bass_drum", "gm_pitch": 35, "gm_name": "Acoustic Bass Drum"},
    {"source_class": "snare", "gm_pitch": 38, "gm_name": "Acoustic Snare"},
    {"source_class": "hihat", "gm_pitch": 42, "gm_name": "Closed Hi-Hat"},
)
PERCUSSION_RESCUE_GM_PITCHES = tuple(
    item["gm_pitch"] for item in PERCUSSION_RESCUE_GM_MAPPING
)


@dataclass(frozen=True)
class PercussionRescueResult:
    """Validated, role-bound drum events plus normalized provenance."""

    events: tuple[object, ...]
    decoded_note_count: int
    event_sha256: str
    provenance: Mapping[str, Any]


class PercussionRescueRunner(Protocol):
    def transcribe(self, input_audio: Path) -> PercussionRescueResult:
        """Transcribe one already-separated drum stem or fail without output."""


def _mapping(value: Any, location: str, fields: set[str]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ReceiptValidationError(f"{location} must be an object.")
    actual = set(value)
    if actual != fields:
        raise ReceiptValidationError(
            f"{location} has invalid fields "
            f"(missing={sorted(fields - actual)}, extra={sorted(actual - fields)})."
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


def _sha256(value: Any, location: str) -> str:
    digest = _text(value, location)
    if len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise ReceiptValidationError(f"{location} must be a lowercase SHA-256 digest.")
    return digest


def _canonical_event_payload(events: list[Mapping[str, Any]]) -> bytes:
    canonical = [
        [event["onset_seconds_hex"], event["gm_pitch"]]
        for event in events
    ]
    return json.dumps(canonical, separators=(",", ":"), ensure_ascii=False).encode(
        "utf-8"
    )


def validate_percussion_rescue_receipt(
    receipt: Any,
    *,
    expected_input: Path | None = None,
    expected_adapter: Path | None = None,
) -> None:
    """Validate the exact external adapter result; no permissive fields are allowed."""

    root = _mapping(
        receipt,
        "percussion rescue receipt",
        {
            "schema_version",
            "status",
            "role",
            "input",
            "provider",
            "model",
            "mapping",
            "adapter",
            "tools",
            "events",
            "event_sha256",
        },
    )
    if root["schema_version"] != PERCUSSION_RESCUE_PROTOCOL_VERSION:
        raise ReceiptValidationError("Unsupported percussion rescue protocol version.")
    if root["status"] != "complete" or root["role"] != "drums":
        raise ReceiptValidationError("Percussion rescue must be a complete drums-only result.")

    input_data = _mapping(root["input"], "input", {"path", "bytes", "sha256"})
    input_path = Path(_text(input_data["path"], "input.path"))
    if not input_path.is_absolute():
        raise ReceiptValidationError("input.path must be absolute.")
    _integer(input_data["bytes"], "input.bytes", 1)
    _sha256(input_data["sha256"], "input.sha256")
    if expected_input is not None:
        resolved_input = expected_input.expanduser().resolve()
        if input_path.resolve() != resolved_input:
            raise ReceiptValidationError("Percussion rescue input path does not match.")
        if not resolved_input.is_file():
            raise ReceiptValidationError("Percussion rescue input no longer exists.")
        if (
            input_data["bytes"] != resolved_input.stat().st_size
            or input_data["sha256"] != sha256_file(resolved_input)
        ):
            raise ReceiptValidationError("Percussion rescue input hash does not match.")

    provider = _mapping(
        root["provider"],
        "provider",
        {"family", "version", "repository", "repository_url", "commit", "license", "license_url"},
    )
    expected_provider = {
        "family": PERCUSSION_RESCUE_PROVIDER,
        "version": PERCUSSION_RESCUE_VERSION,
        "repository": PERCUSSION_RESCUE_REPOSITORY,
        "repository_url": PERCUSSION_RESCUE_REPOSITORY_URL,
        "commit": PERCUSSION_RESCUE_COMMIT,
        "license": PERCUSSION_RESCUE_LICENSE,
        "license_url": PERCUSSION_RESCUE_LICENSE_URL,
    }
    if dict(provider) != expected_provider:
        raise ReceiptValidationError("Percussion rescue provider provenance is not pinned.")

    model = _mapping(
        root["model"],
        "model",
        {"name", "release_tag", "release_url", "files"},
    )
    if (
        model["name"] != PERCUSSION_RESCUE_MODEL_NAME
        or model["release_tag"] != PERCUSSION_RESCUE_RELEASE_TAG
        or model["release_url"] != PERCUSSION_RESCUE_RELEASE_URL
        or model["files"] != list(PERCUSSION_RESCUE_MODEL_FILES)
    ):
        raise ReceiptValidationError("Percussion rescue model files are not exactly pinned.")

    mapping = _mapping(
        root["mapping"],
        "mapping",
        {"profile", "instrument", "event_duration_seconds", "velocity", "gm"},
    )
    if dict(mapping) != {
        "profile": PERCUSSION_RESCUE_MAPPING_PROFILE,
        "instrument": "drums",
        "event_duration_seconds": PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
        "velocity": PERCUSSION_RESCUE_VELOCITY,
        "gm": list(PERCUSSION_RESCUE_GM_MAPPING),
    }:
        raise ReceiptValidationError("Percussion rescue General MIDI mapping is not pinned.")

    adapter = _mapping(root["adapter"], "adapter", {"path", "sha256"})
    adapter_path = Path(_text(adapter["path"], "adapter.path"))
    adapter_hash = _sha256(adapter["sha256"], "adapter.sha256")
    if not adapter_path.is_absolute():
        raise ReceiptValidationError("adapter.path must be absolute.")
    if expected_adapter is not None:
        resolved_adapter = expected_adapter.resolve()
        if adapter_path.resolve() != resolved_adapter or adapter_hash != sha256_file(resolved_adapter):
            raise ReceiptValidationError("Percussion rescue adapter hash does not match.")

    tools = _mapping(root["tools"], "tools", {"python", "tensorflow", "pretty_midi"})
    for key, value in tools.items():
        _text(value, f"tools.{key}")

    events = root["events"]
    if not isinstance(events, list) or not 1 <= len(events) <= PERCUSSION_RESCUE_MAX_EVENTS:
        raise ReceiptValidationError(
            "Percussion rescue must contain 1 to "
            f"{PERCUSSION_RESCUE_MAX_EVENTS} drum events."
        )
    previous: tuple[float, int] | None = None
    seen: set[tuple[str, int]] = set()
    for index, value in enumerate(events):
        event = _mapping(value, f"events[{index}]", {"onset_seconds_hex", "gm_pitch"})
        onset_hex = _text(event["onset_seconds_hex"], f"events[{index}].onset_seconds_hex")
        try:
            onset = float.fromhex(onset_hex)
        except ValueError as error:
            raise ReceiptValidationError("Drum onset must be a hexadecimal float.") from error
        if not math.isfinite(onset) or not 0 <= onset < 24.0 or onset.hex() != onset_hex:
            raise ReceiptValidationError("Drum onset must be canonical and inside the 24-second stem.")
        pitch = _integer(event["gm_pitch"], f"events[{index}].gm_pitch", 0)
        if pitch not in PERCUSSION_RESCUE_GM_PITCHES:
            raise ReceiptValidationError("Percussion rescue emitted an unapproved GM pitch.")
        identity = (onset_hex, pitch)
        if identity in seen:
            raise ReceiptValidationError("Percussion rescue drum events must not repeat.")
        seen.add(identity)
        order = (onset, pitch)
        if previous is not None and order < previous:
            raise ReceiptValidationError("Percussion rescue events must be canonically ordered.")
        previous = order
    expected_event_hash = sha256_bytes(_canonical_event_payload(events))
    if _sha256(root["event_sha256"], "event_sha256") != expected_event_hash:
        raise ReceiptValidationError("Percussion rescue event hash does not match.")


def percussion_rescue_provenance(receipt: Mapping[str, Any]) -> dict[str, Any]:
    """Extract the path-free provenance embedded in the hybrid receipt."""

    validate_percussion_rescue_receipt(receipt)
    return {
        "protocol_version": receipt["schema_version"],
        "role": receipt["role"],
        "input": {
            "bytes": receipt["input"]["bytes"],
            "sha256": receipt["input"]["sha256"],
        },
        "provider": receipt["provider"],
        "model": receipt["model"],
        "mapping": receipt["mapping"],
        "adapter_sha256": receipt["adapter"]["sha256"],
        "tools": receipt["tools"],
        "adapter_event_sha256": receipt["event_sha256"],
    }


@dataclass(frozen=True)
class OmnizartPercussionRescue:
    """Execute the pinned adapter in an isolated, CPU-only Python environment."""

    python_executable: Path
    timeout_seconds: int = PERCUSSION_RESCUE_TIMEOUT_SECONDS

    def transcribe(self, input_audio: Path) -> PercussionRescueResult:
        python_path = self.python_executable.expanduser().resolve()
        if not python_path.is_file():
            raise RunnerError(
                "The configured Omnizart rescue Python executable does not exist. "
                "Run tools/symbolic-recreation/setup-omnizart-rescue.ps1 first."
            )
        input_path = input_audio.expanduser().resolve()
        if not input_path.is_file():
            raise RunnerError("The drums stem for percussion rescue does not exist.")
        adapter_path = (
            Path(__file__).resolve().parents[1]
            / "adapters"
            / "omnizart_drum_rescue.py"
        )
        if not adapter_path.is_file():
            raise RunnerError("The pinned Omnizart rescue adapter is missing.")

        with tempfile.TemporaryDirectory(prefix="musicue-drum-rescue-") as temporary:
            receipt_path = Path(temporary) / "receipt.json"
            invocation = [
                str(python_path),
                "-I",
                str(adapter_path),
                "--input",
                str(input_path),
                "--output",
                str(receipt_path),
                "--expected-input-bytes",
                str(input_path.stat().st_size),
                "--expected-input-sha256",
                sha256_file(input_path),
            ]
            environment = os.environ.copy()
            environment.update(
                {
                    "CUDA_VISIBLE_DEVICES": "-1",
                    "PYTHONHASHSEED": "0",
                    "TF_CPP_MIN_LOG_LEVEL": "2",
                    "TF_DETERMINISTIC_OPS": "1",
                }
            )
            try:
                completed = subprocess.run(
                    invocation,
                    check=False,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    env=environment,
                    timeout=self.timeout_seconds,
                )
            except subprocess.TimeoutExpired as error:
                raise RunnerError(
                    "Pinned Omnizart percussion rescue timed out; no result was accepted."
                ) from error
            if completed.returncode != 0:
                detail = " ".join((completed.stderr or completed.stdout).split())[:1_000]
                raise RunnerError(
                    "Pinned Omnizart percussion rescue failed"
                    f"{f': {detail}' if detail else '.'}"
                )
            try:
                receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
                raise RunnerError("Omnizart rescue did not produce a valid receipt.") from error
            try:
                validate_percussion_rescue_receipt(
                    receipt,
                    expected_input=input_path,
                    expected_adapter=adapter_path,
                )
            except ReceiptValidationError as error:
                raise RunnerError(f"Omnizart rescue receipt was rejected: {error}") from error

        from muscriptor import NoteEndEvent, NoteStartEvent

        events: list[object] = []
        for index, item in enumerate(receipt["events"]):
            start_time = float.fromhex(item["onset_seconds_hex"])
            start = NoteStartEvent(
                pitch=item["gm_pitch"],
                start_time=start_time,
                index=index,
                instrument="drums",
            )
            events.extend(
                [
                    start,
                    NoteEndEvent(
                        end_time=start_time + PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
                        start_event=start,
                    ),
                ]
            )
        return PercussionRescueResult(
            events=tuple(events),
            decoded_note_count=len(receipt["events"]),
            event_sha256=receipt["event_sha256"],
            provenance=percussion_rescue_provenance(receipt),
        )

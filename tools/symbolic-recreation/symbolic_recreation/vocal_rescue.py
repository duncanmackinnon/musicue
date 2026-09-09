"""Fail-closed adapter for Spotify Basic Pitch vocal-note rescue."""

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

VOCAL_RESCUE_PROTOCOL_VERSION = 1
VOCAL_RESCUE_PROVIDER = "Spotify Basic Pitch"
VOCAL_RESCUE_VERSION = "0.4.0"
VOCAL_RESCUE_REPOSITORY = "spotify/basic-pitch"
VOCAL_RESCUE_REPOSITORY_URL = "https://github.com/spotify/basic-pitch"
VOCAL_RESCUE_COMMIT = "9991303bba609a3b93089d13ec80d1d495083596"
VOCAL_RESCUE_LICENSE = "Apache-2.0"
VOCAL_RESCUE_LICENSE_URL = (
    f"{VOCAL_RESCUE_REPOSITORY_URL}/blob/{VOCAL_RESCUE_COMMIT}/LICENSE"
)
VOCAL_RESCUE_RELEASE_TAG = "v0.4.0"
VOCAL_RESCUE_RELEASE_URL = (
    f"{VOCAL_RESCUE_REPOSITORY_URL}/releases/tag/{VOCAL_RESCUE_RELEASE_TAG}"
)
VOCAL_RESCUE_DISTRIBUTION = {
    "file_name": "basic_pitch-0.4.0-py2.py3-none-any.whl",
    "bytes": 758_279,
    "sha256": "738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0",
    "url": (
        "https://files.pythonhosted.org/packages/99/0e/"
        "3a36d22562daeb0ae3c78ac78da3f8dba96543c5576ed57d4acb8ddbab5b/"
        "basic_pitch-0.4.0-py2.py3-none-any.whl"
    ),
}
VOCAL_RESCUE_MODEL = {
    "name": "ICASSP_2022",
    "serialization": "ONNX",
    "file": {
        "path": "basic_pitch/saved_models/icassp_2022/nmp.onnx",
        "bytes": 230_444,
        "sha256": "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec",
    },
}
VOCAL_RESCUE_SETTINGS = {
    "runtime": "ONNX_CPU",
    "execution_mode": "ORT_SEQUENTIAL",
    "intra_op_num_threads": 1,
    "inter_op_num_threads": 1,
    "graph_optimization_level": "ORT_ENABLE_ALL",
    "model_sample_rate_hz": 22_050,
    "onset_threshold": 0.5,
    "frame_threshold": 0.3,
    "minimum_note_length_ms": 127.7,
    "minimum_frequency_hz": 65.40639132514966,
    # Basic Pitch treats maximum_frequency as an exclusive, rounded MIDI bin;
    # C#6 is therefore the exact boundary needed to retain C6 and reject C#6+.
    "maximum_frequency_hz": 1108.7305239074883,
    "multiple_pitch_bends": False,
    "melodia_trick": False,
    "midi_tempo_bpm": 120.0,
}
VOCAL_RESCUE_MAPPING = {
    "profile": "basic-pitch-direct-note-events-to-gm-voice-v1",
    "instrument": "voice",
    "gm_program_zero_based": 52,
    "gm_program_name": "Choir Aahs",
    "pitch_policy": "preserve-basic-pitch-integer-midi-pitch",
    "velocity_policy": "stem-rms-percentile-v1",
}
VOCAL_RESCUE_MAX_EVENTS = 10_000
VOCAL_RESCUE_TIMEOUT_SECONDS = 20 * 60


def _canonical_json(value: object) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


VOCAL_RESCUE_SETTINGS_SHA256 = sha256_bytes(
    _canonical_json(VOCAL_RESCUE_SETTINGS)
)


@dataclass(frozen=True)
class VocalRescueResult:
    """Validated, vocals-bound note events plus normalized provenance."""

    events: tuple[object, ...]
    decoded_note_count: int
    event_sha256: str
    provenance: Mapping[str, Any]


class VocalRescueRunner(Protocol):
    def transcribe(self, input_audio: Path) -> VocalRescueResult:
        """Transcribe one already-separated vocals stem or fail without output."""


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
    return _canonical_json(
        [
            [
                event["start_seconds_hex"],
                event["end_seconds_hex"],
                event["midi_pitch"],
                event["amplitude_hex"],
                event["pitch_bends"],
            ]
            for event in events
        ]
    )


def validate_vocal_rescue_receipt(
    receipt: Any,
    *,
    expected_input: Path | None = None,
    expected_adapter: Path | None = None,
) -> None:
    """Validate an exact Basic Pitch adapter result with no permissive fields."""

    root = _mapping(
        receipt,
        "vocal rescue receipt",
        {
            "schema_version",
            "status",
            "role",
            "input",
            "provider",
            "distribution",
            "model",
            "settings",
            "settings_sha256",
            "mapping",
            "adapter",
            "tools",
            "events",
            "event_sha256",
        },
    )
    if root["schema_version"] != VOCAL_RESCUE_PROTOCOL_VERSION:
        raise ReceiptValidationError("Unsupported vocal rescue protocol version.")
    if root["status"] != "complete" or root["role"] != "vocals":
        raise ReceiptValidationError("Vocal rescue must be a complete vocals-only result.")

    input_data = _mapping(root["input"], "input", {"path", "bytes", "sha256"})
    input_path = Path(_text(input_data["path"], "input.path"))
    if not input_path.is_absolute():
        raise ReceiptValidationError("input.path must be absolute.")
    _integer(input_data["bytes"], "input.bytes", 1)
    _sha256(input_data["sha256"], "input.sha256")
    if expected_input is not None:
        resolved_input = expected_input.expanduser().resolve()
        if input_path.resolve() != resolved_input:
            raise ReceiptValidationError("Vocal rescue input path does not match.")
        if not resolved_input.is_file():
            raise ReceiptValidationError("Vocal rescue input no longer exists.")
        if (
            input_data["bytes"] != resolved_input.stat().st_size
            or input_data["sha256"] != sha256_file(resolved_input)
        ):
            raise ReceiptValidationError("Vocal rescue input hash does not match.")

    provider = _mapping(
        root["provider"],
        "provider",
        {
            "family",
            "version",
            "repository",
            "repository_url",
            "commit",
            "license",
            "license_url",
            "release_tag",
            "release_url",
        },
    )
    expected_provider = {
        "family": VOCAL_RESCUE_PROVIDER,
        "version": VOCAL_RESCUE_VERSION,
        "repository": VOCAL_RESCUE_REPOSITORY,
        "repository_url": VOCAL_RESCUE_REPOSITORY_URL,
        "commit": VOCAL_RESCUE_COMMIT,
        "license": VOCAL_RESCUE_LICENSE,
        "license_url": VOCAL_RESCUE_LICENSE_URL,
        "release_tag": VOCAL_RESCUE_RELEASE_TAG,
        "release_url": VOCAL_RESCUE_RELEASE_URL,
    }
    if dict(provider) != expected_provider:
        raise ReceiptValidationError("Vocal rescue provider provenance is not pinned.")

    distribution = _mapping(
        root["distribution"],
        "distribution",
        {"file_name", "bytes", "sha256", "url"},
    )
    if dict(distribution) != VOCAL_RESCUE_DISTRIBUTION:
        raise ReceiptValidationError("Vocal rescue distribution is not exactly pinned.")

    model = _mapping(
        root["model"],
        "model",
        {"name", "serialization", "file"},
    )
    model_file = _mapping(
        model["file"],
        "model.file",
        {"path", "bytes", "sha256"},
    )
    normalized_model = {**model, "file": dict(model_file)}
    if normalized_model != VOCAL_RESCUE_MODEL:
        raise ReceiptValidationError("Vocal rescue model file is not exactly pinned.")

    settings = _mapping(
        root["settings"],
        "settings",
        set(VOCAL_RESCUE_SETTINGS),
    )
    if dict(settings) != VOCAL_RESCUE_SETTINGS:
        raise ReceiptValidationError("Vocal rescue inference settings are not pinned.")
    settings_sha256 = _sha256(root["settings_sha256"], "settings_sha256")
    if (
        settings_sha256 != VOCAL_RESCUE_SETTINGS_SHA256
        or settings_sha256 != sha256_bytes(_canonical_json(dict(settings)))
    ):
        raise ReceiptValidationError("Vocal rescue settings hash does not match.")

    mapping = _mapping(root["mapping"], "mapping", set(VOCAL_RESCUE_MAPPING))
    if dict(mapping) != VOCAL_RESCUE_MAPPING:
        raise ReceiptValidationError("Vocal rescue General MIDI mapping is not pinned.")

    adapter = _mapping(root["adapter"], "adapter", {"path", "sha256"})
    adapter_path = Path(_text(adapter["path"], "adapter.path"))
    adapter_hash = _sha256(adapter["sha256"], "adapter.sha256")
    if not adapter_path.is_absolute():
        raise ReceiptValidationError("adapter.path must be absolute.")
    if expected_adapter is not None:
        resolved_adapter = expected_adapter.resolve()
        if (
            adapter_path.resolve() != resolved_adapter
            or adapter_hash != sha256_file(resolved_adapter)
        ):
            raise ReceiptValidationError("Vocal rescue adapter hash does not match.")

    tools = _mapping(
        root["tools"],
        "tools",
        {"python", "basic_pitch", "onnxruntime", "numpy", "librosa", "pretty_midi"},
    )
    for key, value in tools.items():
        _text(value, f"tools.{key}")
    if tools["basic_pitch"] != VOCAL_RESCUE_VERSION:
        raise ReceiptValidationError("Vocal rescue used an unpinned Basic Pitch version.")

    events = root["events"]
    if not isinstance(events, list) or not 1 <= len(events) <= VOCAL_RESCUE_MAX_EVENTS:
        raise ReceiptValidationError(
            "Vocal rescue must contain 1 to "
            f"{VOCAL_RESCUE_MAX_EVENTS} model-emitted note events."
        )
    previous: tuple[float, float, int, float] | None = None
    seen: set[tuple[str, str, int]] = set()
    for index, value in enumerate(events):
        event = _mapping(
            value,
            f"events[{index}]",
            {
                "start_seconds_hex",
                "end_seconds_hex",
                "midi_pitch",
                "amplitude_hex",
                "pitch_bends",
            },
        )
        start_hex = _text(
            event["start_seconds_hex"], f"events[{index}].start_seconds_hex"
        )
        end_hex = _text(
            event["end_seconds_hex"], f"events[{index}].end_seconds_hex"
        )
        amplitude_hex = _text(
            event["amplitude_hex"], f"events[{index}].amplitude_hex"
        )
        try:
            start = float.fromhex(start_hex)
            end = float.fromhex(end_hex)
            amplitude = float.fromhex(amplitude_hex)
        except ValueError as error:
            raise ReceiptValidationError(
                "Vocal note times and amplitude must be hexadecimal floats."
            ) from error
        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or not 0 <= start < end <= 24.0
            or start.hex() != start_hex
            or end.hex() != end_hex
        ):
            raise ReceiptValidationError(
                "Vocal note times must be canonical and inside the 24-second stem."
            )
        if (
            not math.isfinite(amplitude)
            or not 0 <= amplitude <= 1
            or amplitude.hex() != amplitude_hex
        ):
            raise ReceiptValidationError(
                "Vocal note amplitude must be canonical and between zero and one."
            )
        pitch = _integer(event["midi_pitch"], f"events[{index}].midi_pitch")
        if not 36 <= pitch <= 84:
            raise ReceiptValidationError(
                "Vocal rescue emitted a pitch outside the pinned C2-C6 range."
            )
        bends = event["pitch_bends"]
        if bends is not None:
            if not isinstance(bends, list) or len(bends) > 10_000:
                raise ReceiptValidationError(
                    "Vocal rescue pitch bends must be null or a bounded integer array."
                )
            for bend_index, bend in enumerate(bends):
                if (
                    isinstance(bend, bool)
                    or not isinstance(bend, int)
                    or not -25 <= bend <= 25
                ):
                    raise ReceiptValidationError(
                        "Vocal rescue pitch bends must preserve Basic Pitch contour bins."
                    )
        identity = (start_hex, end_hex, pitch)
        if identity in seen:
            raise ReceiptValidationError("Vocal rescue note events must not repeat.")
        seen.add(identity)
        order = (start, end, pitch, amplitude)
        if previous is not None and order < previous:
            raise ReceiptValidationError(
                "Vocal rescue events must be canonically ordered."
            )
        previous = order
    expected_event_hash = sha256_bytes(_canonical_event_payload(events))
    if _sha256(root["event_sha256"], "event_sha256") != expected_event_hash:
        raise ReceiptValidationError("Vocal rescue event hash does not match.")


def vocal_rescue_provenance(receipt: Mapping[str, Any]) -> dict[str, Any]:
    """Extract path-free provenance for embedding in the hybrid receipt."""

    validate_vocal_rescue_receipt(receipt)
    return {
        "protocol_version": receipt["schema_version"],
        "role": receipt["role"],
        "input": {
            "bytes": receipt["input"]["bytes"],
            "sha256": receipt["input"]["sha256"],
        },
        "provider": receipt["provider"],
        "distribution": receipt["distribution"],
        "model": receipt["model"],
        "settings": receipt["settings"],
        "settings_sha256": receipt["settings_sha256"],
        "mapping": receipt["mapping"],
        "adapter_sha256": receipt["adapter"]["sha256"],
        "tools": receipt["tools"],
        "adapter_event_sha256": receipt["event_sha256"],
    }


@dataclass(frozen=True)
class BasicPitchVocalRescue:
    """Execute pinned Basic Pitch in an isolated, CPU-only Python environment."""

    python_executable: Path
    timeout_seconds: int = VOCAL_RESCUE_TIMEOUT_SECONDS

    def transcribe(self, input_audio: Path) -> VocalRescueResult:
        python_path = self.python_executable.expanduser().resolve()
        if not python_path.is_file():
            raise RunnerError(
                "The configured Basic Pitch rescue Python executable does not exist. "
                "Run tools/symbolic-recreation/setup-basic-pitch-vocal-rescue.ps1 first."
            )
        input_path = input_audio.expanduser().resolve()
        if not input_path.is_file():
            raise RunnerError("The vocals stem for vocal rescue does not exist.")
        adapter_path = (
            Path(__file__).resolve().parents[1]
            / "adapters"
            / "basic_pitch_vocal_rescue.py"
        )
        if not adapter_path.is_file():
            raise RunnerError("The pinned Basic Pitch vocal rescue adapter is missing.")

        with tempfile.TemporaryDirectory(prefix="musicue-vocal-rescue-") as temporary:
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
                    "OMP_NUM_THREADS": "1",
                    "OMP_WAIT_POLICY": "PASSIVE",
                    "OPENBLAS_NUM_THREADS": "1",
                    "MKL_NUM_THREADS": "1",
                    "NUMEXPR_NUM_THREADS": "1",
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
                    "Pinned Basic Pitch vocal rescue timed out; no result was accepted."
                ) from error
            if completed.returncode != 0:
                detail = " ".join((completed.stderr or completed.stdout).split())[:1_000]
                raise RunnerError(
                    "Pinned Basic Pitch vocal rescue failed"
                    f"{f': {detail}' if detail else '.'}"
                )
            try:
                receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
                raise RunnerError(
                    "Basic Pitch vocal rescue did not produce a valid receipt."
                ) from error
            try:
                validate_vocal_rescue_receipt(
                    receipt,
                    expected_input=input_path,
                    expected_adapter=adapter_path,
                )
            except ReceiptValidationError as error:
                raise RunnerError(
                    f"Basic Pitch vocal rescue receipt was rejected: {error}"
                ) from error

        from muscriptor import NoteEndEvent, NoteStartEvent

        events: list[object] = []
        for index, item in enumerate(receipt["events"]):
            start_time = float.fromhex(item["start_seconds_hex"])
            start = NoteStartEvent(
                pitch=item["midi_pitch"],
                start_time=start_time,
                index=index,
                instrument="voice",
            )
            events.extend(
                [
                    start,
                    NoteEndEvent(
                        end_time=float.fromhex(item["end_seconds_hex"]),
                        start_event=start,
                    ),
                ]
            )
        return VocalRescueResult(
            events=tuple(events),
            decoded_note_count=len(receipt["events"]),
            event_sha256=receipt["event_sha256"],
            provenance=vocal_rescue_provenance(receipt),
        )

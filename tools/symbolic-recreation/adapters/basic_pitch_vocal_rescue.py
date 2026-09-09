"""Isolated Spotify Basic Pitch adapter for an exact 24-second vocals stem.

This file intentionally does not import the MusiCue package. The parent runner
validates its strict JSON receipt and converts only its model-emitted note
events into the already-established ``voice`` instrument contract.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import math
import os
import platform
import sys
import wave
from pathlib import Path
from typing import Any

PROTOCOL_VERSION = 1
PROVIDER = "Spotify Basic Pitch"
VERSION = "0.4.0"
REPOSITORY = "spotify/basic-pitch"
REPOSITORY_URL = "https://github.com/spotify/basic-pitch"
COMMIT = "9991303bba609a3b93089d13ec80d1d495083596"
LICENSE = "Apache-2.0"
LICENSE_URL = f"{REPOSITORY_URL}/blob/{COMMIT}/LICENSE"
RELEASE_TAG = "v0.4.0"
RELEASE_URL = f"{REPOSITORY_URL}/releases/tag/{RELEASE_TAG}"
DISTRIBUTION = {
    "file_name": "basic_pitch-0.4.0-py2.py3-none-any.whl",
    "bytes": 758_279,
    "sha256": "738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0",
    "url": (
        "https://files.pythonhosted.org/packages/99/0e/"
        "3a36d22562daeb0ae3c78ac78da3f8dba96543c5576ed57d4acb8ddbab5b/"
        "basic_pitch-0.4.0-py2.py3-none-any.whl"
    ),
}
MODEL = {
    "name": "ICASSP_2022",
    "serialization": "ONNX",
    "file": {
        "path": "basic_pitch/saved_models/icassp_2022/nmp.onnx",
        "bytes": 230_444,
        "sha256": "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec",
    },
}
SETTINGS = {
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
MAPPING = {
    "profile": "basic-pitch-direct-note-events-to-gm-voice-v1",
    "instrument": "voice",
    "gm_program_zero_based": 52,
    "gm_program_name": "Choir Aahs",
    "pitch_policy": "preserve-basic-pitch-integer-midi-pitch",
    "velocity_policy": "stem-rms-percentile-v1",
}
MAX_EVENTS = 10_000
EXPECTED_SAMPLE_RATE = 44_100
EXPECTED_CHANNELS = 2
EXPECTED_SAMPLE_WIDTH = 3
EXPECTED_FRAMES = 44_100 * 24


def _canonical_json(value: object) -> bytes:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _check_sha256(value: str, label: str) -> None:
    if len(value) != 64 or any(char not in "0123456789abcdef" for char in value):
        raise ValueError(f"{label} must be a lowercase SHA-256 digest")


def _verify_input(path: Path, expected_bytes: int, expected_sha256: str) -> None:
    if not path.is_file():
        raise ValueError("input vocals stem does not exist")
    _check_sha256(expected_sha256, "expected input hash")
    if path.stat().st_size != expected_bytes or _sha256_file(path) != expected_sha256:
        raise ValueError("input vocals stem does not match the parent runner binding")
    try:
        with wave.open(str(path), "rb") as source:
            facts = (
                source.getframerate(),
                source.getnchannels(),
                source.getsampwidth(),
                source.getnframes(),
                source.getcomptype(),
            )
    except (wave.Error, EOFError) as error:
        raise ValueError("input vocals stem is not a valid PCM WAV") from error
    if facts != (
        EXPECTED_SAMPLE_RATE,
        EXPECTED_CHANNELS,
        EXPECTED_SAMPLE_WIDTH,
        EXPECTED_FRAMES,
        "NONE",
    ):
        raise ValueError(
            "input vocals stem must be exact 24-second stereo PCM24 at 44.1 kHz"
        )


def _version(distribution: str) -> str:
    try:
        return importlib.metadata.version(distribution)
    except importlib.metadata.PackageNotFoundError as error:
        raise ValueError(f"required distribution is missing: {distribution}") from error


def _event_receipts(note_events: list[tuple[Any, ...]]) -> list[dict[str, Any]]:
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, str, int]] = set()
    for raw in note_events:
        if not isinstance(raw, tuple) or len(raw) != 5:
            raise ValueError("Basic Pitch returned an unsupported note-event shape")
        start_raw, end_raw, pitch_raw, amplitude_raw, bends_raw = raw
        start = float(start_raw)
        end = float(end_raw)
        amplitude = float(amplitude_raw)
        if (
            not math.isfinite(start)
            or not math.isfinite(end)
            or not 0 <= start < end <= 24.0
        ):
            raise ValueError("Basic Pitch returned a note outside the source excerpt")
        if not math.isfinite(amplitude) or not 0 <= amplitude <= 1:
            raise ValueError("Basic Pitch returned an invalid note amplitude")
        if isinstance(pitch_raw, bool) or int(pitch_raw) != pitch_raw:
            raise ValueError("Basic Pitch returned a non-integral MIDI pitch")
        pitch = int(pitch_raw)
        if not 36 <= pitch <= 84:
            raise ValueError("Basic Pitch escaped the pinned C2-C6 vocal range")
        if bends_raw is None:
            bends: list[int] | None = None
        else:
            if not isinstance(bends_raw, list) or len(bends_raw) > 10_000:
                raise ValueError("Basic Pitch returned invalid pitch-bend data")
            bends = []
            for bend_raw in bends_raw:
                if isinstance(bend_raw, bool) or int(bend_raw) != bend_raw:
                    raise ValueError("Basic Pitch returned a non-integral contour bin")
                bend = int(bend_raw)
                if not -25 <= bend <= 25:
                    raise ValueError("Basic Pitch returned an out-of-range contour bin")
                bends.append(bend)
        event = {
            "start_seconds_hex": start.hex(),
            "end_seconds_hex": end.hex(),
            "midi_pitch": pitch,
            "amplitude_hex": amplitude.hex(),
            "pitch_bends": bends,
        }
        identity = (
            event["start_seconds_hex"],
            event["end_seconds_hex"],
            pitch,
        )
        if identity in seen:
            raise ValueError("Basic Pitch returned a duplicate note event")
        seen.add(identity)
        events.append(event)
    events.sort(
        key=lambda item: (
            float.fromhex(item["start_seconds_hex"]),
            float.fromhex(item["end_seconds_hex"]),
            item["midi_pitch"],
            float.fromhex(item["amplitude_hex"]),
        )
    )
    if not 1 <= len(events) <= MAX_EVENTS:
        raise ValueError("Basic Pitch returned zero or too many playable vocal notes")
    return events


def _run(input_path: Path, output_path: Path, expected_bytes: int, expected_sha256: str) -> None:
    _verify_input(input_path, expected_bytes, expected_sha256)
    if output_path.exists():
        raise ValueError("output receipt already exists")
    if output_path.parent.resolve() == input_path.parent.resolve():
        raise ValueError("receipt must be isolated from the input media directory")

    if _version("basic-pitch") != VERSION:
        raise ValueError(f"Basic Pitch must be exactly {VERSION}")
    # Imports stay after all cheap binding checks so malformed input cannot load a model.
    os.environ["CUDA_VISIBLE_DEVICES"] = "-1"
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["OMP_WAIT_POLICY"] = "PASSIVE"
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    os.environ["MKL_NUM_THREADS"] = "1"
    os.environ["NUMEXPR_NUM_THREADS"] = "1"

    import basic_pitch
    import basic_pitch.inference
    import onnxruntime

    package_root = Path(basic_pitch.__file__).resolve().parent
    model_path = package_root / "saved_models" / "icassp_2022" / "nmp.onnx"
    if (
        not model_path.is_file()
        or model_path.stat().st_size != MODEL["file"]["bytes"]
        or _sha256_file(model_path) != MODEL["file"]["sha256"]
    ):
        raise ValueError("installed Basic Pitch ONNX model does not match the pinned file")
    session_options = onnxruntime.SessionOptions()
    session_options.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL
    session_options.intra_op_num_threads = SETTINGS["intra_op_num_threads"]
    session_options.inter_op_num_threads = SETTINGS["inter_op_num_threads"]
    session_options.graph_optimization_level = (
        onnxruntime.GraphOptimizationLevel.ORT_ENABLE_ALL
    )
    session = onnxruntime.InferenceSession(
        str(model_path),
        sess_options=session_options,
        providers=["CPUExecutionProvider"],
    )
    model = basic_pitch.inference.Model.__new__(basic_pitch.inference.Model)
    model.model_type = basic_pitch.inference.Model.MODEL_TYPES.ONNX
    model.model = session
    if model.model.get_providers() != ["CPUExecutionProvider"]:
        raise ValueError("vocal rescue must use only ONNX CPUExecutionProvider")

    _, _, note_events = basic_pitch.inference.predict(
        input_path,
        model,
        onset_threshold=SETTINGS["onset_threshold"],
        frame_threshold=SETTINGS["frame_threshold"],
        minimum_note_length=SETTINGS["minimum_note_length_ms"],
        minimum_frequency=SETTINGS["minimum_frequency_hz"],
        maximum_frequency=SETTINGS["maximum_frequency_hz"],
        multiple_pitch_bends=SETTINGS["multiple_pitch_bends"],
        melodia_trick=SETTINGS["melodia_trick"],
        midi_tempo=SETTINGS["midi_tempo_bpm"],
    )
    events = _event_receipts(note_events)
    adapter_path = Path(__file__).resolve()
    event_payload = [
        [
            event["start_seconds_hex"],
            event["end_seconds_hex"],
            event["midi_pitch"],
            event["amplitude_hex"],
            event["pitch_bends"],
        ]
        for event in events
    ]
    receipt = {
        "schema_version": PROTOCOL_VERSION,
        "status": "complete",
        "role": "vocals",
        "input": {
            "path": str(input_path),
            "bytes": expected_bytes,
            "sha256": expected_sha256,
        },
        "provider": {
            "family": PROVIDER,
            "version": VERSION,
            "repository": REPOSITORY,
            "repository_url": REPOSITORY_URL,
            "commit": COMMIT,
            "license": LICENSE,
            "license_url": LICENSE_URL,
            "release_tag": RELEASE_TAG,
            "release_url": RELEASE_URL,
        },
        "distribution": DISTRIBUTION,
        "model": MODEL,
        "settings": SETTINGS,
        "settings_sha256": hashlib.sha256(_canonical_json(SETTINGS)).hexdigest(),
        "mapping": MAPPING,
        "adapter": {"path": str(adapter_path), "sha256": _sha256_file(adapter_path)},
        "tools": {
            "python": platform.python_version(),
            "basic_pitch": _version("basic-pitch"),
            "onnxruntime": _version("onnxruntime"),
            "numpy": _version("numpy"),
            "librosa": _version("librosa"),
            "pretty_midi": _version("pretty-midi"),
        },
        "events": events,
        "event_sha256": hashlib.sha256(_canonical_json(event_payload)).hexdigest(),
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with output_path.open("x", encoding="utf-8", newline="\n") as target:
        json.dump(receipt, target, indent=2, sort_keys=True, ensure_ascii=False)
        target.write("\n")
        target.flush()
        os.fsync(target.fileno())


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Pinned Basic Pitch vocals rescue")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--expected-input-bytes", required=True, type=int)
    parser.add_argument("--expected-input-sha256", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    try:
        args = _parser().parse_args(argv)
        _run(
            args.input.expanduser().resolve(),
            args.output.expanduser().resolve(),
            args.expected_input_bytes,
            args.expected_input_sha256,
        )
    except (OSError, ValueError, RuntimeError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

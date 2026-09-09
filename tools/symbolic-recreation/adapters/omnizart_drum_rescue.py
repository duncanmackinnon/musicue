"""Standalone, pinned Omnizart v0.6.3 drum adapter.

This file runs only inside the separately installed rescue environment. It emits
an exact JSON protocol and never writes MIDI or modifies the input audio.
"""

from __future__ import annotations

import argparse
import collections
import collections.abc
import hashlib
import importlib.metadata
import json
import math
import os
import random
import sys
import tempfile
from pathlib import Path

PROTOCOL_VERSION = 1
PROVIDER = {
    "family": "Omnizart",
    "version": "0.6.3",
    "repository": "Music-and-Culture-Technology-Lab/omnizart",
    "repository_url": "https://github.com/Music-and-Culture-Technology-Lab/omnizart",
    "commit": "bcd8cb44d4da66ce87df10b6abee5c35a8cc2886",
    "license": "MIT",
    "license_url": "https://github.com/Music-and-Culture-Technology-Lab/omnizart/blob/bcd8cb44d4da66ce87df10b6abee5c35a8cc2886/LICENSE",
}
MODEL = {
    "name": "drum_keras",
    "release_tag": "checkpoints-20211001",
    "release_url": "https://github.com/Music-and-Culture-Technology-Lab/omnizart/releases/tag/checkpoints-20211001",
    "files": [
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
    ],
}
GM_MAPPING = [
    {"source_class": "bass_drum", "gm_pitch": 35, "gm_name": "Acoustic Bass Drum"},
    {"source_class": "snare", "gm_pitch": 38, "gm_name": "Acoustic Snare"},
    {"source_class": "hihat", "gm_pitch": 42, "gm_name": "Closed Hi-Hat"},
]
MAPPING = {
    "profile": "omnizart-three-class-gm-v1",
    "instrument": "drums",
    "event_duration_seconds": 0.05,
    "velocity": 100,
    "gm": GM_MAPPING,
}
ALLOWED_PITCHES = {item["gm_pitch"] for item in GM_MAPPING}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def direct_url_commit() -> str | None:
    distribution = importlib.metadata.distribution("omnizart")
    value = distribution.read_text("direct_url.json")
    if value is None:
        return None
    try:
        payload = json.loads(value)
    except json.JSONDecodeError:
        return None
    vcs = payload.get("vcs_info")
    return vcs.get("commit_id") if isinstance(vcs, dict) else None


def model_directory() -> Path:
    import omnizart

    return Path(omnizart.__file__).resolve().parent / "checkpoints" / "drum" / "drum_keras"


def verify_environment() -> Path:
    if importlib.metadata.version("omnizart") != PROVIDER["version"]:
        raise RuntimeError("Omnizart package version is not pinned to 0.6.3.")
    if direct_url_commit() != PROVIDER["commit"]:
        raise RuntimeError("Omnizart was not installed from the pinned repository commit.")
    directory = model_directory()
    for expected in MODEL["files"]:
        path = directory.joinpath(*expected["path"].split("/"))
        if (
            not path.is_file()
            or path.stat().st_size != expected["bytes"]
            or sha256_file(path) != expected["sha256"]
        ):
            raise RuntimeError(f"Pinned Omnizart model file failed verification: {expected['path']}")
    return directory


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--expected-input-bytes", required=True, type=int)
    parser.add_argument("--expected-input-sha256", required=True)
    return parser.parse_args()


def canonical_event_hash(events: list[dict[str, object]]) -> str:
    payload = json.dumps(
        [[event["onset_seconds_hex"], event["gm_pitch"]] for event in events],
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def write_atomically(path: Path, value: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as target:
            json.dump(value, target, indent=2, sort_keys=True, ensure_ascii=False)
            target.write("\n")
            target.flush()
            os.fsync(target.fileno())
        os.replace(temporary_path, path)
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise


def main() -> int:
    arguments = parse_arguments()
    input_path = arguments.input.expanduser().resolve(strict=True)
    output_path = arguments.output.expanduser().resolve()
    if output_path.exists():
        raise RuntimeError("Rescue output already exists; refusing to overwrite it.")
    if arguments.expected_input_bytes < 1 or input_path.stat().st_size != arguments.expected_input_bytes:
        raise RuntimeError("Drum input byte length changed before rescue.")
    if sha256_file(input_path) != arguments.expected_input_sha256:
        raise RuntimeError("Drum input hash changed before rescue.")
    if os.environ.get("CUDA_VISIBLE_DEVICES") != "-1":
        raise RuntimeError("Omnizart rescue must run in the isolated CPU-only environment.")

    random.seed(0)
    os.environ.setdefault("PYTHONHASHSEED", "0")
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("TF_NUM_INTEROP_THREADS", "1")
    os.environ.setdefault("TF_NUM_INTRAOP_THREADS", "1")
    model_path = verify_environment()

    # madmom 0.16.1 still imports this ABC from its pre-Python-3.10 location.
    # Keep the compatibility alias local to this isolated inference process;
    # the pinned third-party installation remains byte-for-byte untouched.
    if not hasattr(collections, "MutableSequence"):
        collections.MutableSequence = collections.abc.MutableSequence  # type: ignore[attr-defined]

    import numpy as np
    import pretty_midi
    import soundfile
    import tensorflow as tf
    from omnizart.drum.app import DrumTranscription
    from omnizart.feature import beat_for_drum

    np.random.seed(0)
    tf.random.set_seed(0)
    tf.config.threading.set_inter_op_parallelism_threads(1)
    tf.config.threading.set_intra_op_parallelism_threads(1)

    def sequential_beat_consensus(self: object, audio_data: np.ndarray) -> np.ndarray:
        """Run Omnizart's three beat estimators serially on memory-bound Windows hosts."""
        self.num_threads = 1
        downbeats = self._get_dbn_down_beat(audio_data, min_bpm_in=50, max_bpm_in=230)
        dbn_beats = self._get_dbn_beat(audio_data)
        simple_beats = self._get_beat(audio_data)

        def estimated_bpm(beats: np.ndarray) -> float:
            intervals = np.sort(beats[1:] - beats[:-1])
            middle = intervals[int(len(beats) * 0.2):int(len(beats) * 0.8)]
            if middle.size == 0:
                raise RuntimeError("Omnizart beat tracking returned too few events.")
            return 60.0 / float(np.mean(middle))

        average_bpm = float(np.mean([
            estimated_bpm(downbeats),
            estimated_bpm(dbn_beats),
            estimated_bpm(simple_beats),
        ]))
        return self._get_dbn_down_beat(
            audio_data,
            min_bpm_in=average_bpm / 1.38,
            max_bpm_in=average_bpm * 1.38,
        )

    beat_for_drum.MadmomBeatTracking.process = sequential_beat_consensus
    audio_info = soundfile.info(str(input_path))
    duration_seconds = audio_info.frames / audio_info.samplerate
    if audio_info.samplerate != 44_100 or duration_seconds != 24.0:
        raise RuntimeError("Omnizart rescue accepts only exact 24-second, 44.1 kHz stems.")

    midi = DrumTranscription().transcribe(
        str(input_path),
        model_path=str(model_path),
        output=None,
    )
    if not isinstance(midi, pretty_midi.PrettyMIDI):
        raise RuntimeError("Omnizart returned an unexpected transcription type.")
    events: list[dict[str, object]] = []
    for instrument in midi.instruments:
        if not instrument.is_drum:
            raise RuntimeError("Omnizart rescue emitted a non-drum instrument.")
        for note in instrument.notes:
            if (
                note.pitch not in ALLOWED_PITCHES
                or note.velocity != MAPPING["velocity"]
                or not math.isfinite(note.start)
                or not 0 <= note.start < duration_seconds
                or not math.isclose(
                    note.end - note.start,
                    MAPPING["event_duration_seconds"],
                    rel_tol=0,
                    abs_tol=1e-9,
                )
            ):
                raise RuntimeError("Omnizart emitted an event outside the pinned mapping.")
            events.append(
                {"onset_seconds_hex": float(note.start).hex(), "gm_pitch": note.pitch}
            )
    events.sort(key=lambda event: (float.fromhex(event["onset_seconds_hex"]), event["gm_pitch"]))
    identities = {(event["onset_seconds_hex"], event["gm_pitch"]) for event in events}
    if not events:
        raise RuntimeError("Omnizart produced zero playable drum events.")
    if len(events) > 10_000 or len(identities) != len(events):
        raise RuntimeError("Omnizart produced duplicate or excessive drum events.")

    # Recheck all immutable inputs after the expensive operation.
    if (
        input_path.stat().st_size != arguments.expected_input_bytes
        or sha256_file(input_path) != arguments.expected_input_sha256
    ):
        raise RuntimeError("Drum input changed during rescue inference.")
    verify_environment()
    adapter_path = Path(__file__).resolve()
    receipt = {
        "schema_version": PROTOCOL_VERSION,
        "status": "complete",
        "role": "drums",
        "input": {
            "path": str(input_path),
            "bytes": arguments.expected_input_bytes,
            "sha256": arguments.expected_input_sha256,
        },
        "provider": PROVIDER,
        "model": MODEL,
        "mapping": MAPPING,
        "adapter": {"path": str(adapter_path), "sha256": sha256_file(adapter_path)},
        "tools": {
            "python": sys.version.split()[0],
            "tensorflow": importlib.metadata.version("tensorflow"),
            "pretty_midi": importlib.metadata.version("pretty_midi"),
        },
        "events": events,
        "event_sha256": canonical_event_hash(events),
    }
    write_atomically(output_path, receipt)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(2) from error

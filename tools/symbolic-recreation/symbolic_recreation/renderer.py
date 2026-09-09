"""Atomic MIDI-only role rendering with common gain and strict provenance."""

from __future__ import annotations

import json
import math
import os
import shutil
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from symbolic_recreation.errors import ClassificationReviewRequired, ReceiptValidationError, RunnerError
from symbolic_recreation.midi_roles import (
    CLASSIFIER_NAME,
    CLASSIFIER_VERSION,
    ROLE_LABELS,
    apply_role_resolution,
    build_role_midi,
    classifier_source_sha256,
    classify_midi,
)
from symbolic_recreation.receipt import inspect_multitrack_midi, sha256_file
from symbolic_recreation.render_receipt import (
    CLASSIFICATION_RECEIPT_FILE,
    CLASSIFICATION_SCHEMA_VERSION,
    RENDER_RECEIPT_FILE,
    RENDER_SCHEMA_VERSION,
    RENDERER_NAME,
    RENDERER_VERSION,
    classification_subject_sha256,
    load_classification_resolution,
    validate_classification_receipt,
    validate_render_receipt,
    validate_render_receipt_files,
)
from symbolic_recreation.synth import (
    SOUNDFONT_NAME,
    SOUNDFONT_SHA256,
    SYNTH_BASE_GAIN,
    FluidSynth,
    SynthFactory,
    default_fluidsynth_path,
    default_soundfont_path,
)

SAMPLE_RATE = 44_100
CHANNELS = 2
BITS_PER_SAMPLE = 24
TARGET_PEAK = 0.95
MIN_ROLE_PEAK = 1e-6
MIN_ROLE_RMS = 1e-8
ATOMIC_REPLACE_RETRY_DELAYS_SECONDS = (0.05, 0.1, 0.2, 0.4, 0.8, 1.6, 3.2)


def _timestamp() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _write_bytes_durably(path: Path, payload: bytes) -> None:
    with path.open("xb") as target:
        target.write(payload)
        target.flush()
        os.fsync(target.fileno())


def _write_json_durably(path: Path, value: dict[str, Any]) -> None:
    payload = json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    _write_bytes_durably(path, payload.encode("utf-8"))


def _replace_directory_atomically(source: Path, destination: Path) -> None:
    """Tolerate short-lived Windows scanner/indexer handles without weakening atomicity."""
    for attempt in range(len(ATOMIC_REPLACE_RETRY_DELAYS_SECONDS) + 1):
        try:
            os.replace(source, destination)
            return
        except OSError as error:
            transient = (
                isinstance(error, PermissionError)
                or error.errno in {13, 16}
                or getattr(error, "winerror", None) in {5, 32, 33}
            )
            if not transient or attempt == len(ATOMIC_REPLACE_RETRY_DELAYS_SECONDS):
                raise
            time.sleep(ATOMIC_REPLACE_RETRY_DELAYS_SECONDS[attempt])


def _input_receipt(path: Path, *, midi_format: int, track_count: int, ticks: int) -> dict[str, Any]:
    return {
        "path": str(path),
        "bytes": path.stat().st_size,
        "sha256": sha256_file(path),
        "midi_format": midi_format,
        "track_count": track_count,
        "ticks_per_beat": ticks,
    }


def _renderer_receipt() -> dict[str, str]:
    return {"name": RENDERER_NAME, "version": RENDERER_VERSION}


def _atomic_classification_receipt(
    output_path: Path,
    *,
    input_data: dict[str, Any],
    runner_provenance_sha256: str | None,
    reason: str,
    tracks: list[dict[str, object]],
) -> tuple[Path, dict[str, Any]]:
    classifier = {
        "name": CLASSIFIER_NAME,
        "version": CLASSIFIER_VERSION,
        "source_sha256": classifier_source_sha256(),
    }
    classification = {"reason": reason, "tracks": tracks}
    receipt: dict[str, Any] = {
        "schema_version": CLASSIFICATION_SCHEMA_VERSION,
        "status": "needs_review",
        "created_at": _timestamp(),
        "input": input_data,
        "renderer": _renderer_receipt(),
        "runner_provenance_sha256": runner_provenance_sha256,
        "classifier": classifier,
        "subject_sha256": classification_subject_sha256(
            input_data=input_data,
            runner_provenance_sha256=runner_provenance_sha256,
            classifier=classifier,
            classification=classification,
        ),
        "classification": classification,
    }
    validate_classification_receipt(receipt)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{output_path.name}.staging-", dir=output_path.parent))
    try:
        receipt_path = staging / CLASSIFICATION_RECEIPT_FILE
        _write_json_durably(receipt_path, receipt)
        _replace_directory_atomically(staging, output_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return output_path / CLASSIFICATION_RECEIPT_FILE, receipt


def _read_role_audio(path: Path, target_frames: int) -> np.ndarray:
    try:
        info = sf.info(path)
        samples, sample_rate = sf.read(path, dtype="float64", always_2d=True)
    except (OSError, RuntimeError) as error:
        raise RunnerError(f"Could not inspect FluidSynth output {path.name}: {error}") from error
    if sample_rate != SAMPLE_RATE or info.samplerate != SAMPLE_RATE:
        raise RunnerError(f"FluidSynth output {path.name} is not {SAMPLE_RATE} Hz.")
    if samples.shape[1] == 1:
        samples = np.repeat(samples, 2, axis=1)
    elif samples.shape[1] != CHANNELS:
        raise RunnerError(f"FluidSynth output {path.name} must be mono or stereo.")
    if len(samples) >= target_frames:
        samples = samples[:target_frames].copy()
    else:
        samples = np.pad(samples, ((0, target_frames - len(samples)), (0, 0)))
    if samples.shape != (target_frames, CHANNELS):
        raise RunnerError(f"Could not align FluidSynth output {path.name} to the shared timeline.")
    if not np.isfinite(samples).all():
        raise RunnerError(f"FluidSynth output {path.name} contains NaN or infinite samples.")
    peak = float(np.max(np.abs(samples))) if samples.size else 0.0
    rms = float(np.sqrt(np.mean(np.square(samples)))) if samples.size else 0.0
    if peak < MIN_ROLE_PEAK or rms < MIN_ROLE_RMS:
        raise RunnerError(f"FluidSynth output {path.name} is silent or too quiet to be a game layer.")
    return samples


def _shared_safe_gain(role_audio: list[np.ndarray]) -> float:
    cumulative = np.zeros_like(role_audio[0], dtype=np.float64)
    highest_peak = 0.0
    for samples in role_audio:
        highest_peak = max(highest_peak, float(np.max(np.abs(samples))))
        cumulative += samples
        highest_peak = max(highest_peak, float(np.max(np.abs(cumulative))))
    if not math.isfinite(highest_peak) or highest_peak <= 0:
        raise RunnerError("The rendered role mix is silent or non-finite.")
    gain = min(1.0, TARGET_PEAK / highest_peak)
    if not math.isfinite(gain) or gain <= 0:
        raise RunnerError("Could not derive a finite shared gain for the rendered roles.")
    return gain


def _write_pcm24(path: Path, samples: np.ndarray) -> tuple[float, float]:
    if not np.isfinite(samples).all():
        raise RunnerError(f"Refusing to write non-finite audio to {path.name}.")
    peak = float(np.max(np.abs(samples)))
    if peak > TARGET_PEAK + 1e-12:
        raise RunnerError(f"Shared gain did not prevent clipping in {path.name}.")
    try:
        sf.write(path, samples, SAMPLE_RATE, format="WAV", subtype="PCM_24")
        with path.open("rb+") as target:
            os.fsync(target.fileno())
        written, sample_rate = sf.read(path, dtype="float64", always_2d=True)
        info = sf.info(path)
    except (OSError, RuntimeError) as error:
        raise RunnerError(f"Could not write PCM24 role {path.name}: {error}") from error
    if (
        sample_rate != SAMPLE_RATE
        or info.format != "WAV"
        or info.subtype != "PCM_24"
        or info.channels != CHANNELS
        or info.frames != len(samples)
    ):
        raise RunnerError(f"PCM24 verification failed for {path.name}.")
    if not np.isfinite(written).all():
        raise RunnerError(f"PCM24 verification found non-finite samples in {path.name}.")
    written_peak = float(np.max(np.abs(written)))
    written_rms = float(np.sqrt(np.mean(np.square(written))))
    if written_peak < MIN_ROLE_PEAK or written_rms < MIN_ROLE_RMS:
        raise RunnerError(f"PCM24 role {path.name} is silent.")
    if written_peak > TARGET_PEAK + (2 / 8_388_608):
        raise RunnerError(f"PCM24 role {path.name} clips.")
    return written_peak, written_rms


def run_render(
    input_midi: Path,
    output_directory: Path,
    *,
    fluidsynth_path: Path | None = None,
    soundfont_path: Path | None = None,
    duration_seconds: float = 24.0,
    synth_factory: SynthFactory = FluidSynth.prepare,
    required_soundfont_sha256: str = SOUNDFONT_SHA256,
    runner_provenance_sha256: str | None = None,
    classification_resolution_path: Path | None = None,
) -> Path:
    """Render a MuScriptor type-1 MIDI; the original audio is never an input."""
    input_path = input_midi.expanduser().resolve()
    output_path = output_directory.expanduser().resolve()
    if not input_path.is_file() or input_path.stat().st_size < 1:
        raise RunnerError(f"Input MIDI file does not exist or is empty: {input_path}")
    if output_path.exists():
        raise RunnerError(
            f"Output directory already exists: {output_path}. Choose a new directory for "
            "an atomic render."
        )
    if (
        isinstance(duration_seconds, bool)
        or not isinstance(duration_seconds, (int, float))
        or not math.isfinite(float(duration_seconds))
        or not 0.1 <= float(duration_seconds) <= 600
    ):
        raise RunnerError("Duration must be a finite value from 0.1 to 600 seconds.")
    duration = float(duration_seconds)
    target_frames = round(duration * SAMPLE_RATE)

    payload = input_path.read_bytes()
    midi_format, track_count = inspect_multitrack_midi(payload)
    classification = classify_midi(input_path)
    input_data = _input_receipt(
        input_path,
        midi_format=midi_format,
        track_count=track_count,
        ticks=classification.midi.ticks_per_beat,
    )
    track_data = [track.as_receipt_data() for track in classification.tracks]
    manual_resolution: dict[str, Any] | None = None
    if not classification.safe:
        reason = classification.review_reason or "Track classification requires review."
        if classification_resolution_path is None:
            receipt_path, _ = _atomic_classification_receipt(
                output_path,
                input_data=input_data,
                runner_provenance_sha256=runner_provenance_sha256,
                reason=reason,
                tracks=track_data,
            )
            raise ClassificationReviewRequired(
                f"MIDI role classification needs review. See {receipt_path}", receipt_path
            )
        if runner_provenance_sha256 is None:
            raise RunnerError(
                "A classification resolution requires an exact runner provenance fingerprint."
            )
        classifier = {
            "name": CLASSIFIER_NAME,
            "version": CLASSIFIER_VERSION,
            "source_sha256": classifier_source_sha256(),
        }
        classification_data = {"reason": reason, "tracks": track_data}
        review_receipt: dict[str, Any] = {
            "schema_version": CLASSIFICATION_SCHEMA_VERSION,
            "status": "needs_review",
            "created_at": _timestamp(),
            "input": input_data,
            "renderer": _renderer_receipt(),
            "runner_provenance_sha256": runner_provenance_sha256,
            "classifier": classifier,
            "subject_sha256": classification_subject_sha256(
                input_data=input_data,
                runner_provenance_sha256=runner_provenance_sha256,
                classifier=classifier,
                classification=classification_data,
            ),
            "classification": classification_data,
        }
        validate_classification_receipt(review_receipt)
        try:
            resolution, assignments, resolution_sha256 = load_classification_resolution(
                classification_resolution_path.expanduser().resolve(),
                review_receipt,
            )
            classification = apply_role_resolution(classification, assignments)
        except (OSError, ReceiptValidationError, RunnerError) as error:
            raise RunnerError(f"Classification resolution was rejected: {error}") from error
        track_data = [track.as_receipt_data() for track in classification.tracks]
        manual_resolution = {
            **resolution,
            "resolution_sha256": resolution_sha256,
        }

    actual_soundfont = (soundfont_path or default_soundfont_path()).expanduser().resolve()
    if not actual_soundfont.is_file():
        raise RunnerError(
            f"Pinned soundfont was not found at {actual_soundfont}. Run setup-renderer.ps1 "
            "or pass --soundfont."
        )
    soundfont_sha = sha256_file(actual_soundfont)
    if soundfont_sha != required_soundfont_sha256:
        raise RunnerError(
            f"SoundFont checksum mismatch for {actual_soundfont}. Expected "
            f"{required_soundfont_sha256}, found {soundfont_sha}."
        )
    actual_fluidsynth = (fluidsynth_path or default_fluidsynth_path()).expanduser().resolve()
    synth = synth_factory(actual_fluidsynth)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{output_path.name}.staging-", dir=output_path.parent))
    work = staging / ".work"
    work.mkdir()
    try:
        role_audio: list[np.ndarray] = []
        for ordinal, role in enumerate(classification.roles, start=1):
            midi_path = work / f"{ordinal:02d}-{role}.mid"
            raw_path = work / f"{ordinal:02d}-{role}.raw.wav"
            _write_bytes_durably(midi_path, build_role_midi(classification, role))
            synth.render(
                midi_path,
                actual_soundfont,
                raw_path,
                sample_rate=SAMPLE_RATE,
                gain=SYNTH_BASE_GAIN,
            )
            role_audio.append(_read_role_audio(raw_path, target_frames))

        shared_gain = _shared_safe_gain(role_audio)
        outputs: list[dict[str, Any]] = []
        for ordinal, (role, samples) in enumerate(zip(classification.roles, role_audio), start=1):
            filename = f"{ordinal:02d}-{role}.wav"
            path = staging / filename
            peak, rms = _write_pcm24(path, samples * shared_gain)
            outputs.append(
                {
                    "ordinal": ordinal,
                    "role": role,
                    "label": ROLE_LABELS[role],
                    "path": filename,
                    "bytes": path.stat().st_size,
                    "sha256": sha256_file(path),
                    "frames": target_frames,
                    "peak": peak,
                    "rms": rms,
                }
            )

        shutil.rmtree(work)
        receipt: dict[str, Any] = {
            "schema_version": RENDER_SCHEMA_VERSION,
            "status": "complete",
            "created_at": _timestamp(),
            "input": input_data,
            "renderer": _renderer_receipt(),
            "fluidsynth": {
                "path": synth.info.path,
                "version": synth.info.version,
                "sha256": synth.info.sha256,
            },
            "soundfont": {
                "path": str(actual_soundfont),
                "name": SOUNDFONT_NAME,
                "sha256": soundfont_sha,
            },
            "audio": {
                "sample_rate": SAMPLE_RATE,
                "channels": CHANNELS,
                "bits_per_sample": BITS_PER_SAMPLE,
                "duration_seconds": duration,
                "frames": target_frames,
                "base_synth_gain": SYNTH_BASE_GAIN,
                "shared_gain": shared_gain,
                "target_peak": TARGET_PEAK,
            },
            "classification": {"role_order": list(classification.roles), "tracks": track_data},
            "outputs": outputs,
        }
        if manual_resolution is not None:
            receipt["manual_resolution"] = manual_resolution
        validate_render_receipt(receipt)
        _write_json_durably(staging / RENDER_RECEIPT_FILE, receipt)
        validate_render_receipt_files(receipt, staging)
        _replace_directory_atomically(staging, output_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return output_path / RENDER_RECEIPT_FILE

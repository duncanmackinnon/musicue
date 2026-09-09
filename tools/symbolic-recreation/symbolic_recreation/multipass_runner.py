"""Source-assisted, role-constrained MuScriptor transcription pipeline."""

from __future__ import annotations

import io
import json
import math
import os
import shutil
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import mido
import numpy as np
import soundfile as sf

from symbolic_recreation.backend import MultipassBackendFactory, MuScriptorBackend
from symbolic_recreation.errors import RunnerError
from symbolic_recreation.multipass_receipt import (
    MULTIPASS_RECEIPT_FILE_NAME,
    MULTIPASS_SCHEMA_VERSION,
    OUTPUT_ROLE_BY_SOURCE,
    SOURCE_ROLES,
    validate_multipass_receipt,
    validate_multipass_receipt_files,
)
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    inspect_multitrack_midi,
    sha256_bytes,
    sha256_file,
)

ROLE_INSTRUMENTS: dict[str, tuple[str, ...]] = {
    "drums": ("drums",),
    "bass": ("acoustic_bass", "electric_bass"),
    "other": (
        "acoustic_piano",
        "electric_piano",
        "chromatic_percussion",
        "organ",
        "acoustic_guitar",
        "clean_electric_guitar",
        "distorted_electric_guitar",
        "violin",
        "viola",
        "cello",
        "orchestral_harp",
        "timpani",
        "string_ensemble",
        "synth_strings",
        "orchestra_hit",
        "trumpet",
        "trombone",
        "tuba",
        "french_horn",
        "brass_section",
        "soprano_and_alto_sax",
        "tenor_sax",
        "baritone_sax",
        "oboe",
        "english_horn",
        "bassoon",
        "clarinet",
        "flutes",
        "synth_pad",
    ),
    "vocals": ("voice",),
}

ROLE_PREFIX = {
    "drums": "Drums",
    "bass": "Bass",
    "other": "Accompaniment",
    "vocals": "Vocals",
}


@dataclass(frozen=True)
class MultipassStem:
    source_role: str
    path: Path
    instruments: tuple[str, ...]


def default_multipass_stem(source_role: str, path: Path) -> MultipassStem:
    try:
        instruments = ROLE_INSTRUMENTS[source_role]
    except KeyError as error:
        raise RunnerError(f"Unsupported multipass source role: {source_role!r}.") from error
    return MultipassStem(source_role=source_role, path=path, instruments=instruments)


def _write_bytes_durably(path: Path, payload: bytes) -> None:
    with path.open("xb") as target:
        target.write(payload)
        target.flush()
        os.fsync(target.fileno())


def _write_json_durably(path: Path, value: dict[str, Any]) -> None:
    payload = json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    _write_bytes_durably(path, payload.encode("utf-8"))


def _validate_stems(stems: list[MultipassStem]) -> list[dict[str, Any]]:
    if not 2 <= len(stems) <= 4:
        raise RunnerError("Source-assisted transcription requires 2 to 4 stems.")
    roles = [stem.source_role for stem in stems]
    if len(set(roles)) != len(roles):
        raise RunnerError("Multipass source roles must not repeat.")
    if roles != [role for role in SOURCE_ROLES if role in roles]:
        raise RunnerError("Multipass stems must use canonical drums, bass, other, vocals order.")

    facts: list[dict[str, Any]] = []
    for stem in stems:
        if stem.source_role not in ROLE_INSTRUMENTS:
            raise RunnerError(f"Unsupported multipass source role: {stem.source_role!r}.")
        if not stem.instruments or len(set(stem.instruments)) != len(stem.instruments):
            raise RunnerError(f"{stem.source_role} must have a unique instrument allowlist.")
        path = stem.path.expanduser().resolve()
        if not path.is_file() or path.stat().st_size < 1:
            raise RunnerError(f"Multipass input does not exist or is empty: {path}")
        try:
            audio = sf.info(path)
        except (OSError, RuntimeError) as error:
            raise RunnerError(f"Could not inspect multipass input {path}: {error}") from error
        if (
            audio.format != "WAV"
            or audio.samplerate != 44_100
            or audio.channels != 2
            or audio.frames != 44_100 * 24
        ):
            raise RunnerError(
                f"Multipass input {path.name} must be an exact 24-second, "
                "44.1 kHz stereo WAV."
            )
        facts.append(
            {
                "source_role": stem.source_role,
                "output_role": OUTPUT_ROLE_BY_SOURCE[stem.source_role],
                "path": str(path),
                "bytes": path.stat().st_size,
                "sha256": sha256_file(path),
                "instruments": list(stem.instruments),
            }
        )
    return facts


def _reindex_events(events: list[object], next_index: int) -> tuple[list[object], int, set[str]]:
    from muscriptor import NoteEndEvent, NoteStartEvent
    from muscriptor.events import ProgressEvent

    output: list[object] = []
    starts: dict[int, NoteStartEvent] = {}
    instruments: set[str] = set()
    for event in events:
        if isinstance(event, ProgressEvent):
            continue
        if isinstance(event, NoteStartEvent):
            rewritten = NoteStartEvent(
                pitch=event.pitch,
                start_time=event.start_time,
                index=next_index,
                instrument=event.instrument,
            )
            next_index += 1
            starts[event.index] = rewritten
            instruments.add(event.instrument)
            output.append(rewritten)
            continue
        if isinstance(event, NoteEndEvent):
            start = starts.pop(event.start_event_index, None)
            if start is None:
                raise RunnerError("MuScriptor returned an unmatched note end event.")
            output.append(NoteEndEvent(end_time=event.end_time, start_event=start))
            continue
        raise RunnerError(f"MuScriptor returned an unsupported event: {type(event).__name__}.")
    if starts:
        raise RunnerError("MuScriptor returned note starts without matching note ends.")
    return output, next_index, instruments


def _tempo_map(midi: mido.MidiFile) -> list[tuple[int, int, float]]:
    events: list[tuple[int, int]] = [(0, 500_000)]
    for track in midi.tracks:
        tick = 0
        for message in track:
            tick += int(message.time)
            if message.is_meta and message.type == "set_tempo":
                events.append((tick, int(message.tempo)))
    events.sort(key=lambda value: value[0])
    result: list[tuple[int, int, float]] = []
    previous_tick = 0
    previous_tempo = 500_000
    seconds = 0.0
    for tick, tempo in events:
        if tick > previous_tick:
            seconds += mido.tick2second(
                tick - previous_tick, midi.ticks_per_beat, previous_tempo
            )
        if result and tick == result[-1][0]:
            result[-1] = (tick, tempo, seconds)
        else:
            result.append((tick, tempo, seconds))
        previous_tick = tick
        previous_tempo = tempo
    return result


def _tick_to_seconds(
    tick: int, tempo_map: list[tuple[int, int, float]], ticks_per_beat: int
) -> float:
    active_tick, active_tempo, active_seconds = tempo_map[0]
    for change_tick, change_tempo, change_seconds in tempo_map[1:]:
        if change_tick > tick:
            break
        active_tick, active_tempo, active_seconds = (
            change_tick,
            change_tempo,
            change_seconds,
        )
    return active_seconds + mido.tick2second(
        tick - active_tick, ticks_per_beat, active_tempo
    )


def _role_signal(path: Path) -> np.ndarray:
    samples, sample_rate = sf.read(path, dtype="float64", always_2d=True)
    if sample_rate != 44_100 or samples.shape != (44_100 * 24, 2):
        raise RunnerError(f"Multipass source changed while processing: {path}")
    return samples.mean(axis=1)


def _apply_role_labels_and_velocities(
    payload: bytes,
    *,
    instrument_sources: dict[str, str],
    source_paths: dict[str, Path],
) -> tuple[bytes, dict[str, int]]:
    try:
        midi = mido.MidiFile(file=io.BytesIO(payload), clip=False)
    except (EOFError, OSError, ValueError) as error:
        raise RunnerError(f"Could not post-process MuScriptor MIDI: {error}") from error
    tempo_map = _tempo_map(midi)
    signals = {role: _role_signal(path) for role, path in source_paths.items()}
    note_messages: dict[str, list[tuple[mido.Message, float]]] = {
        role: [] for role in source_paths
    }

    for track in midi.tracks:
        name_message = next(
            (
                message
                for message in track
                if message.is_meta and message.type == "track_name"
            ),
            None,
        )
        if name_message is None:
            continue
        instrument = str(name_message.name).strip().replace(" ", "_")
        source_role = instrument_sources.get(instrument)
        if source_role is None:
            continue
        name_message.name = f"{ROLE_PREFIX[source_role]} - {str(name_message.name).strip()}"
        tick = 0
        for message in track:
            tick += int(message.time)
            if not message.is_meta and message.type == "note_on" and message.velocity > 0:
                seconds = _tick_to_seconds(tick, tempo_map, midi.ticks_per_beat)
                note_messages[source_role].append((message, seconds))

    note_counts: dict[str, int] = {}
    for role, messages in note_messages.items():
        if not messages:
            raise RunnerError(f"MuScriptor produced no playable {role} notes.")
        signal = signals[role]
        energies: list[float] = []
        for _, seconds in messages:
            center = max(0, min(len(signal) - 1, round(seconds * 44_100)))
            start = max(0, center - round(0.025 * 44_100))
            end = min(len(signal), center + round(0.100 * 44_100))
            window = signal[start:end]
            rms = float(np.sqrt(np.mean(np.square(window)))) if len(window) else 0.0
            energies.append(20 * math.log10(max(rms, 1e-8)))
        low = float(np.percentile(energies, 10))
        high = float(np.percentile(energies, 90))
        span = high - low
        for (message, _), energy in zip(messages, energies, strict=True):
            if span < 1e-6:
                velocity = 96
            else:
                normalized = min(1.0, max(0.0, (energy - low) / span))
                velocity = round(58 + 54 * math.sqrt(normalized))
            message.velocity = max(1, min(127, velocity))
        note_counts[role] = len(messages)

    stream = io.BytesIO()
    midi.save(file=stream)
    rewritten = stream.getvalue()
    inspect_multitrack_midi(rewritten)
    return rewritten, note_counts


def run_multipass_transcription(
    stems: list[MultipassStem],
    output_directory: Path,
    *,
    model_variant: str = "small",
    requested_device: str = "auto",
    dtype: str = "float32",
    beam_size: int = 4,
    cfg_coef: float = 1.0,
    backend_factory: MultipassBackendFactory = MuScriptorBackend.prepare,
) -> Path:
    if isinstance(beam_size, bool) or not 1 <= beam_size <= 8:
        raise RunnerError("Beam size must be an integer from 1 to 8.")
    if not math.isfinite(cfg_coef) or not 0.1 <= cfg_coef <= 4.0:
        raise RunnerError("CFG coefficient must be from 0.1 to 4.0.")
    if dtype not in {"float16", "float32", "bfloat16"}:
        raise RunnerError("dtype must be float16, float32, or bfloat16.")
    output_path = output_directory.expanduser().resolve()
    if output_path.exists():
        raise RunnerError(
            f"Output directory already exists: {output_path}. Choose a new atomic output."
        )

    input_facts = _validate_stems(stems)
    resolved_stems = [
        MultipassStem(stem.source_role, stem.path.expanduser().resolve(), stem.instruments)
        for stem in stems
    ]
    backend = backend_factory(model_variant, requested_device, dtype)
    tempo_reference_role = (
        "drums" if any(stem.source_role == "drums" for stem in resolved_stems)
        else resolved_stems[0].source_role
    )
    tempo_reference = next(
        stem.path for stem in resolved_stems if stem.source_role == tempo_reference_role
    )
    beat_grid = backend.detect_beat_grid(tempo_reference)

    next_index = 0
    combined_events: list[object] = []
    decoded_by_role: dict[str, list[str]] = {}
    instrument_sources: dict[str, str] = {}
    for stem in resolved_stems:
        raw_events = backend.transcribe_events(
            stem.path,
            instruments=list(stem.instruments),
            beam_size=beam_size,
            cfg_coef=cfg_coef,
        )
        events, next_index, decoded = _reindex_events(raw_events, next_index)
        if not decoded:
            raise RunnerError(f"MuScriptor detected no {stem.source_role} notes.")
        if not decoded <= set(stem.instruments):
            raise RunnerError(
                f"MuScriptor escaped the {stem.source_role} instrument allowlist."
            )
        for instrument in decoded:
            existing = instrument_sources.get(instrument)
            if existing is not None and existing != stem.source_role:
                raise RunnerError(f"Instrument {instrument!r} appeared in multiple role passes.")
            instrument_sources[instrument] = stem.source_role
        decoded_by_role[stem.source_role] = sorted(decoded)
        combined_events.extend(events)

    midi_payload = backend.events_to_midi(combined_events, beat_grid)
    midi_payload, note_counts = _apply_role_labels_and_velocities(
        midi_payload,
        instrument_sources=instrument_sources,
        source_paths={stem.source_role: stem.path for stem in resolved_stems},
    )
    midi_format, track_count = inspect_multitrack_midi(midi_payload)
    total_notes = sum(note_counts.values())
    for facts in input_facts:
        role = facts["source_role"]
        facts["note_count"] = note_counts[role]
        facts["decoded_instruments"] = decoded_by_role[role]

    created_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z"
    )
    receipt: dict[str, Any] = {
        "schema_version": MULTIPASS_SCHEMA_VERSION,
        "strategy": "SOURCE_ASSISTED_MULTIPASS",
        "status": "complete",
        "created_at": created_at,
        "inputs": input_facts,
        "tempo_reference_role": tempo_reference_role,
        "decoding": {
            "beam_size": beam_size,
            "cfg_coef": cfg_coef,
            "batch_size": 1,
            "prelude_forcing": True,
            "sampling": False,
            "dtype": dtype,
            "tempo_detection": "best-effort",
            "velocity_profile": "stem-rms-percentile-v1",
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
            "note_count": total_notes,
        },
    }
    validate_multipass_receipt(receipt)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(
        tempfile.mkdtemp(prefix=f".{output_path.name}.staging-", dir=output_path.parent)
    )
    try:
        _write_bytes_durably(staging / MIDI_FILE_NAME, midi_payload)
        _write_json_durably(staging / MULTIPASS_RECEIPT_FILE_NAME, receipt)
        validate_multipass_receipt_files(receipt, staging)
        os.replace(staging, output_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return output_path / MULTIPASS_RECEIPT_FILE_NAME

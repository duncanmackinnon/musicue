from __future__ import annotations

import io
import json
from pathlib import Path

import mido
import numpy as np
import pytest
import soundfile as sf
from muscriptor import NoteEndEvent, NoteStartEvent

from symbolic_recreation.backend import DeviceInfo, ModelInfo, ToolVersions
from symbolic_recreation.errors import RunnerError
from symbolic_recreation.multipass_receipt import (
    load_multipass_receipt,
    validate_multipass_receipt_files,
)
from symbolic_recreation.multipass_runner import (
    default_multipass_stem,
    run_multipass_transcription,
)
from symbolic_recreation.receipt import MUSCRIPTOR_VERSION


def _wav(path: Path, phase: float) -> None:
    sample_rate = 44_100
    timeline = np.arange(sample_rate * 24, dtype=np.float64) / sample_rate
    envelope = np.where(timeline < 12, 0.08, 0.45)
    signal = np.sin(2 * np.pi * (110 + phase) * timeline) * envelope
    sf.write(path, np.column_stack((signal, signal)), sample_rate, subtype="PCM_24")


class MockMultipassBackend:
    def __init__(self) -> None:
        self.model_info = ModelInfo(
            variant="small",
            repository="MuScriptor/muscriptor-small",
            weights_sha256="a" * 64,
        )
        self.device_info = DeviceInfo(
            requested="cuda",
            resolved="cuda:0",
            name="Mock GPU",
            cuda_available=True,
            cuda_runtime="12.8",
        )
        self.tool_versions = ToolVersions(
            runner="0.1.0",
            python="3.12.0",
            muscriptor=MUSCRIPTOR_VERSION,
            torch="2.11.0+cu128",
            huggingface_hub="1.27.0",
        )

    def detect_beat_grid(self, input_audio: Path) -> None:
        assert input_audio.is_absolute()
        return None

    def transcribe_events(
        self,
        input_audio: Path,
        *,
        instruments: list[str],
        beam_size: int,
        cfg_coef: float,
    ) -> list[object]:
        assert beam_size == 4
        assert cfg_coef == 1
        instrument = "drums" if instruments == ["drums"] else "electric_bass"
        pitch = 36 if instrument == "drums" else 40
        events: list[object] = []
        for index, start in enumerate((1.0, 13.0)):
            note = NoteStartEvent(
                pitch=pitch,
                start_time=start,
                index=index,
                instrument=instrument,
            )
            events.extend([note, NoteEndEvent(end_time=start + 0.25, start_event=note)])
        return events

    def events_to_midi(self, events: list[object], beat_grid: object | None) -> bytes:
        del beat_grid
        starts: dict[int, NoteStartEvent] = {}
        notes: dict[str, list[tuple[float, float, int]]] = {}
        for event in events:
            if isinstance(event, NoteStartEvent):
                starts[event.index] = event
            elif isinstance(event, NoteEndEvent):
                start = starts[event.start_event_index]
                notes.setdefault(start.instrument, []).append(
                    (start.start_time, event.end_time, start.pitch)
                )
        midi = mido.MidiFile(type=1, ticks_per_beat=480)
        conductor = mido.MidiTrack()
        conductor.append(mido.MetaMessage("set_tempo", tempo=500_000, time=0))
        conductor.append(mido.MetaMessage("end_of_track", time=24 * 960))
        midi.tracks.append(conductor)
        for instrument, instrument_notes in notes.items():
            track = mido.MidiTrack()
            track.append(
                mido.MetaMessage("track_name", name=instrument.replace("_", " "), time=0)
            )
            channel = 9 if instrument == "drums" else 0
            if channel != 9:
                track.append(mido.Message("program_change", channel=channel, program=33, time=0))
            messages: list[tuple[int, mido.Message]] = []
            for start, end, pitch in instrument_notes:
                messages.append(
                    (round(start * 960), mido.Message("note_on", channel=channel, note=pitch, velocity=100))
                )
                messages.append(
                    (round(end * 960), mido.Message("note_off", channel=channel, note=pitch, velocity=0))
                )
            previous_tick = 0
            for tick, message in sorted(messages, key=lambda value: (value[0], value[1].type == "note_on")):
                track.append(message.copy(time=tick - previous_tick))
                previous_tick = tick
            track.append(mido.MetaMessage("end_of_track", time=0))
            midi.tracks.append(track)
        stream = io.BytesIO()
        midi.save(file=stream)
        return stream.getvalue()


def test_multipass_writes_role_constrained_expressive_midi_and_receipt(
    tmp_path: Path,
) -> None:
    drums = tmp_path / "drums.wav"
    bass = tmp_path / "bass.wav"
    _wav(drums, 0)
    _wav(bass, 7)
    output = tmp_path / "result"

    receipt_path = run_multipass_transcription(
        [default_multipass_stem("drums", drums), default_multipass_stem("bass", bass)],
        output,
        model_variant="small",
        requested_device="cuda",
        backend_factory=lambda model, device, dtype: MockMultipassBackend(),
    )

    receipt = load_multipass_receipt(receipt_path)
    assert receipt["strategy"] == "SOURCE_ASSISTED_MULTIPASS"
    assert [item["source_role"] for item in receipt["inputs"]] == ["drums", "bass"]
    assert receipt["output"]["note_count"] == 4
    assert receipt["output"]["track_count"] == 3
    validate_multipass_receipt_files(receipt, output)
    midi = mido.MidiFile(output / "transcription.mid")
    names = [
        message.name
        for track in midi.tracks
        for message in track
        if message.type == "track_name"
    ]
    assert names == ["Drums - drums", "Bass - electric bass"]
    velocities = [
        message.velocity
        for track in midi.tracks
        for message in track
        if message.type == "note_on" and message.velocity > 0
    ]
    assert min(velocities) < max(velocities)
    assert all(1 <= velocity <= 127 for velocity in velocities)


def test_multipass_rejects_bad_role_order_without_output(tmp_path: Path) -> None:
    drums = tmp_path / "drums.wav"
    bass = tmp_path / "bass.wav"
    _wav(drums, 0)
    _wav(bass, 7)
    output = tmp_path / "result"

    with pytest.raises(RunnerError, match="canonical"):
        run_multipass_transcription(
            [default_multipass_stem("bass", bass), default_multipass_stem("drums", drums)],
            output,
            backend_factory=lambda model, device, dtype: MockMultipassBackend(),
        )
    assert not output.exists()


def test_multipass_receipt_rejects_unknown_fields(tmp_path: Path) -> None:
    drums = tmp_path / "drums.wav"
    bass = tmp_path / "bass.wav"
    _wav(drums, 0)
    _wav(bass, 7)
    output = tmp_path / "result"
    receipt_path = run_multipass_transcription(
        [default_multipass_stem("drums", drums), default_multipass_stem("bass", bass)],
        output,
        backend_factory=lambda model, device, dtype: MockMultipassBackend(),
    )
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    receipt["decoding"]["untrusted"] = True
    receipt_path.write_text(json.dumps(receipt), encoding="utf-8")

    with pytest.raises(Exception, match="invalid fields"):
        load_multipass_receipt(receipt_path)

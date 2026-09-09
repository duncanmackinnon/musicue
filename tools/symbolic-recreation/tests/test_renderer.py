from __future__ import annotations

import json
from pathlib import Path

import mido
import numpy as np
import pytest
import soundfile as sf

import symbolic_recreation.renderer as renderer_module
from symbolic_recreation.errors import ClassificationReviewRequired, RunnerError
from symbolic_recreation.receipt import sha256_bytes
from symbolic_recreation.render_receipt import (
    CLASSIFICATION_RECEIPT_FILE,
    CLASSIFICATION_RESOLUTION_FILE,
    classification_subject_sha256,
    load_render_receipt,
    validate_render_receipt,
    validate_render_receipt_files,
)
from symbolic_recreation.renderer import run_render
from symbolic_recreation.synth import FLUIDSYNTH_VERSION, SynthInfo


def test_classification_subject_has_cross_language_canonical_vector() -> None:
    assert classification_subject_sha256(
        input_data={
            "path": "ignored",
            "bytes": 42,
            "sha256": "a" * 64,
            "midi_format": 1,
            "track_count": 3,
            "ticks_per_beat": 480,
        },
        runner_provenance_sha256="b" * 64,
        classifier={
            "name": "musicue-midi-role-classifier",
            "version": "2.0.0",
            "source_sha256": "c" * 64,
        },
        classification={
            "reason": "ambiguous",
            "tracks": [{
                "index": 2,
                "name": "Trumpet",
                "note_count": 9,
                "channels": [1],
                "programs": [56],
                "candidates": ["accompaniment", "lead"],
                "assigned_role": None,
                "evidence": ["known family"],
            }],
        },
    ) == "5cebc79147d5417e8b4233a473369e66fb060c394832f07b200729bdc3f37a76"


def _write_midi(path: Path, tracks: list[tuple[str, int, int]]) -> None:
    midi = mido.MidiFile(type=1, ticks_per_beat=480)
    conductor = mido.MidiTrack()
    conductor.append(mido.MetaMessage("track_name", name="Conductor", time=0))
    conductor.append(mido.MetaMessage("set_tempo", tempo=500_000, time=0))
    conductor.append(mido.MetaMessage("time_signature", numerator=4, denominator=4, time=0))
    conductor.append(mido.MetaMessage("end_of_track", time=960))
    midi.tracks.append(conductor)
    for name, channel, program in tracks:
        track = mido.MidiTrack()
        track.append(mido.MetaMessage("track_name", name=name, time=0))
        if channel != 9:
            track.append(mido.Message("program_change", channel=channel, program=program, time=0))
        track.append(mido.Message("note_on", channel=channel, note=60, velocity=96, time=0))
        track.append(mido.Message("note_off", channel=channel, note=60, velocity=0, time=480))
        track.append(mido.MetaMessage("end_of_track", time=480))
        midi.tracks.append(track)
    midi.save(path)


class MockSynth:
    def __init__(self, executable: Path, *, non_finite: bool = False) -> None:
        self.info = SynthInfo(
            path=str(executable.resolve()),
            version=FLUIDSYNTH_VERSION,
            sha256="a" * 64,
        )
        self.calls: list[dict[str, object]] = []
        self.non_finite = non_finite

    def render(
        self,
        midi_path: Path,
        soundfont_path: Path,
        output_path: Path,
        *,
        sample_rate: int,
        gain: float,
    ) -> None:
        role_midi = mido.MidiFile(midi_path)
        tempos = [
            message.tempo
            for track in role_midi.tracks
            for message in track
            if message.is_meta and message.type == "set_tempo"
        ]
        notes = [
            message
            for track in role_midi.tracks
            for message in track
            if not message.is_meta and message.type == "note_on" and message.velocity > 0
        ]
        self.calls.append(
            {
                "filename": midi_path.name,
                "tempos": tempos,
                "note_count": len(notes),
                "soundfont": soundfont_path,
                "sample_rate": sample_rate,
                "gain": gain,
            }
        )
        frames = sample_rate // 2
        timeline = np.arange(frames, dtype=np.float64) / sample_rate
        samples = np.sin(2 * np.pi * 220 * timeline) * 0.7
        stereo = np.column_stack((samples, samples))
        if self.non_finite:
            stereo[100, 0] = np.nan
        sf.write(output_path, stereo, sample_rate, format="WAV", subtype="FLOAT")


def _soundfont(tmp_path: Path) -> tuple[Path, str]:
    path = tmp_path / "MuseScore_General.sf2"
    payload = b"mock pinned soundfont"
    path.write_bytes(payload)
    return path, sha256_bytes(payload)


def test_render_writes_ordered_aligned_pcm24_roles_and_strict_receipt(tmp_path: Path) -> None:
    midi_path = tmp_path / "transcription.mid"
    _write_midi(
        midi_path,
        [
            ("Drums", 9, 0),
            ("Bass", 1, 33),
            ("Piano accompaniment", 2, 0),
            ("Vocals", 3, 80),
        ],
    )
    soundfont, soundfont_sha = _soundfont(tmp_path)
    synth = MockSynth(tmp_path / "fluidsynth.exe")
    output = tmp_path / "rendered"

    receipt_path = run_render(
        midi_path,
        output,
        fluidsynth_path=tmp_path / "fluidsynth.exe",
        soundfont_path=soundfont,
        duration_seconds=1.0,
        synth_factory=lambda executable: synth,
        required_soundfont_sha256=soundfont_sha,
    )

    receipt = load_render_receipt(receipt_path)
    assert [item["role"] for item in receipt["outputs"]] == [
        "drums",
        "bass",
        "accompaniment",
        "lead",
    ]
    assert receipt["input"]["sha256"] == sha256_bytes(midi_path.read_bytes())
    assert receipt["fluidsynth"]["version"] == FLUIDSYNTH_VERSION
    assert receipt["soundfont"]["sha256"] == soundfont_sha
    assert receipt["audio"]["shared_gain"] < 1
    assert receipt["audio"]["frames"] == 44_100
    assert len(synth.calls) == 4
    assert all(call["tempos"] == [500_000] for call in synth.calls)
    assert all(call["note_count"] == 1 for call in synth.calls)
    assert all(call["sample_rate"] == 44_100 for call in synth.calls)
    validate_render_receipt_files(receipt, output)
    for role in receipt["outputs"]:
        info = sf.info(output / role["path"])
        assert info.format == "WAV"
        assert info.subtype == "PCM_24"
        assert info.samplerate == 44_100
        assert info.channels == 2
        assert info.frames == 44_100
    assert {path.name for path in output.iterdir()} == {
        "render-receipt.json",
        "01-drums.wav",
        "02-bass.wav",
        "03-accompaniment.wav",
        "04-lead.wav",
    }


def test_ambiguous_role_fails_closed_with_auditable_classification_receipt(
    tmp_path: Path,
) -> None:
    midi_path = tmp_path / "ambiguous.mid"
    _write_midi(
        midi_path,
        [("Drums", 9, 0), ("Bass", 1, 33), ("Trumpet", 2, 56)],
    )
    output = tmp_path / "needs-review"
    called = False

    def forbidden_factory(executable: Path) -> MockSynth:
        nonlocal called
        called = True
        return MockSynth(executable)

    with pytest.raises(ClassificationReviewRequired) as captured:
        run_render(midi_path, output, synth_factory=forbidden_factory)

    assert not called
    assert captured.value.receipt_path == output / CLASSIFICATION_RECEIPT_FILE
    assert {path.name for path in output.iterdir()} == {CLASSIFICATION_RECEIPT_FILE}
    receipt = json.loads((output / CLASSIFICATION_RECEIPT_FILE).read_text(encoding="utf-8"))
    assert receipt["status"] == "needs_review"
    assert receipt["schema_version"] == 2
    assert receipt["runner_provenance_sha256"] is None
    trumpet = next(track for track in receipt["classification"]["tracks"] if track["name"] == "Trumpet")
    assert trumpet["assigned_role"] is None
    assert "General MIDI program is not role-specific" in trumpet["evidence"]
    assert trumpet["candidates"] == ["accompaniment", "lead"]


def test_atomic_classification_receipt_retries_transient_windows_handle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    midi_path = tmp_path / "ambiguous.mid"
    _write_midi(
        midi_path,
        [("Drums", 9, 0), ("Bass", 1, 33), ("Trumpet", 2, 56)],
    )
    output = tmp_path / "needs-review"
    real_replace = renderer_module.os.replace
    calls = 0
    sleeps: list[float] = []

    def briefly_locked(source: Path, destination: Path) -> None:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise PermissionError(13, "temporary scanner handle", source)
        real_replace(source, destination)

    monkeypatch.setattr(renderer_module.os, "replace", briefly_locked)
    monkeypatch.setattr(renderer_module.time, "sleep", sleeps.append)

    with pytest.raises(ClassificationReviewRequired):
        run_render(midi_path, output)

    assert calls == 2
    assert sleeps == [0.05]
    assert (output / CLASSIFICATION_RECEIPT_FILE).is_file()


def test_hash_bound_manual_resolution_renders_only_a_recorded_candidate(tmp_path: Path) -> None:
    midi_path = tmp_path / "ambiguous.mid"
    _write_midi(
        midi_path,
        [("Drums", 9, 0), ("Bass", 1, 33), ("Trumpet", 2, 56)],
    )
    runner_provenance = "b" * 64
    review_output = tmp_path / "needs-review"
    with pytest.raises(ClassificationReviewRequired):
        run_render(
            midi_path,
            review_output,
            runner_provenance_sha256=runner_provenance,
        )
    classification_receipt = json.loads(
        (review_output / CLASSIFICATION_RECEIPT_FILE).read_text(encoding="utf-8")
    )
    resolution_path = tmp_path / CLASSIFICATION_RESOLUTION_FILE
    resolution_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "status": "approved",
                "reviewed_at": "2026-09-08T20:00:00Z",
                "reviewed_by": "Fixture reviewer",
                "subject_sha256": classification_receipt["subject_sha256"],
                "input_sha256": classification_receipt["input"]["sha256"],
                "runner_provenance_sha256": runner_provenance,
                "classifier_sha256": classification_receipt["classifier"]["source_sha256"],
                "assignments": [
                    {"track_index": 3, "assigned_role": "accompaniment"},
                ],
            },
            indent=2,
            sort_keys=True,
        )
        + "\n",
        encoding="utf-8",
    )
    soundfont, soundfont_sha = _soundfont(tmp_path)
    synth = MockSynth(tmp_path / "fluidsynth.exe")
    resolved_output = tmp_path / "resolved"

    receipt_path = run_render(
        midi_path,
        resolved_output,
        fluidsynth_path=tmp_path / "fluidsynth.exe",
        soundfont_path=soundfont,
        duration_seconds=0.25,
        synth_factory=lambda executable: synth,
        required_soundfont_sha256=soundfont_sha,
        runner_provenance_sha256=runner_provenance,
        classification_resolution_path=resolution_path,
    )

    receipt = load_render_receipt(receipt_path)
    assert [output["role"] for output in receipt["outputs"]] == [
        "drums",
        "bass",
        "accompaniment",
    ]
    assert receipt["manual_resolution"]["subject_sha256"] == classification_receipt["subject_sha256"]
    assert receipt["manual_resolution"]["resolution_sha256"] == sha256_bytes(
        resolution_path.read_bytes()
    )
    trumpet = next(
        track for track in receipt["classification"]["tracks"] if track["name"] == "Trumpet"
    )
    assert trumpet["assigned_role"] == "accompaniment"
    assert trumpet["candidates"] == ["accompaniment"]


def test_manual_review_never_changes_general_midi_channel_semantics(tmp_path: Path) -> None:
    midi_path = tmp_path / "pitched-drum-name.mid"
    _write_midi(
        midi_path,
        [("Drums", 1, 0), ("Bass", 2, 33)],
    )
    output = tmp_path / "needs-review"
    with pytest.raises(ClassificationReviewRequired):
        run_render(midi_path, output, runner_provenance_sha256="9" * 64)
    receipt = json.loads(
        (output / CLASSIFICATION_RECEIPT_FILE).read_text(encoding="utf-8")
    )
    named_drums = next(
        track for track in receipt["classification"]["tracks"] if track["name"] == "Drums"
    )
    assert named_drums["channels"] == [1]
    assert named_drums["assigned_role"] is None
    assert named_drums["candidates"] == ["accompaniment"]
    assert "drums" not in named_drums["candidates"]

    unknown_midi = tmp_path / "named-unknown-program.mid"
    _write_midi(
        unknown_midi,
        [("Lead", 1, 120), ("Bass", 2, 33)],
    )
    unknown_output = tmp_path / "unknown-needs-review"
    with pytest.raises(ClassificationReviewRequired):
        run_render(unknown_midi, unknown_output, runner_provenance_sha256="8" * 64)
    unknown_receipt = json.loads(
        (unknown_output / CLASSIFICATION_RECEIPT_FILE).read_text(encoding="utf-8")
    )
    named_lead = next(
        track for track in unknown_receipt["classification"]["tracks"]
        if track["name"] == "Lead"
    )
    assert named_lead["programs"] == [120]
    assert named_lead["assigned_role"] is None
    assert named_lead["candidates"] == []


def test_manual_resolution_rejects_stale_or_unallowlisted_choices(tmp_path: Path) -> None:
    midi_path = tmp_path / "ambiguous.mid"
    _write_midi(
        midi_path,
        [("Drums", 9, 0), ("Bass", 1, 33), ("Trumpet", 2, 56)],
    )
    runner_provenance = "c" * 64
    review_output = tmp_path / "needs-review"
    with pytest.raises(ClassificationReviewRequired):
        run_render(
            midi_path,
            review_output,
            runner_provenance_sha256=runner_provenance,
        )
    classification_receipt = json.loads(
        (review_output / CLASSIFICATION_RECEIPT_FILE).read_text(encoding="utf-8")
    )
    base_resolution = {
        "schema_version": 1,
        "status": "approved",
        "reviewed_at": "2026-09-08T20:00:00Z",
        "reviewed_by": "Fixture reviewer",
        "subject_sha256": classification_receipt["subject_sha256"],
        "input_sha256": classification_receipt["input"]["sha256"],
        "runner_provenance_sha256": runner_provenance,
        "classifier_sha256": classification_receipt["classifier"]["source_sha256"],
        "assignments": [{"track_index": 3, "assigned_role": "drums"}],
    }
    resolution_path = tmp_path / CLASSIFICATION_RESOLUTION_FILE
    resolution_path.write_text(json.dumps(base_resolution), encoding="utf-8")
    with pytest.raises(RunnerError, match="recorded candidate role"):
        run_render(
            midi_path,
            tmp_path / "wrong-role",
            runner_provenance_sha256=runner_provenance,
            classification_resolution_path=resolution_path,
        )

    base_resolution["assignments"] = [
        {"track_index": 3, "assigned_role": "accompaniment"}
    ]
    base_resolution["classifier_sha256"] = "d" * 64
    resolution_path.write_text(json.dumps(base_resolution), encoding="utf-8")
    with pytest.raises(RunnerError, match="different classifier implementation"):
        run_render(
            midi_path,
            tmp_path / "stale-classifier",
            runner_provenance_sha256=runner_provenance,
            classification_resolution_path=resolution_path,
        )


def test_soundfont_mismatch_leaves_no_output_or_staging_artifacts(tmp_path: Path) -> None:
    midi_path = tmp_path / "transcription.mid"
    _write_midi(midi_path, [("Drums", 9, 0), ("Bass", 1, 33)])
    soundfont, _ = _soundfont(tmp_path)
    output = tmp_path / "rendered"

    with pytest.raises(RunnerError, match="SoundFont checksum mismatch"):
        run_render(
            midi_path,
            output,
            soundfont_path=soundfont,
            required_soundfont_sha256="f" * 64,
        )

    assert not output.exists()
    assert list(tmp_path.glob(".rendered.staging-*")) == []


def test_non_finite_synth_output_is_rejected_atomically(tmp_path: Path) -> None:
    midi_path = tmp_path / "transcription.mid"
    _write_midi(midi_path, [("Drums", 9, 0), ("Bass", 1, 33)])
    soundfont, soundfont_sha = _soundfont(tmp_path)
    output = tmp_path / "rendered"
    synth = MockSynth(tmp_path / "fluidsynth.exe", non_finite=True)

    with pytest.raises(RunnerError, match="NaN or infinite"):
        run_render(
            midi_path,
            output,
            fluidsynth_path=tmp_path / "fluidsynth.exe",
            soundfont_path=soundfont,
            duration_seconds=1,
            synth_factory=lambda executable: synth,
            required_soundfont_sha256=soundfont_sha,
        )

    assert not output.exists()
    assert list(tmp_path.glob(".rendered.staging-*")) == []


def test_render_receipt_rejects_unknown_fields(tmp_path: Path) -> None:
    midi_path = tmp_path / "transcription.mid"
    _write_midi(midi_path, [("Drums", 9, 0), ("Bass", 1, 33)])
    soundfont, soundfont_sha = _soundfont(tmp_path)
    output = tmp_path / "rendered"
    synth = MockSynth(tmp_path / "fluidsynth.exe")
    receipt_path = run_render(
        midi_path,
        output,
        fluidsynth_path=tmp_path / "fluidsynth.exe",
        soundfont_path=soundfont,
        duration_seconds=0.25,
        synth_factory=lambda executable: synth,
        required_soundfont_sha256=soundfont_sha,
    )
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    receipt["audio"]["untrusted"] = True

    with pytest.raises(Exception, match="invalid fields"):
        validate_render_receipt(receipt)

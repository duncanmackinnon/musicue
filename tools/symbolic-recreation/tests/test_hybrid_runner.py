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
from symbolic_recreation.errors import (
    HYBRID_REFINEMENT_UNAVAILABLE_EXIT_CODE,
    HYBRID_REFINEMENT_UNAVAILABLE_MARKER,
    HybridRefinementUnavailableError,
    ReceiptValidationError,
    RunnerError,
)
from symbolic_recreation.hybrid_cli import main as hybrid_cli_main
from symbolic_recreation.hybrid_policy import (
    INSTRUMENT_FAMILY,
    KEEP_SMALL,
    REFINE_MEDIUM,
    plan_refinement,
)
from symbolic_recreation.hybrid_receipt import (
    load_hybrid_receipt,
    validate_hybrid_receipt,
    validate_hybrid_receipt_files,
)
from symbolic_recreation.hybrid_runner import (
    default_hybrid_stem,
    run_hybrid_transcription,
)
from symbolic_recreation.multipass_runner import ROLE_INSTRUMENTS
from symbolic_recreation.receipt import MUSCRIPTOR_VERSION
from symbolic_recreation.receipt import sha256_file
from symbolic_recreation.percussion_rescue import (
    PERCUSSION_RESCUE_COMMIT,
    PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
    PERCUSSION_RESCUE_GM_MAPPING,
    PERCUSSION_RESCUE_LICENSE,
    PERCUSSION_RESCUE_LICENSE_URL,
    PERCUSSION_RESCUE_MAPPING_PROFILE,
    PERCUSSION_RESCUE_MODEL_FILES,
    PERCUSSION_RESCUE_MODEL_NAME,
    PERCUSSION_RESCUE_PROVIDER,
    PERCUSSION_RESCUE_RELEASE_TAG,
    PERCUSSION_RESCUE_RELEASE_URL,
    PERCUSSION_RESCUE_REPOSITORY,
    PERCUSSION_RESCUE_REPOSITORY_URL,
    PERCUSSION_RESCUE_VELOCITY,
    PERCUSSION_RESCUE_VERSION,
    PercussionRescueResult,
)
from symbolic_recreation.vocal_rescue import (
    VOCAL_RESCUE_COMMIT,
    VOCAL_RESCUE_DISTRIBUTION,
    VOCAL_RESCUE_LICENSE,
    VOCAL_RESCUE_LICENSE_URL,
    VOCAL_RESCUE_MAPPING,
    VOCAL_RESCUE_MODEL,
    VOCAL_RESCUE_PROVIDER,
    VOCAL_RESCUE_RELEASE_TAG,
    VOCAL_RESCUE_RELEASE_URL,
    VOCAL_RESCUE_REPOSITORY,
    VOCAL_RESCUE_REPOSITORY_URL,
    VOCAL_RESCUE_SETTINGS,
    VOCAL_RESCUE_SETTINGS_SHA256,
    VOCAL_RESCUE_VERSION,
    VocalRescueResult,
)


def _wav(path: Path, phase: float) -> None:
    sample_rate = 44_100
    timeline = np.arange(sample_rate * 24, dtype=np.float64) / sample_rate
    envelope = np.where(timeline < 12, 0.08, 0.45)
    signal = np.sin(2 * np.pi * (110 + phase) * timeline) * envelope
    sf.write(path, np.column_stack((signal, signal)), sample_rate, subtype="PCM_24")


def _events(instruments: tuple[str, ...], pitches: tuple[int, ...]) -> list[object]:
    events: list[object] = []
    for index, (instrument, pitch) in enumerate(zip(instruments, pitches, strict=True)):
        start = 1.0 + index * 12.0
        note = NoteStartEvent(
            pitch=pitch,
            start_time=start,
            index=index,
            instrument=instrument,
        )
        events.extend([note, NoteEndEvent(end_time=start + 0.25, start_event=note)])
    return events


class _FakePercussionRescue:
    def __init__(self) -> None:
        self.calls: list[Path] = []

    def transcribe(self, input_audio: Path) -> PercussionRescueResult:
        self.calls.append(input_audio)
        return PercussionRescueResult(
            events=tuple(_events(("drums", "drums"), (35, 42))),
            decoded_note_count=2,
            event_sha256="b" * 64,
            provenance={
                "protocol_version": 1,
                "role": "drums",
                "input": {
                    "bytes": input_audio.stat().st_size,
                    "sha256": sha256_file(input_audio),
                },
                "provider": {
                    "family": PERCUSSION_RESCUE_PROVIDER,
                    "version": PERCUSSION_RESCUE_VERSION,
                    "repository": PERCUSSION_RESCUE_REPOSITORY,
                    "repository_url": PERCUSSION_RESCUE_REPOSITORY_URL,
                    "commit": PERCUSSION_RESCUE_COMMIT,
                    "license": PERCUSSION_RESCUE_LICENSE,
                    "license_url": PERCUSSION_RESCUE_LICENSE_URL,
                },
                "model": {
                    "name": PERCUSSION_RESCUE_MODEL_NAME,
                    "release_tag": PERCUSSION_RESCUE_RELEASE_TAG,
                    "release_url": PERCUSSION_RESCUE_RELEASE_URL,
                    "files": list(PERCUSSION_RESCUE_MODEL_FILES),
                },
                "mapping": {
                    "profile": PERCUSSION_RESCUE_MAPPING_PROFILE,
                    "instrument": "drums",
                    "event_duration_seconds": PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
                    "velocity": PERCUSSION_RESCUE_VELOCITY,
                    "gm": list(PERCUSSION_RESCUE_GM_MAPPING),
                },
                "adapter_sha256": "a" * 64,
                "tools": {
                    "python": "3.12.0",
                    "tensorflow": "2.20.0",
                    "pretty_midi": "0.2.10",
                },
                "adapter_event_sha256": "b" * 64,
            },
        )


class _FakeVocalRescue:
    def __init__(self) -> None:
        self.calls: list[Path] = []

    def transcribe(self, input_audio: Path) -> VocalRescueResult:
        self.calls.append(input_audio)
        return VocalRescueResult(
            events=tuple(_events(("voice", "voice"), (60, 64))),
            decoded_note_count=2,
            event_sha256="c" * 64,
            provenance={
                "protocol_version": 1,
                "role": "vocals",
                "input": {
                    "bytes": input_audio.stat().st_size,
                    "sha256": sha256_file(input_audio),
                },
                "provider": {
                    "family": VOCAL_RESCUE_PROVIDER,
                    "version": VOCAL_RESCUE_VERSION,
                    "repository": VOCAL_RESCUE_REPOSITORY,
                    "repository_url": VOCAL_RESCUE_REPOSITORY_URL,
                    "commit": VOCAL_RESCUE_COMMIT,
                    "license": VOCAL_RESCUE_LICENSE,
                    "license_url": VOCAL_RESCUE_LICENSE_URL,
                    "release_tag": VOCAL_RESCUE_RELEASE_TAG,
                    "release_url": VOCAL_RESCUE_RELEASE_URL,
                },
                "distribution": VOCAL_RESCUE_DISTRIBUTION,
                "model": VOCAL_RESCUE_MODEL,
                "settings": VOCAL_RESCUE_SETTINGS,
                "settings_sha256": VOCAL_RESCUE_SETTINGS_SHA256,
                "mapping": VOCAL_RESCUE_MAPPING,
                "adapter_sha256": "a" * 64,
                "tools": {
                    "python": "3.10.11",
                    "basic_pitch": VOCAL_RESCUE_VERSION,
                    "onnxruntime": "1.19.2",
                    "numpy": "1.26.4",
                    "librosa": "0.10.2.post1",
                    "pretty_midi": "0.2.10",
                },
                "adapter_event_sha256": "c" * 64,
            },
        )


def _midi_from_events(events: list[object]) -> bytes:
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
    programs = {
        "electric_bass": 33,
        "acoustic_guitar": 24,
        "acoustic_piano": 0,
        "distorted_electric_guitar": 30,
        "voice": 52,
    }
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
            track.append(
                mido.Message(
                    "program_change",
                    channel=channel,
                    program=programs[instrument],
                    time=0,
                )
            )
        messages: list[tuple[int, mido.Message]] = []
        for start, end, pitch in instrument_notes:
            messages.extend(
                [
                    (
                        round(start * 960),
                        mido.Message(
                            "note_on", channel=channel, note=pitch, velocity=100
                        ),
                    ),
                    (
                        round(end * 960),
                        mido.Message(
                            "note_off", channel=channel, note=pitch, velocity=0
                        ),
                    ),
                ]
            )
        previous_tick = 0
        for tick, message in sorted(
            messages, key=lambda value: (value[0], value[1].type == "note_on")
        ):
            track.append(message.copy(time=tick - previous_tick))
            previous_tick = tick
        track.append(mido.MetaMessage("end_of_track", time=0))
        midi.tracks.append(track)
    stream = io.BytesIO()
    midi.save(file=stream)
    return stream.getvalue()


class MockHybridBackend:
    def __init__(
        self,
        variant: str,
        timeline: list[str],
        calls: list[tuple[str, str, tuple[str, ...]]],
        *,
        ambiguous_other: bool = False,
        fail_refinement: bool = False,
        empty_small_roles: frozenset[str] = frozenset(),
        empty_medium_roles: frozenset[str] = frozenset(),
    ) -> None:
        self.variant = variant
        self.timeline = timeline
        self.calls = calls
        self.ambiguous_other = ambiguous_other
        self.fail_refinement = fail_refinement
        self.empty_small_roles = empty_small_roles
        self.empty_medium_roles = empty_medium_roles
        self.model_info = ModelInfo(
            variant=variant,
            repository=f"MuScriptor/muscriptor-{variant}",
            weights_sha256=("a" if variant == "small" else "b") * 64,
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

    def detect_beat_grid(self, input_audio: Path) -> dict[str, str]:
        self.timeline.append(f"tempo:{self.variant}:{input_audio.stem}")
        return {"source": input_audio.stem}

    def transcribe_events(
        self,
        input_audio: Path,
        *,
        instruments: list[str],
        beam_size: int,
        cfg_coef: float,
    ) -> list[object]:
        role = input_audio.stem
        self.calls.append((self.variant, role, tuple(instruments)))
        assert beam_size == 4
        assert cfg_coef == 1
        if self.variant == "medium" and self.fail_refinement:
            raise RuntimeError("fixture Medium OOM")
        if self.variant == "small" and role in self.empty_small_roles:
            return []
        if self.variant == "medium" and role in self.empty_medium_roles:
            return []
        if self.variant == "small":
            if role == "drums":
                return _events(("drums", "drums"), (36, 36))
            if role == "bass":
                return _events(("electric_bass", "electric_bass"), (40, 41))
            if role == "other" and self.ambiguous_other:
                return _events(("acoustic_guitar", "acoustic_piano"), (52, 53))
            if role == "other":
                return _events(("acoustic_guitar", "acoustic_guitar"), (52, 53))
            if role == "vocals":
                return _events(("voice", "voice"), (60, 62))
        if role == "drums":
            return _events(("drums", "drums"), (38, 38))
        if role == "bass":
            return _events(("electric_bass", "electric_bass"), (43, 45))
        if role == "other":
            return _events(
                ("distorted_electric_guitar", "distorted_electric_guitar"),
                (55, 57),
            )
        if role == "vocals":
            return _events(("voice", "voice"), (64, 65))
        raise AssertionError(f"Unexpected {self.variant} role {role}")

    def events_to_midi(self, events: list[object], beat_grid: object | None) -> bytes:
        assert self.variant == "medium"
        assert beat_grid == {"source": "drums"}
        self.timeline.append("assemble:medium")
        return _midi_from_events(events)

    def close(self) -> None:
        self.timeline.append(f"close:{self.variant}")


def _fixture_stems(tmp_path: Path):
    stems = []
    for index, role in enumerate(("drums", "bass", "other", "vocals")):
        wav = tmp_path / f"{role}.wav"
        _wav(wav, index * 7)
        stems.append(default_hybrid_stem(role, wav))
    return stems


def _factory(
    timeline: list[str],
    calls: list[tuple[str, str, tuple[str, ...]]],
    *,
    ambiguous_other: bool = False,
    fail_refinement: bool = False,
    empty_small_roles: frozenset[str] = frozenset(),
    empty_medium_roles: frozenset[str] = frozenset(),
):
    def prepare(variant: str, device: str, dtype: str) -> MockHybridBackend:
        assert device == "cuda"
        assert dtype == ("float32" if variant == "small" else "float16")
        if variant == "medium":
            assert "close:small" in timeline
        timeline.append(f"prepare:{variant}")
        return MockHybridBackend(
            variant,
            timeline,
            calls,
            ambiguous_other=ambiguous_other,
            fail_refinement=fail_refinement,
            empty_small_roles=empty_small_roles,
            empty_medium_roles=empty_medium_roles,
        )

    return prepare


def test_hybrid_refines_single_family_and_selects_roles_atomically(tmp_path: Path) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory(timeline, calls),
    )

    receipt = load_hybrid_receipt(receipt_path)
    assert receipt["schema_version"] == 3
    assert receipt["strategy"] == "SOURCE_ASSISTED_HYBRID"
    assert receipt["models"]["baseline"]["variant"] == "small"
    assert receipt["models"]["refinement"]["variant"] == "medium"
    assert receipt["rescue_plan"] == []
    assert [item["id"] for item in receipt["passes"]] == [
        "baseline:drums",
        "baseline:bass",
        "baseline:other",
        "baseline:vocals",
        "refinement:drums",
        "refinement:other",
    ]
    assert receipt["selection"] == [
        {"source_role": "drums", "pass_id": "refinement:drums"},
        {"source_role": "bass", "pass_id": "baseline:bass"},
        {"source_role": "other", "pass_id": "refinement:other"},
        {"source_role": "vocals", "pass_id": "baseline:vocals"},
    ]
    other_plan = receipt["refinement_plan"][1]
    assert other_plan["decision"] == REFINE_MEDIUM
    assert other_plan["inferred_families"] == ["guitar"]
    assert other_plan["refinement_instruments"] == [
        "acoustic_guitar",
        "clean_electric_guitar",
        "distorted_electric_guitar",
    ]
    assert receipt["output"]["note_count"] == 8
    assert all(len(item["event_sha256"]) == 64 for item in receipt["passes"])
    assert all(
        item["selected_note_count"] is None
        for item in receipt["passes"]
        if item["id"] in {"baseline:drums", "baseline:other"}
    )
    validate_hybrid_receipt_files(receipt, output)
    legacy_receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    legacy_receipt["schema_version"] = 2
    legacy_receipt.pop("rescue_plan")
    validate_hybrid_receipt(legacy_receipt)

    medium_calls = [call for call in calls if call[0] == "medium"]
    assert medium_calls == [
        ("medium", "drums", ("drums",)),
        (
            "medium",
            "other",
            (
                "acoustic_guitar",
                "clean_electric_guitar",
                "distorted_electric_guitar",
            ),
        ),
    ]
    assert timeline.index("close:small") < timeline.index("prepare:medium")
    assert timeline[-1] == "close:medium"

    midi = mido.MidiFile(output / "transcription.mid")
    pitches_by_name = {
        next(
            message.name
            for message in track
            if message.is_meta and message.type == "track_name"
        ): [
            message.note
            for message in track
            if not message.is_meta
            and message.type == "note_on"
            and message.velocity > 0
        ]
        for track in midi.tracks
        if any(message.type == "track_name" for message in track)
    }
    assert pitches_by_name == {
        "Drums - drums": [38, 38],
        "Bass - electric bass": [40, 41],
        "Accompaniment - distorted electric guitar": [55, 57],
        "Vocals - voice": [60, 62],
    }


def test_ambiguous_small_other_is_retained_while_drums_refine(tmp_path: Path) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory(timeline, calls, ambiguous_other=True),
    )

    receipt = load_hybrid_receipt(receipt_path)
    other_plan = receipt["refinement_plan"][1]
    assert other_plan == {
        "source_role": "other",
        "decision": KEEP_SMALL,
        "reason": "ambiguous-small-families",
        "inferred_families": ["piano", "guitar"],
        "refinement_instruments": [],
        "derived_from_pass_id": "baseline:other",
    }
    assert receipt["selection"][2] == {
        "source_role": "other",
        "pass_id": "baseline:other",
    }
    assert [call[1] for call in calls if call[0] == "medium"] == ["drums"]
    assert not any(item["id"] == "refinement:other" for item in receipt["passes"])


def test_empty_small_bass_is_replaced_only_by_nonempty_medium_rescue(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory(
            timeline,
            calls,
            empty_small_roles=frozenset({"bass"}),
        ),
    )

    receipt = load_hybrid_receipt(receipt_path)
    assert receipt["schema_version"] == 3
    assert receipt["rescue_plan"] == [
        {
            "source_role": "bass",
            "decision": "RESCUE_MEDIUM",
            "reason": "empty-small-baseline",
            "rescue_instruments": ["acoustic_bass", "electric_bass"],
            "derived_from_pass_id": "baseline:bass",
            "pass_id": "rescue:bass",
        }
    ]
    assert [item["id"] for item in receipt["passes"]] == [
        "baseline:drums",
        "baseline:bass",
        "baseline:other",
        "baseline:vocals",
        "refinement:drums",
        "refinement:other",
        "rescue:bass",
    ]
    baseline_bass = next(
        item for item in receipt["passes"] if item["id"] == "baseline:bass"
    )
    assert baseline_bass["decoded_note_count"] == 0
    assert baseline_bass["decoded_instruments"] == []
    assert baseline_bass["selected_note_count"] is None
    assert receipt["selection"][1] == {
        "source_role": "bass",
        "pass_id": "rescue:bass",
    }
    assert ("medium", "bass", ("acoustic_bass", "electric_bass")) in calls
    validate_hybrid_receipt_files(receipt, output)

    tampered_allowlist = json.loads(json.dumps(receipt))
    tampered_allowlist["rescue_plan"][0]["rescue_instruments"] = [
        "electric_bass"
    ]
    with pytest.raises(ReceiptValidationError, match="empty-role policy"):
        validate_hybrid_receipt(tampered_allowlist)

    tampered_rescue = json.loads(json.dumps(receipt))
    rescue_pass = next(
        item for item in tampered_rescue["passes"] if item["id"] == "rescue:bass"
    )
    rescue_pass["decoded_note_count"] = 0
    rescue_pass["decoded_instruments"] = []
    with pytest.raises(ReceiptValidationError, match="integer >= 1"):
        validate_hybrid_receipt(tampered_rescue)


def test_empty_small_and_medium_role_fails_without_output_or_small_fallback(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    with pytest.raises(RunnerError, match="Small and Medium") as captured:
        run_hybrid_transcription(
            _fixture_stems(tmp_path),
            output,
            requested_device="cuda",
            backend_factory=_factory(
                timeline,
                calls,
                empty_small_roles=frozenset({"bass"}),
                empty_medium_roles=frozenset({"bass"}),
            ),
        )
    assert not isinstance(captured.value, HybridRefinementUnavailableError)
    assert not output.exists()
    assert not list(tmp_path.glob(".result.staging-*"))
    assert timeline[-1] == "close:medium"


def test_empty_small_and_medium_drums_use_pinned_role_bound_rescue(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    rescue = _FakePercussionRescue()
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory(
            timeline,
            calls,
            empty_small_roles=frozenset({"drums"}),
            empty_medium_roles=frozenset({"drums"}),
        ),
        percussion_rescue_runner=rescue,
    )

    receipt = load_hybrid_receipt(receipt_path)
    assert receipt["schema_version"] == 4
    assert rescue.calls == [tmp_path / "drums.wav"]
    assert receipt["rescue_plan"] == [
        {
            "source_role": "drums",
            "decision": "RESCUE_PERCUSSION",
            "reason": "empty-small-and-medium",
            "rescue_instruments": ["drums"],
            "derived_from_pass_id": "rescue:drums",
            "medium_pass_id": "rescue:drums",
            "pass_id": "percussion_rescue:drums",
        }
    ]
    assert [item["id"] for item in receipt["passes"]] == [
        "baseline:drums",
        "baseline:bass",
        "baseline:other",
        "baseline:vocals",
        "refinement:other",
        "rescue:drums",
        "percussion_rescue:drums",
    ]
    medium = next(item for item in receipt["passes"] if item["id"] == "rescue:drums")
    dedicated = next(
        item for item in receipt["passes"] if item["id"] == "percussion_rescue:drums"
    )
    assert medium["decoded_note_count"] == 0
    assert medium["selected_note_count"] is None
    assert dedicated["model_key"] == "percussion_rescue"
    assert dedicated["decoded_note_count"] == 2
    assert receipt["selection"][0]["pass_id"] == "percussion_rescue:drums"
    assert (
        receipt["models"]["percussion_rescue"]["hybrid_event_sha256"]
        == dedicated["event_sha256"]
    )
    validate_hybrid_receipt_files(receipt, output)

    tampered_role = json.loads(json.dumps(receipt))
    tampered_role["models"]["percussion_rescue"]["role"] = "other"
    with pytest.raises(ReceiptValidationError, match="drums-only"):
        validate_hybrid_receipt(tampered_role)

    tampered_mapping = json.loads(json.dumps(receipt))
    tampered_mapping["models"]["percussion_rescue"]["mapping"]["gm"][0][
        "gm_pitch"
    ] = 36
    with pytest.raises(ReceiptValidationError, match="mapping"):
        validate_hybrid_receipt(tampered_mapping)

    tampered_input = json.loads(json.dumps(receipt))
    tampered_input["models"]["percussion_rescue"]["input"]["sha256"] = "0" * 64
    with pytest.raises(ReceiptValidationError, match="exact drums input"):
        validate_hybrid_receipt(tampered_input)


def test_empty_small_and_medium_vocals_use_pinned_role_bound_rescue(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    rescue = _FakeVocalRescue()
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory(
            timeline,
            calls,
            empty_small_roles=frozenset({"vocals"}),
            empty_medium_roles=frozenset({"vocals"}),
        ),
        vocal_rescue_runner=rescue,
    )

    receipt = load_hybrid_receipt(receipt_path)
    assert receipt["schema_version"] == 5
    assert rescue.calls == [tmp_path / "vocals.wav"]
    assert receipt["rescue_plan"] == [
        {
            "source_role": "vocals",
            "decision": "RESCUE_VOCAL",
            "reason": "empty-small-and-medium",
            "rescue_instruments": ["voice"],
            "derived_from_pass_id": "rescue:vocals",
            "medium_pass_id": "rescue:vocals",
            "pass_id": "vocal_rescue:vocals",
        }
    ]
    assert [item["id"] for item in receipt["passes"]] == [
        "baseline:drums",
        "baseline:bass",
        "baseline:other",
        "baseline:vocals",
        "refinement:drums",
        "refinement:other",
        "rescue:vocals",
        "vocal_rescue:vocals",
    ]
    medium = next(item for item in receipt["passes"] if item["id"] == "rescue:vocals")
    dedicated = next(
        item for item in receipt["passes"] if item["id"] == "vocal_rescue:vocals"
    )
    assert medium["decoded_note_count"] == 0
    assert medium["selected_note_count"] is None
    assert dedicated["model_key"] == "vocal_rescue"
    assert dedicated["decoded_instruments"] == ["voice"]
    assert receipt["selection"][3]["pass_id"] == "vocal_rescue:vocals"
    assert (
        receipt["models"]["vocal_rescue"]["hybrid_event_sha256"]
        == dedicated["event_sha256"]
    )
    validate_hybrid_receipt_files(receipt, output)

    tampered_model = json.loads(json.dumps(receipt))
    tampered_model["models"]["vocal_rescue"]["model"]["file"]["sha256"] = "0" * 64
    with pytest.raises(ReceiptValidationError, match="model"):
        validate_hybrid_receipt(tampered_model)

    tampered_input = json.loads(json.dumps(receipt))
    tampered_input["models"]["vocal_rescue"]["input"]["sha256"] = "0" * 64
    with pytest.raises(ReceiptValidationError, match="exact vocals input"):
        validate_hybrid_receipt(tampered_input)


def test_empty_small_role_and_medium_backend_error_cannot_trigger_small_fallback(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    with pytest.raises(RunnerError, match="Medium rescue failed") as captured:
        run_hybrid_transcription(
            _fixture_stems(tmp_path),
            output,
            requested_device="cuda",
            backend_factory=_factory(
                timeline,
                calls,
                fail_refinement=True,
                empty_small_roles=frozenset({"bass"}),
            ),
        )
    assert not isinstance(captured.value, HybridRefinementUnavailableError)
    assert not output.exists()
    assert not list(tmp_path.glob(".result.staging-*"))
    assert timeline[-1] == "close:medium"


def test_no_refinable_role_is_eligible_for_recorded_small_fallback(
    tmp_path: Path,
) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    stems = []
    for index, role in enumerate(("other", "vocals")):
        wav = tmp_path / f"{role}.wav"
        _wav(wav, index * 7)
        stems.append(default_hybrid_stem(role, wav))
    output = tmp_path / "result"

    with pytest.raises(
        HybridRefinementUnavailableError,
        match="No input role is eligible",
    ):
        run_hybrid_transcription(
            stems,
            output,
            requested_device="cuda",
            backend_factory=_factory(timeline, calls, ambiguous_other=True),
        )

    assert not output.exists()
    assert "close:small" in timeline
    assert "prepare:medium" not in timeline


def test_refinement_failure_has_dedicated_error_and_no_atomic_output(tmp_path: Path) -> None:
    timeline: list[str] = []
    calls: list[tuple[str, str, tuple[str, ...]]] = []
    output = tmp_path / "result"
    with pytest.raises(HybridRefinementUnavailableError, match="Medium refinement"):
        run_hybrid_transcription(
            _fixture_stems(tmp_path),
            output,
            requested_device="cuda",
            backend_factory=_factory(timeline, calls, fail_refinement=True),
        )
    assert not output.exists()
    assert not list(tmp_path.glob(".result.staging-*"))
    assert "close:small" in timeline
    assert "close:medium" in timeline


def test_receipt_rejects_tampered_selection_and_family_plan(tmp_path: Path) -> None:
    output = tmp_path / "result"
    receipt_path = run_hybrid_transcription(
        _fixture_stems(tmp_path),
        output,
        requested_device="cuda",
        backend_factory=_factory([], []),
    )
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    receipt["selection"][0]["pass_id"] = "baseline:drums"
    with pytest.raises(ReceiptValidationError, match="hybrid policy"):
        validate_hybrid_receipt(receipt)

    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    receipt["refinement_plan"][1]["inferred_families"] = ["piano"]
    with pytest.raises(ReceiptValidationError, match="does not derive"):
        validate_hybrid_receipt(receipt)


def test_family_policy_is_exhaustive_and_deterministic() -> None:
    assert set(INSTRUMENT_FAMILY) == set(ROLE_INSTRUMENTS["other"])
    guitar = plan_refinement("other", ["distorted_electric_guitar", "acoustic_guitar"])
    assert guitar.decision == REFINE_MEDIUM
    assert guitar.inferred_families == ("guitar",)
    assert guitar.instruments == (
        "acoustic_guitar",
        "clean_electric_guitar",
        "distorted_electric_guitar",
    )
    ambiguous = plan_refinement("other", ["flutes", "organ"])
    assert ambiguous.decision == KEEP_SMALL
    assert ambiguous.reason == "ambiguous-small-families"
    no_family = plan_refinement("other", [])
    assert no_family.decision == KEEP_SMALL
    assert no_family.reason == "no-small-family"
    with pytest.raises(ValueError, match="outside the exhaustive"):
        plan_refinement("other", ["invented_instrument"])


def test_cli_marks_only_refinement_unavailability(monkeypatch, capsys, tmp_path: Path) -> None:
    def fail(*args, **kwargs):
        del args, kwargs
        raise HybridRefinementUnavailableError("fixture Medium failure")

    monkeypatch.setattr(
        "symbolic_recreation.hybrid_cli.run_hybrid_transcription", fail
    )
    result = hybrid_cli_main(
        [
            str(tmp_path / "out"),
            "--stem",
            f"drums={tmp_path / 'drums.wav'}",
            "--stem",
            f"bass={tmp_path / 'bass.wav'}",
        ]
    )
    captured = capsys.readouterr()
    assert result == HYBRID_REFINEMENT_UNAVAILABLE_EXIT_CODE == 4
    assert captured.out == ""
    assert captured.err.startswith(f"{HYBRID_REFINEMENT_UNAVAILABLE_MARKER}: ")

    def fail_baseline(*args, **kwargs):
        del args, kwargs
        raise RunnerError("fixture baseline failure")

    monkeypatch.setattr(
        "symbolic_recreation.hybrid_cli.run_hybrid_transcription", fail_baseline
    )
    result = hybrid_cli_main(
        [
            str(tmp_path / "out"),
            "--stem",
            f"drums={tmp_path / 'drums.wav'}",
            "--stem",
            f"bass={tmp_path / 'bass.wav'}",
        ]
    )
    captured = capsys.readouterr()
    assert result == 2
    assert HYBRID_REFINEMENT_UNAVAILABLE_MARKER not in captured.err
    assert captured.err == "error: fixture baseline failure\n"

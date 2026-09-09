from __future__ import annotations

import json
import sys
import types
from copy import deepcopy
from pathlib import Path

import pytest

from symbolic_recreation.backend import DeviceInfo, ModelInfo, MuScriptorBackend, ToolVersions
from symbolic_recreation.errors import AccessRequirementError, ReceiptValidationError
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    MUSCRIPTOR_VERSION,
    load_receipt,
    sha256_bytes,
    validate_receipt,
    validate_receipt_files,
)
from symbolic_recreation.runner import run_transcription


def _multitrack_midi() -> bytes:
    header = b"MThd" + (6).to_bytes(4, "big") + (1).to_bytes(2, "big")
    header += (2).to_bytes(2, "big") + (480).to_bytes(2, "big")
    end_track = b"\x00\xff\x2f\x00"
    track = b"MTrk" + len(end_track).to_bytes(4, "big") + end_track
    return header + track + track


class MockBackend:
    def __init__(self, midi: bytes | None = None) -> None:
        self.model_info = ModelInfo(
            variant="small",
            repository="MuScriptor/muscriptor-small",
            weights_sha256="a" * 64,
        )
        self.device_info = DeviceInfo(
            requested="auto",
            resolved="cuda:0",
            name="Mock GPU",
            cuda_available=True,
            cuda_runtime="12.8",
        )
        self.tool_versions = ToolVersions(
            runner="0.1.0",
            python="3.12.10",
            muscriptor=MUSCRIPTOR_VERSION,
            torch="2.8.0+cu128",
            huggingface_hub="0.34.0",
        )
        self._midi = midi if midi is not None else _multitrack_midi()

    def transcribe(self, input_audio: Path) -> bytes:
        assert input_audio.is_absolute()
        return self._midi


def test_atomic_run_writes_valid_midi_and_receipt(tmp_path: Path) -> None:
    input_audio = tmp_path / "song.wav"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"

    receipt_path = run_transcription(
        input_audio,
        output,
        backend_factory=lambda model, device: MockBackend(),
    )

    assert receipt_path == output / "receipt.json"
    receipt = load_receipt(receipt_path)
    midi = (output / MIDI_FILE_NAME).read_bytes()
    assert receipt["output"]["sha256"] == sha256_bytes(midi)
    assert receipt["output"]["track_count"] == 2
    assert receipt["input"]["sha256"] == sha256_bytes(b"mock audio")
    validate_receipt_files(receipt, output)


def test_access_failure_leaves_no_output_or_staging_artifacts(tmp_path: Path) -> None:
    input_audio = tmp_path / "song.mp3"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"

    def denied(model: str, device: str) -> MockBackend:
        raise AccessRequirementError("accept the model terms")

    with pytest.raises(AccessRequirementError, match="accept the model terms"):
        run_transcription(input_audio, output, backend_factory=denied)

    assert not output.exists()
    assert list(tmp_path.glob(".result.staging-*")) == []


def test_production_backend_converts_gated_download_to_atomic_access_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeModelDownloadError(RuntimeError):
        pass

    class FakeCuda:
        @staticmethod
        def is_available() -> bool:
            return True

        @staticmethod
        def current_device() -> int:
            return 0

        @staticmethod
        def get_device_name(index: int) -> str:
            assert index == 0
            return "Mock GPU"

    fake_torch = types.ModuleType("torch")
    fake_torch.cuda = FakeCuda()  # type: ignore[attr-defined]
    fake_torch.version = types.SimpleNamespace(cuda="12.8")  # type: ignore[attr-defined]
    fake_torch.__version__ = "2.11.0+cu128"

    fake_muscriptor = types.ModuleType("muscriptor")
    fake_muscriptor.__path__ = []  # type: ignore[attr-defined]
    fake_muscriptor.TranscriptionModel = object  # type: ignore[attr-defined]
    fake_utils = types.ModuleType("muscriptor.utils")
    fake_utils.__path__ = []  # type: ignore[attr-defined]
    fake_download = types.ModuleType("muscriptor.utils.download")
    fake_download.ModelDownloadError = FakeModelDownloadError  # type: ignore[attr-defined]

    def gated_download(source: str) -> Path:
        raise FakeModelDownloadError(f"gated: {source}")

    fake_download.download_if_necessary = gated_download  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "torch", fake_torch)
    monkeypatch.setitem(sys.modules, "muscriptor", fake_muscriptor)
    monkeypatch.setitem(sys.modules, "muscriptor.utils", fake_utils)
    monkeypatch.setitem(sys.modules, "muscriptor.utils.download", fake_download)
    monkeypatch.setattr(
        "symbolic_recreation.backend.importlib.metadata.version",
        lambda package: MUSCRIPTOR_VERSION if package == "muscriptor" else "mock",
    )

    input_audio = tmp_path / "song.wav"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"
    with pytest.raises(AccessRequirementError, match="accept the model terms"):
        run_transcription(
            input_audio,
            output,
            requested_device="cuda",
            backend_factory=MuScriptorBackend.prepare,
        )

    assert not output.exists()
    assert list(tmp_path.glob(".result.staging-*")) == []


def test_invalid_midi_is_rejected_without_partial_output(tmp_path: Path) -> None:
    input_audio = tmp_path / "song.wav"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"

    with pytest.raises(ReceiptValidationError, match="invalid MIDI header"):
        run_transcription(
            input_audio,
            output,
            backend_factory=lambda model, device: MockBackend(b"not midi"),
        )

    assert not output.exists()
    assert list(tmp_path.glob(".result.staging-*")) == []


def test_receipt_validation_rejects_unknown_fields(tmp_path: Path) -> None:
    input_audio = tmp_path / "song.wav"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"
    receipt_path = run_transcription(
        input_audio,
        output,
        backend_factory=lambda model, device: MockBackend(),
    )
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
    invalid = deepcopy(receipt)
    invalid["model"]["untrusted"] = "value"

    with pytest.raises(ReceiptValidationError, match="invalid fields"):
        validate_receipt(invalid)


def test_receipt_validation_rejects_bad_hash_and_track_count(tmp_path: Path) -> None:
    input_audio = tmp_path / "song.wav"
    input_audio.write_bytes(b"mock audio")
    output = tmp_path / "result"
    receipt_path = run_transcription(
        input_audio,
        output,
        backend_factory=lambda model, device: MockBackend(),
    )
    receipt = json.loads(receipt_path.read_text(encoding="utf-8"))

    bad_hash = deepcopy(receipt)
    bad_hash["output"]["sha256"] = "not-a-hash"
    with pytest.raises(ReceiptValidationError, match="SHA-256"):
        validate_receipt(bad_hash)

    single_track = deepcopy(receipt)
    single_track["output"]["track_count"] = 1
    with pytest.raises(ReceiptValidationError, match=">= 2"):
        validate_receipt(single_track)


def test_load_receipt_rejects_duplicate_json_keys(tmp_path: Path) -> None:
    receipt_path = tmp_path / "receipt.json"
    receipt_path.write_text('{"status":"complete","status":"failed"}', encoding="utf-8")
    with pytest.raises(ReceiptValidationError, match="Duplicate JSON field"):
        load_receipt(receipt_path)

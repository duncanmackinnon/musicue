from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from symbolic_recreation.errors import ReceiptValidationError, RunnerError
from symbolic_recreation.receipt import sha256_file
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
    BasicPitchVocalRescue,
    validate_vocal_rescue_receipt,
    vocal_rescue_provenance,
)


def _canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def _receipt(input_path: Path, adapter_path: Path) -> dict[str, object]:
    events = [
        {
            "start_seconds_hex": float(1.25).hex(),
            "end_seconds_hex": float(1.75).hex(),
            "midi_pitch": 60,
            "amplitude_hex": float(0.8).hex(),
            "pitch_bends": [0, 1, 0],
        },
        {
            "start_seconds_hex": float(2.5).hex(),
            "end_seconds_hex": float(3.0).hex(),
            "midi_pitch": 64,
            "amplitude_hex": float(0.75).hex(),
            "pitch_bends": None,
        },
    ]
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
    return {
        "schema_version": 1,
        "status": "complete",
        "role": "vocals",
        "input": {
            "path": str(input_path.resolve()),
            "bytes": input_path.stat().st_size,
            "sha256": sha256_file(input_path),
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
        "adapter": {"path": str(adapter_path.resolve()), "sha256": sha256_file(adapter_path)},
        "tools": {
            "python": "3.10.11",
            "basic_pitch": VOCAL_RESCUE_VERSION,
            "onnxruntime": "1.19.2",
            "numpy": "1.26.4",
            "librosa": "0.10.2.post1",
            "pretty_midi": "0.2.10",
        },
        "events": events,
        "event_sha256": hashlib.sha256(_canonical(event_payload)).hexdigest(),
    }


def test_vocal_rescue_receipt_is_exact_role_bound_and_path_free_when_embedded(
    tmp_path: Path,
) -> None:
    input_path = tmp_path / "vocals.wav"
    input_path.write_bytes(b"exact-input")
    adapter_path = tmp_path / "adapter.py"
    adapter_path.write_text("# exact adapter\n", encoding="utf-8")
    receipt = _receipt(input_path, adapter_path)

    validate_vocal_rescue_receipt(
        receipt,
        expected_input=input_path,
        expected_adapter=adapter_path,
    )
    provenance = vocal_rescue_provenance(receipt)
    assert provenance["role"] == "vocals"
    assert provenance["model"]["file"]["sha256"] == VOCAL_RESCUE_MODEL["file"]["sha256"]
    assert provenance["settings_sha256"] == VOCAL_RESCUE_SETTINGS_SHA256
    assert provenance["adapter_event_sha256"] == receipt["event_sha256"]
    assert str(input_path) not in json.dumps(provenance)
    assert str(adapter_path) not in json.dumps(provenance)

    tampered_model = json.loads(json.dumps(receipt))
    tampered_model["model"]["file"]["sha256"] = "0" * 64
    with pytest.raises(ReceiptValidationError, match="model file"):
        validate_vocal_rescue_receipt(tampered_model)

    tampered_settings = json.loads(json.dumps(receipt))
    tampered_settings["settings"]["melodia_trick"] = True
    with pytest.raises(ReceiptValidationError, match="settings"):
        validate_vocal_rescue_receipt(tampered_settings)

    empty = json.loads(json.dumps(receipt))
    empty["events"] = []
    empty["event_sha256"] = hashlib.sha256(b"[]").hexdigest()
    with pytest.raises(ReceiptValidationError, match="1 to"):
        validate_vocal_rescue_receipt(empty)


def test_isolated_vocal_runner_accepts_only_verified_adapter_receipt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    input_path = tmp_path / "vocals.wav"
    input_path.write_bytes(b"exact-input")
    real_adapter = (
        Path(__file__).resolve().parents[1] / "adapters" / "basic_pitch_vocal_rescue.py"
    )

    def fake_run(invocation: list[str], **options: object):
        assert invocation[1] == "-I"
        assert Path(invocation[2]).resolve() == real_adapter.resolve()
        assert options["env"]["CUDA_VISIBLE_DEVICES"] == "-1"  # type: ignore[index]
        assert options["env"]["OMP_NUM_THREADS"] == "1"  # type: ignore[index]
        output = Path(invocation[invocation.index("--output") + 1])
        output.write_text(json.dumps(_receipt(input_path, real_adapter)), encoding="utf-8")
        return subprocess.CompletedProcess(invocation, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    result = BasicPitchVocalRescue(Path(sys.executable)).transcribe(input_path)
    assert result.decoded_note_count == 2
    assert result.provenance["provider"]["commit"] == VOCAL_RESCUE_COMMIT

    def fake_failure(invocation: list[str], **_options: object):
        return subprocess.CompletedProcess(invocation, 2, "", "zero notes")

    monkeypatch.setattr(subprocess, "run", fake_failure)
    with pytest.raises(RunnerError, match="zero notes"):
        BasicPitchVocalRescue(Path(sys.executable)).transcribe(input_path)

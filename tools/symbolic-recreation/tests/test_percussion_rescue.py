from __future__ import annotations

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from symbolic_recreation.errors import ReceiptValidationError, RunnerError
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
    OmnizartPercussionRescue,
    percussion_rescue_provenance,
    validate_percussion_rescue_receipt,
)
from symbolic_recreation.receipt import sha256_file


def _receipt(input_path: Path, adapter_path: Path) -> dict[str, object]:
    events = [
        {"onset_seconds_hex": float(1.25).hex(), "gm_pitch": 35},
        {"onset_seconds_hex": float(2.5).hex(), "gm_pitch": 42},
    ]
    event_payload = json.dumps(
        [[event["onset_seconds_hex"], event["gm_pitch"]] for event in events],
        separators=(",", ":"),
    ).encode()
    return {
        "schema_version": 1,
        "status": "complete",
        "role": "drums",
        "input": {
            "path": str(input_path.resolve()),
            "bytes": input_path.stat().st_size,
            "sha256": sha256_file(input_path),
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
        "adapter": {"path": str(adapter_path.resolve()), "sha256": sha256_file(adapter_path)},
        "tools": {"python": "3.12.0", "tensorflow": "2.20.0", "pretty_midi": "0.2.10"},
        "events": events,
        "event_sha256": hashlib.sha256(event_payload).hexdigest(),
    }


def test_percussion_rescue_receipt_is_exact_role_bound_and_path_free_when_embedded(
    tmp_path: Path,
) -> None:
    input_path = tmp_path / "drums.wav"
    input_path.write_bytes(b"exact-input")
    adapter_path = tmp_path / "adapter.py"
    adapter_path.write_text("# exact adapter\n", encoding="utf-8")
    receipt = _receipt(input_path, adapter_path)

    validate_percussion_rescue_receipt(
        receipt,
        expected_input=input_path,
        expected_adapter=adapter_path,
    )
    provenance = percussion_rescue_provenance(receipt)
    assert provenance["role"] == "drums"
    assert provenance["adapter_event_sha256"] == receipt["event_sha256"]
    assert str(input_path) not in json.dumps(provenance)
    assert str(adapter_path) not in json.dumps(provenance)

    tampered = json.loads(json.dumps(receipt))
    tampered["model"]["files"][3]["sha256"] = "0" * 64
    with pytest.raises(ReceiptValidationError, match="model files"):
        validate_percussion_rescue_receipt(tampered)

    empty = json.loads(json.dumps(receipt))
    empty["events"] = []
    empty["event_sha256"] = hashlib.sha256(b"[]").hexdigest()
    with pytest.raises(ReceiptValidationError, match="1 to"):
        validate_percussion_rescue_receipt(empty)


def test_isolated_runner_accepts_only_verified_adapter_receipt(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    input_path = tmp_path / "drums.wav"
    input_path.write_bytes(b"exact-input")
    real_adapter = (
        Path(__file__).resolve().parents[1] / "adapters" / "omnizart_drum_rescue.py"
    )

    def fake_run(invocation: list[str], **options: object):
        assert invocation[1] == "-I"
        assert Path(invocation[2]).resolve() == real_adapter.resolve()
        assert options["env"]["CUDA_VISIBLE_DEVICES"] == "-1"  # type: ignore[index]
        output = Path(invocation[invocation.index("--output") + 1])
        output.write_text(
            json.dumps(_receipt(input_path, real_adapter)),
            encoding="utf-8",
        )
        return subprocess.CompletedProcess(invocation, 0, "", "")

    monkeypatch.setattr(subprocess, "run", fake_run)
    result = OmnizartPercussionRescue(Path(sys.executable)).transcribe(input_path)
    assert result.decoded_note_count == 2
    assert result.provenance["provider"]["commit"] == PERCUSSION_RESCUE_COMMIT

    def fake_failure(invocation: list[str], **_options: object):
        return subprocess.CompletedProcess(invocation, 2, "", "zero notes")

    monkeypatch.setattr(subprocess, "run", fake_failure)
    with pytest.raises(RunnerError, match="zero notes"):
        OmnizartPercussionRescue(Path(sys.executable)).transcribe(input_path)

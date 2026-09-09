"""Atomic Small-baseline/Medium-refinement symbolic transcription pipeline."""

from __future__ import annotations

import json
import math
import os
import shutil
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping

from symbolic_recreation.backend import MultipassBackendFactory, MuScriptorBackend
from symbolic_recreation.errors import HybridRefinementUnavailableError, RunnerError
from symbolic_recreation.hybrid_policy import (
    HYBRID_FAMILY_POLICY,
    REFINE_MEDIUM,
    RefinementPlan,
    plan_refinement,
)
from symbolic_recreation.hybrid_receipt import (
    HYBRID_RECEIPT_FILE_NAME,
    HYBRID_SCHEMA_VERSION,
    validate_hybrid_receipt,
    validate_hybrid_receipt_files,
)
from symbolic_recreation.multipass_receipt import OUTPUT_ROLE_BY_SOURCE, SOURCE_ROLES
from symbolic_recreation.multipass_runner import (
    ROLE_INSTRUMENTS,
    MultipassStem,
    _apply_role_labels_and_velocities,
    _reindex_events,
    _validate_stems,
)
from symbolic_recreation.percussion_rescue import (
    PercussionRescueRunner,
)
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    inspect_multitrack_midi,
    sha256_bytes,
)
from symbolic_recreation.vocal_rescue import VocalRescueRunner


@dataclass(frozen=True)
class HybridPassResult:
    pass_id: str
    stage: str
    source_role: str
    instruments: tuple[str, ...]
    events: tuple[object, ...]
    decoded_instruments: tuple[str, ...]
    decoded_note_count: int
    event_sha256: str
    model_key: str
    inferred_families: tuple[str, ...] = ()
    derived_from_pass_id: str | None = None


class _EmptyRoleRescueFailedError(RunnerError):
    """An empty Small role had no valid Medium replacement."""


def default_hybrid_stem(source_role: str, path: Path) -> MultipassStem:
    try:
        instruments = ROLE_INSTRUMENTS[source_role]
    except KeyError as error:
        raise RunnerError(f"Unsupported hybrid source role: {source_role!r}.") from error
    return MultipassStem(source_role=source_role, path=path, instruments=instruments)


def _write_bytes_durably(path: Path, payload: bytes) -> None:
    with path.open("xb") as target:
        target.write(payload)
        target.flush()
        os.fsync(target.fileno())


def _write_json_durably(path: Path, value: dict[str, Any]) -> None:
    payload = json.dumps(value, indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    _write_bytes_durably(path, payload.encode("utf-8"))


def _validate_settings(
    *,
    baseline_dtype: str,
    refinement_dtype: str,
    baseline_beam_size: int,
    refinement_beam_size: int,
    cfg_coef: float,
) -> None:
    for label, dtype in (
        ("Small dtype", baseline_dtype),
        ("Medium dtype", refinement_dtype),
    ):
        if dtype not in {"float16", "float32", "bfloat16"}:
            raise RunnerError(f"{label} must be float16, float32, or bfloat16.")
    for label, beam_size in (
        ("Small beam size", baseline_beam_size),
        ("Medium beam size", refinement_beam_size),
    ):
        if isinstance(beam_size, bool) or not 1 <= beam_size <= 8:
            raise RunnerError(f"{label} must be an integer from 1 to 8.")
    if not math.isfinite(cfg_coef) or not 0.1 <= cfg_coef <= 4.0:
        raise RunnerError("CFG coefficient must be from 0.1 to 4.0.")


def _event_facts(
    events: list[object],
    *,
    allow_empty: bool = False,
) -> tuple[tuple[object, ...], tuple[str, ...], int, str]:
    from muscriptor import NoteEndEvent, NoteStartEvent
    from muscriptor.events import ProgressEvent

    canonical: list[list[object]] = []
    open_notes: dict[int, NoteStartEvent] = {}
    seen_indices: set[int] = set()
    decoded: set[str] = set()
    note_count = 0
    kept: list[object] = []
    for event in events:
        if isinstance(event, ProgressEvent):
            continue
        if isinstance(event, NoteStartEvent):
            if event.index in seen_indices:
                raise RunnerError("MuScriptor reused a note index within one hybrid pass.")
            seen_indices.add(event.index)
            open_notes[event.index] = event
            decoded.add(event.instrument)
            note_count += 1
            canonical.append(
                [
                    "start",
                    event.index,
                    event.pitch,
                    float(event.start_time).hex(),
                    event.instrument,
                ]
            )
            kept.append(event)
            continue
        if isinstance(event, NoteEndEvent):
            start = open_notes.pop(event.start_event_index, None)
            if start is None:
                raise RunnerError("MuScriptor returned an unmatched hybrid note end event.")
            canonical.append(
                ["end", event.start_event_index, float(event.end_time).hex()]
            )
            kept.append(event)
            continue
        raise RunnerError(
            f"MuScriptor returned an unsupported hybrid event: {type(event).__name__}."
        )
    if open_notes:
        raise RunnerError("MuScriptor returned hybrid note starts without matching note ends.")
    if (note_count < 1 or not decoded) and not allow_empty:
        raise RunnerError("MuScriptor produced no playable notes for a hybrid pass.")
    payload = json.dumps(canonical, separators=(",", ":"), ensure_ascii=False).encode(
        "utf-8"
    )
    return tuple(kept), tuple(sorted(decoded)), note_count, sha256_bytes(payload)


def _transcribe_pass(
    backend: object,
    stem: MultipassStem,
    *,
    stage: str,
    instruments: tuple[str, ...],
    beam_size: int,
    cfg_coef: float,
    inferred_families: tuple[str, ...] = (),
    derived_from_pass_id: str | None = None,
    allow_empty: bool = False,
) -> HybridPassResult:
    raw_events = backend.transcribe_events(  # type: ignore[attr-defined]
        stem.path,
        instruments=list(instruments),
        beam_size=beam_size,
        cfg_coef=cfg_coef,
    )
    events, decoded, note_count, event_sha256 = _event_facts(
        raw_events,
        allow_empty=allow_empty,
    )
    if not set(decoded) <= set(instruments):
        raise RunnerError(
            f"MuScriptor escaped the {stem.source_role} {stage} instrument allowlist."
        )
    return HybridPassResult(
        pass_id=f"{stage}:{stem.source_role}",
        stage=stage,
        source_role=stem.source_role,
        instruments=instruments,
        events=events,
        decoded_instruments=decoded,
        decoded_note_count=note_count,
        event_sha256=event_sha256,
        model_key="baseline" if stage == "baseline" else "refinement",
        inferred_families=inferred_families,
        derived_from_pass_id=derived_from_pass_id,
    )


def _close_backend(backend: object) -> None:
    close = getattr(backend, "close", None)
    if not callable(close):
        raise RunnerError("Hybrid backends must support explicit model release.")
    close()


def _device_receipt(device: object) -> dict[str, Any]:
    return {
        "requested": device.requested,  # type: ignore[attr-defined]
        "resolved": device.resolved,  # type: ignore[attr-defined]
        "name": device.name,  # type: ignore[attr-defined]
        "cuda_available": device.cuda_available,  # type: ignore[attr-defined]
        "cuda_runtime": device.cuda_runtime,  # type: ignore[attr-defined]
    }


def _model_receipt(
    backend: object,
    *,
    dtype: str,
    beam_size: int,
    cfg_coef: float,
) -> dict[str, Any]:
    model = backend.model_info  # type: ignore[attr-defined]
    return {
        "family": "MuScriptor",
        "variant": model.variant,
        "repository": model.repository,
        "license": "CC-BY-NC-4.0",
        "weights_sha256": model.weights_sha256,
        "dtype": dtype,
        "beam_size": beam_size,
        "cfg_coef": cfg_coef,
        "device": _device_receipt(backend.device_info),  # type: ignore[attr-defined]
    }


def _tools_receipt(tools: object) -> dict[str, str]:
    return {
        "runner": tools.runner,  # type: ignore[attr-defined]
        "python": tools.python,  # type: ignore[attr-defined]
        "muscriptor": tools.muscriptor,  # type: ignore[attr-defined]
        "torch": tools.torch,  # type: ignore[attr-defined]
        "huggingface_hub": tools.huggingface_hub,  # type: ignore[attr-defined]
    }


def _pass_receipt(
    result: HybridPassResult,
    selected_note_counts: dict[str, int],
) -> dict[str, Any]:
    return {
        "id": result.pass_id,
        "stage": result.stage,
        "source_role": result.source_role,
        "model_key": result.model_key,
        "instruments": list(result.instruments),
        "decoded_instruments": list(result.decoded_instruments),
        "decoded_note_count": result.decoded_note_count,
        "event_sha256": result.event_sha256,
        "inferred_families": list(result.inferred_families),
        "derived_from_pass_id": result.derived_from_pass_id,
        "selected_note_count": selected_note_counts.get(result.pass_id),
    }


def _plan_receipt(plan: RefinementPlan) -> dict[str, Any]:
    return {
        "source_role": plan.source_role,
        "decision": plan.decision,
        "reason": plan.reason,
        "inferred_families": list(plan.inferred_families),
        "refinement_instruments": list(plan.instruments),
        "derived_from_pass_id": f"baseline:{plan.source_role}",
    }


def _rescue_receipt(
    source_role: str,
    *,
    percussion_rescue: bool = False,
    vocal_rescue: bool = False,
) -> dict[str, Any]:
    if percussion_rescue and vocal_rescue:
        raise RunnerError("A role cannot use two dedicated rescue providers.")
    if percussion_rescue:
        return {
            "source_role": source_role,
            "decision": "RESCUE_PERCUSSION",
            "reason": "empty-small-and-medium",
            "rescue_instruments": list(ROLE_INSTRUMENTS[source_role]),
            "derived_from_pass_id": f"rescue:{source_role}",
            "medium_pass_id": f"rescue:{source_role}",
            "pass_id": f"percussion_rescue:{source_role}",
        }
    if vocal_rescue:
        return {
            "source_role": source_role,
            "decision": "RESCUE_VOCAL",
            "reason": "empty-small-and-medium",
            "rescue_instruments": list(ROLE_INSTRUMENTS[source_role]),
            "derived_from_pass_id": f"rescue:{source_role}",
            "medium_pass_id": f"rescue:{source_role}",
            "pass_id": f"vocal_rescue:{source_role}",
        }
    return {
        "source_role": source_role,
        "decision": "RESCUE_MEDIUM",
        "reason": "empty-small-baseline",
        "rescue_instruments": list(ROLE_INSTRUMENTS[source_role]),
        "derived_from_pass_id": f"baseline:{source_role}",
        "pass_id": f"rescue:{source_role}",
    }


def run_hybrid_transcription(
    stems: list[MultipassStem],
    output_directory: Path,
    *,
    requested_device: str = "auto",
    baseline_dtype: str = "float32",
    refinement_dtype: str = "float16",
    baseline_beam_size: int = 4,
    refinement_beam_size: int = 4,
    cfg_coef: float = 1.0,
    backend_factory: MultipassBackendFactory = MuScriptorBackend.prepare,
    percussion_rescue_runner: PercussionRescueRunner | None = None,
    vocal_rescue_runner: VocalRescueRunner | None = None,
) -> Path:
    _validate_settings(
        baseline_dtype=baseline_dtype,
        refinement_dtype=refinement_dtype,
        baseline_beam_size=baseline_beam_size,
        refinement_beam_size=refinement_beam_size,
        cfg_coef=cfg_coef,
    )
    output_path = output_directory.expanduser().resolve()
    if output_path.exists():
        raise RunnerError(
            f"Output directory already exists: {output_path}. Choose a new atomic output."
        )

    for stem in stems:
        if stem.instruments != ROLE_INSTRUMENTS.get(stem.source_role):
            raise RunnerError(
                f"Hybrid {stem.source_role!r} must use the canonical Small allowlist."
            )
    validated_inputs = _validate_stems(stems)
    resolved_stems = [
        MultipassStem(stem.source_role, stem.path.expanduser().resolve(), stem.instruments)
        for stem in stems
    ]
    stems_by_role = {stem.source_role: stem for stem in resolved_stems}

    baseline_backend = backend_factory("small", requested_device, baseline_dtype)
    try:
        if baseline_backend.model_info.variant != "small":
            raise RunnerError("Hybrid baseline backend did not load MuScriptor Small.")
        tempo_reference_role = (
            "drums" if "drums" in stems_by_role else resolved_stems[0].source_role
        )
        beat_grid = baseline_backend.detect_beat_grid(
            stems_by_role[tempo_reference_role].path
        )
        baseline_passes = [
            _transcribe_pass(
                baseline_backend,
                stem,
                stage="baseline",
                instruments=ROLE_INSTRUMENTS[stem.source_role],
                beam_size=baseline_beam_size,
                cfg_coef=cfg_coef,
                allow_empty=True,
            )
            for stem in resolved_stems
        ]
        baseline_model = _model_receipt(
            baseline_backend,
            dtype=baseline_dtype,
            beam_size=baseline_beam_size,
            cfg_coef=cfg_coef,
        )
        baseline_tools = baseline_backend.tool_versions
        baseline_device = baseline_backend.device_info
    finally:
        _close_backend(baseline_backend)

    baseline_by_role = {result.source_role: result for result in baseline_passes}
    rescue_roles = [
        role
        for role in SOURCE_ROLES
        if role in baseline_by_role and baseline_by_role[role].decoded_note_count == 0
    ]
    plans: list[RefinementPlan] = []
    for role in (candidate for candidate in ("drums", "other") if candidate in stems_by_role):
        try:
            plans.append(
                plan_refinement(role, baseline_by_role[role].decoded_instruments)
            )
        except ValueError as error:
            raise RunnerError(f"Could not plan hybrid refinement: {error}") from error
    refinement_plans = [
        plan
        for plan in plans
        if plan.decision == REFINE_MEDIUM and plan.source_role not in rescue_roles
    ]
    if not refinement_plans and not rescue_roles:
        raise HybridRefinementUnavailableError(
            "No input role is eligible for Medium hybrid refinement."
        )
    if baseline_device.resolved == "cpu" and refinement_dtype == "float16":
        message = (
            "MuScriptor Medium float16 is unavailable on CPU; "
            "use --medium-dtype float32."
        )
        if rescue_roles:
            raise _EmptyRoleRescueFailedError(
                "MuScriptor Small produced no playable notes for required roles "
                f"{rescue_roles}; Medium rescue is unavailable: {message}"
            )
        raise HybridRefinementUnavailableError(message)

    refinement_backend: object | None = None
    try:
        try:
            refinement_backend = backend_factory(
                "medium", requested_device, refinement_dtype
            )
            if refinement_backend.model_info.variant != "medium":  # type: ignore[attr-defined]
                raise RunnerError("Hybrid refinement backend did not load MuScriptor Medium.")
            if refinement_backend.tool_versions != baseline_tools:  # type: ignore[attr-defined]
                raise RunnerError("Hybrid model stages used different tool versions.")
            refinement_passes = [
                _transcribe_pass(
                    refinement_backend,
                    stems_by_role[plan.source_role],
                    stage="refinement",
                    instruments=plan.instruments,
                    beam_size=refinement_beam_size,
                    cfg_coef=cfg_coef,
                    inferred_families=plan.inferred_families,
                    derived_from_pass_id=f"baseline:{plan.source_role}",
                )
                for plan in refinement_plans
            ]
            rescue_passes: list[HybridPassResult] = []
            percussion_rescue_passes: list[HybridPassResult] = []
            vocal_rescue_passes: list[HybridPassResult] = []
            percussion_provenance: Mapping[str, Any] | None = None
            vocal_provenance: Mapping[str, Any] | None = None
            for source_role in rescue_roles:
                try:
                    medium_rescue = _transcribe_pass(
                        refinement_backend,
                        stems_by_role[source_role],
                        stage="rescue",
                        instruments=ROLE_INSTRUMENTS[source_role],
                        beam_size=refinement_beam_size,
                        cfg_coef=cfg_coef,
                        derived_from_pass_id=f"baseline:{source_role}",
                        allow_empty=(
                            (
                                source_role == "drums"
                                and percussion_rescue_runner is not None
                            )
                            or (
                                source_role == "vocals"
                                and vocal_rescue_runner is not None
                            )
                        ),
                    )
                    rescue_passes.append(medium_rescue)
                    if medium_rescue.decoded_note_count == 0:
                        if source_role == "drums" and percussion_rescue_runner is not None:
                            external = percussion_rescue_runner.transcribe(
                                stems_by_role[source_role].path
                            )
                            external_events, external_decoded, external_count, external_hash = (
                                _event_facts(list(external.events))
                            )
                            if (
                                external_decoded != ("drums",)
                                or external_count != external.decoded_note_count
                            ):
                                raise RunnerError(
                                    "Dedicated percussion rescue escaped the drums-only contract."
                                )
                            percussion_rescue_passes.append(
                                HybridPassResult(
                                    pass_id=f"percussion_rescue:{source_role}",
                                    stage="percussion_rescue",
                                    source_role=source_role,
                                    instruments=("drums",),
                                    events=external_events,
                                    decoded_instruments=external_decoded,
                                    decoded_note_count=external_count,
                                    event_sha256=external_hash,
                                    model_key="percussion_rescue",
                                    derived_from_pass_id=f"rescue:{source_role}",
                                )
                            )
                            percussion_provenance = {
                                **external.provenance,
                                "hybrid_event_sha256": external_hash,
                            }
                        elif source_role == "vocals" and vocal_rescue_runner is not None:
                            external = vocal_rescue_runner.transcribe(
                                stems_by_role[source_role].path
                            )
                            external_events, external_decoded, external_count, external_hash = (
                                _event_facts(list(external.events))
                            )
                            if (
                                external_decoded != ("voice",)
                                or external_count != external.decoded_note_count
                            ):
                                raise RunnerError(
                                    "Dedicated vocal rescue escaped the vocals-only contract."
                                )
                            vocal_rescue_passes.append(
                                HybridPassResult(
                                    pass_id=f"vocal_rescue:{source_role}",
                                    stage="vocal_rescue",
                                    source_role=source_role,
                                    instruments=("voice",),
                                    events=external_events,
                                    decoded_instruments=external_decoded,
                                    decoded_note_count=external_count,
                                    event_sha256=external_hash,
                                    model_key="vocal_rescue",
                                    derived_from_pass_id=f"rescue:{source_role}",
                                )
                            )
                            vocal_provenance = {
                                **external.provenance,
                                "hybrid_event_sha256": external_hash,
                            }
                        else:
                            raise RunnerError(
                                "No dedicated rescue is configured for this empty role."
                            )
                except Exception as error:
                    raise _EmptyRoleRescueFailedError(
                        "MuScriptor Small and Medium produced no usable transcription "
                        f"for required role {source_role!r}; the dedicated role "
                        f"rescue was unavailable or rejected: {error}"
                    ) from error
            refinement_model = _model_receipt(
                refinement_backend,
                dtype=refinement_dtype,
                beam_size=refinement_beam_size,
                cfg_coef=cfg_coef,
            )

            refinement_by_role = {
                result.source_role: result for result in refinement_passes
            }
            rescue_by_role = {result.source_role: result for result in rescue_passes}
            percussion_by_role = {
                result.source_role: result for result in percussion_rescue_passes
            }
            vocal_by_role = {
                result.source_role: result for result in vocal_rescue_passes
            }
            plan_by_role = {plan.source_role: plan for plan in plans}
            selected: list[HybridPassResult] = []
            next_index = 0
            combined_events: list[object] = []
            instrument_sources: dict[str, str] = {}
            for stem in resolved_stems:
                plan = plan_by_role.get(stem.source_role)
                if stem.source_role in vocal_by_role:
                    result = vocal_by_role[stem.source_role]
                elif stem.source_role in percussion_by_role:
                    result = percussion_by_role[stem.source_role]
                elif stem.source_role in rescue_by_role:
                    result = rescue_by_role[stem.source_role]
                elif plan is not None and plan.decision == REFINE_MEDIUM:
                    result = refinement_by_role[stem.source_role]
                else:
                    result = baseline_by_role[stem.source_role]
                rewritten, next_index, decoded = _reindex_events(
                    list(result.events), next_index
                )
                if decoded != set(result.decoded_instruments):
                    raise RunnerError("Hybrid pass changed while selected events were merged.")
                for instrument in decoded:
                    existing = instrument_sources.get(instrument)
                    if existing is not None and existing != stem.source_role:
                        raise RunnerError(
                            f"Instrument {instrument!r} appeared in multiple selected roles."
                        )
                    instrument_sources[instrument] = stem.source_role
                selected.append(result)
                combined_events.extend(rewritten)
            midi_payload = refinement_backend.events_to_midi(  # type: ignore[attr-defined]
                combined_events, beat_grid
            )
        finally:
            if refinement_backend is not None:
                _close_backend(refinement_backend)
    except HybridRefinementUnavailableError:
        raise
    except _EmptyRoleRescueFailedError:
        raise
    except Exception as error:
        if rescue_roles:
            raise _EmptyRoleRescueFailedError(
                "MuScriptor Small produced no playable notes for required roles "
                f"{rescue_roles}; Medium rescue failed: {error}"
            ) from error
        raise HybridRefinementUnavailableError(
            f"MuScriptor Medium refinement failed: {error}"
        ) from error

    midi_payload, note_counts = _apply_role_labels_and_velocities(
        midi_payload,
        instrument_sources=instrument_sources,
        source_paths={stem.source_role: stem.path for stem in resolved_stems},
    )
    midi_format, track_count = inspect_multitrack_midi(midi_payload)
    selected_note_counts = {
        result.pass_id: note_counts[result.source_role] for result in selected
    }
    total_notes = sum(selected_note_counts.values())

    input_receipts = [
        {
            "source_role": facts["source_role"],
            "output_role": OUTPUT_ROLE_BY_SOURCE[facts["source_role"]],
            "path": facts["path"],
            "bytes": facts["bytes"],
            "sha256": facts["sha256"],
        }
        for facts in validated_inputs
    ]
    all_passes = (
        baseline_passes
        + refinement_passes
        + rescue_passes
        + percussion_rescue_passes
        + vocal_rescue_passes
    )
    selected_by_role = {result.source_role: result.pass_id for result in selected}
    created_at = datetime.now(timezone.utc).isoformat(timespec="seconds").replace(
        "+00:00", "Z"
    )
    receipt: dict[str, Any] = {
        "schema_version": (
            5
            if vocal_rescue_passes
            else 4
            if percussion_rescue_passes
            else HYBRID_SCHEMA_VERSION
        ),
        "strategy": "SOURCE_ASSISTED_HYBRID",
        "status": "complete",
        "created_at": created_at,
        "inputs": input_receipts,
        "family_policy": HYBRID_FAMILY_POLICY,
        "refinement_plan": [_plan_receipt(plan) for plan in plans],
        "rescue_plan": [
            _rescue_receipt(
                role,
                percussion_rescue=role in percussion_by_role,
                vocal_rescue=role in vocal_by_role,
            )
            for role in rescue_roles
        ],
        "tempo_reference": {
            "source_role": tempo_reference_role,
            "pass_id": f"baseline:{tempo_reference_role}",
            "detection": "best-effort",
        },
        "decoding": {
            "batch_size": 1,
            "prelude_forcing": True,
            "sampling": False,
            "tempo_detection": "best-effort",
            "velocity_profile": "stem-rms-percentile-v1",
        },
        "models": {
            "baseline": baseline_model,
            "refinement": refinement_model,
            **(
                {"percussion_rescue": percussion_provenance}
                if percussion_provenance is not None
                else {}
            ),
            **(
                {"vocal_rescue": vocal_provenance}
                if vocal_provenance is not None
                else {}
            ),
        },
        "passes": [
            _pass_receipt(result, selected_note_counts) for result in all_passes
        ],
        "selection": [
            {"source_role": role, "pass_id": selected_by_role[role]}
            for role in SOURCE_ROLES
            if role in selected_by_role
        ],
        "tools": _tools_receipt(baseline_tools),
        "output": {
            "path": MIDI_FILE_NAME,
            "bytes": len(midi_payload),
            "sha256": sha256_bytes(midi_payload),
            "midi_format": midi_format,
            "track_count": track_count,
            "note_count": total_notes,
        },
    }
    validate_hybrid_receipt(receipt)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(
        tempfile.mkdtemp(prefix=f".{output_path.name}.staging-", dir=output_path.parent)
    )
    try:
        _write_bytes_durably(staging / MIDI_FILE_NAME, midi_payload)
        _write_json_durably(staging / HYBRID_RECEIPT_FILE_NAME, receipt)
        validate_hybrid_receipt_files(receipt, staging)
        os.replace(staging, output_path)
    except Exception:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return output_path / HYBRID_RECEIPT_FILE_NAME

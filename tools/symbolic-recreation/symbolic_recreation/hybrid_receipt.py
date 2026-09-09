"""Strict compatible receipts for Small/Medium hybrid transcriptions."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping

from symbolic_recreation import __version__
from symbolic_recreation.errors import ReceiptValidationError
from symbolic_recreation.hybrid_policy import (
    FAMILY_ORDER,
    HYBRID_FAMILY_POLICY,
    KEEP_SMALL,
    REFINE_MEDIUM,
    plan_refinement,
)
from symbolic_recreation.multipass_receipt import OUTPUT_ROLE_BY_SOURCE, SOURCE_ROLES
from symbolic_recreation.multipass_runner import ROLE_INSTRUMENTS
from symbolic_recreation.percussion_rescue import (
    PERCUSSION_RESCUE_COMMIT,
    PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
    PERCUSSION_RESCUE_GM_MAPPING,
    PERCUSSION_RESCUE_LICENSE,
    PERCUSSION_RESCUE_LICENSE_URL,
    PERCUSSION_RESCUE_MAPPING_PROFILE,
    PERCUSSION_RESCUE_MODEL_FILES,
    PERCUSSION_RESCUE_MODEL_NAME,
    PERCUSSION_RESCUE_PROTOCOL_VERSION,
    PERCUSSION_RESCUE_PROVIDER,
    PERCUSSION_RESCUE_RELEASE_TAG,
    PERCUSSION_RESCUE_RELEASE_URL,
    PERCUSSION_RESCUE_REPOSITORY,
    PERCUSSION_RESCUE_REPOSITORY_URL,
    PERCUSSION_RESCUE_VELOCITY,
    PERCUSSION_RESCUE_VERSION,
)
from symbolic_recreation.receipt import (
    MIDI_FILE_NAME,
    MUSCRIPTOR_VERSION,
    inspect_multitrack_midi,
    sha256_bytes,
)
from symbolic_recreation.vocal_rescue import (
    VOCAL_RESCUE_COMMIT,
    VOCAL_RESCUE_DISTRIBUTION,
    VOCAL_RESCUE_LICENSE,
    VOCAL_RESCUE_LICENSE_URL,
    VOCAL_RESCUE_MAPPING,
    VOCAL_RESCUE_MODEL,
    VOCAL_RESCUE_PROTOCOL_VERSION,
    VOCAL_RESCUE_PROVIDER,
    VOCAL_RESCUE_RELEASE_TAG,
    VOCAL_RESCUE_RELEASE_URL,
    VOCAL_RESCUE_REPOSITORY,
    VOCAL_RESCUE_REPOSITORY_URL,
    VOCAL_RESCUE_SETTINGS,
    VOCAL_RESCUE_SETTINGS_SHA256,
    VOCAL_RESCUE_VERSION,
)

HYBRID_SCHEMA_VERSION = 3
HYBRID_COMPATIBLE_SCHEMA_VERSIONS = (2, 3, 4, 5)
HYBRID_RECEIPT_FILE_NAME = "receipt.json"
_TARGET_ROLES = ("drums", "other")
_MODEL_KEYS = ("baseline", "refinement")


def _mapping(value: Any, location: str, keys: set[str]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise ReceiptValidationError(f"{location} must be an object.")
    actual = set(value)
    if actual != keys:
        raise ReceiptValidationError(
            f"{location} has invalid fields "
            f"(missing={sorted(keys - actual)}, extra={sorted(actual - keys)})."
        )
    return value


def _text(value: Any, location: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ReceiptValidationError(f"{location} must be a non-empty string.")
    return value


def _integer(value: Any, location: str, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise ReceiptValidationError(f"{location} must be an integer >= {minimum}.")
    return value


def _number(value: Any, location: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ReceiptValidationError(f"{location} must be numeric.")
    result = float(value)
    if not minimum <= result <= maximum:
        raise ReceiptValidationError(
            f"{location} must be between {minimum} and {maximum}."
        )
    return result


def _sha256(value: Any, location: str) -> str:
    text = _text(value, location)
    if len(text) != 64 or any(character not in "0123456789abcdef" for character in text):
        raise ReceiptValidationError(f"{location} must be a lowercase SHA-256 digest.")
    return text


def _strings(
    value: Any,
    location: str,
    *,
    minimum: int = 0,
) -> list[str]:
    if not isinstance(value, list) or len(value) < minimum:
        raise ReceiptValidationError(
            f"{location} must be a string array with at least {minimum} items."
        )
    result = [_text(item, f"{location}[]") for item in value]
    if len(result) != len(set(result)):
        raise ReceiptValidationError(f"{location} must not contain duplicates.")
    return result


def _validate_device(value: Any, location: str) -> None:
    device = _mapping(
        value,
        location,
        {"requested", "resolved", "name", "cuda_available", "cuda_runtime"},
    )
    _text(device["requested"], f"{location}.requested")
    _text(device["resolved"], f"{location}.resolved")
    _text(device["name"], f"{location}.name")
    if not isinstance(device["cuda_available"], bool):
        raise ReceiptValidationError(f"{location}.cuda_available must be boolean.")
    if device["cuda_runtime"] is not None:
        _text(device["cuda_runtime"], f"{location}.cuda_runtime")


def _validate_model(value: Any, key: str) -> None:
    location = f"models.{key}"
    model = _mapping(
        value,
        location,
        {
            "family",
            "variant",
            "repository",
            "license",
            "weights_sha256",
            "dtype",
            "beam_size",
            "cfg_coef",
            "device",
        },
    )
    if model["family"] != "MuScriptor":
        raise ReceiptValidationError(f"{location}.family must be 'MuScriptor'.")
    expected_variant = "small" if key == "baseline" else "medium"
    if model["variant"] != expected_variant:
        raise ReceiptValidationError(
            f"{location}.variant must be '{expected_variant}'."
        )
    if model["repository"] != f"MuScriptor/muscriptor-{expected_variant}":
        raise ReceiptValidationError(f"{location}.repository does not match its variant.")
    if model["license"] != "CC-BY-NC-4.0":
        raise ReceiptValidationError(f"{location}.license must be 'CC-BY-NC-4.0'.")
    _sha256(model["weights_sha256"], f"{location}.weights_sha256")
    if model["dtype"] not in {"float16", "float32", "bfloat16"}:
        raise ReceiptValidationError(f"{location}.dtype is unsupported.")
    beam_size = _integer(model["beam_size"], f"{location}.beam_size", 1)
    if beam_size > 8:
        raise ReceiptValidationError(f"{location}.beam_size must not exceed 8.")
    _number(model["cfg_coef"], f"{location}.cfg_coef", 0.1, 4.0)
    _validate_device(model["device"], f"{location}.device")


def _validate_percussion_rescue_model(value: Any) -> None:
    location = "models.percussion_rescue"
    rescue = _mapping(
        value,
        location,
        {
            "protocol_version",
            "role",
            "input",
            "provider",
            "model",
            "mapping",
            "adapter_sha256",
            "tools",
            "adapter_event_sha256",
            "hybrid_event_sha256",
        },
    )
    if (
        rescue["protocol_version"] != PERCUSSION_RESCUE_PROTOCOL_VERSION
        or rescue["role"] != "drums"
    ):
        raise ReceiptValidationError(f"{location} must use the drums-only v1 protocol.")
    input_data = _mapping(
        rescue["input"],
        f"{location}.input",
        {"bytes", "sha256"},
    )
    _integer(input_data["bytes"], f"{location}.input.bytes", 1)
    _sha256(input_data["sha256"], f"{location}.input.sha256")
    provider = _mapping(
        rescue["provider"],
        f"{location}.provider",
        {"family", "version", "repository", "repository_url", "commit", "license", "license_url"},
    )
    if dict(provider) != {
        "family": PERCUSSION_RESCUE_PROVIDER,
        "version": PERCUSSION_RESCUE_VERSION,
        "repository": PERCUSSION_RESCUE_REPOSITORY,
        "repository_url": PERCUSSION_RESCUE_REPOSITORY_URL,
        "commit": PERCUSSION_RESCUE_COMMIT,
        "license": PERCUSSION_RESCUE_LICENSE,
        "license_url": PERCUSSION_RESCUE_LICENSE_URL,
    }:
        raise ReceiptValidationError(f"{location}.provider is not exactly pinned.")
    model = _mapping(
        rescue["model"],
        f"{location}.model",
        {"name", "release_tag", "release_url", "files"},
    )
    if dict(model) != {
        "name": PERCUSSION_RESCUE_MODEL_NAME,
        "release_tag": PERCUSSION_RESCUE_RELEASE_TAG,
        "release_url": PERCUSSION_RESCUE_RELEASE_URL,
        "files": list(PERCUSSION_RESCUE_MODEL_FILES),
    }:
        raise ReceiptValidationError(f"{location}.model files are not exactly pinned.")
    mapping = _mapping(
        rescue["mapping"],
        f"{location}.mapping",
        {"profile", "instrument", "event_duration_seconds", "velocity", "gm"},
    )
    if dict(mapping) != {
        "profile": PERCUSSION_RESCUE_MAPPING_PROFILE,
        "instrument": "drums",
        "event_duration_seconds": PERCUSSION_RESCUE_EVENT_DURATION_SECONDS,
        "velocity": PERCUSSION_RESCUE_VELOCITY,
        "gm": list(PERCUSSION_RESCUE_GM_MAPPING),
    }:
        raise ReceiptValidationError(f"{location}.mapping is not exactly pinned.")
    _sha256(rescue["adapter_sha256"], f"{location}.adapter_sha256")
    _sha256(rescue["adapter_event_sha256"], f"{location}.adapter_event_sha256")
    _sha256(rescue["hybrid_event_sha256"], f"{location}.hybrid_event_sha256")
    tools = _mapping(
        rescue["tools"],
        f"{location}.tools",
        {"python", "tensorflow", "pretty_midi"},
    )
    for key, tool_version in tools.items():
        _text(tool_version, f"{location}.tools.{key}")


def _validate_vocal_rescue_model(value: Any) -> None:
    location = "models.vocal_rescue"
    rescue = _mapping(
        value,
        location,
        {
            "protocol_version",
            "role",
            "input",
            "provider",
            "distribution",
            "model",
            "settings",
            "settings_sha256",
            "mapping",
            "adapter_sha256",
            "tools",
            "adapter_event_sha256",
            "hybrid_event_sha256",
        },
    )
    if (
        rescue["protocol_version"] != VOCAL_RESCUE_PROTOCOL_VERSION
        or rescue["role"] != "vocals"
    ):
        raise ReceiptValidationError(f"{location} must use the vocals-only v1 protocol.")
    input_data = _mapping(rescue["input"], f"{location}.input", {"bytes", "sha256"})
    _integer(input_data["bytes"], f"{location}.input.bytes", 1)
    _sha256(input_data["sha256"], f"{location}.input.sha256")
    provider = _mapping(
        rescue["provider"],
        f"{location}.provider",
        {
            "family",
            "version",
            "repository",
            "repository_url",
            "commit",
            "license",
            "license_url",
            "release_tag",
            "release_url",
        },
    )
    if dict(provider) != {
        "family": VOCAL_RESCUE_PROVIDER,
        "version": VOCAL_RESCUE_VERSION,
        "repository": VOCAL_RESCUE_REPOSITORY,
        "repository_url": VOCAL_RESCUE_REPOSITORY_URL,
        "commit": VOCAL_RESCUE_COMMIT,
        "license": VOCAL_RESCUE_LICENSE,
        "license_url": VOCAL_RESCUE_LICENSE_URL,
        "release_tag": VOCAL_RESCUE_RELEASE_TAG,
        "release_url": VOCAL_RESCUE_RELEASE_URL,
    }:
        raise ReceiptValidationError(f"{location}.provider is not exactly pinned.")
    distribution = _mapping(
        rescue["distribution"],
        f"{location}.distribution",
        {"file_name", "bytes", "sha256", "url"},
    )
    if dict(distribution) != VOCAL_RESCUE_DISTRIBUTION:
        raise ReceiptValidationError(f"{location}.distribution is not exactly pinned.")
    model = _mapping(
        rescue["model"],
        f"{location}.model",
        {"name", "serialization", "file"},
    )
    model_file = _mapping(
        model["file"],
        f"{location}.model.file",
        {"path", "bytes", "sha256"},
    )
    if {**model, "file": dict(model_file)} != VOCAL_RESCUE_MODEL:
        raise ReceiptValidationError(f"{location}.model is not exactly pinned.")
    settings = _mapping(
        rescue["settings"],
        f"{location}.settings",
        set(VOCAL_RESCUE_SETTINGS),
    )
    if dict(settings) != VOCAL_RESCUE_SETTINGS:
        raise ReceiptValidationError(f"{location}.settings are not exactly pinned.")
    if _sha256(rescue["settings_sha256"], f"{location}.settings_sha256") != (
        VOCAL_RESCUE_SETTINGS_SHA256
    ):
        raise ReceiptValidationError(f"{location}.settings hash is not pinned.")
    mapping = _mapping(
        rescue["mapping"],
        f"{location}.mapping",
        set(VOCAL_RESCUE_MAPPING),
    )
    if dict(mapping) != VOCAL_RESCUE_MAPPING:
        raise ReceiptValidationError(f"{location}.mapping is not exactly pinned.")
    _sha256(rescue["adapter_sha256"], f"{location}.adapter_sha256")
    _sha256(rescue["adapter_event_sha256"], f"{location}.adapter_event_sha256")
    _sha256(rescue["hybrid_event_sha256"], f"{location}.hybrid_event_sha256")
    tools = _mapping(
        rescue["tools"],
        f"{location}.tools",
        {"python", "basic_pitch", "onnxruntime", "numpy", "librosa", "pretty_midi"},
    )
    for key, tool_version in tools.items():
        _text(tool_version, f"{location}.tools.{key}")
    if tools["basic_pitch"] != VOCAL_RESCUE_VERSION:
        raise ReceiptValidationError(f"{location} used an unpinned Basic Pitch version.")


def validate_hybrid_receipt(receipt: Any) -> None:
    if not isinstance(receipt, Mapping):
        raise ReceiptValidationError("receipt must be an object.")
    schema_version = _integer(receipt.get("schema_version"), "schema_version", 1)
    if schema_version not in HYBRID_COMPATIBLE_SCHEMA_VERSIONS:
        raise ReceiptValidationError(
            "schema_version must be one of "
            f"{list(HYBRID_COMPATIBLE_SCHEMA_VERSIONS)}."
        )
    expected_root_fields = {
        "schema_version",
        "strategy",
        "status",
        "created_at",
        "inputs",
        "family_policy",
        "refinement_plan",
        "tempo_reference",
        "decoding",
        "models",
        "passes",
        "selection",
        "tools",
        "output",
    }
    if schema_version >= 3:
        expected_root_fields.add("rescue_plan")
    root = _mapping(
        receipt,
        "receipt",
        expected_root_fields,
    )
    if root["strategy"] != "SOURCE_ASSISTED_HYBRID":
        raise ReceiptValidationError("strategy must be 'SOURCE_ASSISTED_HYBRID'.")
    if root["status"] != "complete":
        raise ReceiptValidationError("status must be 'complete'.")
    created_at = _text(root["created_at"], "created_at")
    if not created_at.endswith("Z"):
        raise ReceiptValidationError("created_at must be UTC and end in Z.")
    try:
        datetime.fromisoformat(created_at.removesuffix("Z") + "+00:00")
    except ValueError as error:
        raise ReceiptValidationError("created_at is not valid ISO-8601.") from error

    inputs_value = root["inputs"]
    if not isinstance(inputs_value, list) or not 2 <= len(inputs_value) <= 4:
        raise ReceiptValidationError("inputs must contain 2 to 4 role stems.")
    input_roles: list[str] = []
    for index, value in enumerate(inputs_value):
        item = _mapping(
            value,
            f"inputs[{index}]",
            {"source_role", "output_role", "path", "bytes", "sha256"},
        )
        role = _text(item["source_role"], f"inputs[{index}].source_role")
        if role not in SOURCE_ROLES or role in input_roles:
            raise ReceiptValidationError("Input source roles must be supported and unique.")
        input_roles.append(role)
        if item["output_role"] != OUTPUT_ROLE_BY_SOURCE[role]:
            raise ReceiptValidationError(
                f"inputs[{index}].output_role does not match its source role."
            )
        if not Path(_text(item["path"], f"inputs[{index}].path")).is_absolute():
            raise ReceiptValidationError(f"inputs[{index}].path must be absolute.")
        _integer(item["bytes"], f"inputs[{index}].bytes", 1)
        _sha256(item["sha256"], f"inputs[{index}].sha256")
    if input_roles != [role for role in SOURCE_ROLES if role in input_roles]:
        raise ReceiptValidationError("Input stems must remain in canonical role order.")

    if root["family_policy"] != HYBRID_FAMILY_POLICY:
        raise ReceiptValidationError(
            f"family_policy must be '{HYBRID_FAMILY_POLICY}'."
        )

    model_keys = set(_MODEL_KEYS)
    raw_models = root["models"]
    if schema_version == 4 or (
        schema_version == 5
        and isinstance(raw_models, Mapping)
        and "percussion_rescue" in raw_models
    ):
        model_keys.add("percussion_rescue")
    if schema_version == 5:
        model_keys.add("vocal_rescue")
    models = _mapping(raw_models, "models", model_keys)
    for key in _MODEL_KEYS:
        _validate_model(models[key], key)
    if "percussion_rescue" in models:
        _validate_percussion_rescue_model(models["percussion_rescue"])
        drums_inputs = [
            item for item in inputs_value if item["source_role"] == "drums"
        ]
        if len(drums_inputs) != 1:
            raise ReceiptValidationError(
                "Schema-v4 percussion rescue requires an exact drums input."
            )
        drums_input = drums_inputs[0]
        rescue_input = models["percussion_rescue"]["input"]
        if (
            rescue_input["bytes"] != drums_input["bytes"]
            or rescue_input["sha256"] != drums_input["sha256"]
        ):
            raise ReceiptValidationError(
                "models.percussion_rescue.input must match the exact drums input."
            )
    if schema_version == 5:
        _validate_vocal_rescue_model(models["vocal_rescue"])
        vocals_inputs = [
            item for item in inputs_value if item["source_role"] == "vocals"
        ]
        if len(vocals_inputs) != 1:
            raise ReceiptValidationError(
                "Schema-v5 vocal rescue requires an exact vocals input."
            )
        vocals_input = vocals_inputs[0]
        rescue_input = models["vocal_rescue"]["input"]
        if (
            rescue_input["bytes"] != vocals_input["bytes"]
            or rescue_input["sha256"] != vocals_input["sha256"]
        ):
            raise ReceiptValidationError(
                "models.vocal_rescue.input must match the exact vocals input."
            )

    decoding = _mapping(
        root["decoding"],
        "decoding",
        {
            "batch_size",
            "prelude_forcing",
            "sampling",
            "tempo_detection",
            "velocity_profile",
        },
    )
    if decoding["batch_size"] != 1:
        raise ReceiptValidationError("decoding.batch_size must be 1.")
    if decoding["prelude_forcing"] is not True or decoding["sampling"] is not False:
        raise ReceiptValidationError(
            "Hybrid decoding must use deterministic prelude-forced beam search."
        )
    if decoding["tempo_detection"] != "best-effort":
        raise ReceiptValidationError("decoding.tempo_detection must be 'best-effort'.")
    if decoding["velocity_profile"] != "stem-rms-percentile-v1":
        raise ReceiptValidationError("decoding.velocity_profile is unsupported.")

    passes_value = root["passes"]
    maximum_passes = 6 if schema_version == 2 else (8 if schema_version == 3 else 10)
    if not isinstance(passes_value, list) or not 2 <= len(passes_value) <= maximum_passes:
        raise ReceiptValidationError(
            f"passes must contain 2 to {maximum_passes} role passes."
        )
    passes: dict[str, Mapping[str, Any]] = {}
    pass_order: list[str] = []
    for index, value in enumerate(passes_value):
        item = _mapping(
            value,
            f"passes[{index}]",
            {
                "id",
                "stage",
                "source_role",
                "model_key",
                "instruments",
                "decoded_instruments",
                "decoded_note_count",
                "event_sha256",
                "inferred_families",
                "derived_from_pass_id",
                "selected_note_count",
            },
        )
        pass_id = _text(item["id"], f"passes[{index}].id")
        if pass_id in passes:
            raise ReceiptValidationError("Pass IDs must not repeat.")
        stage = item["stage"]
        model_key = item["model_key"]
        if (
            stage
            not in {
                "baseline",
                "refinement",
                "rescue",
                "percussion_rescue",
                "vocal_rescue",
            }
            or model_key != (
                "baseline"
                if stage == "baseline"
                else "percussion_rescue"
                if stage == "percussion_rescue"
                else "vocal_rescue"
                if stage == "vocal_rescue"
                else "refinement"
            )
            or (schema_version == 2 and stage == "rescue")
            or (schema_version < 4 and stage == "percussion_rescue")
            or (schema_version != 5 and stage == "vocal_rescue")
        ):
            raise ReceiptValidationError(
                f"passes[{index}] stage and model_key must match a known stage."
            )
        role = _text(item["source_role"], f"passes[{index}].source_role")
        if role not in input_roles or pass_id != f"{stage}:{role}":
            raise ReceiptValidationError(f"passes[{index}] has an invalid role or stable ID.")
        allowed = _strings(item["instruments"], f"passes[{index}].instruments", minimum=1)
        decoded = _strings(
            item["decoded_instruments"],
            f"passes[{index}].decoded_instruments",
        )
        if not set(decoded) <= set(allowed):
            raise ReceiptValidationError(
                f"passes[{index}] decoded an instrument outside its allowlist."
            )
        decoded_note_count = _integer(
            item["decoded_note_count"],
            f"passes[{index}].decoded_note_count",
            0
            if schema_version >= 3 and stage == "baseline"
            else 0
            if schema_version >= 4
            and stage == "rescue"
            and role in {"drums", "vocals"}
            else 1,
        )
        if (decoded_note_count == 0) != (len(decoded) == 0):
            raise ReceiptValidationError(
                f"passes[{index}] zero-note state must exactly match an empty decoded instrument list."
            )
        _sha256(item["event_sha256"], f"passes[{index}].event_sha256")
        families = _strings(
            item["inferred_families"], f"passes[{index}].inferred_families"
        )
        if any(family not in (*FAMILY_ORDER, "drums") for family in families):
            raise ReceiptValidationError(f"passes[{index}] has an unknown family.")
        derived = item["derived_from_pass_id"]
        if derived is not None:
            _text(derived, f"passes[{index}].derived_from_pass_id")
        selected_count = item["selected_note_count"]
        if selected_count is not None:
            _integer(selected_count, f"passes[{index}].selected_note_count", 1)
        passes[pass_id] = item
        pass_order.append(pass_id)

    baseline_ids = [f"baseline:{role}" for role in input_roles]
    for role, pass_id in zip(input_roles, baseline_ids, strict=True):
        item = passes.get(pass_id)
        if item is None:
            raise ReceiptValidationError(f"Missing baseline pass for {role}.")
        if (
            item["stage"] != "baseline"
            or item["model_key"] != "baseline"
            or item["instruments"] != list(ROLE_INSTRUMENTS[role])
            or item["inferred_families"] != []
            or item["derived_from_pass_id"] is not None
        ):
            raise ReceiptValidationError(f"Baseline pass for {role} violates its policy.")

    empty_baseline_roles = [
        role
        for role in input_roles
        if passes[f"baseline:{role}"]["decoded_note_count"] == 0
    ]
    rescue_plans: dict[str, Mapping[str, Any]] = {}
    if schema_version == 2:
        if empty_baseline_roles:
            raise ReceiptValidationError("Schema-v2 baselines cannot contain empty roles.")
        rescue_roles: list[str] = []
        percussion_rescue_roles: list[str] = []
        vocal_rescue_roles: list[str] = []
    else:
        rescue_value = root["rescue_plan"]
        if not isinstance(rescue_value, list) or len(rescue_value) != len(
            empty_baseline_roles
        ):
            raise ReceiptValidationError(
                "rescue_plan must describe every and only empty Small baseline role."
            )
        rescue_roles = []
        percussion_rescue_roles = []
        vocal_rescue_roles = []
        for index, (value, expected_role) in enumerate(
            zip(rescue_value, empty_baseline_roles, strict=True)
        ):
            if not isinstance(value, Mapping):
                raise ReceiptValidationError(f"rescue_plan[{index}] must be an object.")
            percussion = value.get("decision") == "RESCUE_PERCUSSION"
            vocal = value.get("decision") == "RESCUE_VOCAL"
            fields = {
                "source_role",
                "decision",
                "reason",
                "rescue_instruments",
                "derived_from_pass_id",
                "pass_id",
            }
            if percussion or vocal:
                fields.add("medium_pass_id")
            item = _mapping(value, f"rescue_plan[{index}]", fields)
            instruments = _strings(
                item["rescue_instruments"],
                f"rescue_plan[{index}].rescue_instruments",
                minimum=1,
            )
            common_invalid = (
                item["source_role"] != expected_role
                or instruments != list(ROLE_INSTRUMENTS[expected_role])
            )
            medium_invalid = (
                item["decision"] != "RESCUE_MEDIUM"
                or item["reason"] != "empty-small-baseline"
                or item["derived_from_pass_id"] != f"baseline:{expected_role}"
                or item["pass_id"] != f"rescue:{expected_role}"
            )
            percussion_invalid = (
                schema_version not in {4, 5}
                or expected_role != "drums"
                or item["decision"] != "RESCUE_PERCUSSION"
                or item["reason"] != "empty-small-and-medium"
                or item["derived_from_pass_id"] != f"rescue:{expected_role}"
                or item.get("medium_pass_id") != f"rescue:{expected_role}"
                or item["pass_id"] != f"percussion_rescue:{expected_role}"
            )
            vocal_invalid = (
                schema_version != 5
                or expected_role != "vocals"
                or item["decision"] != "RESCUE_VOCAL"
                or item["reason"] != "empty-small-and-medium"
                or item["derived_from_pass_id"] != f"rescue:{expected_role}"
                or item.get("medium_pass_id") != f"rescue:{expected_role}"
                or item["pass_id"] != f"vocal_rescue:{expected_role}"
            )
            dedicated_invalid = (
                percussion_invalid
                if percussion
                else vocal_invalid
                if vocal
                else medium_invalid
            )
            if common_invalid or dedicated_invalid:
                raise ReceiptValidationError(
                    f"Rescue plan for {expected_role} violates the empty-role policy."
                )
            rescue_plans[expected_role] = item
            rescue_roles.append(expected_role)
            if percussion:
                percussion_rescue_roles.append(expected_role)
            if vocal:
                vocal_rescue_roles.append(expected_role)
        if schema_version == 4 and percussion_rescue_roles != ["drums"]:
            raise ReceiptValidationError(
                "Schema-v4 must contain exactly one drums-only percussion rescue."
            )
        if schema_version == 4 and vocal_rescue_roles:
            raise ReceiptValidationError("Schema-v4 cannot contain a vocal rescue.")
        if schema_version == 5 and vocal_rescue_roles != ["vocals"]:
            raise ReceiptValidationError(
                "Schema-v5 must contain exactly one vocals-only vocal rescue."
            )
        if schema_version == 5 and percussion_rescue_roles not in ([], ["drums"]):
            raise ReceiptValidationError(
                "Schema-v5 may contain at most one drums-only percussion rescue."
            )
        if ("percussion_rescue" in models) != bool(percussion_rescue_roles):
            raise ReceiptValidationError(
                "Percussion rescue plan and model provenance must appear together."
            )

    plan_value = root["refinement_plan"]
    target_roles = [role for role in _TARGET_ROLES if role in input_roles]
    if not isinstance(plan_value, list) or len(plan_value) != len(target_roles):
        raise ReceiptValidationError(
            "refinement_plan must describe every present refinement target."
        )
    plans: dict[str, Mapping[str, Any]] = {}
    planned_refinement_roles: list[str] = []
    for index, (value, expected_role) in enumerate(zip(plan_value, target_roles, strict=True)):
        item = _mapping(
            value,
            f"refinement_plan[{index}]",
            {
                "source_role",
                "decision",
                "reason",
                "inferred_families",
                "refinement_instruments",
                "derived_from_pass_id",
            },
        )
        if item["source_role"] != expected_role:
            raise ReceiptValidationError("Refinement plans must use canonical target order.")
        baseline = passes[f"baseline:{expected_role}"]
        try:
            expected = plan_refinement(expected_role, baseline["decoded_instruments"])
        except ValueError as error:
            raise ReceiptValidationError(str(error)) from error
        actual_families = _strings(
            item["inferred_families"],
            f"refinement_plan[{index}].inferred_families",
        )
        actual_instruments = _strings(
            item["refinement_instruments"],
            f"refinement_plan[{index}].refinement_instruments",
        )
        if (
            item["decision"] != expected.decision
            or item["reason"] != expected.reason
            or actual_families != list(expected.inferred_families)
            or actual_instruments != list(expected.instruments)
            or item["derived_from_pass_id"] != f"baseline:{expected_role}"
        ):
            raise ReceiptValidationError(
                f"Refinement plan for {expected_role} does not derive from Small output."
            )
        plans[expected_role] = item
        if expected.decision == REFINE_MEDIUM:
            planned_refinement_roles.append(expected_role)

    refinement_roles = [
        role for role in planned_refinement_roles if role not in rescue_plans
    ]
    if not refinement_roles and not rescue_roles:
        raise ReceiptValidationError(
            "Hybrid receipt must contain at least one Medium refinement or rescue."
        )
    refinement_ids = [f"refinement:{role}" for role in refinement_roles]
    rescue_ids = [f"rescue:{role}" for role in rescue_roles]
    percussion_rescue_ids = [
        f"percussion_rescue:{role}" for role in percussion_rescue_roles
    ]
    vocal_rescue_ids = [f"vocal_rescue:{role}" for role in vocal_rescue_roles]
    if pass_order != (
        baseline_ids
        + refinement_ids
        + rescue_ids
        + percussion_rescue_ids
        + vocal_rescue_ids
    ):
        raise ReceiptValidationError(
            "Passes must contain all baselines, planned refinements, then rescues."
        )
    for role in refinement_roles:
        pass_id = f"refinement:{role}"
        item = passes[pass_id]
        plan = plans[role]
        if (
            item["stage"] != "refinement"
            or item["model_key"] != "refinement"
            or item["instruments"] != plan["refinement_instruments"]
            or item["inferred_families"] != plan["inferred_families"]
            or item["derived_from_pass_id"] != f"baseline:{role}"
        ):
            raise ReceiptValidationError(f"Refinement pass for {role} violates its plan.")
    for role in rescue_roles:
        pass_id = f"rescue:{role}"
        item = passes[pass_id]
        if (
            item["stage"] != "rescue"
            or item["model_key"] != "refinement"
            or item["instruments"] != list(ROLE_INSTRUMENTS[role])
            or item["inferred_families"] != []
            or item["derived_from_pass_id"] != f"baseline:{role}"
            or (
                role in (*percussion_rescue_roles, *vocal_rescue_roles)
                and (
                    item["decoded_note_count"] != 0
                    or item["decoded_instruments"] != []
                )
            )
            or (
                role not in (*percussion_rescue_roles, *vocal_rescue_roles)
                and (
                    item["decoded_note_count"] < 1
                    or not item["decoded_instruments"]
                )
            )
        ):
            raise ReceiptValidationError(
                f"Medium rescue pass for {role} violates the empty-role policy."
            )
    for role in percussion_rescue_roles:
        pass_id = f"percussion_rescue:{role}"
        item = passes[pass_id]
        if (
            item["stage"] != "percussion_rescue"
            or item["model_key"] != "percussion_rescue"
            or item["instruments"] != ["drums"]
            or item["decoded_instruments"] != ["drums"]
            or item["inferred_families"] != []
            or item["derived_from_pass_id"] != f"rescue:{role}"
            or item["decoded_note_count"] < 1
            or item["event_sha256"] != models["percussion_rescue"]["hybrid_event_sha256"]
        ):
            raise ReceiptValidationError(
                "Dedicated percussion rescue pass violates its role-bound provenance."
            )
    for role in vocal_rescue_roles:
        pass_id = f"vocal_rescue:{role}"
        item = passes[pass_id]
        if (
            item["stage"] != "vocal_rescue"
            or item["model_key"] != "vocal_rescue"
            or item["instruments"] != ["voice"]
            or item["decoded_instruments"] != ["voice"]
            or item["inferred_families"] != []
            or item["derived_from_pass_id"] != f"rescue:{role}"
            or item["decoded_note_count"] < 1
            or item["event_sha256"] != models["vocal_rescue"]["hybrid_event_sha256"]
        ):
            raise ReceiptValidationError(
                "Dedicated vocal rescue pass violates its role-bound provenance."
            )

    selection_value = root["selection"]
    if not isinstance(selection_value, list) or len(selection_value) != len(input_roles):
        raise ReceiptValidationError("selection must choose exactly one pass per input role.")
    selected_ids: set[str] = set()
    total_selected_notes = 0
    selected_instruments: set[str] = set()
    for index, (value, role) in enumerate(zip(selection_value, input_roles, strict=True)):
        item = _mapping(value, f"selection[{index}]", {"source_role", "pass_id"})
        plan = plans.get(role)
        if role in vocal_rescue_roles:
            expected_id = f"vocal_rescue:{role}"
        elif role in percussion_rescue_roles:
            expected_id = f"percussion_rescue:{role}"
        elif role in rescue_plans:
            expected_id = f"rescue:{role}"
        elif plan is not None and plan["decision"] == REFINE_MEDIUM:
            expected_id = f"refinement:{role}"
        else:
            expected_id = f"baseline:{role}"
        if item["source_role"] != role or item["pass_id"] != expected_id:
            raise ReceiptValidationError(f"selection[{index}] violates the hybrid policy.")
        selected = passes[expected_id]
        count = selected["selected_note_count"]
        if count is None:
            raise ReceiptValidationError(f"Selected pass {expected_id} lacks its MIDI count.")
        total_selected_notes += _integer(count, f"passes[{expected_id}].selected_note_count", 1)
        overlap = selected_instruments & set(selected["decoded_instruments"])
        if overlap:
            raise ReceiptValidationError(
                f"Selected instruments appear in multiple roles: {sorted(overlap)}."
            )
        selected_instruments.update(selected["decoded_instruments"])
        selected_ids.add(expected_id)
    for pass_id, item in passes.items():
        if pass_id not in selected_ids and item["selected_note_count"] is not None:
            raise ReceiptValidationError(
                f"Unselected pass {pass_id} must not claim a final MIDI count."
            )

    tempo = _mapping(
        root["tempo_reference"],
        "tempo_reference",
        {"source_role", "pass_id", "detection"},
    )
    expected_tempo_role = "drums" if "drums" in input_roles else input_roles[0]
    if (
        tempo["source_role"] != expected_tempo_role
        or tempo["pass_id"] != f"baseline:{expected_tempo_role}"
        or tempo["detection"] != "best-effort"
    ):
        raise ReceiptValidationError("tempo_reference must use the canonical Small pass.")

    tools = _mapping(
        root["tools"],
        "tools",
        {"runner", "python", "muscriptor", "torch", "huggingface_hub"},
    )
    for key, value in tools.items():
        _text(value, f"tools.{key}")
    if tools["runner"] != __version__ or tools["muscriptor"] != MUSCRIPTOR_VERSION:
        raise ReceiptValidationError("Pinned runner or MuScriptor version does not match.")

    output = _mapping(
        root["output"],
        "output",
        {"path", "bytes", "sha256", "midi_format", "track_count", "note_count"},
    )
    if output["path"] != MIDI_FILE_NAME:
        raise ReceiptValidationError(f"output.path must be '{MIDI_FILE_NAME}'.")
    _integer(output["bytes"], "output.bytes", 1)
    _sha256(output["sha256"], "output.sha256")
    if output["midi_format"] != 1:
        raise ReceiptValidationError("output.midi_format must be 1.")
    _integer(output["track_count"], "output.track_count", 3)
    if _integer(output["note_count"], "output.note_count", 1) != total_selected_notes:
        raise ReceiptValidationError(
            "output.note_count must equal the selected pass MIDI counts."
        )


def load_hybrid_receipt(path: Path) -> dict[str, Any]:
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ReceiptValidationError(f"Could not read hybrid receipt: {error}") from error
    validate_hybrid_receipt(receipt)
    return receipt


def validate_hybrid_receipt_files(
    receipt: Mapping[str, Any], directory: Path
) -> None:
    validate_hybrid_receipt(receipt)
    midi_path = directory / MIDI_FILE_NAME
    if not midi_path.is_file():
        raise ReceiptValidationError(f"Missing hybrid MIDI: {midi_path}")
    payload = midi_path.read_bytes()
    midi_format, track_count = inspect_multitrack_midi(payload)
    output = receipt["output"]
    if output["bytes"] != len(payload) or output["sha256"] != sha256_bytes(payload):
        raise ReceiptValidationError("Hybrid MIDI does not match its receipt.")
    if output["midi_format"] != midi_format or output["track_count"] != track_count:
        raise ReceiptValidationError("Hybrid MIDI structure does not match its receipt.")

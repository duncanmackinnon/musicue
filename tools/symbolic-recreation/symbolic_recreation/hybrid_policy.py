"""Deterministic role-refinement policy for the hybrid MuScriptor runner."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from symbolic_recreation.multipass_runner import ROLE_INSTRUMENTS

HYBRID_FAMILY_POLICY = "small-decoded-family-v1"
REFINE_MEDIUM = "REFINE_MEDIUM"
KEEP_SMALL = "KEEP_SMALL"

ACCOMPANIMENT_FAMILIES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("piano", ("acoustic_piano", "electric_piano")),
    ("chromatic_percussion", ("chromatic_percussion",)),
    ("organ", ("organ",)),
    (
        "guitar",
        (
            "acoustic_guitar",
            "clean_electric_guitar",
            "distorted_electric_guitar",
        ),
    ),
    ("bowed_strings", ("violin", "viola", "cello")),
    ("harp", ("orchestral_harp",)),
    ("orchestral_percussion", ("timpani", "orchestra_hit")),
    ("string_ensemble", ("string_ensemble", "synth_strings")),
    (
        "brass",
        ("trumpet", "trombone", "tuba", "french_horn", "brass_section"),
    ),
    (
        "saxophone",
        ("soprano_and_alto_sax", "tenor_sax", "baritone_sax"),
    ),
    ("woodwind_reed", ("oboe", "english_horn", "bassoon", "clarinet")),
    ("flute", ("flutes",)),
    ("synth_pad", ("synth_pad",)),
)

FAMILY_ORDER = tuple(name for name, _ in ACCOMPANIMENT_FAMILIES)
FAMILY_INSTRUMENTS = dict(ACCOMPANIMENT_FAMILIES)
INSTRUMENT_FAMILY = {
    instrument: family
    for family, instruments in ACCOMPANIMENT_FAMILIES
    for instrument in instruments
}


@dataclass(frozen=True)
class RefinementPlan:
    source_role: str
    decision: str
    reason: str
    inferred_families: tuple[str, ...]
    instruments: tuple[str, ...]


def _ordered_unique(values: Iterable[str], order: tuple[str, ...]) -> tuple[str, ...]:
    requested = set(values)
    return tuple(value for value in order if value in requested)


def validate_family_coverage() -> None:
    expected = set(ROLE_INSTRUMENTS["other"])
    actual = set(INSTRUMENT_FAMILY)
    if actual != expected:
        missing = sorted(expected - actual)
        extra = sorted(actual - expected)
        raise ValueError(
            "Hybrid accompaniment family map does not match the Small allowlist "
            f"(missing={missing}, extra={extra})."
        )


def plan_refinement(source_role: str, decoded_instruments: Iterable[str]) -> RefinementPlan:
    decoded = tuple(dict.fromkeys(decoded_instruments))
    if source_role == "drums":
        if set(decoded) - {"drums"}:
            raise ValueError("Small drums decoding contains a non-drum instrument.")
        return RefinementPlan(
            source_role="drums",
            decision=REFINE_MEDIUM,
            reason="fixed-drums-family",
            inferred_families=("drums",),
            instruments=("drums",),
        )
    if source_role != "other":
        raise ValueError(f"Role {source_role!r} is not eligible for Medium refinement.")

    unknown = sorted(set(decoded) - set(INSTRUMENT_FAMILY))
    if unknown:
        raise ValueError(
            "Small accompaniment decoding contains instruments outside the exhaustive "
            f"family map: {unknown}."
        )
    families = _ordered_unique(
        (INSTRUMENT_FAMILY[instrument] for instrument in decoded),
        FAMILY_ORDER,
    )
    if not families:
        return RefinementPlan(
            source_role="other",
            decision=KEEP_SMALL,
            reason="no-small-family",
            inferred_families=(),
            instruments=(),
        )
    if len(families) > 1:
        return RefinementPlan(
            source_role="other",
            decision=KEEP_SMALL,
            reason="ambiguous-small-families",
            inferred_families=families,
            instruments=(),
        )

    family = families[0]
    allowed = set(FAMILY_INSTRUMENTS[family])
    instruments = tuple(
        instrument for instrument in ROLE_INSTRUMENTS["other"] if instrument in allowed
    )
    return RefinementPlan(
        source_role="other",
        decision=REFINE_MEDIUM,
        reason="single-small-family",
        inferred_families=families,
        instruments=instruments,
    )


validate_family_coverage()

"""Fail-closed MuScriptor track classification and role-MIDI construction."""

from __future__ import annotations

import io
import hashlib
import re
import unicodedata
from dataclasses import dataclass, replace
from pathlib import Path

import mido

from symbolic_recreation.errors import ReceiptValidationError, RunnerError
from symbolic_recreation.receipt import inspect_multitrack_midi

ROLE_ORDER = ("drums", "bass", "accompaniment", "lead")
CLASSIFIER_NAME = "musicue-midi-role-classifier"
CLASSIFIER_VERSION = "2.0.0"
ROLE_LABELS = {
    "drums": "Drums",
    "bass": "Bass",
    "accompaniment": "Accompaniment",
    "lead": "Vocals / lead",
}

_WORD = re.compile(r"[a-z0-9]+")
_DRUM_WORDS = frozenset(
    {
        "drum",
        "drums",
        "percussion",
        "kit",
        "kick",
        "snare",
        "hihat",
        "cymbal",
        "toms",
    }
)
_BASS_WORDS = frozenset({"bass", "contrabass"})
_LEAD_WORDS = frozenset(
    {"vocal", "vocals", "voice", "singer", "melody", "lead", "soloist"}
)
_ACCOMPANIMENT_WORDS = frozenset(
    {
        "accompaniment",
        "backing",
        "rhythm",
        "chord",
        "chords",
        "harmony",
        "piano",
        "keyboard",
        "keys",
        "guitar",
        "organ",
        "strings",
        "pad",
        "arpeggio",
        "orchestra",
    }
)


@dataclass(frozen=True)
class TrackClassification:
    index: int
    name: str
    note_count: int
    channels: tuple[int, ...]
    programs: tuple[int, ...]
    candidates: tuple[str, ...]
    assigned_role: str | None
    evidence: tuple[str, ...]

    def as_receipt_data(self) -> dict[str, object]:
        return {
            "index": self.index,
            "name": self.name,
            "note_count": self.note_count,
            "channels": list(self.channels),
            "programs": list(self.programs),
            "candidates": list(self.candidates),
            "assigned_role": self.assigned_role,
            "evidence": list(self.evidence),
        }


@dataclass(frozen=True)
class MidiClassification:
    midi: mido.MidiFile
    tracks: tuple[TrackClassification, ...]
    roles: tuple[str, ...]
    review_reason: str | None

    @property
    def safe(self) -> bool:
        return self.review_reason is None


def _normalized_words(name: str) -> set[str]:
    normalized = unicodedata.normalize("NFKC", name).casefold()
    return set(_WORD.findall(normalized))


def _explicit_name_roles(words: set[str]) -> tuple[set[str], list[str]]:
    roles: set[str] = set()
    evidence: list[str] = []
    if words & _DRUM_WORDS:
        roles.add("drums")
        evidence.append("track name identifies drums/percussion")
    if words & _BASS_WORDS and not ({"bass", "drum"} <= words):
        roles.add("bass")
        evidence.append("track name identifies bass")
    if words & _LEAD_WORDS:
        roles.add("lead")
        evidence.append("track name identifies vocals/lead")
    if words & _ACCOMPANIMENT_WORDS:
        roles.add("accompaniment")
        evidence.append("track name identifies accompaniment")

    # "Lead guitar" and similar names intentionally mean lead, not two roles.
    if "lead" in words and "accompaniment" in roles:
        roles.discard("accompaniment")
        evidence = [item for item in evidence if item != "track name identifies accompaniment"]
    # A named bass drum is percussion, not a pitched bass part.
    if "bass" in words and "drum" in words:
        roles.discard("bass")
    # "Bass guitar" is a bass role despite the generic guitar accompaniment hint.
    if "bass" in roles and "guitar" in words:
        roles.discard("accompaniment")
        evidence = [item for item in evidence if item != "track name identifies accompaniment"]
    return roles, evidence


def _program_role(programs: set[int]) -> tuple[str | None, str | None]:
    if not programs:
        return None, None
    if all(32 <= program <= 39 for program in programs):
        return "bass", "General MIDI bass program"
    if all(80 <= program <= 87 for program in programs):
        return "lead", "General MIDI synth-lead program"
    if all(
        (0 <= program <= 31)
        or (40 <= program <= 55)
        or (88 <= program <= 95)
        or (112 <= program <= 119)
        for program in programs
    ):
        return "accompaniment", "General MIDI accompaniment-family program"
    return None, "General MIDI program is not role-specific"


def _manual_program_candidates(programs: set[int]) -> tuple[set[str], str | None]:
    """Return only roles a human may choose for known-but-ambiguous GM families.

    Brass, reed, pipe, synth-effects, and ethnic instruments can carry either a
    backing part or a melody. Treating them as one role automatically would be
    guesswork, while exposing both recorded choices gives review a strict,
    finite allowlist. Controller/sound-effect programs remain unreviewable.
    """
    if not programs:
        return set(), None
    if all(
        (56 <= program <= 79) or (96 <= program <= 111)
        for program in programs
    ):
        return {
            "accompaniment",
            "lead",
        }, "known General MIDI melodic family requires accompaniment/lead review"
    return set(), None


def classifier_source_sha256() -> str:
    """Bind decisions to the exact classifier source loaded by this process."""
    return hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


def _classify_track(index: int, track: mido.MidiTrack) -> TrackClassification | None:
    name = ""
    channels: set[int] = set()
    programs: set[int] = set()
    note_count = 0
    for message in track:
        if message.is_meta and message.type == "track_name" and not name:
            name = str(message.name).strip()
        if not message.is_meta and hasattr(message, "channel"):
            channel = int(message.channel)
            if message.type == "note_on" and int(message.velocity) > 0:
                note_count += 1
                channels.add(channel)
            elif message.type == "program_change":
                programs.add(int(message.program))

    if note_count == 0:
        return None

    words = _normalized_words(name)
    explicit_roles, evidence = _explicit_name_roles(words)
    candidates = set(explicit_roles)
    assigned_role: str | None = None

    has_drum_channel = 9 in channels
    has_pitched_channel = any(channel != 9 for channel in channels)
    if has_drum_channel:
        candidates.add("drums")
        evidence.append("MIDI channel 10 identifies percussion")
    if has_drum_channel and has_pitched_channel:
        evidence.append("track mixes percussion and pitched MIDI channels")
    elif has_drum_channel:
        if explicit_roles - {"drums"}:
            evidence.append("track name contradicts percussion channel")
        else:
            assigned_role = "drums"
    elif "drums" in explicit_roles:
        evidence.append("drum-named track is not on General MIDI percussion channel")

    effective_programs = set(programs)
    if has_pitched_channel and not effective_programs:
        effective_programs.add(0)
        evidence.append("no program change; General MIDI piano default applies")
    program_role, program_evidence = _program_role(effective_programs)
    manual_candidates: set[str] = set()
    if program_role:
        candidates.add(program_role)
        evidence.append(program_evidence or "General MIDI program evidence")
    elif program_evidence:
        evidence.append(program_evidence)
        manual_candidates, manual_evidence = _manual_program_candidates(effective_programs)
        candidates.update(manual_candidates)
        if manual_evidence:
            evidence.append(manual_evidence)
    unreviewable_program = (
        has_pitched_channel
        and program_role is None
        and not manual_candidates
    )

    if not has_drum_channel and "drums" not in explicit_roles:
        if len(explicit_roles) > 1:
            evidence.append("track name identifies multiple incompatible roles")
        elif explicit_roles:
            named_role = next(iter(explicit_roles))
            distinctive_program = program_role in {"bass", "lead"}
            if unreviewable_program:
                evidence.append(
                    "track name cannot override an unreviewable General MIDI program"
                )
            elif manual_candidates and named_role not in manual_candidates:
                evidence.append(
                    "track name contradicts the known General MIDI melodic family"
                )
            elif distinctive_program and program_role != named_role:
                evidence.append("track name contradicts a role-specific General MIDI program")
            else:
                assigned_role = named_role
        elif program_role:
            assigned_role = program_role

    if has_drum_channel and has_pitched_channel:
        assigned_role = None
    if has_drum_channel and explicit_roles - {"drums"}:
        assigned_role = None
    if "drums" in explicit_roles and not has_drum_channel:
        assigned_role = None
    # Manual review may choose musical function, but it cannot change General
    # MIDI channel semantics. Channel 10 is percussion; every other channel is
    # pitched. Never advertise a choice the renderer cannot reproduce faithfully.
    if has_drum_channel and has_pitched_channel:
        candidates = set()
    elif unreviewable_program:
        candidates = set()
    elif has_drum_channel:
        candidates.intersection_update({"drums"})
    elif manual_candidates:
        candidates.intersection_update(manual_candidates)
    else:
        candidates.discard("drums")
    if assigned_role is not None:
        candidates = {assigned_role}
    if not candidates:
        evidence.append("no explicit role evidence")

    return TrackClassification(
        index=index,
        name=name or f"Track {index}",
        note_count=note_count,
        channels=tuple(sorted(channels)),
        programs=tuple(sorted(programs)),
        candidates=tuple(role for role in ROLE_ORDER if role in candidates),
        assigned_role=assigned_role,
        evidence=tuple(evidence),
    )


def classify_midi(path: Path) -> MidiClassification:
    try:
        payload = path.read_bytes()
    except OSError as error:
        raise RunnerError(f"Could not read MIDI file: {error}") from error
    try:
        inspect_multitrack_midi(payload)
        midi = mido.MidiFile(file=io.BytesIO(payload), clip=False)
    except (OSError, EOFError, ValueError, ReceiptValidationError) as error:
        raise RunnerError(f"Input is not a valid type-1 MIDI: {error}") from error
    if midi.type != 1 or len(midi.tracks) < 2:
        raise RunnerError("Input must be a type-1 MIDI with a conductor track and musical tracks.")

    classified = tuple(
        item
        for index, track in enumerate(midi.tracks)
        if (item := _classify_track(index, track)) is not None
    )
    unsafe = [track for track in classified if track.assigned_role is None]
    role_set = {track.assigned_role for track in classified if track.assigned_role is not None}
    roles = tuple(role for role in ROLE_ORDER if role in role_set)

    review_reason: str | None = None
    if not classified:
        review_reason = "The MIDI contains no note-bearing musical tracks."
    elif unsafe:
        indexes = ", ".join(str(track.index) for track in unsafe)
        review_reason = f"Tracks {indexes} do not have one unambiguous musical role."
    elif not 2 <= len(roles) <= 6:
        review_reason = (
            f"The MIDI resolves to {len(roles)} meaningful roles; rendering requires 2 to 6."
        )

    return MidiClassification(
        midi=midi,
        tracks=classified,
        roles=roles,
        review_reason=review_reason,
    )


def apply_role_resolution(
    classification: MidiClassification,
    assignments: dict[int, str],
) -> MidiClassification:
    """Apply an exact human choice only to unresolved, allowlisted tracks."""
    if classification.safe:
        raise RunnerError("A role resolution cannot be applied to an unambiguous MIDI.")
    unresolved = {
        track.index: track for track in classification.tracks if track.assigned_role is None
    }
    if set(assignments) != set(unresolved):
        raise RunnerError("Role resolution must assign every and only unresolved track.")

    resolved_tracks: list[TrackClassification] = []
    for track in classification.tracks:
        if track.assigned_role is not None:
            resolved_tracks.append(track)
            continue
        role = assignments[track.index]
        if role not in track.candidates:
            raise RunnerError(
                f"Track {track.index} may only use a recorded candidate role; "
                f"allowed={list(track.candidates)}."
            )
        has_drum_channel = 9 in track.channels
        has_pitched_channel = any(channel != 9 for channel in track.channels)
        if has_drum_channel and has_pitched_channel:
            raise RunnerError(
                f"Track {track.index} mixes percussion and pitched channels and cannot "
                "be resolved as one role."
            )
        if role == "drums" and not has_drum_channel:
            raise RunnerError(
                f"Track {track.index} is not on General MIDI percussion channel 10."
            )
        if role != "drums" and has_drum_channel:
            raise RunnerError(
                f"Track {track.index} is on General MIDI percussion channel 10 and "
                f"cannot be resolved as {role}."
            )
        resolved_tracks.append(replace(
            track,
            candidates=(role,),
            assigned_role=role,
            evidence=track.evidence + (f"manual review selected {role} from recorded candidates",),
        ))

    role_set = {track.assigned_role for track in resolved_tracks}
    roles = tuple(role for role in ROLE_ORDER if role in role_set)
    if not 2 <= len(roles) <= 6:
        raise RunnerError(
            f"Resolved MIDI has {len(roles)} meaningful roles; rendering requires 2 to 6."
        )
    return MidiClassification(
        midi=classification.midi,
        tracks=tuple(resolved_tracks),
        roles=roles,
        review_reason=None,
    )


def build_role_midi(classification: MidiClassification, role: str) -> bytes:
    """Keep conductor/meta timing intact while removing every other role's notes."""
    if not classification.safe or role not in classification.roles:
        raise RunnerError(f"Cannot construct an unapproved role MIDI for {role!r}.")
    included = {
        track.index for track in classification.tracks if track.assigned_role == role
    }
    output = mido.MidiFile(
        type=1,
        ticks_per_beat=classification.midi.ticks_per_beat,
        clip=False,
        charset=classification.midi.charset,
    )
    for index, source_track in enumerate(classification.midi.tracks):
        target = mido.MidiTrack()
        deferred_ticks = 0
        for message in source_track:
            deferred_ticks += int(message.time)
            keep = index in included or message.is_meta or message.type == "sysex"
            if not keep:
                continue
            target.append(message.copy(time=deferred_ticks))
            deferred_ticks = 0
        if deferred_ticks:
            target.append(mido.MetaMessage("end_of_track", time=deferred_ticks))
        output.tracks.append(target)

    stream = io.BytesIO()
    output.save(file=stream)
    payload = stream.getvalue()
    inspect_multitrack_midi(payload)
    return payload

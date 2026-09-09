"""Command-line entry point for deterministic MIDI-to-role rendering."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from symbolic_recreation.errors import ClassificationReviewRequired, RunnerError
from symbolic_recreation.renderer import run_render


_SHA256 = re.compile(r"^[0-9a-f]{64}$")


def _sha256(value: str) -> str:
    if not _SHA256.fullmatch(value):
        raise argparse.ArgumentTypeError("must be a lowercase SHA-256 digest")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="musicue-render",
        description=(
            "Render a MuScriptor type-1 MIDI into newly synthesized, sample-aligned "
            "MusiCue role WAVs. Original source audio is never read or reused."
        ),
    )
    parser.add_argument("input_midi", type=Path, help="MuScriptor type-1 MIDI file")
    parser.add_argument("output_directory", type=Path, help="A new output directory")
    parser.add_argument(
        "--fluidsynth",
        type=Path,
        help="Pinned FluidSynth 2.6.0 executable (default: vendor installation)",
    )
    parser.add_argument(
        "--soundfont",
        type=Path,
        help="Pinned MuseScore_General.sf2 (default: vendor installation)",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=24.0,
        help="Exact output duration in seconds (default: 24)",
    )
    parser.add_argument(
        "--runner-provenance-sha256",
        type=_sha256,
        help="Stable hash of the verified transcription runner provenance",
    )
    parser.add_argument(
        "--classification-resolution",
        type=Path,
        help="Exact hash-bound manual role resolution created by MusiCue review tooling",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        receipt_path = run_render(
            args.input_midi,
            args.output_directory,
            fluidsynth_path=args.fluidsynth,
            soundfont_path=args.soundfont,
            duration_seconds=args.duration,
            runner_provenance_sha256=args.runner_provenance_sha256,
            classification_resolution_path=args.classification_resolution,
        )
    except ClassificationReviewRequired as error:
        print(f"review required: {error}", file=sys.stderr)
        return 3
    except RunnerError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("error: rendering interrupted; no partial audio was committed.", file=sys.stderr)
        return 130
    print(f"Created {len(list(receipt_path.parent.glob('*.wav')))} role WAVs")
    print(f"Created {receipt_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

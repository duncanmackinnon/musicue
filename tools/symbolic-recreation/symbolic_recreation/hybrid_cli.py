"""CLI for atomic Small/Medium hybrid symbolic transcription."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from symbolic_recreation.errors import (
    HYBRID_REFINEMENT_UNAVAILABLE_EXIT_CODE,
    HYBRID_REFINEMENT_UNAVAILABLE_MARKER,
    HybridRefinementUnavailableError,
    RunnerError,
)
from symbolic_recreation.hybrid_runner import (
    default_hybrid_stem,
    run_hybrid_transcription,
)
from symbolic_recreation.multipass_receipt import SOURCE_ROLES
from symbolic_recreation.percussion_rescue import OmnizartPercussionRescue
from symbolic_recreation.vocal_rescue import BasicPitchVocalRescue


def _stem(value: str) -> tuple[str, Path]:
    role, separator, raw_path = value.partition("=")
    if not separator or role not in SOURCE_ROLES or not raw_path.strip():
        raise argparse.ArgumentTypeError(
            "stem must be one of drums=PATH, bass=PATH, other=PATH, vocals=PATH"
        )
    return role, Path(raw_path)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="musicue-transcribe-hybrid",
        description=(
            "Transcribe every role with MuScriptor Small, refine drums and a "
            "single-family accompaniment with Medium, merge the selected events, "
            "and atomically write one auditable MIDI."
        ),
    )
    parser.add_argument("output_directory", type=Path, help="A new output directory")
    parser.add_argument(
        "--stem",
        action="append",
        required=True,
        type=_stem,
        metavar="ROLE=PATH",
        help="Aligned local analysis stem; repeat in drums/bass/other/vocals order",
    )
    parser.add_argument("--device", default="auto")
    parser.add_argument(
        "--small-dtype",
        choices=("float16", "float32", "bfloat16"),
        default="float32",
    )
    parser.add_argument(
        "--medium-dtype",
        choices=("float16", "float32", "bfloat16"),
        default="float16",
    )
    parser.add_argument("--small-beam-size", type=int, default=4)
    parser.add_argument("--medium-beam-size", type=int, default=4)
    parser.add_argument("--cfg-coef", type=float, default=1.0)
    parser.add_argument(
        "--percussion-rescue-python",
        type=Path,
        help=(
            "Opt in to the isolated, pinned Omnizart drums-only rescue by passing "
            "its exact Python executable"
        ),
    )
    parser.add_argument(
        "--vocal-rescue-python",
        type=Path,
        help=(
            "Opt in to the isolated, pinned Spotify Basic Pitch vocals-only "
            "rescue by passing its exact Python executable"
        ),
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    stems = [default_hybrid_stem(role, path) for role, path in args.stem]
    try:
        receipt_path = run_hybrid_transcription(
            stems,
            args.output_directory,
            requested_device=args.device,
            baseline_dtype=args.small_dtype,
            refinement_dtype=args.medium_dtype,
            baseline_beam_size=args.small_beam_size,
            refinement_beam_size=args.medium_beam_size,
            cfg_coef=args.cfg_coef,
            percussion_rescue_runner=(
                OmnizartPercussionRescue(args.percussion_rescue_python)
                if args.percussion_rescue_python is not None
                else None
            ),
            vocal_rescue_runner=(
                BasicPitchVocalRescue(args.vocal_rescue_python)
                if args.vocal_rescue_python is not None
                else None
            ),
        )
    except HybridRefinementUnavailableError as error:
        print(f"{HYBRID_REFINEMENT_UNAVAILABLE_MARKER}: {error}", file=sys.stderr)
        return HYBRID_REFINEMENT_UNAVAILABLE_EXIT_CODE
    except RunnerError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        print("error: transcription interrupted; no output was committed.", file=sys.stderr)
        return 130
    print(f"Created {receipt_path.parent / 'transcription.mid'}")
    print(f"Created {receipt_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

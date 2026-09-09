"""CLI for role-constrained source-assisted symbolic transcription."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from symbolic_recreation.backend import MODEL_VARIANTS
from symbolic_recreation.errors import RunnerError
from symbolic_recreation.multipass_receipt import SOURCE_ROLES
from symbolic_recreation.multipass_runner import (
    default_multipass_stem,
    run_multipass_transcription,
)


def _stem(value: str) -> tuple[str, Path]:
    role, separator, raw_path = value.partition("=")
    if not separator or role not in SOURCE_ROLES or not raw_path.strip():
        raise argparse.ArgumentTypeError(
            "stem must be one of drums=PATH, bass=PATH, other=PATH, vocals=PATH"
        )
    return role, Path(raw_path)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="musicue-transcribe-multipass",
        description=(
            "Transcribe aligned analysis stems with disjoint instrument constraints, "
            "merge their events, recover velocities, and atomically write one MIDI."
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
    parser.add_argument("--model", choices=MODEL_VARIANTS, default="small")
    parser.add_argument("--device", default="auto")
    parser.add_argument(
        "--dtype",
        choices=("float16", "float32", "bfloat16"),
        default="float32",
    )
    parser.add_argument("--beam-size", type=int, default=4)
    parser.add_argument("--cfg-coef", type=float, default=1.0)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    stems = [default_multipass_stem(role, path) for role, path in args.stem]
    try:
        receipt_path = run_multipass_transcription(
            stems,
            args.output_directory,
            model_variant=args.model,
            requested_device=args.device,
            dtype=args.dtype,
            beam_size=args.beam_size,
            cfg_coef=args.cfg_coef,
        )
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

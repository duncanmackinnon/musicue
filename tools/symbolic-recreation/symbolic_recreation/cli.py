"""Command-line entry point."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from symbolic_recreation.backend import MODEL_VARIANTS
from symbolic_recreation.errors import RunnerError
from symbolic_recreation.runner import run_transcription


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="musicue-transcribe",
        description=(
            "Run MuScriptor locally and atomically produce a multi-track MIDI plus a "
            "strict provenance receipt. Audio is never uploaded to a hosted demo."
        ),
    )
    parser.add_argument("input_audio", type=Path, help="Local WAV, MP3, FLAC, OGG, or M4A file")
    parser.add_argument("output_directory", type=Path, help="A new output directory")
    parser.add_argument(
        "--model",
        choices=MODEL_VARIANTS,
        default="small",
        help="MuScriptor variant (default: small)",
    )
    parser.add_argument(
        "--device",
        default="auto",
        help="auto, cpu, cuda, or cuda:<index> (auto prefers CUDA)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        receipt_path = run_transcription(
            args.input_audio,
            args.output_directory,
            model_variant=args.model,
            requested_device=args.device,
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


"""Deterministic Demucs wrapper used only by the local private-audio importer."""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import os
import random
import sys
from pathlib import Path

os.environ.setdefault("PYTORCH_NO_CUDA_MEMORY_CACHING", "1")

import numpy as np
import soundfile as sf
import torch
from demucs.apply import apply_model
from demucs.pretrained import get_model


ROLES = ("drums", "bass", "other", "vocals")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Separate one local recording for MusiCue")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--model", default="htdemucs_ft")
    parser.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    parser.add_argument("--segment", type=float, default=6.0)
    parser.add_argument("--overlap", type=float, default=0.25)
    parser.add_argument("--shifts", type=int, default=1)
    return parser.parse_args()


def selected_device(requested: str) -> str:
    if requested == "auto":
        return "cuda" if torch.cuda.is_available() else "cpu"
    if requested == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("CUDA was requested but is unavailable in this Python runtime")
    return requested


def main() -> int:
    args = parse_args()
    device = selected_device(args.device)
    random.seed(0)
    np.random.seed(0)
    torch.manual_seed(0)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(0)

    args.output.mkdir(parents=True, exist_ok=True)
    model = get_model(args.model)
    model.cpu()
    model.eval()
    missing = sorted(set(ROLES).difference(model.sources))
    if missing:
        raise RuntimeError(f"Demucs did not produce required stems: {', '.join(missing)}")

    waveform, sample_rate = sf.read(
        args.input,
        dtype="float32",
        always_2d=True,
    )
    if sample_rate != model.samplerate:
        raise RuntimeError(
            f"Input sample rate is {sample_rate}; expected {model.samplerate}"
        )
    if waveform.shape[1] != model.audio_channels:
        raise RuntimeError(
            f"Input has {waveform.shape[1]} channels; expected {model.audio_channels}"
        )
    mixture = torch.from_numpy(waveform.T.copy())
    reference = mixture.mean(0)
    reference_mean = reference.mean()
    reference_std = reference.std()
    if not torch.isfinite(reference_std) or reference_std <= 0:
        raise RuntimeError("Input audio is silent or invalid")
    normalized = (mixture - reference_mean) / reference_std
    sources = apply_model(
        model,
        normalized[None],
        device=device,
        shifts=args.shifts,
        split=True,
        overlap=args.overlap,
        progress=False,
        num_workers=0,
        segment=args.segment,
    )[0]
    sources = sources * reference_std + reference_mean
    separated = dict(zip(model.sources, sources, strict=True))

    for role in ROLES:
        waveform = separated[role].detach().cpu().numpy().T
        if waveform.ndim != 2 or waveform.shape[1] != 2:
            raise RuntimeError(f"{role} output is not stereo: {waveform.shape}")
        if not np.isfinite(waveform).all():
            raise RuntimeError(f"{role} output contains non-finite samples")
        sf.write(
            args.output / f"{role}.wav",
            waveform,
            model.samplerate,
            subtype="FLOAT",
        )

    metadata = {
        "device": device,
        "demucsVersion": importlib.metadata.version("demucs"),
        "torchVersion": torch.__version__,
        "sampleRate": model.samplerate,
    }
    print(f"MUSICUE_SEPARATOR_METADATA={json.dumps(metadata, separators=(',', ':'))}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except RuntimeError as error:
        message = str(error)
        print(message, file=sys.stderr)
        if "out of memory" in message.lower() or "cuda" in message.lower():
            raise SystemExit(42)
        raise

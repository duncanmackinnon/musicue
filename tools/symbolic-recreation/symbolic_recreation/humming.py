"""Rebuild the melody from pitch events; never mix analysis audio into a render."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import tempfile
from pathlib import Path

import librosa
import numpy as np
import soundfile as sf
from scipy.ndimage import median_filter

SAMPLE_RATE = 44_100
FRAMES = SAMPLE_RATE * 24
VERSION = "musicue-hummed-arrangement-v1"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def melody_notes(samples: np.ndarray, sample_rate: int) -> list[dict]:
    mono = samples.mean(axis=1) if samples.ndim == 2 else samples
    analysis = librosa.resample(mono, orig_sr=sample_rate, target_sr=16_000)
    hop = 160
    f0, voiced, probability = librosa.pyin(
        analysis, sr=16_000, fmin=65.406, fmax=1046.503,
        frame_length=1024, hop_length=hop, resolution=0.2,
    )
    rms = librosa.feature.rms(y=analysis, frame_length=1024, hop_length=hop)[0]
    active = voiced & (probability >= 0.1) & (rms[:len(f0)] > max(0.001, np.max(rms) * 0.035))
    pitches = np.rint(librosa.hz_to_midi(np.nan_to_num(f0, nan=440.0))).astype(int)
    pitches = median_filter(pitches, size=9)
    pitches[~active] = -1
    notes = []
    start = 0
    for end in range(1, len(pitches) + 1):
        if end < len(pitches) and pitches[end] == pitches[start]:
            continue
        if pitches[start] >= 0 and (end - start) * hop / 16_000 >= 0.06:
            notes.append({"start": round(start * hop / 16_000, 4),
                          "end": min(24.0, round(end * hop / 16_000, 4)),
                          "pitch": int(pitches[start])})
        start = end
    if sum(note["end"] - note["start"] for note in notes) < 3:
        raise ValueError("Too little reliable melody for a recognizable hummed cue.")
    return notes


def synthesize_humming(notes: list[dict], *, frames: int = FRAMES) -> np.ndarray:
    output = np.zeros(frames, dtype=np.float64)
    for note in notes:
        start = max(0, round(note["start"] * SAMPLE_RATE))
        end = min(frames, round(note["end"] * SAMPLE_RATE))
        if end <= start:
            continue
        t = np.arange(end - start) / SAMPLE_RATE
        frequency = 440 * 2 ** ((note["pitch"] - 69) / 12)
        signal = np.zeros_like(t)
        # A fixed nasal vowel, shared by every song: no singer model or samples.
        for harmonic in range(1, min(24, int(6000 / frequency)) + 1):
            hz = harmonic * frequency
            formant = (1.8 * math.exp(-((hz - 280) / 180) ** 2)
                       + 0.35 * math.exp(-((hz - 1100) / 350) ** 2)
                       + 0.15 * math.exp(-((hz - 2200) / 500) ** 2))
            signal += (0.1 + formant) / harmonic * np.sin(2 * np.pi * hz * t)
        attack = np.minimum(1.0, t / 0.018)
        release = np.minimum(1.0, (len(t) / SAMPLE_RATE - t) / 0.035)
        output[start:end] += signal * attack * release
    return np.column_stack([output, output])


def mix_layers(layers: list[np.ndarray], roles: list[str]) -> tuple[list[np.ndarray], float]:
    targets = {"drums": -25, "bass": -24, "accompaniment": -23, "lead": -18}
    balanced = []
    for samples, role in zip(layers, roles):
        rms = float(np.sqrt(np.mean(samples ** 2)))
        if not np.isfinite(samples).all() or rms < 1e-8:
            raise ValueError(f"Silent or non-finite reconstructed {role} layer.")
        balanced.append(samples * min(10.0, 10 ** (targets[role] / 20) / rms))
    progressive = np.cumsum(np.stack(balanced), axis=0)
    peak = max(float(np.max(np.abs(progressive))), *(float(np.max(np.abs(s))) for s in balanced))
    full_rms = float(np.sqrt(np.mean(progressive[-1] ** 2)))
    gain = min(0.89 / peak, 10 ** (-16 / 20) / full_rms)
    return [samples * gain for samples in balanced], gain


def render_job(job: dict, output: Path) -> dict:
    output.mkdir(parents=True, exist_ok=False)
    source = Path(job["analysisPath"])
    if sha256(source) != job["analysisSha256"]:
        raise ValueError("Analysis stem changed before melody extraction.")
    samples, rate = sf.read(source, dtype="float64", always_2d=True)
    if rate != SAMPLE_RATE or samples.shape != (FRAMES, 2):
        raise ValueError("Analysis must be aligned 24-second stereo at 44.1 kHz.")
    notes = melody_notes(samples, rate)
    del samples
    note_path = output / "melody.json"
    note_path.write_text(json.dumps(notes, indent=2) + "\n", encoding="utf-8")
    layers, roles = [], []
    for stem in job["backing"]:
        file = Path(stem["sourcePath"])
        if sha256(file) != stem["sha256"]:
            raise ValueError("Reconstructed backing changed before rendering.")
        audio, rate = sf.read(file, dtype="float64", always_2d=True)
        if rate != SAMPLE_RATE or audio.shape != (FRAMES, 2) or stem["role"] == "lead":
            raise ValueError("Backing must contain aligned reconstructed instruments only.")
        layers.append(audio)
        roles.append(stem["role"])
    layers.append(synthesize_humming(notes))
    roles.append("lead")
    mixed, gain = mix_layers(layers, roles)
    outputs = []
    for index, (audio, role) in enumerate(zip(mixed, roles), start=1):
        file = output / f"{index:02d}-{role}.wav"
        sf.write(file, audio, SAMPLE_RATE, subtype="PCM_24")
        outputs.append({"slot": index, "role": role,
                        "label": {"lead": "Hummed melody", "accompaniment": "Instruments",
                                  "bass": "Bass", "drums": "Drums"}[role],
                        "fileName": file.name, "bytes": file.stat().st_size,
                        "sha256": sha256(file),
                        "rmsDbfs": 20 * math.log10(float(np.sqrt(np.mean(audio ** 2)))),
                        "peak": float(np.max(np.abs(audio)))})
    receipt = {"renderer": VERSION, "containsSourceAudio": False,
               "videoId": job["videoId"], "backingArtifactFingerprint": job["backingArtifactFingerprint"],
               "analysisSha256": job["analysisSha256"], "toolSha256": sha256(Path(__file__)),
               "librosaVersion": librosa.__version__, "commonGain": gain,
               "melodySha256": sha256(note_path), "noteCount": len(notes),
               "melodySeconds": sum(n["end"] - n["start"] for n in notes), "outputs": outputs}
    (output / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n", encoding="utf-8")
    return receipt


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jobs", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    jobs = json.loads(args.jobs.read_text(encoding="utf-8"))
    failures = []
    for job in jobs:
        destination = args.output / job["videoId"]
        if destination.exists():
            receipt_path = destination / "receipt.json"
            if not receipt_path.is_file():
                failures.append(job["videoId"])
                print(f"Incomplete render needs inspection: {destination}", flush=True)
                continue
            receipt = json.loads(receipt_path.read_text(encoding="utf-8"))
            current = (receipt["backingArtifactFingerprint"] == job["backingArtifactFingerprint"]
                       and receipt["analysisSha256"] == job["analysisSha256"]
                       and receipt["toolSha256"] == sha256(Path(__file__))
                       and all(sha256(destination / item["fileName"]) == item["sha256"] for item in receipt["outputs"]))
            if current:
                print(f"Verified existing render: {job['videoId']}", flush=True)
                continue
            failures.append(job["videoId"])
            print(f"Stale render needs inspection: {destination}", flush=True)
            continue
        staging = Path(tempfile.mkdtemp(prefix=f".{job['videoId']}-", dir=args.output))
        try:
            receipt = render_job(job, staging / "render")
            os.replace(staging / "render", destination)
            print(f"Rendered {job['videoId']}: {receipt['noteCount']} hummed notes, {receipt['melodySeconds']:.1f}s melody", flush=True)
        except Exception as error:
            failures.append(job["videoId"])
            print(f"Failed {job['videoId']}: {error}", flush=True)
        finally:
            shutil.rmtree(staging)
    if failures:
        raise SystemExit(f"Failed renders: {', '.join(failures)}")


if __name__ == "__main__":
    main()

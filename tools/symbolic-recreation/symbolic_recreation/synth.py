"""Pinned FluidSynth invocation used by the deterministic renderer."""

from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from symbolic_recreation.errors import RunnerError
from symbolic_recreation.receipt import sha256_file

FLUIDSYNTH_VERSION = "2.6.0"
FLUIDSYNTH_ARCHIVE_SHA256 = (
    "817262deacaa748edb3af6731dffe1766b00146790becfccc949a9f701e76681"
)
SOUNDFONT_SHA256 = "ee51d2c4b1525e70f19a45909c4fd7a2e26d91d115fa89dbf5a6bc413d8b9bf3"
SOUNDFONT_NAME = "MuseScore_General.sf2"
SYNTH_BASE_GAIN = 0.2

_VERSION = re.compile(r"(?:runtime version|FluidSynth)\s+v?(\d+\.\d+\.\d+)", re.IGNORECASE)


@dataclass(frozen=True)
class SynthInfo:
    path: str
    version: str
    sha256: str


class PreparedSynth(Protocol):
    info: SynthInfo

    def render(
        self,
        midi_path: Path,
        soundfont_path: Path,
        output_path: Path,
        *,
        sample_rate: int,
        gain: float,
    ) -> None: ...


class SynthFactory(Protocol):
    def __call__(self, executable: Path) -> PreparedSynth: ...


def tool_directory() -> Path:
    return Path(__file__).resolve().parent.parent


def default_fluidsynth_path() -> Path:
    vendor = tool_directory() / "vendor" / f"fluidsynth-{FLUIDSYNTH_VERSION}"
    preferred = vendor / "bin" / "fluidsynth.exe"
    if preferred.is_file():
        return preferred
    matches = sorted(vendor.glob("**/fluidsynth.exe"))
    return matches[0] if len(matches) == 1 else preferred


def default_soundfont_path() -> Path:
    return tool_directory() / "vendor" / "soundfonts" / SOUNDFONT_NAME


class FluidSynth:
    def __init__(self, executable: Path, info: SynthInfo) -> None:
        self._executable = executable
        self.info = info

    @classmethod
    def prepare(cls, executable: Path) -> "FluidSynth":
        executable = executable.expanduser().resolve()
        if not executable.is_file():
            raise RunnerError(
                f"Pinned FluidSynth was not found at {executable}. Run setup-renderer.ps1 "
                "or pass --fluidsynth."
            )
        try:
            completed = subprocess.run(
                [str(executable), "--version"],
                check=False,
                capture_output=True,
                text=True,
                timeout=15,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise RunnerError(f"Could not run FluidSynth: {error}") from error
        version_output = f"{completed.stdout}\n{completed.stderr}"
        match = _VERSION.search(version_output)
        if completed.returncode != 0 or not match:
            raise RunnerError("Could not determine the FluidSynth version.")
        version = match.group(1)
        if version != FLUIDSYNTH_VERSION:
            raise RunnerError(
                f"FluidSynth {FLUIDSYNTH_VERSION} is required; found {version}. "
                "Rendering with another version would not be reproducible."
            )
        return cls(
            executable,
            SynthInfo(
                path=str(executable),
                version=version,
                sha256=sha256_file(executable),
            ),
        )

    def render(
        self,
        midi_path: Path,
        soundfont_path: Path,
        output_path: Path,
        *,
        sample_rate: int,
        gain: float,
    ) -> None:
        if output_path.exists():
            raise RunnerError(f"Refusing to overwrite synth output: {output_path}")
        command = [
            str(self._executable),
            "-n",
            "-i",
            "-q",
            "-F",
            str(output_path),
            "-T",
            "wav",
            "-O",
            "float",
            "-r",
            str(sample_rate),
            "-g",
            f"{gain:.8f}",
            "-R",
            "0",
            "-C",
            "0",
            "-o",
            "synth.cpu-cores=1",
            str(soundfont_path),
            str(midi_path),
        ]
        environment = os.environ.copy()
        environment.update({"LC_ALL": "C", "LANG": "C"})
        creation_flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        try:
            completed = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                timeout=600,
                env=environment,
                creationflags=creation_flags,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise RunnerError(f"FluidSynth rendering failed: {error}") from error
        if completed.returncode != 0:
            details = (completed.stderr or completed.stdout).strip()[-2000:]
            raise RunnerError(
                f"FluidSynth exited with code {completed.returncode}: {details or 'no details'}"
            )
        if not output_path.is_file() or output_path.stat().st_size < 45:
            raise RunnerError("FluidSynth did not create a valid WAV output.")

"""Lazy MuScriptor backend; imports heavyweight ML dependencies only when used."""

from __future__ import annotations

import importlib.metadata
import platform
from dataclasses import dataclass
from pathlib import Path
from collections.abc import Iterable
from typing import Protocol

from symbolic_recreation.errors import AccessRequirementError, RunnerError
from symbolic_recreation.receipt import MUSCRIPTOR_VERSION, sha256_file

MODEL_VARIANTS = ("small", "medium", "large")


@dataclass(frozen=True)
class ModelInfo:
    variant: str
    repository: str
    weights_sha256: str


@dataclass(frozen=True)
class DeviceInfo:
    requested: str
    resolved: str
    name: str
    cuda_available: bool
    cuda_runtime: str | None


@dataclass(frozen=True)
class ToolVersions:
    runner: str
    python: str
    muscriptor: str
    torch: str
    huggingface_hub: str


class PreparedBackend(Protocol):
    model_info: ModelInfo
    device_info: DeviceInfo
    tool_versions: ToolVersions

    def transcribe(self, input_audio: Path) -> bytes: ...


class BackendFactory(Protocol):
    def __call__(self, model_variant: str, requested_device: str) -> PreparedBackend: ...


class PreparedMultipassBackend(Protocol):
    model_info: ModelInfo
    device_info: DeviceInfo
    tool_versions: ToolVersions

    def transcribe_events(
        self,
        input_audio: Path,
        *,
        instruments: list[str],
        beam_size: int,
        cfg_coef: float,
    ) -> list[object]: ...

    def detect_beat_grid(self, input_audio: Path) -> object | None: ...

    def events_to_midi(self, events: Iterable[object], beat_grid: object | None) -> bytes: ...

    def close(self) -> None: ...


class MultipassBackendFactory(Protocol):
    def __call__(
        self,
        model_variant: str,
        requested_device: str,
        dtype: str,
    ) -> PreparedMultipassBackend: ...


def _access_message(repository: str) -> str:
    return (
        f"MuScriptor model access is not ready for {repository}.\n"
        f"1. Open https://huggingface.co/{repository}, sign in, and accept the model terms.\n"
        "2. From the MusiCue repository, authenticate with: pnpm symbolic:auth\n"
        "   Alternatively, set HF_TOKEN to a Hugging Face read token.\n"
        "No MIDI or receipt was written."
    )


class MuScriptorBackend:
    def __init__(
        self,
        model: object,
        model_info: ModelInfo,
        device_info: DeviceInfo,
        tool_versions: ToolVersions,
    ) -> None:
        self._model = model
        self.model_info = model_info
        self.device_info = device_info
        self.tool_versions = tool_versions

    @classmethod
    def prepare(
        cls,
        model_variant: str,
        requested_device: str,
        dtype: str | None = None,
    ) -> "MuScriptorBackend":
        if model_variant not in MODEL_VARIANTS:
            raise RunnerError(f"Unsupported MuScriptor model: {model_variant!r}.")

        try:
            import torch
            from muscriptor import TranscriptionModel
            from muscriptor.utils.download import ModelDownloadError, download_if_necessary
        except ImportError as error:
            raise RunnerError(
                "The pinned MuScriptor environment is not installed. Run this tool through "
                "run.ps1 or run 'uv sync' in tools/symbolic-recreation."
            ) from error

        installed_version = importlib.metadata.version("muscriptor")
        if installed_version != MUSCRIPTOR_VERSION:
            raise RunnerError(
                f"Expected muscriptor {MUSCRIPTOR_VERSION}, found {installed_version}. "
                "Run 'uv sync' to restore the pinned environment."
            )

        cuda_available = bool(torch.cuda.is_available())
        if requested_device == "auto":
            resolved_device = f"cuda:{torch.cuda.current_device()}" if cuda_available else "cpu"
        else:
            resolved_device = requested_device

        if resolved_device == "cuda":
            resolved_device = "cuda:0"
        if resolved_device.startswith("cuda"):
            if not cuda_available:
                raise RunnerError(
                    "CUDA was requested but PyTorch cannot see a CUDA GPU. On Windows, run "
                    "this tool with run.ps1 so the CUDA 12.8 PyTorch build is used, then check "
                    "that the NVIDIA driver is current. No MIDI or receipt was written."
                )
            try:
                cuda_index = int(resolved_device.split(":", 1)[1])
                device_name = str(torch.cuda.get_device_name(cuda_index))
            except (IndexError, ValueError, AssertionError, RuntimeError) as error:
                raise RunnerError(f"Invalid or unavailable CUDA device: {resolved_device}.") from error
        elif resolved_device == "cpu":
            device_name = platform.processor() or "CPU"
        else:
            raise RunnerError("Device must be 'auto', 'cpu', 'cuda', or 'cuda:<index>'.")

        repository = f"MuScriptor/muscriptor-{model_variant}"
        source = f"hf://{repository}/model.safetensors"
        try:
            weights_path = Path(download_if_necessary(source))
        except ModelDownloadError as error:
            raise AccessRequirementError(_access_message(repository)) from error
        except Exception as error:
            status_code = getattr(getattr(error, "response", None), "status_code", None)
            if status_code in (401, 403):
                raise AccessRequirementError(_access_message(repository)) from error
            raise RunnerError(f"Could not obtain MuScriptor weights: {error}") from error

        weights_sha256 = sha256_file(weights_path)
        try:
            model = TranscriptionModel.load_model(
                model_variant,
                device=resolved_device,
                dtype=dtype,
            )
        except ModelDownloadError as error:
            raise AccessRequirementError(_access_message(repository)) from error
        except Exception as error:
            status_code = getattr(getattr(error, "response", None), "status_code", None)
            if status_code in (401, 403):
                raise AccessRequirementError(_access_message(repository)) from error
            raise RunnerError(f"Could not load MuScriptor on {resolved_device}: {error}") from error

        from symbolic_recreation import __version__

        return cls(
            model=model,
            model_info=ModelInfo(
                variant=model_variant,
                repository=repository,
                weights_sha256=weights_sha256,
            ),
            device_info=DeviceInfo(
                requested=requested_device,
                resolved=resolved_device,
                name=device_name,
                cuda_available=cuda_available,
                cuda_runtime=str(torch.version.cuda) if torch.version.cuda else None,
            ),
            tool_versions=ToolVersions(
                runner=__version__,
                python=platform.python_version(),
                muscriptor=installed_version,
                torch=str(torch.__version__),
                huggingface_hub=importlib.metadata.version("huggingface-hub"),
            ),
        )

    def transcribe(self, input_audio: Path) -> bytes:
        try:
            return self._model.transcribe_to_midi(
                audio=input_audio,
                batch_size=1,
                prelude_forcing=True,
                detect_tempo="best-effort",
            )
        except Exception as error:
            raise RunnerError(f"MuScriptor transcription failed: {error}") from error

    def transcribe_events(
        self,
        input_audio: Path,
        *,
        instruments: list[str],
        beam_size: int,
        cfg_coef: float,
    ) -> list[object]:
        try:
            return list(
                self._model.transcribe(
                    audio=input_audio,
                    instruments=instruments,
                    use_sampling=False,
                    beam_size=beam_size,
                    cfg_coef=cfg_coef,
                    batch_size=1,
                    prelude_forcing=True,
                    no_eos_is_ok=True,
                )
            )
        except Exception as error:
            raise RunnerError(f"MuScriptor role transcription failed: {error}") from error

    def detect_beat_grid(self, input_audio: Path) -> object | None:
        try:
            return self._model.detect_beat_grid_for(input_audio, "best-effort")
        except Exception as error:
            raise RunnerError(f"MuScriptor tempo detection failed: {error}") from error

    def events_to_midi(
        self,
        events: Iterable[object],
        beat_grid: object | None,
    ) -> bytes:
        try:
            return self._model.events_to_midi_bytes(iter(events), beat_grid=beat_grid)
        except Exception as error:
            raise RunnerError(f"MuScriptor MIDI assembly failed: {error}") from error

    def close(self) -> None:
        """Drop model weights before another variant is loaded on a constrained GPU."""
        model = self._model
        self._model = None
        del model

        import gc

        gc.collect()
        try:
            import torch

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            # Cleanup must remain safe during interpreter or CUDA teardown.
            pass

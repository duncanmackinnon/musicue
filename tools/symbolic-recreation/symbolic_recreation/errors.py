"""Expected runner failures with messages suitable for the command line."""


class RunnerError(RuntimeError):
    """A recoverable, user-actionable transcription failure."""


class AccessRequirementError(RunnerError):
    """The gated MuScriptor weights are not authorized on this machine."""


class ReceiptValidationError(RunnerError):
    """A generated or loaded receipt violates the strict receipt contract."""


HYBRID_REFINEMENT_UNAVAILABLE_MARKER = "MUSICUE_HYBRID_REFINEMENT_UNAVAILABLE"
HYBRID_REFINEMENT_UNAVAILABLE_EXIT_CODE = 4


class HybridRefinementUnavailableError(RunnerError):
    """The optional Medium refinement stage failed without invalidating Small."""


class ClassificationReviewRequired(RunnerError):
    """A MIDI cannot be mapped to roles safely without a human decision."""

    def __init__(self, message: str, receipt_path: object) -> None:
        super().__init__(message)
        self.receipt_path = receipt_path

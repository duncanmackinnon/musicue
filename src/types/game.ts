export type AttemptMode = "DAILY" | "PRACTICE" | "PARTY";
export type AttemptStatus = "ACTIVE" | "SOLVED" | "FAILED";

export type InstrumentSlot = {
  slot: number;
  instrument: string;
  label: string;
};

export type ScoringRules = {
  base: number;
  extraStemPenalty: number;
  wrongGuessPenalty: number;
  defaultHintPenalty: number;
  minimumSolvedScore: number;
};

export type PublicPuzzle = {
  puzzleKey: string;
  puzzleNumber: number;
  dateKey: string;
  nextRolloverAt: string;
  durationSeconds: number;
  releaseYear?: number | null;
  youtubeViewCount?: string | null;
  slots: InstrumentSlot[];
  scoring: ScoringRules;
};

export type PublicGuess = {
  id: string;
  submittedText: string;
  correct: boolean;
  createdAt: string;
};

export type RevealedHint = {
  type: string;
  content: string;
  penalty: number;
};

export type MediaGrant = {
  slot: number;
  url: string;
  expiresAt: string;
};

export type AnswerDetails = {
  title: string;
  artist: string;
  album?: string | null;
  releaseYear?: number | null;
  youtubeViewCount?: string | null;
  genre: string;
  artworkUrl?: string | null;
  externalUrl?: string | null;
};

export type TerminalResult = {
  answer: AnswerDetails;
  score: number;
  stemsRevealed: number;
  wrongGuesses: number;
  hintsUsed: number;
  streak: number;
  percentile?: number | null;
  shareText: string;
};

export type AttemptSnapshot = {
  id: string;
  mode: AttemptMode;
  status: AttemptStatus;
  version: number;
  puzzle: PublicPuzzle;
  revealedCount: number;
  score: number;
  guesses: PublicGuess[];
  hints: RevealedHint[];
  media: MediaGrant[];
  result?: TerminalResult;
};

export type AttemptMutation = {
  requestId: string;
  expectedVersion: number;
};

export type SearchCandidate = {
  token: string;
  title: string;
  artist: string;
  display: string;
};

export type PublishIssue = {
  code: string;
  message: string;
  field?: string;
};

export type PublishValidationReport = {
  valid: boolean;
  checkedAt: string;
  issues: PublishIssue[];
};

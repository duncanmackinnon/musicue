import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { AttemptSnapshot } from "@/types/game";

import { ResultCard } from "./result-card";

const snapshot: AttemptSnapshot = {
  id: "attempt-1",
  mode: "DAILY",
  status: "SOLVED",
  version: 2,
  puzzle: {
    puzzleKey: "puzzle-1",
    puzzleNumber: 42,
    dateKey: "2026-08-05",
    nextRolloverAt: "2026-08-06T00:00:00.000Z",
    durationSeconds: 24,
    slots: [
      { slot: 1, instrument: "drums", label: "Drum kit" },
      { slot: 2, instrument: "bass", label: "Electric bass" },
    ],
    scoring: {
      base: 1000,
      extraStemPenalty: 125,
      wrongGuessPenalty: 50,
      defaultHintPenalty: 75,
      minimumSolvedScore: 100,
    },
  },
  revealedCount: 2,
  score: 875,
  guesses: [],
  hints: [],
  media: [],
  result: {
    answer: {
      title: "A Popular Song",
      artist: "Current Artist",
      releaseYear: 1998,
      youtubeViewCount: "123456789",
      genre: "Pop",
      externalUrl: "https://www.youtube.com/watch?v=example",
    },
    score: 875,
    stemsRevealed: 2,
    wrongGuesses: 0,
    hintsUsed: 0,
    streak: 3,
    percentile: null,
    shareText: "MusiCue Daily #42\n875 / 1000",
  },
};

afterEach(cleanup);

describe("ResultCard", () => {
  it("shows the release year and JSON-safe YouTube video view count", () => {
    render(<ResultCard snapshot={snapshot} />);

    const details = screen.getByLabelText("Song details");
    expect(within(details).getByText("Released")).toBeVisible();
    expect(within(details).getByText("1998")).toBeVisible();
    expect(within(details).getByText("YouTube video views")).toBeVisible();
    expect(within(details).getByText("123.5M")).toHaveAttribute(
      "title",
      "123,456,789 YouTube video views",
    );
  });

  it("omits unavailable song metadata without empty placeholders", () => {
    const answer = snapshot.result?.answer;
    render(
      <ResultCard
        snapshot={{
          ...snapshot,
          result: snapshot.result && {
            ...snapshot.result,
            answer: { ...answer!, releaseYear: null, youtubeViewCount: null },
          },
        }}
      />,
    );

    expect(screen.queryByLabelText("Song details")).not.toBeInTheDocument();
    expect(screen.queryByText("Released")).not.toBeInTheDocument();
    expect(screen.queryByText("YouTube video views")).not.toBeInTheDocument();
  });
});

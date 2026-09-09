export type DemoScore = {
  slug: string;
  tempo: number;
  stepBeats: number;
  melody: readonly (number | null)[];
  chordRoots: readonly number[];
  minor: boolean;
  timbreSeed: number;
};

export const DEMO_SCORES = [
  {
    slug: "ode-to-joy",
    tempo: 120,
    stepBeats: 1,
    melody: [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62, null],
    chordRoots: [48, 43, 45, 43],
    minor: false,
    timbreSeed: 11,
  },
  {
    slug: "greensleeves",
    tempo: 120,
    stepBeats: 1,
    melody: [57, 60, 62, 64, 65, 64, 62, 59, 55, 57, 59, 60, 57, 57, 56, 57],
    chordRoots: [45, 43, 48, 40],
    minor: true,
    timbreSeed: 23,
  },
  {
    slug: "frere-jacques",
    tempo: 120,
    stepBeats: 1,
    melody: [60, 62, 64, 60, 60, 62, 64, 60, 64, 65, 67, null, 64, 65, 67, null],
    chordRoots: [48, 48, 53, 48],
    minor: false,
    timbreSeed: 37,
  },
  {
    slug: "the-entertainer",
    tempo: 120,
    stepBeats: 0.5,
    melody: [63, 64, 60, 69, 67, 64, 60, null, 59, 60, 62, 64, 67, 64, 62, 60, 57, 60, 64, 69, 67, 64, 62, null],
    chordRoots: [48, 45, 50, 43, 48, 45],
    minor: false,
    timbreSeed: 41,
  },
  {
    slug: "twinkle-twinkle-little-star",
    tempo: 120,
    stepBeats: 1,
    melody: [60, 60, 67, 67, 69, 69, 67, null, 65, 65, 64, 64, 62, 62, 60, null],
    chordRoots: [48, 53, 48, 55],
    minor: false,
    timbreSeed: 53,
  },
] as const satisfies readonly DemoScore[];

export function getDemoScore(slug: string): DemoScore {
  const score = DEMO_SCORES.find((candidate) => candidate.slug === slug);
  if (!score) {
    throw new Error(`No demo score exists for ${slug}.`);
  }
  return score;
}


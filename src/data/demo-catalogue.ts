export type DemoDifficulty = "EASY" | "MEDIUM" | "HARD";

export type DemoSynthesisRole =
  | "percussion"
  | "bass"
  | "harmony"
  | "counter"
  | "melody";

export type DemoStem = {
  slot: number;
  instrument: string;
  label: string;
  synthesisRole: DemoSynthesisRole;
  fileName: string;
  storageKey: string;
};

export type DemoHint = {
  type: "ERA" | "ORIGIN" | "COMPOSER" | "FACT";
  content: string;
  penalty: number;
};

export type DemoRights = {
  status: "PUBLIC_DOMAIN";
  sourceUrl: string;
  sourceLabel: string;
  jurisdiction: string;
  arranger: string;
  rationale: string;
};

export type DemoPuzzle = {
  id: string;
  slug: string;
  title: string;
  artist: string;
  aliases: readonly string[];
  artistAliases: readonly string[];
  releaseYear: number;
  genre: string;
  difficulty: DemoDifficulty;
  durationSeconds: 24;
  demo: true;
  cover: {
    path: string;
    alt: string;
  };
  hints: readonly DemoHint[];
  rights: DemoRights;
  stems: readonly DemoStem[];
};

const stem = (
  puzzleSlug: string,
  slot: number,
  instrument: string,
  label: string,
  synthesisRole: DemoSynthesisRole,
): DemoStem => {
  const safeInstrument = instrument.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-");
  const fileName = `stem-${String(slot).padStart(2, "0")}-${safeInstrument}.wav`;
  return {
    slot,
    instrument,
    label,
    synthesisRole,
    fileName,
    storageKey: `demo/${puzzleSlug}/${fileName}`,
  };
};

const publicDomainRationale = (
  publication: string,
  arrangementDetail: string,
) =>
  `${publication} The underlying composition is in the public domain. ${arrangementDetail}`;

export const DEMO_PUZZLES = [
  {
    id: "demo-ode-joy",
    slug: "ode-to-joy",
    title: "Ode to Joy",
    artist: "Ludwig van Beethoven",
    aliases: ["Ode to Joy", "An die Freude"],
    artistAliases: ["Beethoven", "L. van Beethoven"],
    releaseYear: 1824,
    genre: "Classical",
    difficulty: "EASY",
    durationSeconds: 24,
    demo: true,
    cover: {
      path: "/demo/artwork/signal-01.svg",
      alt: "Abstract amber arcs rising through mint bars",
    },
    hints: [
      { type: "ERA", content: "Premiered in the 1820s.", penalty: 75 },
      {
        type: "FACT",
        content: "Its famous theme appears in a composer's ninth symphony.",
        penalty: 75,
      },
      {
        type: "COMPOSER",
        content: "The composer was born in Bonn.",
        penalty: 75,
      },
    ],
    rights: {
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://imslp.org/wiki/Symphony_No.9%2C_Op.125_(Beethoven%2C_Ludwig_van)",
      sourceLabel: "IMSLP: Symphony No. 9, Op. 125",
      jurisdiction: "Worldwide composition; freshly generated recording",
      arranger: "MusiCue deterministic demo generator",
      rationale: publicDomainRationale(
        "Beethoven's Ninth Symphony premiered in 1824.",
        "This recording is a new software-synthesized arrangement with no sampled recording or soundfont.",
      ),
    },
    stems: [
      stem("ode-to-joy", 1, "Percussion", "Clockwork pulse", "percussion"),
      stem("ode-to-joy", 2, "Bass Synth", "Low foundation", "bass"),
      stem("ode-to-joy", 3, "Glass Chords", "Chord bed", "harmony"),
      stem("ode-to-joy", 4, "Plucked Synth", "Counter line", "counter"),
      stem("ode-to-joy", 5, "Lead Synth", "Main melody", "melody"),
    ],
  },
  {
    id: "demo-greensleeves",
    slug: "greensleeves",
    title: "Greensleeves",
    artist: "Traditional English",
    aliases: ["Greensleeves", "Green Sleeves"],
    artistAliases: ["Traditional", "English traditional"],
    releaseYear: 1580,
    genre: "Folk",
    difficulty: "MEDIUM",
    durationSeconds: 24,
    demo: true,
    cover: {
      path: "/demo/artwork/signal-02.svg",
      alt: "Abstract green ribbons crossing a dark circular stage",
    },
    hints: [
      { type: "ERA", content: "Known in England by the late 1500s.", penalty: 75 },
      {
        type: "ORIGIN",
        content: "A traditional English melody.",
        penalty: 75,
      },
      {
        type: "FACT",
        content: "The title refers to a color and an item of clothing.",
        penalty: 75,
      },
    ],
    rights: {
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://imslp.org/wiki/Greensleeves_to_a_Ground_(Anonymous)",
      sourceLabel: "IMSLP: Greensleeves to a Ground (Anonymous)",
      jurisdiction: "Worldwide composition; freshly generated recording",
      arranger: "MusiCue deterministic demo generator",
      rationale: publicDomainRationale(
        "The melody was registered in England in 1580 and is traditional.",
        "This recording is a new software-synthesized arrangement with no sampled recording or soundfont.",
      ),
    },
    stems: [
      stem("greensleeves", 1, "Frame Drum", "Measured rhythm", "percussion"),
      stem("greensleeves", 2, "Soft Bass", "Low foundation", "bass"),
      stem("greensleeves", 3, "Organ", "Minor harmony", "harmony"),
      stem("greensleeves", 4, "Lute Synth", "Plucked counter line", "counter"),
      stem("greensleeves", 5, "Flute Synth", "Main melody", "melody"),
    ],
  },
  {
    id: "demo-frere-jacques",
    slug: "frere-jacques",
    title: "Frère Jacques",
    artist: "Traditional French",
    aliases: ["Frère Jacques", "Frere Jacques", "Brother John"],
    artistAliases: ["Traditional", "French traditional"],
    releaseYear: 1780,
    genre: "Traditional",
    difficulty: "EASY",
    durationSeconds: 24,
    demo: true,
    cover: {
      path: "/demo/artwork/signal-03.svg",
      alt: "Abstract cyan bell shapes echoing across a dark field",
    },
    hints: [
      { type: "ORIGIN", content: "A traditional French round.", penalty: 75 },
      {
        type: "FACT",
        content: "Its lyrics ask whether someone is sleeping.",
        penalty: 75,
      },
      {
        type: "FACT",
        content: "Often sung by multiple groups entering one after another.",
        penalty: 75,
      },
    ],
    rights: {
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://imslp.org/wiki/Fr%C3%A8re_Jacques_(Rameau%2C_Jean-Philippe)",
      sourceLabel: "IMSLP: Frère Jacques (historical source)",
      jurisdiction: "Worldwide composition; freshly generated recording",
      arranger: "MusiCue deterministic demo generator",
      rationale: publicDomainRationale(
        "The traditional round was printed by the eighteenth century.",
        "This recording is a new software-synthesized arrangement with no sampled recording or soundfont.",
      ),
    },
    stems: [
      stem("frere-jacques", 1, "Bell Pulse", "Bell rhythm", "percussion"),
      stem("frere-jacques", 2, "Upright Bass Synth", "Low foundation", "bass"),
      stem("frere-jacques", 3, "Warm Keys", "Chord bed", "harmony"),
      stem("frere-jacques", 4, "Round Voice", "Canon response", "counter"),
      stem("frere-jacques", 5, "Music Box", "Main melody", "melody"),
    ],
  },
  {
    id: "demo-entertainer",
    slug: "the-entertainer",
    title: "The Entertainer",
    artist: "Scott Joplin",
    aliases: ["The Entertainer", "Entertainer"],
    artistAliases: ["Scott Joplin", "Joplin"],
    releaseYear: 1902,
    genre: "Ragtime",
    difficulty: "HARD",
    durationSeconds: 24,
    demo: true,
    cover: {
      path: "/demo/artwork/signal-04.svg",
      alt: "Abstract amber steps and syncopated mint squares",
    },
    hints: [
      { type: "ERA", content: "Published just after 1900.", penalty: 75 },
      { type: "ORIGIN", content: "An American ragtime work.", penalty: 75 },
      {
        type: "COMPOSER",
        content: "Its composer is known as the King of Ragtime.",
        penalty: 75,
      },
    ],
    rights: {
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://imslp.org/wiki/The_Entertainer_(Joplin%2C_Scott)",
      sourceLabel: "IMSLP: The Entertainer (Joplin)",
      jurisdiction: "Worldwide composition; freshly generated recording",
      arranger: "MusiCue deterministic demo generator",
      rationale: publicDomainRationale(
        "Scott Joplin published the rag in 1902.",
        "This recording is a new software-synthesized arrangement with no sampled recording or soundfont.",
      ),
    },
    stems: [
      stem("the-entertainer", 1, "Brush Kit", "Syncopated rhythm", "percussion"),
      stem("the-entertainer", 2, "Tuba Synth", "Stride bass", "bass"),
      stem("the-entertainer", 3, "Piano Chords", "Ragtime harmony", "harmony"),
      stem("the-entertainer", 4, "Marimba", "Syncopated counter line", "counter"),
      stem("the-entertainer", 5, "Honky-tonk Lead", "Main melody", "melody"),
    ],
  },
  {
    id: "demo-twinkle",
    slug: "twinkle-twinkle-little-star",
    title: "Twinkle, Twinkle, Little Star",
    artist: "Traditional French",
    aliases: [
      "Twinkle Twinkle Little Star",
      "Twinkle, Twinkle, Little Star",
      "Ah vous dirai-je maman",
    ],
    artistAliases: ["Traditional", "French traditional"],
    releaseYear: 1761,
    genre: "Traditional",
    difficulty: "EASY",
    durationSeconds: 24,
    demo: true,
    cover: {
      path: "/demo/artwork/signal-05.svg",
      alt: "Abstract cyan and amber stars orbiting a mint signal ring",
    },
    hints: [
      {
        type: "ORIGIN",
        content: "Its tune began as an eighteenth-century French melody.",
        penalty: 75,
      },
      {
        type: "FACT",
        content: "The English lyrics address something seen at night.",
        penalty: 75,
      },
      {
        type: "FACT",
        content: "The same tune is used for several alphabet and nursery songs.",
        penalty: 75,
      },
    ],
    rights: {
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://imslp.org/wiki/Ah!_vous_diraije%2C_Maman_(Mozart%2C_Wolfgang_Amadeus)",
      sourceLabel: "IMSLP: Mozart variations on Ah! vous dirai-je, maman",
      jurisdiction: "Worldwide composition; freshly generated recording",
      arranger: "MusiCue deterministic demo generator",
      rationale: publicDomainRationale(
        "The French melody was published in the eighteenth century.",
        "This recording is a new software-synthesized arrangement with no sampled recording or soundfont.",
      ),
    },
    stems: [
      stem("twinkle-twinkle-little-star", 1, "Star Pulse", "Gentle rhythm", "percussion"),
      stem("twinkle-twinkle-little-star", 2, "Sub Bass", "Low foundation", "bass"),
      stem("twinkle-twinkle-little-star", 3, "Celestial Pad", "Chord bed", "harmony"),
      stem("twinkle-twinkle-little-star", 4, "Chime Synth", "Sparkling counter line", "counter"),
      stem("twinkle-twinkle-little-star", 5, "Bell Lead", "Main melody", "melody"),
    ],
  },
] as const satisfies readonly DemoPuzzle[];

export function getDemoPuzzle(slug: string): DemoPuzzle | undefined {
  return DEMO_PUZZLES.find((puzzle) => puzzle.slug === slug);
}

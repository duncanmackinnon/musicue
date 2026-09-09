/**
 * Local-only catalogue metadata for a private personal library.
 *
 * Nothing in this module grants permission to arrange, record, stream, or
 * publish these compositions. The private importer reads the official video's
 * public metadata through YouTube Data API v3 at seed time, validates its
 * song/channel association, and stores only that live response. No view count
 * is hard-coded in this catalogue.
 */

export type PrivateLibraryDifficulty = "EASY" | "MEDIUM" | "HARD";

export type PrivateLibraryHint = {
  position: 1 | 2 | 3;
  type: "ERA" | "ORIGIN" | "FACT";
  content: string;
  penalty: 75;
};

export type PrivateLibraryStem = {
  slot: 1 | 2 | 3 | 4 | 5 | 6;
  instrument: string;
  label: string;
};

export type PrivateLibraryRights = {
  status: "INTERNAL_TESTING";
  visibility: "PRIVATE";
  publicationAllowed: false;
  evidence: null;
  rationale: string;
};

type FourToSixStems = readonly [
  PrivateLibraryStem,
  PrivateLibraryStem,
  PrivateLibraryStem,
  PrivateLibraryStem,
  PrivateLibraryStem?,
  PrivateLibraryStem?,
];

export type PrivateLibrarySong = {
  id: `private-${string}`;
  slug: string;
  title: string;
  artist: string;
  aliases: readonly [string, ...string[]];
  artistAliases: readonly string[];
  album: string;
  releaseYear: number;
  releaseYearEvidenceUrl: `https://${string}`;
  decade: `${number}s`;
  genres: readonly [string, ...string[]];
  difficulty: PrivateLibraryDifficulty;
  catalogueStatus: "PRIVATE";
  rights: PrivateLibraryRights;
  youtubeVideoId: string;
  officialVideoUrl: `https://www.youtube.com/watch?v=${string}`;
  hints: readonly [PrivateLibraryHint, PrivateLibraryHint, PrivateLibraryHint];
  stems: FourToSixStems;
};

const INTERNAL_TESTING_RIGHTS = {
  status: "INTERNAL_TESTING",
  visibility: "PRIVATE",
  publicationAllowed: false,
  evidence: null,
  rationale:
    "Private local personal-library entry. No composition, public-distribution, or streaming rights are claimed.",
} as const satisfies PrivateLibraryRights;

export const PRIVATE_LIBRARY_SONGS = [
  {
    id: "private-blinding-lights",
    slug: "blinding-lights",
    title: "Blinding Lights",
    artist: "The Weeknd",
    aliases: ["Blinding Lights"],
    artistAliases: ["Weeknd", "Abel Tesfaye"],
    album: "After Hours",
    releaseYear: 2019,
    releaseYearEvidenceUrl: "https://www.youtube.com/watch?v=J7p4bzqLvCw",
    decade: "2010s",
    genres: ["Synth-pop", "New wave"],
    difficulty: "EASY",
    catalogueStatus: "PRIVATE",
    rights: INTERNAL_TESTING_RIGHTS,
    youtubeVideoId: "4NRXx6U8ABQ",
    officialVideoUrl: "https://www.youtube.com/watch?v=4NRXx6U8ABQ",
    hints: [
      {
        position: 1,
        type: "ERA",
        content: "A late-2010s synth-pop hit built around an unmistakable 1980s-style pulse.",
        penalty: 75,
      },
      {
        position: 2,
        type: "FACT",
        content: "Its video follows a red-suited character through a neon-soaked Las Vegas night.",
        penalty: 75,
      },
      {
        position: 3,
        type: "FACT",
        content: "The performer headlined the Super Bowl halftime show in 2021.",
        penalty: 75,
      },
    ],
    stems: [
      { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
      { slot: 2, instrument: "Bass", label: "Separated bass line" },
      { slot: 3, instrument: "Accompaniment", label: "Keys, guitars and remaining instruments" },
      { slot: 4, instrument: "Vocals", label: "Lead and backing vocals" },
    ],
  },
  {
    id: "private-shape-of-you",
    slug: "shape-of-you",
    title: "Shape of You",
    artist: "Ed Sheeran",
    aliases: ["Shape of You"],
    artistAliases: [],
    album: "÷",
    releaseYear: 2017,
    releaseYearEvidenceUrl: "https://www.edsheeran.com/music/571",
    decade: "2010s",
    genres: ["Pop", "Dancehall-pop"],
    difficulty: "EASY",
    catalogueStatus: "PRIVATE",
    rights: INTERNAL_TESTING_RIGHTS,
    youtubeVideoId: "JGwWNGJdvx8",
    officialVideoUrl: "https://www.youtube.com/watch?v=JGwWNGJdvx8",
    hints: [
      {
        position: 1,
        type: "ERA",
        content: "A 2017 pop hit rides a dancehall-influenced beat and a plucked, marimba-like hook.",
        penalty: 75,
      },
      {
        position: 2,
        type: "FACT",
        content: "Its video centers on boxing training before ending with an oversized opponent.",
        penalty: 75,
      },
      {
        position: 3,
        type: "FACT",
        content: "The English singer-songwriter released another single about a hilltop castle on the same day.",
        penalty: 75,
      },
    ],
    stems: [
      { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
      { slot: 2, instrument: "Bass", label: "Separated bass line" },
      { slot: 3, instrument: "Accompaniment", label: "Keys, guitars and remaining instruments" },
      { slot: 4, instrument: "Vocals", label: "Lead and backing vocals" },
    ],
  },
  {
    id: "private-uptown-funk",
    slug: "uptown-funk",
    title: "Uptown Funk",
    artist: "Mark Ronson feat. Bruno Mars",
    aliases: ["Uptown Funk"],
    artistAliases: ["Mark Ronson", "Mark Ronson ft Bruno Mars", "Bruno Mars"],
    album: "Uptown Special",
    releaseYear: 2014,
    releaseYearEvidenceUrl: "https://www.youtube.com/watch?v=OPf0YbXqDm0",
    decade: "2010s",
    genres: ["Funk-pop", "Boogie"],
    difficulty: "EASY",
    catalogueStatus: "PRIVATE",
    rights: INTERNAL_TESTING_RIGHTS,
    youtubeVideoId: "OPf0YbXqDm0",
    officialVideoUrl: "https://www.youtube.com/watch?v=OPf0YbXqDm0",
    hints: [
      {
        position: 1,
        type: "ERA",
        content: "A 2014 funk-pop track channels 1980s boogie with brass stabs and call-and-response energy.",
        penalty: 75,
      },
      {
        position: 2,
        type: "FACT",
        content: "Its video moves through city streets, a barbershop and synchronized dance scenes.",
        penalty: 75,
      },
      {
        position: 3,
        type: "FACT",
        content: "The lead artist is an English producer; the featured vocalist has appeared in two Super Bowl halftime shows.",
        penalty: 75,
      },
    ],
    stems: [
      { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
      { slot: 2, instrument: "Bass", label: "Separated bass line" },
      { slot: 3, instrument: "Accompaniment", label: "Keys, guitars and remaining instruments" },
      { slot: 4, instrument: "Vocals", label: "Lead and backing vocals" },
    ],
  },
  {
    id: "private-bad-guy",
    slug: "bad-guy",
    title: "bad guy",
    artist: "Billie Eilish",
    aliases: ["bad guy"],
    artistAliases: [],
    album: "WHEN WE ALL FALL ASLEEP, WHERE DO WE GO?",
    releaseYear: 2019,
    releaseYearEvidenceUrl: "https://www.youtube.com/watch?v=DyDfgMOUjCI",
    decade: "2010s",
    genres: ["Electropop", "Alternative pop"],
    difficulty: "EASY",
    catalogueStatus: "PRIVATE",
    rights: INTERNAL_TESTING_RIGHTS,
    youtubeVideoId: "DyDfgMOUjCI",
    officialVideoUrl: "https://www.youtube.com/watch?v=DyDfgMOUjCI",
    hints: [
      {
        position: 1,
        type: "ERA",
        content: "A minimalist 2019 electropop hit pairs dry percussion with a huge sub-bass hook.",
        penalty: 75,
      },
      {
        position: 2,
        type: "FACT",
        content: "The video uses bold primary-colour rooms, a nosebleed and surreal props.",
        penalty: 75,
      },
      {
        position: 3,
        type: "FACT",
        content: "It won both Record of the Year and Song of the Year at the 2020 Grammys.",
        penalty: 75,
      },
    ],
    stems: [
      { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
      { slot: 2, instrument: "Bass", label: "Separated bass line" },
      { slot: 3, instrument: "Accompaniment", label: "Keys, guitars and remaining instruments" },
      { slot: 4, instrument: "Vocals", label: "Lead and backing vocals" },
    ],
  },
  {
    id: "private-as-it-was",
    slug: "as-it-was",
    title: "As It Was",
    artist: "Harry Styles",
    aliases: ["As It Was"],
    artistAliases: [],
    album: "Harry's House",
    releaseYear: 2022,
    releaseYearEvidenceUrl: "https://www.youtube.com/watch?v=H5v3kku4y6Q",
    decade: "2020s",
    genres: ["Synth-pop", "New wave"],
    difficulty: "EASY",
    catalogueStatus: "PRIVATE",
    rights: INTERNAL_TESTING_RIGHTS,
    youtubeVideoId: "H5v3kku4y6Q",
    officialVideoUrl: "https://www.youtube.com/watch?v=H5v3kku4y6Q",
    hints: [
      {
        position: 1,
        type: "ERA",
        content: "A 2022 synth-pop single runs on a bright bell motif and a brisk drum-machine pulse.",
        penalty: 75,
      },
      {
        position: 2,
        type: "FACT",
        content: "Its video places two dancers in red and blue on a rotating platform.",
        penalty: 75,
      },
      {
        position: 3,
        type: "ORIGIN",
        content: "The singer first became famous in a five-member British-Irish boy band.",
        penalty: 75,
      },
    ],
    stems: [
      { slot: 1, instrument: "Drums", label: "Separated drums and percussion" },
      { slot: 2, instrument: "Bass", label: "Separated bass line" },
      { slot: 3, instrument: "Accompaniment", label: "Keys, guitars and remaining instruments" },
      { slot: 4, instrument: "Vocals", label: "Lead and backing vocals" },
    ],
  },
] as const satisfies readonly PrivateLibrarySong[];

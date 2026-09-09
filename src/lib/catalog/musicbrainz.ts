import { z } from "zod";

const MUSICBRAINZ_RECORDING_SEARCH_URL =
  "https://musicbrainz.org/ws/2/recording";
const DEFAULT_RESULT_LIMIT = 10;
const DEFAULT_TIMEOUT_MS = 10_000;

const mbidSchema = z.string().uuid();
const scoreSchema = z.union([
  z.number().int().min(0).max(100),
  z.string().regex(/^\d{1,3}$/u).transform(Number),
]).refine((score) => score >= 0 && score <= 100);
const partialDateSchema = z.string().regex(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/u);

const artistCreditSchema = z.object({
  name: z.string().min(1).optional(),
  joinphrase: z.string().optional(),
  artist: z.object({
    id: mbidSchema,
    name: z.string().min(1),
  }),
});

const recordingSchema = z.object({
  id: mbidSchema,
  score: scoreSchema,
  title: z.string().min(1),
  length: z.number().int().nonnegative().nullable().optional(),
  "first-release-date": z.union([partialDateSchema, z.literal("")]).optional(),
  "artist-credit": z.array(artistCreditSchema).min(1),
});

/**
 * MusicBrainz may add fields to its search response. Zod objects strip those
 * fields, and only this allowlisted shape is ever mapped into application data.
 */
const recordingSearchResponseSchema = z.object({
  created: z.string().datetime({ offset: true }),
  count: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  recordings: z.array(recordingSchema),
});

const recordingSearchInputSchema = z.object({
  title: z.string().trim().min(1).max(300),
  artist: z.string().trim().min(1).max(300),
  limit: z.number().int().min(1).max(100).default(DEFAULT_RESULT_LIMIT),
}).strict();

const meaningfulUserAgentPattern =
  /^[A-Za-z0-9][A-Za-z0-9._ -]*\/[A-Za-z0-9][A-Za-z0-9._+-]* \((?:https?:\/\/[^\s()]+|[^@\s()]+@[^@\s()]+\.[^@\s()]+)\)$/u;

export type MusicBrainzRecordingSearchInput = {
  /** An observed or reviewer-supplied canonical recording title. */
  title: string;
  /** An observed or reviewer-supplied canonical artist credit. */
  artist: string;
  limit?: number;
};

export type MusicBrainzRecordingCandidate = {
  mbid: string;
  title: string;
  artistCredit: string;
  firstReleaseDate: string | null;
  score: number;
  lengthMs: number | null;
};

export type MusicBrainzRecordingSearchResult = {
  query: {
    title: string;
    artist: string;
  };
  fetchedAt: Date;
  candidates: MusicBrainzRecordingCandidate[];
};

export type MusicBrainzRecordingSearchOptions = {
  /**
   * MusicBrainz requires an identifiable application/version and maintainer
   * contact, for example `MusiCue/0.1 (https://example.com/contact)`.
   */
  userAgent: string;
  fetcher?: typeof fetch;
  clock?: () => Date;
  timeoutMs?: number;
};

export type MusicBrainzErrorCode =
  | "INVALID_QUERY"
  | "INVALID_USER_AGENT"
  | "RATE_LIMITED"
  | "UPSTREAM_ERROR"
  | "INVALID_RESPONSE";

export class MusicBrainzError extends Error {
  constructor(
    public readonly code: MusicBrainzErrorCode,
    message: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "MusicBrainzError";
  }
}

function validatedUserAgent(value: string): string {
  if (
    typeof value !== "string"
    || value.length > 256
    || value !== value.trim()
    || !meaningfulUserAgentPattern.test(value)
  ) {
    throw new MusicBrainzError(
      "INVALID_USER_AGENT",
      "MusicBrainz requests require an application/version and a contact URL or email in the User-Agent.",
    );
  }
  return value;
}

function escapeLucenePhrase(value: string): string {
  return value.replace(
    /&&|\|\||\+|-|!|\(|\)|\{|\}|\[|\]|\^|"|~|\*|\?|:|\\|\//gu,
    "\\$&",
  );
}

function artistCredit(recording: z.infer<typeof recordingSchema>): string {
  return recording["artist-credit"]
    .map((credit) => `${credit.name ?? credit.artist.name}${credit.joinphrase ?? ""}`)
    .join("");
}

function retryAfterSeconds(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw || !/^\d+$/u.test(raw)) return undefined;
  const seconds = Number(raw);
  return Number.isSafeInteger(seconds) ? seconds : undefined;
}

/**
 * Searches MusicBrainz for recording candidates for later human review.
 *
 * This function performs exactly one request, preserves MusicBrainz ordering,
 * and deliberately does not select, infer, or accept a candidate. Callers are
 * responsible for serializing calls to respect MusicBrainz's rate limit.
 */
export async function searchMusicBrainzRecordings(
  input: MusicBrainzRecordingSearchInput,
  options: MusicBrainzRecordingSearchOptions,
): Promise<MusicBrainzRecordingSearchResult> {
  const parsedInput = recordingSearchInputSchema.safeParse(input);
  if (!parsedInput.success) {
    throw new MusicBrainzError(
      "INVALID_QUERY",
      "MusicBrainz recording searches require a title, an artist, and a limit from 1 to 100.",
    );
  }
  const userAgent = validatedUserAgent(options?.userAgent);
  const { title, artist, limit } = parsedInput.data;
  const url = new URL(MUSICBRAINZ_RECORDING_SEARCH_URL);
  url.searchParams.set(
    "query",
    `recording:"${escapeLucenePhrase(title)}" AND artist:"${escapeLucenePhrase(artist)}"`,
  );
  url.searchParams.set("fmt", "json");
  url.searchParams.set("limit", String(limit));

  let response: Response;
  try {
    response = await (options.fetcher ?? fetch)(url, {
      cache: "no-store",
      headers: {
        accept: "application/json",
        "user-agent": userAgent,
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    throw new MusicBrainzError(
      "UPSTREAM_ERROR",
      "MusicBrainz could not complete the recording search.",
    );
  }

  if (response.status === 429 || response.status === 503) {
    throw new MusicBrainzError(
      "RATE_LIMITED",
      "MusicBrainz is throttling requests; retry after the indicated delay.",
      response.status,
      retryAfterSeconds(response),
    );
  }
  if (!response.ok) {
    throw new MusicBrainzError(
      "UPSTREAM_ERROR",
      "MusicBrainz could not complete the recording search.",
      response.status,
    );
  }

  const raw = await response.json().catch(() => undefined);
  const parsed = recordingSearchResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new MusicBrainzError(
      "INVALID_RESPONSE",
      "MusicBrainz returned an invalid recording-search response.",
    );
  }

  return {
    query: { title, artist },
    fetchedAt: (options.clock ?? (() => new Date()))(),
    candidates: parsed.data.recordings.map((recording) => ({
      mbid: recording.id,
      title: recording.title,
      artistCredit: artistCredit(recording),
      firstReleaseDate: recording["first-release-date"] || null,
      score: recording.score,
      lengthMs: recording.length ?? null,
    })),
  };
}

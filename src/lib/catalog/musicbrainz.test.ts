import { describe, expect, it, vi } from "vitest";

import {
  MusicBrainzError,
  searchMusicBrainzRecordings,
} from "@/lib/catalog/musicbrainz";

const userAgent = "MusiCue/0.1 (https://musicue.example/contact)";
const fetchedAt = new Date("2026-08-09T15:30:00.000Z");

function searchResponse(recordings: unknown[]) {
  return {
    created: "2026-08-09T15:29:59.000Z",
    count: recordings.length,
    offset: 0,
    recordings,
    ignoredTopLevelField: "must not escape the allowlist",
  };
}

function recording(overrides: Record<string, unknown> = {}) {
  return {
    id: "026fa041-3917-4c73-9079-ed16e36f20f8",
    score: 100,
    title: "Blow Your Mind (Mwah)",
    length: 178_000,
    "first-release-date": "2016-08-26",
    "artist-credit": [{
      artist: {
        id: "6f1a58bf-9b1b-49cf-a44a-6cefad7ae04f",
        name: "Dua Lipa",
        "sort-name": "Lipa, Dua",
      },
      ignoredCreditField: true,
    }],
    releases: [{ title: "Unreturned release data" }],
    ...overrides,
  };
}

describe("searchMusicBrainzRecordings", () => {
  it("returns only review candidates from one allowlisted recording search", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(
      searchResponse([recording()]),
    )));

    await expect(searchMusicBrainzRecordings({
      title: "  Blow Your Mind (Mwah)  ",
      artist: " Dua Lipa ",
    }, {
      userAgent,
      fetcher,
      clock: () => fetchedAt,
    })).resolves.toEqual({
      query: { title: "Blow Your Mind (Mwah)", artist: "Dua Lipa" },
      fetchedAt,
      candidates: [{
        mbid: "026fa041-3917-4c73-9079-ed16e36f20f8",
        title: "Blow Your Mind (Mwah)",
        artistCredit: "Dua Lipa",
        firstReleaseDate: "2016-08-26",
        score: 100,
        lengthMs: 178_000,
      }],
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
    const [request, init] = fetcher.mock.calls[0]!;
    const url = new URL(String(request));
    expect(url.origin + url.pathname).toBe("https://musicbrainz.org/ws/2/recording");
    expect(url.searchParams.get("query")).toBe(
      'recording:"Blow Your Mind \\(Mwah\\)" AND artist:"Dua Lipa"',
    );
    expect(url.searchParams.get("fmt")).toBe("json");
    expect(url.searchParams.get("limit")).toBe("10");
    expect(init?.headers).toEqual({
      accept: "application/json",
      "user-agent": userAgent,
    });
  });

  it("preserves credited join phrases and nullable evidence without selecting a result", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(
      searchResponse([
        recording({
          score: "87",
          length: null,
          "first-release-date": "",
          "artist-credit": [
            {
              name: "Mark Ronson",
              joinphrase: " feat. ",
              artist: {
                id: "dbf7c761-e332-467b-b4d9-aafe06bbcf8f",
                name: "Mark Ronson",
              },
            },
            {
              name: "Bruno Mars",
              artist: {
                id: "afb680f2-b6eb-4cd7-a70b-a63b25c763d5",
                name: "Bruno Mars",
              },
            },
          ],
        }),
        recording({
          id: "f1a0f2db-1e99-4cb3-a604-6e2b5fb7efc3",
          title: "Another candidate",
          score: 42,
          "first-release-date": "2016",
        }),
      ]),
    )));

    const result = await searchMusicBrainzRecordings({
      title: "Uptown Funk",
      artist: "Mark Ronson",
      limit: 2,
    }, { userAgent, fetcher, clock: () => fetchedAt });

    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      artistCredit: "Mark Ronson feat. Bruno Mars",
      firstReleaseDate: null,
      lengthMs: null,
      score: 87,
    });
    expect(result.candidates[1]?.firstReleaseDate).toBe("2016");
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get("limit")).toBe("2");
  });

  it("escapes Lucene metacharacters instead of changing the caller's query", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(
      searchResponse([]),
    )));

    const result = await searchMusicBrainzRecordings({
      title: 'Love "Again": Live',
      artist: "AC/DC",
    }, { userAgent, fetcher, clock: () => fetchedAt });

    expect(result.query).toEqual({ title: 'Love "Again": Live', artist: "AC/DC" });
    expect(result.candidates).toEqual([]);
    expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.get("query")).toBe(
      'recording:"Love \\"Again\\"\\: Live" AND artist:"AC\\/DC"',
    );
  });

  it.each(["", "node", "MusiCue/0.1", "MusiCue/0.1 (no-contact)"])(
    "rejects a non-identifying User-Agent %j without making a request",
    async (invalidUserAgent) => {
      const fetcher = vi.fn<typeof fetch>();
      await expect(searchMusicBrainzRecordings({
        title: "Title",
        artist: "Artist",
      }, { userAgent: invalidUserAgent, fetcher })).rejects.toMatchObject({
        code: "INVALID_USER_AGENT",
      } satisfies Partial<MusicBrainzError>);
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it("rejects invalid query input before making a request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(searchMusicBrainzRecordings({
      title: " ",
      artist: "Artist",
      limit: 101,
    }, { userAgent, fetcher })).rejects.toMatchObject({
      code: "INVALID_QUERY",
    } satisfies Partial<MusicBrainzError>);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns a typed throttling error and a numeric Retry-After", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
      status: 503,
      headers: { "retry-after": "2" },
    }));
    await expect(searchMusicBrainzRecordings({
      title: "Title",
      artist: "Artist",
    }, { userAgent, fetcher })).rejects.toMatchObject({
      code: "RATE_LIMITED",
      status: 503,
      retryAfterSeconds: 2,
    } satisfies Partial<MusicBrainzError>);
  });

  it("distinguishes upstream failures from invalid successful responses", async () => {
    const networkFailure = vi.fn<typeof fetch>().mockRejectedValue(new Error("socket details"));
    await expect(searchMusicBrainzRecordings({
      title: "Title",
      artist: "Artist",
    }, { userAgent, fetcher: networkFailure })).rejects.toMatchObject({
      code: "UPSTREAM_ERROR",
    } satisfies Partial<MusicBrainzError>);

    const invalidResponse = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(
      searchResponse([recording({ score: 101 })]),
    )));
    await expect(searchMusicBrainzRecordings({
      title: "Title",
      artist: "Artist",
    }, { userAgent, fetcher: invalidResponse })).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    } satisfies Partial<MusicBrainzError>);
  });
});

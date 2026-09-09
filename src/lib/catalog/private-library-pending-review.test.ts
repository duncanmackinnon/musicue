import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  parsePendingReviewArguments,
  pendingReviewDefaults,
  preparePendingReviewReport,
  recordPendingReviewDecision,
} from "@/lib/catalog/private-library-pending-review";
import { youtubeApprovalFingerprint } from "@/lib/catalog/youtube-corpus";

const VIDEO_ID = "dQw4w9WgXcQ";
const OTHER_VIDEO_ID = "aaaaaaaaaaa";
const RECORDING_ID = "12345678-1234-4123-8123-123456789abc";
const RELEASE_GROUP_ID = "87654321-4321-4321-8321-cba987654321";
const SOURCE_HASH = "c".repeat(64);
const temporaryRoots: string[] = [];

function digest(payload: Uint8Array): string {
  return createHash("sha256").update(payload).digest("hex");
}

async function writeJson(filePath: string, value: unknown): Promise<Buffer> {
  const payload = Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, payload);
  return payload;
}

function unrelatedReview() {
  const identity = {
    videoId: OTHER_VIDEO_ID,
    videoTitle: "Unrelated video",
    channelId: "unrelated-channel",
  };
  return {
    decision: "REJECTED" as const,
    identity: { ...identity, approvalFingerprint: youtubeApprovalFingerprint(identity) },
    reviewedAt: "2026-09-01T00:00:00.000Z",
    reviewedBy: "Duncan",
    reason: "Unrelated explicit rejection.",
  };
}

async function createFixture(input: { withUnrelatedReview?: boolean } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-pending-review-"));
  temporaryRoots.push(root);
  const privateRoot = path.join(root, "var", "private-library");
  const source = {
    relativePath: `Example Artist - Example Song [${VIDEO_ID}].mp3`,
    sha256: SOURCE_HASH,
    bytes: 1_000,
    extension: ".mp3" as const,
    durationSeconds: 210,
    sampleRateHz: 48_000,
    channels: 2,
    excerptStartSeconds: 70,
  };
  const inventory = {
    schemaVersion: 1 as const,
    sourceRoot: "var/source-audio/private",
    entries: [{ youtubeVideoId: VIDEO_ID, source, status: "AWAITING_METADATA" as const }],
  };
  const inventoryBytes = await writeJson(path.join(privateRoot, "inventory.v1.json"), inventory);
  const youtubeIdentity = {
    videoId: VIDEO_ID,
    videoTitle: "Example Artist - Example Song (Official Video)",
    channelId: "example-channel",
  };
  const youtube = {
    ...youtubeIdentity,
    channelTitle: "Example Artist",
    viewCount: "123456789",
    publishedAt: "2020-01-01T00:00:00.000Z",
    duration: "PT3M30S",
    fetchedAt: "2026-09-08T00:00:00.000Z",
    publicAvailability: {
      privacyStatus: "public" as const,
      embeddable: true,
      publicStatsViewable: true,
    },
  };
  const youtubeEvidence = {
    schemaVersion: 1 as const,
    evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA" as const,
    provider: "YOUTUBE_DATA_API_V3" as const,
    generatedAt: "2026-09-08T00:00:00.000Z",
    inventorySha256: digest(inventoryBytes),
    sourceRoot: inventory.sourceRoot,
    entries: [{ youtubeVideoId: VIDEO_ID, source, youtube }],
    missingVideoIds: [],
  };
  const youtubeBytes = await writeJson(path.join(privateRoot, "youtube.v1.json"), youtubeEvidence);
  const approvalFingerprint = youtubeApprovalFingerprint(youtubeIdentity);
  const appleCandidate = {
    apple: {
      trackId: 123,
      trackName: "Example Song",
      artistName: "Example Artist",
      collectionName: "Example Album",
      releaseDate: "2019-03-01T00:00:00.000Z",
      primaryGenreName: "Pop",
      trackViewUrl: "https://music.apple.com/us/song/example/123",
      trackTimeMillis: 210_000,
    },
    evidenceUrl: "https://music.apple.com/us/song/example/123",
    suggestedReleaseYear: 2019,
    releaseYearEvidence: {
      kind: "APPLE_CATALOG_RELEASE_DATE" as const,
      releaseDate: "2019-03-01T00:00:00.000Z",
      warning: "CATALOG_DATE_REQUIRES_REVIEW" as const,
    },
    confidence: "HIGH" as const,
    score: 100,
    reasons: [
      "TITLE_EXACT_IN_SOURCE_FILENAME" as const,
      "ARTIST_EXACT_IN_SOURCE_FILENAME" as const,
      "TITLE_EXACT_IN_YOUTUBE_TITLE" as const,
      "ARTIST_EXACT_IN_YOUTUBE_TITLE" as const,
    ],
    exactAgreement: {
      sourceFilename: { title: true, artist: true },
      youtubeVideoTitle: { title: true, artist: true },
    },
    discoveredBy: ["SOURCE_FILENAME" as const, "YOUTUBE_VIDEO_TITLE" as const],
    reviewRequired: true as const,
  };
  const suggestions = {
    schemaVersion: 1 as const,
    evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS" as const,
    provider: "APPLE_ITUNES_SEARCH_API" as const,
    inventorySha256: digest(inventoryBytes),
    youtubeEvidenceSha256: digest(youtubeBytes),
    country: "US",
    queryLimit: 25,
    entries: [{
      youtubeVideoId: VIDEO_ID,
      sourceSha256: SOURCE_HASH,
      youtubeApprovalFingerprint: approvalFingerprint,
      youtubeEvidenceStatus: "BOUND" as const,
      status: "SUGGESTIONS_READY" as const,
      queries: [{
        term: "Example Artist - Example Song",
        origins: ["SOURCE_FILENAME" as const],
        cacheKey: "d".repeat(64),
        fetchedAt: "2026-09-08T00:00:00.000Z",
      }],
      candidates: [appleCandidate],
    }],
    summary: {
      files: 1,
      searched: 1,
      pendingYouTubeEvidence: 0,
      withSuggestions: 1,
      highConfidenceCandidates: 1,
    },
  };
  const suggestionBytes = await writeJson(
    path.join(privateRoot, "identity-suggestions.v1.json"),
    suggestions,
  );
  const releaseEvidence = {
    schemaVersion: 1 as const,
    evidenceType: "PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE" as const,
    provider: "MUSICBRAINZ_WS_2" as const,
    generatedAt: "2026-09-08T00:01:00.000Z",
    inventorySha256: digest(inventoryBytes),
    youtubeEvidenceSha256: digest(youtubeBytes),
    identitySuggestionsSha256: digest(suggestionBytes),
    queryLimit: 25,
    entries: [{
      youtubeVideoId: VIDEO_ID,
      sourceSha256: SOURCE_HASH,
      youtubeApprovalFingerprint: approvalFingerprint,
      status: "RELEASE_DATE_CONFLICT" as const,
      appleIdentity: {
        trackId: appleCandidate.apple.trackId,
        title: appleCandidate.apple.trackName,
        artist: appleCandidate.apple.artistName,
      },
      query: {
        cacheKey: "f".repeat(64),
        title: appleCandidate.apple.trackName,
        artist: appleCandidate.apple.artistName,
        fetchedAt: "2026-09-08T00:00:30.000Z",
      },
      matches: [{
        recordingId: RECORDING_ID,
        title: appleCandidate.apple.trackName,
        artistCredit: appleCandidate.apple.artistName,
        score: 100,
        firstReleaseDate: "1987-03-01",
        firstReleaseYear: 1987,
        releaseGroupIds: [RELEASE_GROUP_ID],
        evidenceUrl: `https://musicbrainz.org/recording/${RECORDING_ID}`,
        reasons: [
          "TITLE_NORMALIZED_EXACT" as const,
          "ARTIST_NORMALIZED_EXACT" as const,
          "FIRST_RELEASE_DATE_PRESENT" as const,
          "RELEASE_GROUP_PRESENT" as const,
        ],
      }],
      selectedRecordingId: RECORDING_ID,
      selectionReasons: ["ONLY_COMPLETE_EXACT_MATCH" as const],
      releaseYearChecks: {
        selectedFirstReleaseYear: 1987,
        appleCatalogueYear: 2019,
        selectedVideoUploadYear: 2020,
        passes: false,
      },
    }],
    summary: { files: 1, matched: 0, ambiguous: 0, incomplete: 0, unresolved: 1 },
  };
  const releasePath = path.join(privateRoot, "release-evidence.v1.json");
  await writeJson(releasePath, releaseEvidence);
  const reviewedPath = path.join(privateRoot, "reviewed.v1.json");
  await writeJson(reviewedPath, {
    schemaVersion: 1,
    records: input.withUnrelatedReview ? [unrelatedReview()] : [],
  });
  return { root, privateRoot, releasePath, releaseEvidence, reviewedPath };
}

function reportArguments() {
  return parsePendingReviewArguments([]);
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

describe("offline pending catalogue review", () => {
  it("parses report and requires a fully explicit fingerprint-bound approval", () => {
    expect(reportArguments()).toMatchObject({
      mode: "REPORT",
      ...pendingReviewDefaults,
    });
    expect(() => parsePendingReviewArguments(["--inventory", "one", "--inventory", "two"]))
      .toThrow(/at most once/u);
    expect(() => parsePendingReviewArguments(["--inventory", "one", "--video-id", VIDEO_ID]))
      .toThrow(/explicit approve or reject/u);
    expect(() => parsePendingReviewArguments([
      "approve", "--video-id", VIDEO_ID,
    ])).toThrow(/approve requires/u);
    expect(() => parsePendingReviewArguments([
      "reject",
      "--video-id", VIDEO_ID,
      "--item-fingerprint", "a".repeat(64),
      "--reviewed-by", "Duncan",
      "--reason", "Rejected after review.",
    ])).not.toThrow();
  });

  it("creates and resumes a deterministic inert report with exact evidence and commands", async () => {
    const fixture = await createFixture();
    const reviewedBefore = await readFile(fixture.reviewedPath);
    const fetchSpy = vi.fn(async () => {
      throw new Error("network forbidden");
    });
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("POSTGRES_URL", "postgresql://127.0.0.1:1/forbidden");
    vi.stubEnv("UV_PATH", path.join(fixture.root, "forbidden-inference.exe"));

    const created = await preparePendingReviewReport(reportArguments(), {
      projectRoot: fixture.root,
    });
    const resumed = await preparePendingReviewReport(reportArguments(), {
      projectRoot: fixture.root,
    });
    expect(created.status).toBe("created");
    expect(resumed.status).toBe("resumed");
    expect(resumed.pagePath).toBe(created.pagePath);
    expect(created.model.items).toHaveLength(1);
    expect(created.model.items[0]).toMatchObject({
      youtubeVideoId: VIDEO_ID,
      reason: "MUSICBRAINZ_RELEASE_DATE_CONFLICT",
      displayTitle: "Example Song",
      displayArtist: "Example Artist",
      approvalOptions: [{
        source: "MUSICBRAINZ",
        recordingId: RECORDING_ID,
        releaseYear: 1987,
      }],
    });
    const command = created.model.items[0]!.approvalCommands[0]!.command;
    expect(command).toContain("pnpm library:review:catalog -- approve");
    expect(command).toContain(`--recording-id ${RECORDING_ID}`);
    expect(command).toContain("--confirm-title 'Example Song'");
    expect(command).toContain("--confirm-artist 'Example Artist'");
    expect(command).toContain("--confirm-release-year 1987");
    const page = await readFile(created.pagePath, "utf8");
    expect(page).toContain("MUSICBRAINZ_RELEASE_DATE_CONFLICT");
    expect(page).toContain("2019");
    expect(page).toContain("1987");
    expect(page).toContain(RECORDING_ID);
    expect(page).toContain(`https://musicbrainz.org/recording/${RECORDING_ID}`);
    expect(page).toContain("https://music.apple.com/us/song/example/123");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(await readFile(fixture.reviewedPath)).toEqual(reviewedBefore);
  });

  it("records an explicit rejection and reversibly replaces it from unchanged evidence", async () => {
    const fixture = await createFixture({ withUnrelatedReview: true });
    const report = await preparePendingReviewReport(reportArguments(), { projectRoot: fixture.root });
    const item = report.model.items[0]!;
    const option = item.approvalOptions[0]!;
    const rejection = parsePendingReviewArguments([
      "reject",
      "--video-id", VIDEO_ID,
      "--item-fingerprint", item.itemFingerprint,
      "--reviewed-by", "Duncan",
      "--reason", "Manual review rejected the conflicting release evidence.",
    ]);
    await recordPendingReviewDecision(rejection, {
      projectRoot: fixture.root,
      now: new Date("2026-09-08T12:00:00.000Z"),
    });
    let reviewed = JSON.parse(await readFile(fixture.reviewedPath, "utf8")) as {
      records: Array<{ decision: string; identity: { videoId: string }; song?: { releaseYear: number } }>;
    };
    expect(reviewed.records).toHaveLength(2);
    expect(reviewed.records.find((record) => record.identity.videoId === VIDEO_ID)?.decision)
      .toBe("REJECTED");
    expect(reviewed.records.some((record) => record.identity.videoId === OTHER_VIDEO_ID)).toBe(true);

    const approval = parsePendingReviewArguments([
      "approve",
      "--video-id", VIDEO_ID,
      "--item-fingerprint", item.itemFingerprint,
      "--option-fingerprint", option.fingerprint,
      "--recording-id", RECORDING_ID,
      "--confirm-title", "Example Song",
      "--confirm-artist", "Example Artist",
      "--confirm-release-year", "1987",
      "--reviewed-by", "Duncan",
      "--confirm-association",
    ]);
    const result = await recordPendingReviewDecision(approval, {
      projectRoot: fixture.root,
      now: new Date("2026-09-08T12:01:00.000Z"),
    });
    expect(result.record).toMatchObject({
      decision: "APPROVED",
      identity: { videoId: VIDEO_ID },
      evidenceBinding: {
        kind: "MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1",
        appleTrackId: 123,
        musicBrainzRecordingId: RECORDING_ID,
        pendingItemFingerprint: item.itemFingerprint,
        pendingOptionFingerprint: option.fingerprint,
        selectedEvidenceFingerprint: expect.stringMatching(/^[a-f\d]{64}$/u),
      },
      song: {
        title: "Example Song",
        artist: "Example Artist",
        releaseYear: 1987,
        releaseYearEvidenceUrl: `https://musicbrainz.org/recording/${RECORDING_ID}`,
        genres: ["Pop"],
      },
    });
    reviewed = JSON.parse(await readFile(fixture.reviewedPath, "utf8")) as typeof reviewed;
    expect(reviewed.records).toHaveLength(2);
    expect(reviewed.records.find((record) => record.identity.videoId === VIDEO_ID)?.decision)
      .toBe("APPROVED");
    expect(reviewed.records.some((record) => record.identity.videoId === OTHER_VIDEO_ID)).toBe(true);
  });

  it("rejects stale evidence and mismatched explicit confirmation without changing reviews", async () => {
    const fixture = await createFixture();
    const report = await preparePendingReviewReport(reportArguments(), { projectRoot: fixture.root });
    const item = report.model.items[0]!;
    const option = item.approvalOptions[0]!;
    const base = [
      "approve",
      "--video-id", VIDEO_ID,
      "--item-fingerprint", item.itemFingerprint,
      "--option-fingerprint", option.fingerprint,
      "--recording-id", RECORDING_ID,
      "--confirm-title", "Wrong title",
      "--confirm-artist", "Example Artist",
      "--confirm-release-year", "1987",
      "--reviewed-by", "Duncan",
      "--confirm-association",
    ];
    const reviewedBefore = await readFile(fixture.reviewedPath);
    await expect(recordPendingReviewDecision(parsePendingReviewArguments(base), {
      projectRoot: fixture.root,
    })).rejects.toThrow(/does not match current evidence/u);
    expect(await readFile(fixture.reviewedPath)).toEqual(reviewedBefore);

    await writeJson(fixture.releasePath, {
      ...fixture.releaseEvidence,
      generatedAt: "2026-09-08T00:02:00.000Z",
    });
    const stale = [...base];
    stale[stale.indexOf("Wrong title")] = "Example Song";
    await expect(recordPendingReviewDecision(parsePendingReviewArguments(stale), {
      projectRoot: fixture.root,
    })).rejects.toThrow(/fingerprint changed/u);
    expect(await readFile(fixture.reviewedPath)).toEqual(reviewedBefore);
  });

  it("fails closed for stale cross-file hashes, traversal, symlinks, and interrupted report promotion", async () => {
    const fixture = await createFixture();
    const youtubePath = path.join(fixture.privateRoot, "youtube.v1.json");
    const youtube = JSON.parse(await readFile(youtubePath, "utf8")) as Record<string, unknown>;
    youtube.inventorySha256 = "0".repeat(64);
    await writeJson(youtubePath, youtube);
    await expect(preparePendingReviewReport(reportArguments(), { projectRoot: fixture.root }))
      .rejects.toThrow(/fingerprints/u);
    expect(() => parsePendingReviewArguments(["--inventory", "../outside.json"]))
      .not.toThrow();
    await expect(preparePendingReviewReport({
      ...reportArguments(),
      inventoryPath: "../outside.json",
    }, { projectRoot: fixture.root })).rejects.toThrow(/escapes the project/u);

    const clean = await createFixture();
    const external = path.join(clean.root, "external-output");
    await mkdir(external, { recursive: true });
    await symlink(external, path.join(clean.root, "report-link"), "junction");
    await expect(preparePendingReviewReport({
      ...reportArguments(),
      outputRoot: "report-link",
    }, { projectRoot: clean.root })).rejects.toThrow(/symbolic link/u);

    const interruptedRoot = "var/private-library/reviews/interrupted";
    await expect(preparePendingReviewReport({
      ...reportArguments(),
      outputRoot: interruptedRoot,
    }, {
      projectRoot: clean.root,
      renameDirectory: async () => {
        throw new Error("simulated interruption");
      },
    })).rejects.toThrow(/simulated interruption/u);
    const entries = await readdir(path.join(clean.root, interruptedRoot));
    expect(entries.filter((name) => name.includes(".staging-"))).toEqual([]);
  });

  it("rejects symlinked evidence, malformed evidence, and a replaced report page", async () => {
    const symlinked = await createFixture();
    const externalEvidence = path.join(symlinked.root, "external-evidence");
    await mkdir(externalEvidence, { recursive: true });
    await writeFile(path.join(externalEvidence, "inventory.v1.json"), "{}\n");
    await symlink(externalEvidence, path.join(symlinked.root, "inventory-link"), "junction");
    await expect(preparePendingReviewReport({
      ...reportArguments(),
      inventoryPath: "inventory-link/inventory.v1.json",
    }, { projectRoot: symlinked.root })).rejects.toThrow(/symbolic link/u);

    const malformed = await createFixture();
    await writeFile(malformed.releasePath, "{ definitely not json\n");
    await expect(preparePendingReviewReport(reportArguments(), { projectRoot: malformed.root }))
      .rejects.toThrow();
    await expect(readdir(path.join(
      malformed.root,
      pendingReviewDefaults.outputRoot,
    ))).rejects.toMatchObject({ code: "ENOENT" });

    const replaced = await createFixture();
    const report = await preparePendingReviewReport(reportArguments(), { projectRoot: replaced.root });
    await rm(report.pagePath);
    const externalPage = path.join(replaced.root, "external-page");
    await mkdir(externalPage, { recursive: true });
    await symlink(externalPage, report.pagePath, "junction");
    await expect(preparePendingReviewReport(reportArguments(), { projectRoot: replaced.root }))
      .rejects.toThrow(/symbolic link/u);
  });
});

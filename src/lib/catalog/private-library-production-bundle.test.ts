import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  buildProductionDraftBundle,
  planProductionDraftBundle,
  PRODUCTION_RENDERER_PROVENANCE,
  PRODUCTION_TOOLCHAIN_ACKNOWLEDGEMENT,
  productionAudioReviewFileSchema,
  productionRightsFileSchema,
  productionRightsSchema,
  recordProductionAudioReview,
  verifyProductionDraftBundle,
  verifyReviewedHybridRecreation,
} from "@/lib/catalog/private-library-production-bundle";
import {
  reviewedCatalogueApprovalFingerprint,
  youtubeApprovalFingerprint,
} from "@/lib/catalog/youtube-corpus";
import { EXACT_REVIEWER } from "@/lib/catalog/private-library-auto-review";
import { selectedManualCatalogueEvidenceFingerprint } from "@/lib/catalog/private-library-review-evidence";
import {
  midiClassificationSubjectSha256,
  symbolicRunnerProvenanceFingerprint,
} from "@/lib/catalog/private-library-midi-classification-review";
import type { IdentitySuggestionCandidate } from "@/lib/catalog/private-library-identity-suggestions";
import type { MusicBrainzReleaseMatch } from "@/lib/catalog/private-library-musicbrainz-evidence";
import { symbolicRecreationInputFingerprint } from "@/lib/catalog/private-library-symbolic-recreation";
import { parseProductionBundleArguments } from "../../../scripts/prepare-private-library-production-bundle";

const temporaryRoots: string[] = [];
const VIDEO_ID = "0J2QdDbelmY";
const RECORDING_ID = "12345678-1234-4123-8123-123456789abc";
const RELEASE_GROUP_ID = "87654321-4321-4321-8321-cba987654321";

function pcm24Wav(): Buffer {
  const frames = 44_100 * 24;
  const dataBytes = frames * 2 * 3;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(2, 22);
  wav.writeUInt32LE(44_100, 24);
  wav.writeUInt32LE(44_100 * 6, 28);
  wav.writeUInt16LE(6, 32);
  wav.writeUInt16LE(24, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataBytes, 40);
  wav[44] = 1;
  return wav;
}

function typeOneMidi(trackCount = 3): Buffer {
  const header = Buffer.from([
    0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1,
    0, trackCount, 1, 0xe0,
  ]);
  const track = Buffer.from([
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 4, 0, 0xff, 0x2f, 0,
  ]);
  return Buffer.concat([header, ...Array.from({ length: trackCount }, () => track)]);
}

async function writeBundleFixture(root: string) {
  const privateRoot = path.join(root, "private");
  const recreation = path.join(privateRoot, "recreations", VIDEO_ID);
  const rendered = path.join(recreation, "rendered");
  await mkdir(rendered, { recursive: true });
  const source = Buffer.from("operator source fixture");
  const sourceSha256 = createHash("sha256").update(source).digest("hex");
  const sourceRecord = {
    relativePath: `song [${VIDEO_ID}].mp3`,
    sha256: sourceSha256,
    bytes: source.length,
    extension: ".mp3",
    durationSeconds: 200,
    sampleRateHz: 48_000,
    channels: 2,
    excerptStartSeconds: 50,
  } as const;
  const wav = pcm24Wav();
  const wavSha256 = createHash("sha256").update(wav).digest("hex");
  const outputs = [
    { ordinal: 1, role: "drums", label: "Drums", path: "01-drums.wav" },
    { ordinal: 2, role: "bass", label: "Bass", path: "02-bass.wav" },
  ] as const;
  for (const output of outputs) await writeFile(path.join(rendered, output.path), wav);
  const midi = typeOneMidi();
  const midiSha256 = createHash("sha256").update(midi).digest("hex");
  await writeFile(path.join(recreation, "transcription.mid"), midi);
  await writeFile(path.join(recreation, "receipt.json"), JSON.stringify({
    schema_version: 1,
    strategy: "SOURCE_ASSISTED_MULTIPASS",
    status: "complete",
    created_at: "2026-09-08T12:01:00.000Z",
    inputs: [
      {
        source_role: "drums",
        output_role: "drums",
        path: path.join(root, "analysis", "drums.wav"),
        bytes: 100,
        sha256: "b".repeat(64),
        instruments: ["drums"],
        note_count: 1,
        decoded_instruments: ["drums"],
      },
      {
        source_role: "bass",
        output_role: "bass",
        path: path.join(root, "analysis", "bass.wav"),
        bytes: 100,
        sha256: "c".repeat(64),
        instruments: ["electric_bass"],
        note_count: 1,
        decoded_instruments: ["electric_bass"],
      },
    ],
    tempo_reference_role: "drums",
    decoding: {
      beam_size: 4,
      cfg_coef: 1,
      batch_size: 1,
      prelude_forcing: true,
      sampling: false,
      dtype: "float32",
      tempo_detection: "best-effort",
      velocity_profile: "stem-rms-percentile-v1",
    },
    model: {
      family: "MuScriptor",
      variant: "small",
      repository: "MuScriptor/muscriptor-small",
      license: "CC-BY-NC-4.0",
      weights_sha256: "d".repeat(64),
    },
    device: {
      requested: "cuda",
      resolved: "cuda:0",
      name: "Fixture GPU",
      cuda_available: true,
      cuda_runtime: "12.8",
    },
    tools: {
      runner: "1.0.0",
      python: "3.12.0",
      muscriptor: "0.3.0",
      torch: "2.11.0",
      huggingface_hub: "1.27.0",
    },
    output: {
      path: "transcription.mid",
      bytes: midi.length,
      sha256: midiSha256,
      midi_format: 1,
      track_count: 3,
      note_count: 2,
    },
  }));
  await writeFile(path.join(rendered, "render-receipt.json"), JSON.stringify({
    schema_version: 1,
    status: "complete",
    created_at: "2026-09-08T12:02:00.000Z",
    input: {
      path: path.join(recreation, "transcription.mid"),
      bytes: midi.length,
      sha256: midiSha256,
      midi_format: 1,
      track_count: 3,
      ticks_per_beat: 480,
    },
    renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
    fluidsynth: {
      path: "fixture",
      version: PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version,
      sha256: PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256,
    },
    soundfont: {
      path: "fixture",
      name: PRODUCTION_RENDERER_PROVENANCE.soundfont.name,
      sha256: PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256,
    },
    audio: {
      sample_rate: 44_100,
      channels: 2,
      bits_per_sample: 24,
      duration_seconds: 24,
      frames: 44_100 * 24,
      base_synth_gain: 0.2,
      shared_gain: 1,
      target_peak: 0.95,
    },
    classification: {
      role_order: ["drums", "bass"],
      tracks: outputs.map((output, index) => ({
        index: index + 1,
        name: output.label,
        note_count: 1,
        channels: [index === 0 ? 9 : 0],
        programs: [index === 0 ? 0 : 33],
        candidates: [output.role],
        assigned_role: output.role,
        evidence: ["fixture"],
      })),
    },
    outputs: outputs.map((output) => ({
      ...output,
      bytes: wav.length,
      sha256: wavSha256,
      frames: 44_100 * 24,
      peak: 0.1,
      rms: 0.01,
    })),
  }));
  const recreationSettings = {
    pipelineVersion: 2 as const,
    durationSeconds: 24 as const,
    sampleRateHz: 44_100 as const,
    device: "cuda",
    cfgCoef: 1,
    profile: "hybrid" as const,
    baseline: { model: "small" as const, dtype: "float32" as const, beamSize: 4 },
    refinement: {
      model: "medium" as const,
      dtype: "float16" as const,
      beamSize: 4,
      roles: ["drums", "other"] as ["drums", "other"],
    },
    familyPolicy: "small-decoded-family-v1" as const,
    ambiguityPolicy: "keep-small-role" as const,
  };
  const recreationCheckpoint = {
    inputFingerprint: "1".repeat(64),
    completedAt: "2026-09-08T12:00:00.000Z",
    arrangementSlug: "fixture-arrangement",
    stems: [
      { role: "drums" as const, bytes: 100, sha256: "b".repeat(64) },
      { role: "bass" as const, bytes: 100, sha256: "c".repeat(64) },
    ],
  };
  const recreationInputFingerprint = symbolicRecreationInputFingerprint({
    videoId: VIDEO_ID,
    sourceSha256,
    checkpointFingerprint: recreationCheckpoint.inputFingerprint,
    stems: recreationCheckpoint.stems,
    settings: recreationSettings,
  });
  await writeFile(path.join(recreation, "orchestration.json"), JSON.stringify({
    schemaVersion: 2,
    status: "COMPLETE",
    strategy: "SOURCE_ASSISTED_RECREATION",
    profile: "hybrid",
    execution: "SMALL_FALLBACK",
    fallbackReason: "Fixture refinement unavailable",
    youtubeVideoId: VIDEO_ID,
    inputFingerprint: recreationInputFingerprint,
    completedAt: "2026-09-08T12:03:00.000Z",
    source: sourceRecord,
    separationCheckpoint: recreationCheckpoint,
    settings: recreationSettings,
    runner: { schemaVersion: 1, strategy: "SOURCE_ASSISTED_MULTIPASS" },
    artifacts: {
      midi: "transcription.mid",
      runnerReceipt: "receipt.json",
      renderDirectory: "rendered",
      renderReceipt: "rendered/render-receipt.json",
    },
    review: {
      required: true,
      promoted: false,
      reason: "Human listening review required",
    },
  }));
  const identity = {
    videoId: VIDEO_ID,
    videoTitle: "Seven Nation Army (Official Music Video)",
    channelId: "official-channel",
  };
  const inventoryBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1,
    sourceRoot: "sources",
    entries: [{ youtubeVideoId: VIDEO_ID, source: sourceRecord, status: "AWAITING_METADATA" }],
  }));
  await writeFile(path.join(privateRoot, "inventory.json"), inventoryBytes);
  const approvalFingerprint = youtubeApprovalFingerprint(identity);
  const youtubeEvidence = {
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_YOUTUBE_METADATA",
    provider: "YOUTUBE_DATA_API_V3",
    generatedAt: "2026-09-08T11:00:00.000Z",
    inventorySha256: createHash("sha256").update(inventoryBytes).digest("hex"),
    sourceRoot: "sources",
    entries: [{
      youtubeVideoId: VIDEO_ID,
      source: sourceRecord,
      youtube: {
        ...identity,
        channelTitle: "The White Stripes",
        viewCount: "1000000000",
        publishedAt: "2004-01-01T00:00:00.000Z",
        duration: "PT3M59S",
        fetchedAt: "2026-09-08T11:00:00.000Z",
        publicAvailability: {
          privacyStatus: "public",
          embeddable: true,
          publicStatsViewable: true,
        },
      },
    }],
    missingVideoIds: [],
  };
  const youtubeBytes = Buffer.from(JSON.stringify(youtubeEvidence));
  await writeFile(path.join(privateRoot, "youtube.json"), youtubeBytes);
  const appleCandidate = {
    apple: {
      trackId: 123,
      trackName: "Seven Nation Army",
      artistName: "The White Stripes",
      collectionName: "Elephant",
      releaseDate: "2003-01-01T00:00:00.000Z",
      primaryGenreName: "Rock",
      trackViewUrl: "https://music.apple.com/song/123",
      trackTimeMillis: 239_000,
    },
    evidenceUrl: "https://music.apple.com/song/123",
    suggestedReleaseYear: 2003,
    releaseYearEvidence: {
      kind: "APPLE_CATALOG_RELEASE_DATE",
      releaseDate: "2003-01-01T00:00:00.000Z",
      warning: "CATALOG_DATE_REQUIRES_REVIEW",
    },
    confidence: "HIGH",
    score: 100,
    reasons: [
      "TITLE_EXACT_IN_SOURCE_FILENAME",
      "ARTIST_EXACT_IN_SOURCE_FILENAME",
      "TITLE_EXACT_IN_YOUTUBE_TITLE",
      "ARTIST_EXACT_IN_YOUTUBE_TITLE",
    ],
    exactAgreement: {
      sourceFilename: { title: true, artist: true },
      youtubeVideoTitle: { title: true, artist: true },
    },
    discoveredBy: ["SOURCE_FILENAME", "YOUTUBE_VIDEO_TITLE"],
    reviewRequired: true,
  } satisfies IdentitySuggestionCandidate;
  const suggestions = {
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_IDENTITY_SUGGESTIONS",
    provider: "APPLE_ITUNES_SEARCH_API",
    inventorySha256: youtubeEvidence.inventorySha256,
    youtubeEvidenceSha256: createHash("sha256").update(youtubeBytes).digest("hex"),
    country: "US",
    queryLimit: 25,
    entries: [{
      youtubeVideoId: VIDEO_ID,
      sourceSha256,
      youtubeApprovalFingerprint: approvalFingerprint,
      youtubeEvidenceStatus: "BOUND",
      status: "SUGGESTIONS_READY",
      queries: [{
        term: "Seven Nation Army The White Stripes",
        origins: ["SOURCE_FILENAME"],
        cacheKey: "4".repeat(64),
        fetchedAt: "2026-09-08T11:01:00.000Z",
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
  } as const;
  const suggestionsBytes = Buffer.from(JSON.stringify(suggestions));
  await writeFile(path.join(privateRoot, "suggestions.json"), suggestionsBytes);
  const musicBrainzMatch = {
    recordingId: RECORDING_ID,
    title: "Seven Nation Army",
    artistCredit: "The White Stripes",
    score: 100,
    firstReleaseDate: "2003-01-01",
    firstReleaseYear: 2003,
    releaseGroupIds: [RELEASE_GROUP_ID],
    evidenceUrl: `https://musicbrainz.org/recording/${RECORDING_ID}`,
    reasons: [
      "TITLE_NORMALIZED_EXACT",
      "ARTIST_NORMALIZED_EXACT",
      "FIRST_RELEASE_DATE_PRESENT",
      "RELEASE_GROUP_PRESENT",
    ],
  } satisfies MusicBrainzReleaseMatch;
  const releaseEvidence = {
    schemaVersion: 1,
    evidenceType: "PRIVATE_LIBRARY_ORIGINAL_RELEASE_EVIDENCE",
    provider: "MUSICBRAINZ_WS_2",
    generatedAt: "2026-09-08T11:02:00.000Z",
    inventorySha256: youtubeEvidence.inventorySha256,
    youtubeEvidenceSha256: suggestions.youtubeEvidenceSha256,
    identitySuggestionsSha256: createHash("sha256").update(suggestionsBytes).digest("hex"),
    queryLimit: 25,
    entries: [{
      youtubeVideoId: VIDEO_ID,
      sourceSha256,
      youtubeApprovalFingerprint: approvalFingerprint,
      status: "MATCHED",
      appleIdentity: {
        trackId: 123,
        title: "Seven Nation Army",
        artist: "The White Stripes",
      },
      query: {
        cacheKey: "5".repeat(64),
        title: "Seven Nation Army",
        artist: "The White Stripes",
        fetchedAt: "2026-09-08T11:01:30.000Z",
      },
      matches: [musicBrainzMatch],
      selectedRecordingId: RECORDING_ID,
      selectionReasons: ["ONLY_COMPLETE_EXACT_MATCH"],
      releaseYearChecks: {
        selectedFirstReleaseYear: 2003,
        appleCatalogueYear: 2003,
        selectedVideoUploadYear: 2004,
        passes: true,
      },
    }],
    summary: { files: 1, matched: 1, ambiguous: 0, incomplete: 0, unresolved: 0 },
  };
  await writeFile(path.join(privateRoot, "release.json"), JSON.stringify(releaseEvidence));
  await writeFile(path.join(privateRoot, "reviewed.json"), JSON.stringify({
    schemaVersion: 1,
    records: [{
      identity: { ...identity, approvalFingerprint },
      reviewedAt: "2026-09-08T12:00:00.000Z",
      reviewedBy: "Operator",
      decision: "APPROVED",
      associationConfirmed: true,
      evidenceBinding: {
        kind: "MANUAL_APPLE_MUSICBRAINZ_SELECTION_V1",
        appleTrackId: appleCandidate.apple.trackId,
        musicBrainzRecordingId: musicBrainzMatch.recordingId,
        pendingItemFingerprint: "8".repeat(64),
        pendingOptionFingerprint: "9".repeat(64),
        selectedEvidenceFingerprint: selectedManualCatalogueEvidenceFingerprint({
          sourceSha256,
          youtubeApprovalFingerprint: approvalFingerprint,
          appleCandidate,
          musicBrainzMatch,
        }),
      },
      song: {
        slug: "seven-nation-army",
        title: "Seven Nation Army",
        artist: "The White Stripes",
        album: "Elephant",
        releaseYear: 2003,
        releaseYearEvidenceUrl: musicBrainzMatch.evidenceUrl,
        titleAliases: [],
        artistAliases: [],
        genres: ["Rock"],
        difficulty: "MEDIUM",
      },
    }],
  }));
  await writeFile(path.join(privateRoot, "toolchain.json"), JSON.stringify({
    schemaVersion: 1,
    scope: "NONCOMMERCIAL_DRAFT_STAGING_ONLY",
    reviewedAt: "2026-09-08T11:30:00.000Z",
    reviewedBy: "Fixture reviewer",
    acknowledgement: PRODUCTION_TOOLCHAIN_ACKNOWLEDGEMENT,
    model: {
      family: "MuScriptor",
      recordedLicenseIdentifier: "CC-BY-NC-4.0",
      noncommercialRestrictionAcknowledged: true,
    },
    renderer: {
      fluidsynthVersion: PRODUCTION_RENDERER_PROVENANCE.fluidsynth.version,
      fluidsynthDistributionUrl:
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
      fluidsynthArchiveSha256:
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
      fluidsynthExecutableSha256:
        PRODUCTION_RENDERER_PROVENANCE.fluidsynth.executableSha256,
      soundfontName: PRODUCTION_RENDERER_PROVENANCE.soundfont.name,
      soundfontSourceUrl: PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl,
      soundfontSha256: PRODUCTION_RENDERER_PROVENANCE.soundfont.sha256,
      soundfontLicenseIdentifier: null,
      soundfontLicenseReviewPending: true,
    },
    publicUseAuthorized: false,
    legalConclusionRecorded: false,
  }));
  return { privateRoot, recreation };
}

async function addManualClassificationFixture(recreation: string) {
  const [midi, runnerText, renderText, orchestrationText] = await Promise.all([
    readFile(path.join(recreation, "transcription.mid")),
    readFile(path.join(recreation, "receipt.json"), "utf8"),
    readFile(path.join(recreation, "rendered", "render-receipt.json"), "utf8"),
    readFile(path.join(recreation, "orchestration.json"), "utf8"),
  ]);
  const runner = JSON.parse(runnerText) as object;
  const render = JSON.parse(renderText) as {
    input: {
      path: string;
      bytes: number;
      sha256: string;
      midi_format: 1;
      track_count: number;
      ticks_per_beat: number;
    };
    classification: { tracks: Array<{ evidence: string[] }> };
    manual_resolution?: unknown;
  };
  const runnerProvenance = symbolicRunnerProvenanceFingerprint(runner);
  const classifier = {
    name: "musicue-midi-role-classifier" as const,
    version: "2.0.0",
    source_sha256: "f".repeat(64),
  };
  const classification = {
    reason: "Track 2 has conflicting name and program evidence.",
    tracks: [
      {
        index: 1,
        name: "Drums",
        note_count: 1,
        channels: [9],
        programs: [0],
        candidates: ["drums" as const],
        assigned_role: "drums" as const,
        evidence: ["fixture"],
      },
      {
        index: 2,
        name: "Bass",
        note_count: 1,
        channels: [0],
        programs: [33],
        candidates: ["bass" as const, "accompaniment" as const],
        assigned_role: null,
        evidence: ["fixture"],
      },
    ],
  };
  const subject = midiClassificationSubjectSha256({
    input: render.input,
    runner_provenance_sha256: runnerProvenance,
    classifier,
    classification,
  });
  const classificationReceipt = {
    schema_version: 2,
    status: "needs_review",
    created_at: "2026-09-08T12:01:30.000Z",
    input: render.input,
    renderer: { name: "MusiCue deterministic MIDI renderer", version: "1.0.0" },
    runner_provenance_sha256: runnerProvenance,
    classifier,
    subject_sha256: subject,
    classification,
  };
  const resolution = {
    schema_version: 1,
    status: "approved",
    reviewed_at: "2026-09-08T12:01:45.000Z",
    reviewed_by: "Fixture MIDI reviewer",
    subject_sha256: subject,
    input_sha256: createHash("sha256").update(midi).digest("hex"),
    runner_provenance_sha256: runnerProvenance,
    classifier_sha256: classifier.source_sha256,
    assignments: [{ track_index: 2, assigned_role: "bass" }],
  } as const;
  const classificationBytes = Buffer.from(`${JSON.stringify(classificationReceipt, null, 2)}\n`);
  const resolutionBytes = Buffer.from(`${JSON.stringify(resolution, null, 2)}\n`);
  await Promise.all([
    writeFile(path.join(recreation, "classification-receipt.json"), classificationBytes),
    writeFile(path.join(recreation, "classification-resolution.json"), resolutionBytes),
  ]);
  render.classification.tracks[1]!.evidence = [
    "fixture",
    "manual review selected bass from recorded candidates",
  ];
  render.manual_resolution = {
    ...resolution,
    resolution_sha256: createHash("sha256").update(resolutionBytes).digest("hex"),
  };
  await writeFile(
    path.join(recreation, "rendered", "render-receipt.json"),
    JSON.stringify(render),
  );
  const orchestration = JSON.parse(orchestrationText) as {
    artifacts: Record<string, string>;
  };
  orchestration.artifacts.classificationReceipt = "classification-receipt.json";
  orchestration.artifacts.classificationResolution = "classification-resolution.json";
  await writeFile(path.join(recreation, "orchestration.json"), JSON.stringify(orchestration));
  return { classificationBytes, resolutionBytes, subject, runnerProvenance };
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-production-bundle-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

describe("production draft bundle boundary", () => {
  it("requires explicit progressive listening and synchronization for approval", () => {
    const base = {
      youtubeVideoId: VIDEO_ID,
      artifactFingerprint: "a".repeat(64),
      reviewedAt: "2026-09-08T12:00:00.000Z",
      reviewedBy: "Operator",
      decision: "APPROVED",
    };
    expect(productionAudioReviewFileSchema.safeParse({
      schemaVersion: 1,
      records: [base],
    }).success).toBe(false);
    const approved = {
      ...base,
      progressivePlaybackReviewed: true,
      synchronizationConfirmed: true,
    };
    expect(productionAudioReviewFileSchema.parse({
      schemaVersion: 1,
      records: [approved],
    }).records).toHaveLength(1);
    expect(productionAudioReviewFileSchema.safeParse({
      schemaVersion: 1,
      records: [approved, approved],
    }).success).toBe(false);
  });

  it("does not accept incomplete public-rights claims", () => {
    expect(productionRightsSchema.safeParse({
      status: "PUBLIC_DOMAIN",
      sourceUrl: "https://example.com/source",
    }).success).toBe(false);
    expect(productionRightsSchema.safeParse({
      status: "LICENSED",
      licensor: "Licensor",
      evidence: "Agreement 123",
    }).success).toBe(false);
    expect(productionRightsSchema.safeParse({
      status: "PUBLIC_DOMAIN",
      sourceUrl: "file:///C:/private/evidence.txt",
      jurisdiction: "US",
      arranger: "Operator",
      rationale: "Claimed public-domain source",
    }).success).toBe(false);
    expect(productionRightsFileSchema.safeParse({
      schemaVersion: 1,
      records: [{
        youtubeVideoId: VIDEO_ID,
        catalogueApprovalFingerprint: "b".repeat(64),
        rights: { status: "RIGHTS_UNKNOWN" },
        unexpected: true,
      }],
    }).success).toBe(false);
  });

  it("reports missing artifacts and rights instead of constructing an import", async () => {
    const root = await temporaryRoot();
    const source = Buffer.from("operator source fixture");
    const sourceSha256 = createHash("sha256").update(source).digest("hex");
    const identity = {
      videoId: VIDEO_ID,
      videoTitle: "Seven Nation Army (Official Music Video)",
      channelId: "official-channel",
    };
    await mkdir(path.join(root, "var", "private-library"), { recursive: true });
    await writeFile(path.join(root, "inventory.json"), JSON.stringify({
      schemaVersion: 1,
      sourceRoot: "sources",
      entries: [{
        youtubeVideoId: VIDEO_ID,
        source: {
          relativePath: `song [${VIDEO_ID}].mp3`,
          sha256: sourceSha256,
          bytes: source.length,
          extension: ".mp3",
          durationSeconds: 200,
          sampleRateHz: 48_000,
          channels: 2,
          excerptStartSeconds: 50,
        },
        status: "AWAITING_METADATA",
      }],
    }));
    await writeFile(path.join(root, "reviewed.json"), JSON.stringify({
      schemaVersion: 1,
      records: [{
        identity: { ...identity, approvalFingerprint: youtubeApprovalFingerprint(identity) },
        reviewedAt: "2026-09-08T12:00:00.000Z",
        reviewedBy: "Operator",
        decision: "APPROVED",
        associationConfirmed: true,
        song: {
          slug: "seven-nation-army",
          title: "Seven Nation Army",
          artist: "The White Stripes",
          album: "Elephant",
          releaseYear: 2003,
          releaseYearEvidenceUrl: "https://musicbrainz.org/release/example",
          titleAliases: [],
          artistAliases: [],
          genres: ["Rock"],
          difficulty: "MEDIUM",
        },
      }],
    }));
    await rm(path.join(root, "reviewed.json"));
    const result = await planProductionDraftBundle({
      projectRoot: root,
      inventoryPath: "inventory.json",
      reviewedPath: "reviewed.json",
      audioReviewsPath: "missing-audio-reviews.json",
      rightsPath: "missing-rights.json",
      recreationRoot: "missing-recreations",
      now: new Date("2026-09-08T13:00:00.000Z"),
    });
    expect(result.items).toEqual([]);
    expect(result.report.summary).toEqual({
      inventory: 1,
      validRecreations: 0,
      catalogueApproved: 0,
      audioApproved: 0,
      draftBundleEligible: 0,
      publicPublicationReady: 0,
    });
    expect(result.report.candidates[0]).toMatchObject({
      draftBundleEligible: false,
      publicPublicationReady: false,
      blockers: expect.arrayContaining([
        "MISSING_RECREATION",
        "MISSING_CATALOGUE_APPROVAL",
        "MISSING_RIGHTS_RECORD",
        "RIGHTS_NOT_PUBLIC",
        "LIVE_YOUTUBE_REFRESH_REQUIRED",
        "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
      ]),
    });
  });

  it("fails closed when a deterministic catalogue approval lacks its current evidence chain", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const reviewedPath = path.join(fixture.privateRoot, "reviewed.json");
    const reviewed = JSON.parse(await readFile(reviewedPath, "utf8")) as {
      records: Array<{ reviewedBy?: string }>;
    };
    reviewed.records[0]!.reviewedBy = EXACT_REVIEWER;
    await writeFile(reviewedPath, JSON.stringify(reviewed));

    const result = await planProductionDraftBundle({
      projectRoot: root,
      inventoryPath: "private/inventory.json",
      reviewedPath: "private/reviewed.json",
      toolchainAcknowledgementPath: "private/toolchain.json",
      audioReviewsPath: "private/missing-audio-reviews.json",
      rightsPath: "private/missing-rights.json",
      recreationRoot: "private/recreations",
      now: new Date("2026-09-08T14:00:00.000Z"),
    });

    expect(result.items).toEqual([]);
    expect(result.sourceInputs.automaticCatalogueEvidence).toBeNull();
    expect(result.report.summary.catalogueApproved).toBe(0);
    expect(result.report.candidates[0]).toMatchObject({
      draftBundleEligible: false,
      blockers: expect.arrayContaining(["STALE_CATALOGUE_EVIDENCE"]),
    });
    expect(result.report.candidates[0]?.detail).toMatch(/YouTube, Apple suggestion, and MusicBrainz/u);
  });

  it("fails closed when a manually selected catalogue evidence record changes", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const suggestionsPath = path.join(fixture.privateRoot, "suggestions.json");
    const suggestions = JSON.parse(await readFile(suggestionsPath, "utf8")) as {
      entries: Array<{ candidates: Array<{ apple: { trackViewUrl: string } }> }>;
    };
    suggestions.entries[0]!.candidates[0]!.apple.trackViewUrl =
      "https://music.apple.com/song/changed-selected-evidence";
    const changedSuggestions = Buffer.from(JSON.stringify(suggestions));
    await writeFile(suggestionsPath, changedSuggestions);
    const releasePath = path.join(fixture.privateRoot, "release.json");
    const release = JSON.parse(await readFile(releasePath, "utf8")) as {
      identitySuggestionsSha256: string;
    };
    release.identitySuggestionsSha256 = createHash("sha256")
      .update(changedSuggestions)
      .digest("hex");
    await writeFile(releasePath, JSON.stringify(release));

    const result = await planProductionDraftBundle({
      projectRoot: root,
      inventoryPath: "private/inventory.json",
      reviewedPath: "private/reviewed.json",
      youtubeEvidencePath: "private/youtube.json",
      identitySuggestionsPath: "private/suggestions.json",
      releaseEvidencePath: "private/release.json",
      toolchainAcknowledgementPath: "private/toolchain.json",
      audioReviewsPath: "private/missing-audio-reviews.json",
      rightsPath: "private/missing-rights.json",
      recreationRoot: "private/recreations",
      now: new Date("2026-09-08T14:00:00.000Z"),
    });

    expect(result.items).toEqual([]);
    expect(result.sourceInputs.manualCatalogueEvidence).not.toBeNull();
    expect(result.report.summary.catalogueApproved).toBe(0);
    expect(result.report.candidates[0]?.blockers).toContain("STALE_CATALOGUE_EVIDENCE");
  });

  it("requires an explicit noncommercial draft-staging toolchain acknowledgement", async () => {
    const root = await temporaryRoot();
    await writeBundleFixture(root);
    const result = await planProductionDraftBundle({
      projectRoot: root,
      inventoryPath: "private/inventory.json",
      reviewedPath: "private/reviewed.json",
      youtubeEvidencePath: "private/youtube.json",
      identitySuggestionsPath: "private/suggestions.json",
      releaseEvidencePath: "private/release.json",
      audioReviewsPath: "private/missing-audio-reviews.json",
      rightsPath: "private/missing-rights.json",
      toolchainAcknowledgementPath: "private/missing-toolchain.json",
      recreationRoot: "private/recreations",
      now: new Date("2026-09-08T14:00:00.000Z"),
    });

    expect(result.items).toEqual([]);
    expect(result.sourceInputs.toolchainAcknowledgementFingerprint).toBeNull();
    expect(result.report.candidates[0]).toMatchObject({
      draftBundleEligible: false,
      detail: expect.stringMatching(/acknowledgement/u),
      blockers: expect.arrayContaining(["MISSING_TOOLCHAIN_ACKNOWLEDGEMENT"]),
    });
  });

  it("treats rights keyed only to the video identity as stale catalogue rights", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    await recordProductionAudioReview({
      projectRoot: root,
      recreationRoot: "private/recreations",
      audioReviewsPath: "private/audio-reviews.json",
      youtubeVideoId: VIDEO_ID,
      reviewedBy: "Fixture reviewer",
      decision: "APPROVED",
      progressivePlaybackReviewed: true,
      synchronizationConfirmed: true,
      now: new Date("2026-09-08T13:00:00.000Z"),
    });
    const reviewed = JSON.parse(
      await readFile(path.join(fixture.privateRoot, "reviewed.json"), "utf8"),
    ) as { records: Array<Parameters<typeof reviewedCatalogueApprovalFingerprint>[0]> };
    const review = reviewed.records[0]!;
    const rightsPath = path.join(fixture.privateRoot, "rights.json");
    const rights = {
      schemaVersion: 1,
      records: [{
        youtubeVideoId: VIDEO_ID,
        catalogueApprovalFingerprint: review.identity.approvalFingerprint,
        rights: {
          status: "LICENSED",
          licensor: "Fixture licensor",
          evidence: "Fixture agreement",
          validUntil: "2027-09-08T00:00:00.000Z",
        },
      }],
    };
    await writeFile(rightsPath, JSON.stringify(rights));
    const options = {
      projectRoot: root,
      inventoryPath: "private/inventory.json",
      reviewedPath: "private/reviewed.json",
      youtubeEvidencePath: "private/youtube.json",
      identitySuggestionsPath: "private/suggestions.json",
      releaseEvidencePath: "private/release.json",
      toolchainAcknowledgementPath: "private/toolchain.json",
      audioReviewsPath: "private/audio-reviews.json",
      rightsPath: "private/rights.json",
      recreationRoot: "private/recreations",
      now: new Date("2026-09-08T14:00:00.000Z"),
    };

    const stale = await planProductionDraftBundle(options);
    expect(stale.report.candidates[0]?.blockers).toContain("STALE_RIGHTS_RECORD");
    expect(stale.items[0]?.item.rights).toEqual({ status: "RIGHTS_UNKNOWN" });

    rights.records[0]!.catalogueApprovalFingerprint =
      reviewedCatalogueApprovalFingerprint(review);
    await writeFile(rightsPath, JSON.stringify(rights));
    const current = await planProductionDraftBundle(options);
    expect(current.report.candidates[0]?.blockers).not.toContain("STALE_RIGHTS_RECORD");
    expect(current.items[0]?.item.rights).toMatchObject({ status: "LICENSED" });
  });

  it("rejects an incomplete recreation before it can be reviewed", async () => {
    const root = await temporaryRoot();
    await writeFile(path.join(root, "orchestration.json"), "{}\n");
    await expect(verifyReviewedHybridRecreation(root)).rejects.toThrow();
  });

  it("rejects recreation provenance that is not internally hash-bound", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const orchestrationPath = path.join(fixture.recreation, "orchestration.json");
    const orchestration = JSON.parse(await readFile(orchestrationPath, "utf8")) as {
      inputFingerprint: string;
    };
    orchestration.inputFingerprint = "9".repeat(64);
    await writeFile(orchestrationPath, JSON.stringify(orchestration));
    await expect(verifyReviewedHybridRecreation(fixture.recreation)).rejects.toThrow(
      "input fingerprint",
    );

    const secondRoot = await temporaryRoot();
    const secondFixture = await writeBundleFixture(secondRoot);
    const runnerPath = path.join(secondFixture.recreation, "receipt.json");
    const runner = JSON.parse(await readFile(runnerPath, "utf8")) as {
      inputs: Array<{ sha256: string }>;
    };
    runner.inputs[0]!.sha256 = "8".repeat(64);
    await writeFile(runnerPath, JSON.stringify(runner));
    await expect(verifyReviewedHybridRecreation(secondFixture.recreation)).rejects.toThrow(
      "checkpoint stems",
    );

    const thirdRoot = await temporaryRoot();
    const thirdFixture = await writeBundleFixture(thirdRoot);
    const renderReceiptPath = path.join(
      thirdFixture.recreation,
      "rendered",
      "render-receipt.json",
    );
    const renderReceipt = JSON.parse(await readFile(renderReceiptPath, "utf8")) as {
      soundfont: { sha256: string };
    };
    renderReceipt.soundfont.sha256 = "7".repeat(64);
    await writeFile(renderReceiptPath, JSON.stringify(renderReceipt));
    await expect(verifyReviewedHybridRecreation(thirdFixture.recreation)).rejects.toThrow(
      "checksum-pinned",
    );
  });

  it("requires and exactly verifies manual MIDI classification evidence", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const evidence = await addManualClassificationFixture(fixture.recreation);
    await expect(verifyReviewedHybridRecreation(fixture.recreation)).resolves.toMatchObject({
      manualClassification: {
        subjectSha256: evidence.subject,
        runnerProvenanceSha256: evidence.runnerProvenance,
        reviewedBy: "Fixture MIDI reviewer",
        assignments: [{ trackIndex: 2, assignedRole: "bass" }],
        classificationReceipt: {
          bytes: evidence.classificationBytes.byteLength,
          sha256: createHash("sha256").update(evidence.classificationBytes).digest("hex"),
        },
        resolution: {
          bytes: evidence.resolutionBytes.byteLength,
          sha256: createHash("sha256").update(evidence.resolutionBytes).digest("hex"),
        },
      },
    });

    await rm(path.join(fixture.recreation, "classification-resolution.json"));
    await expect(verifyReviewedHybridRecreation(fixture.recreation)).rejects.toThrow();

    const secondRoot = await temporaryRoot();
    const second = await writeBundleFixture(secondRoot);
    await addManualClassificationFixture(second.recreation);
    const resolutionPath = path.join(second.recreation, "classification-resolution.json");
    const resolution = JSON.parse(await readFile(resolutionPath, "utf8")) as {
      reviewed_by: string;
    };
    resolution.reviewed_by = "Tampered reviewer";
    await writeFile(resolutionPath, JSON.stringify(resolution));
    await expect(verifyReviewedHybridRecreation(second.recreation)).rejects.toThrow(
      "exact manual classification resolution",
    );
  });

  it("rejects recreation artifacts reached through a symbolic directory", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const rendered = path.join(fixture.recreation, "rendered");
    const relocated = path.join(root, "relocated-rendered");
    await rename(rendered, relocated);
    await symlink(relocated, rendered, process.platform === "win32" ? "junction" : "dir");
    await expect(verifyReviewedHybridRecreation(fixture.recreation)).rejects.toThrow("symbolic");
  });

  it("builds, resumes, and byte-verifies a draft-only self-contained bundle", async () => {
    const root = await temporaryRoot();
    const fixture = await writeBundleFixture(root);
    const classificationEvidence = await addManualClassificationFixture(fixture.recreation);
    const verified = await verifyReviewedHybridRecreation(fixture.recreation);
    await expect(recordProductionAudioReview({
      projectRoot: root,
      recreationRoot: "private/recreations",
      audioReviewsPath: "private/audio-reviews.json",
      youtubeVideoId: VIDEO_ID,
      reviewedBy: "Fixture reviewer",
      decision: "APPROVED",
    })).rejects.toThrow("explicit progressive-playback review");
    await expect(recordProductionAudioReview({
      projectRoot: root,
      recreationRoot: "private/recreations",
      audioReviewsPath: "private/audio-reviews.json",
      youtubeVideoId: VIDEO_ID,
      reviewedBy: "Fixture reviewer",
      decision: "APPROVED",
      progressivePlaybackReviewed: true,
      synchronizationConfirmed: true,
      now: new Date("2026-09-08T13:00:00.000Z"),
    })).resolves.toMatchObject({
      records: [{ artifactFingerprint: verified.artifactFingerprint }],
    });
    await expect(recordProductionAudioReview({
      projectRoot: root,
      recreationRoot: "private/recreations",
      audioReviewsPath: "private/audio-reviews.json",
      youtubeVideoId: VIDEO_ID,
      reviewedBy: "Fixture reviewer",
      decision: "REJECTED",
      reason: "Changed decision",
    })).rejects.toThrow("different immutable review decision");
    const options = {
      projectRoot: root,
      inventoryPath: "private/inventory.json",
      reviewedPath: "private/reviewed.json",
      youtubeEvidencePath: "private/youtube.json",
      identitySuggestionsPath: "private/suggestions.json",
      releaseEvidencePath: "private/release.json",
      toolchainAcknowledgementPath: "private/toolchain.json",
      audioReviewsPath: "private/audio-reviews.json",
      rightsPath: "private/missing-rights.json",
      recreationRoot: "private/recreations",
      outputRoot: "private/bundles",
      now: new Date("2026-09-08T14:00:00.000Z"),
    };
    const created = await buildProductionDraftBundle(options);
    expect(created).toMatchObject({
      status: "created",
      manifest: {
        policy: {
          intent: "DRAFT_IMPORT_ONLY",
          arrangementStatus: "DRAFT",
          revisionPublishedAt: null,
          mediaQuarantined: true,
          createDailyPuzzle: false,
          createPackItems: false,
          toolchainLicenseReviewRequired: true,
          toolchainPublicationClearanceRecorded: false,
        },
        items: [{
          youtubeVideoId: VIDEO_ID,
          rights: { status: "RIGHTS_UNKNOWN" },
          catalogue: { youtube: { viewCount: null, viewsVerified: false, refreshRequired: true } },
          arrangement: { synchronizationConfirmedAt: null, publishedAt: null },
          knownPublicationBlockers: [
            "LIVE_YOUTUBE_REFRESH_REQUIRED",
            "ADMIN_SYNC_RECONFIRMATION_REQUIRED",
            "TOOLCHAIN_LICENSE_REVIEW_REQUIRED",
            "RIGHTS_EVIDENCE_REQUIRED",
          ],
        }],
      },
    });
    const destination = created.destination;
    if (!destination || !created.manifest) throw new Error("Expected a created bundle.");
    const bundleJson = await readFile(path.join(destination, "bundle.json"), "utf8");
    const bundleFiles = (await readdir(destination, { recursive: true }))
      .map((entry) => entry.toString().replaceAll("\\", "/"));
    expect(bundleJson).not.toContain(path.resolve(root));
    expect(bundleJson).not.toContain(`song [${VIDEO_ID}].mp3`);
    expect(bundleFiles.filter((entry) => entry.endsWith(".json"))).toEqual(["bundle.json"]);
    expect(bundleFiles.some((entry) => entry.endsWith("runner-receipt.json"))).toBe(false);
    expect(bundleFiles.some((entry) => entry.endsWith("render-receipt.json"))).toBe(false);
    expect(created.manifest.items[0]!.provenance.orchestration).toEqual({
      bytes: verified.files.orchestration.bytes,
      sha256: verified.files.orchestration.sha256,
    });
    expect(created.manifest.items[0]!.provenance).toMatchObject({
      manualClassification: {
        subjectSha256: classificationEvidence.subject,
        midiSha256: verified.files.midi.sha256,
        reviewedBy: "Fixture MIDI reviewer",
        assignments: [{ trackIndex: 2, assignedRole: "bass" }],
      },
      models: [{
        repositoryUrl: "https://huggingface.co/MuScriptor/muscriptor-small",
        license: "CC-BY-NC-4.0",
        publicationClearanceRecorded: false,
      }],
      renderer: {
        soundfontSourceUrl: PRODUCTION_RENDERER_PROVENANCE.soundfont.sourceUrl,
        soundfontLicenseIdentifier: null,
        soundfontLicenseReviewRequired: true,
        fluidsynthDistributionUrl:
          PRODUCTION_RENDERER_PROVENANCE.fluidsynth.distributionUrl,
        fluidsynthArchiveSha256:
          PRODUCTION_RENDERER_PROVENANCE.fluidsynth.archiveSha256,
      },
    });
    await expect(verifyProductionDraftBundle(destination)).resolves.toMatchObject({
      bundleId: created.manifest.bundleId,
    });
    const tamperedClassification = JSON.parse(bundleJson) as {
      items: Array<{ provenance: { manualClassification: { reviewedBy: string } | null } }>;
    };
    tamperedClassification.items[0]!.provenance.manualClassification!.reviewedBy =
      "Tampered reviewer";
    await writeFile(path.join(destination, "bundle.json"), JSON.stringify(tamperedClassification));
    await expect(verifyProductionDraftBundle(destination)).rejects.toThrow();
    await writeFile(path.join(destination, "bundle.json"), bundleJson);
    const mediaDirectory = path.dirname(path.join(
      destination,
      ...created.manifest.items[0]!.arrangement.stems[0]!.bundlePath.split("/"),
    ));
    const relocatedMedia = path.join(root, "relocated-bundle-media");
    await rename(mediaDirectory, relocatedMedia);
    await symlink(
      relocatedMedia,
      mediaDirectory,
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(verifyProductionDraftBundle(destination)).rejects.toThrow("symbolic");
    await rm(mediaDirectory, { recursive: true, force: true });
    await rename(relocatedMedia, mediaDirectory);
    await expect(buildProductionDraftBundle(options)).resolves.toMatchObject({ status: "resumed" });
    const traversingManifest = JSON.parse(bundleJson) as {
      items: Array<{ provenance: { midi: { bundlePath: string } } }>;
    };
    traversingManifest.items[0]!.provenance.midi.bundlePath = "../outside.mid";
    await writeFile(path.join(destination, "bundle.json"), JSON.stringify(traversingManifest));
    await expect(verifyProductionDraftBundle(destination)).rejects.toThrow("safe relative");
    await writeFile(path.join(destination, "bundle.json"), bundleJson);
    const extra = path.join(destination, "unexpected.txt");
    await writeFile(extra, "not allowlisted");
    await expect(verifyProductionDraftBundle(destination)).rejects.toThrow("non-allowlisted");
    await rm(extra);
    const stem = created.manifest.items[0]!.arrangement.stems[0]!;
    await writeFile(path.join(destination, ...stem.bundlePath.split("/")), "tampered");
    await expect(verifyProductionDraftBundle(destination)).rejects.toThrow("Bundle file changed");
  }, 20_000);

  it("requires an explicit confirmation flag for CLI approvals", () => {
    expect(() => parseProductionBundleArguments([
      "review",
      "--video-id", VIDEO_ID,
      "--reviewed-by", "Operator",
      "--decision", "approved",
    ])).toThrow("--confirm-progressive-listen");
    expect(parseProductionBundleArguments([
      "review",
      "--video-id", VIDEO_ID,
      "--reviewed-by", "Operator",
      "--decision", "approved",
      "--confirm-progressive-listen",
    ])).toMatchObject({
      command: "review",
      decision: "APPROVED",
      confirmProgressiveListen: true,
    });
  });

  it("keeps verification and build commands explicit", () => {
    expect(() => parseProductionBundleArguments(["verify"])).toThrow("--bundle");
    expect(parseProductionBundleArguments(["verify", "--bundle", "var/bundle"]))
      .toMatchObject({ command: "verify", bundlePath: "var/bundle" });
    expect(parseProductionBundleArguments(["build"]))
      .toMatchObject({ command: "build" });
    expect(parseProductionBundleArguments([
      "build",
      "--youtube", "youtube.json",
      "--suggestions", "suggestions.json",
      "--release-evidence", "release.json",
    ])).toMatchObject({
      youtubeEvidencePath: "youtube.json",
      identitySuggestionsPath: "suggestions.json",
      releaseEvidencePath: "release.json",
    });
  });
});

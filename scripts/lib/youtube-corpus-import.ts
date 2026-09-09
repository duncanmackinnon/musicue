import type {
  DiscoveredYouTubeCorpusCandidate,
  DiscoveredYouTubeCorpusSnapshot,
} from "../../src/lib/catalog/youtube-corpus";
import {
  YOUTUBE_CORPUS_RETENTION_MS,
  youtubeApprovalFingerprint,
} from "../../src/lib/catalog/youtube-corpus";
import type { DatabaseClient } from "../../src/lib/server/db-core";

export { YOUTUBE_CORPUS_RETENTION_MS } from "../../src/lib/catalog/youtube-corpus";

export type YouTubeCorpusPersistenceRecord = {
  videoId: string;
  videoTitle: string;
  channelId: string;
  channelTitle: string;
  viewCount: bigint;
  durationSeconds: number;
  publishedAt: Date | null;
  fetchedAt: Date;
  expiresAt: Date;
  hydrationMethod: string;
  sourceRefsJson: string;
  approvalFingerprint: string;
};

export type YouTubeCorpusImportResult = {
  imported: number;
  identityReviewsReset: number;
  expiredRemoved: number;
  totalStored: number;
};

export function youtubeCorpusPersistenceRecord(
  candidate: DiscoveredYouTubeCorpusCandidate,
): YouTubeCorpusPersistenceRecord {
  const fetchedAt = new Date(candidate.fetchedAt);
  if (Number.isNaN(fetchedAt.valueOf())) throw new Error("Candidate fetchedAt is invalid.");
  const publishedAt = candidate.publishedAt ? new Date(candidate.publishedAt) : null;
  if (publishedAt && Number.isNaN(publishedAt.valueOf())) {
    throw new Error("Candidate publishedAt is invalid.");
  }
  return {
    videoId: candidate.videoId,
    videoTitle: candidate.videoTitle,
    channelId: candidate.channelId,
    channelTitle: candidate.channelTitle,
    viewCount: BigInt(candidate.viewCount),
    durationSeconds: candidate.durationSeconds,
    publishedAt,
    fetchedAt,
    expiresAt: new Date(fetchedAt.valueOf() + YOUTUBE_CORPUS_RETENTION_MS),
    hydrationMethod: candidate.hydrationMethod,
    sourceRefsJson: JSON.stringify(candidate.sourceRefs),
    approvalFingerprint: youtubeApprovalFingerprint(candidate),
  };
}

/**
 * Imports discovery evidence into its own review queue. It deliberately does
 * not create Artist, Song, Arrangement, Pack, or DailyPuzzle rows.
 */
export async function importYouTubeCorpusSnapshot(
  database: DatabaseClient,
  snapshot: DiscoveredYouTubeCorpusSnapshot,
  now = new Date(),
): Promise<YouTubeCorpusImportResult> {
  if (Number.isNaN(now.valueOf())) throw new Error("Import time must be valid.");
  const records = snapshot.candidates.map(youtubeCorpusPersistenceRecord);
  const futureEvidence = records.find((record) => record.fetchedAt.valueOf() > now.valueOf() + 5 * 60_000);
  if (futureEvidence) {
    throw new Error(`YouTube evidence for ${futureEvidence.videoId} is dated in the future.`);
  }

  return database.$transaction(async (transaction) => {
    const existing = await transaction.youTubeCorpusCandidate.findMany({
      where: { videoId: { in: records.map((record) => record.videoId) } },
      select: {
        videoId: true,
        videoTitle: true,
        channelId: true,
        reviewStatus: true,
      },
    });
    const existingByVideoId = new Map(existing.map((candidate) => [candidate.videoId, candidate]));
    let identityReviewsReset = 0;
    for (const record of records) {
      const previous = existingByVideoId.get(record.videoId);
      const identityChanged = previous !== undefined
        && (previous.videoTitle !== record.videoTitle || previous.channelId !== record.channelId);
      if (identityChanged && previous.reviewStatus !== "PENDING") identityReviewsReset += 1;
      const reviewStatus = identityChanged ? "PENDING" : previous?.reviewStatus ?? "PENDING";
      await transaction.youTubeCorpusCandidate.upsert({
        where: { videoId: record.videoId },
        create: { ...record, reviewStatus },
        update: { ...record, reviewStatus },
      });
    }
    const removed = await transaction.youTubeCorpusCandidate.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    const totalStored = await transaction.youTubeCorpusCandidate.count();
    return {
      imported: records.length,
      identityReviewsReset,
      expiredRemoved: removed.count,
      totalStored,
    };
  }, { timeout: 60_000 });
}

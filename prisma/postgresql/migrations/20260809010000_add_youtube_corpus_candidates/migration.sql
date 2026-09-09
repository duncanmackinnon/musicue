-- CreateTable
CREATE TABLE "YouTubeCorpusCandidate" (
    "videoId" TEXT NOT NULL,
    "videoTitle" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "channelTitle" TEXT NOT NULL,
    "viewCount" BIGINT NOT NULL,
    "durationSeconds" INTEGER NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "fetchedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "hydrationMethod" TEXT NOT NULL,
    "sourceRefsJson" TEXT NOT NULL,
    "approvalFingerprint" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "YouTubeCorpusCandidate_pkey" PRIMARY KEY ("videoId")
);

-- CreateIndex
CREATE INDEX "YouTubeCorpusCandidate_reviewStatus_viewCount_idx"
ON "YouTubeCorpusCandidate"("reviewStatus", "viewCount");

-- CreateIndex
CREATE INDEX "YouTubeCorpusCandidate_expiresAt_idx"
ON "YouTubeCorpusCandidate"("expiresAt");

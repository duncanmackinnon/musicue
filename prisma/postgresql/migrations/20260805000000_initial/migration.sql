-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "AnonymousSession" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnonymousSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RateLimitBucket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Artist" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Artist_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArtistAlias" (
    "id" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "normalizedValue" TEXT NOT NULL,

    CONSTRAINT "ArtistAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Song" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "artistId" TEXT NOT NULL,
    "releaseYear" INTEGER,
    "album" TEXT,
    "externalUrl" TEXT,
    "artworkPath" TEXT,
    "demo" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Song_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerVariant" (
    "id" TEXT NOT NULL,
    "songId" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "normalizedValue" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'TITLE',

    CONSTRAINT "AnswerVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Genre" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "Genre_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SongGenre" (
    "songId" TEXT NOT NULL,
    "genreId" TEXT NOT NULL,

    CONSTRAINT "SongGenre_pkey" PRIMARY KEY ("songId","genreId")
);

-- CreateTable
CREATE TABLE "RightsRecord" (
    "id" TEXT NOT NULL,
    "songId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sourceUrl" TEXT,
    "sourceLabel" TEXT,
    "jurisdiction" TEXT,
    "creatorOwner" TEXT,
    "arranger" TEXT,
    "rationale" TEXT,
    "licensor" TEXT,
    "evidence" TEXT,
    "validFrom" TIMESTAMP(3),
    "validUntil" TIMESTAMP(3),

    CONSTRAINT "RightsRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Arrangement" (
    "id" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "songId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "difficulty" TEXT NOT NULL DEFAULT 'MEDIUM',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Arrangement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArrangementRevision" (
    "id" TEXT NOT NULL,
    "arrangementId" TEXT NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "sampleRate" INTEGER NOT NULL DEFAULT 44100,
    "baseScore" INTEGER NOT NULL DEFAULT 1000,
    "extraStemPenalty" INTEGER NOT NULL DEFAULT 125,
    "wrongGuessPenalty" INTEGER NOT NULL DEFAULT 50,
    "defaultHintPenalty" INTEGER NOT NULL DEFAULT 75,
    "minimumSolvedScore" INTEGER NOT NULL DEFAULT 100,
    "syncConfirmedAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArrangementRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "storageKind" TEXT NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'audio/wav',
    "bytes" INTEGER NOT NULL,
    "checksumSha256" TEXT NOT NULL,
    "sampleRate" INTEGER NOT NULL,
    "frameCount" INTEGER NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "waveformJson" TEXT,
    "quarantined" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Stem" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "mediaAssetId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "instrument" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "trimStartMs" INTEGER NOT NULL DEFAULT 0,
    "trimEndMs" INTEGER,

    CONSTRAINT "Stem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Hint" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "penalty" INTEGER NOT NULL DEFAULT 75,

    CONSTRAINT "Hint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ValidationReport" (
    "id" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "valid" BOOLEAN NOT NULL,
    "issuesJson" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ValidationReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DailyPuzzle" (
    "id" TEXT NOT NULL,
    "dateKey" TEXT NOT NULL,
    "puzzleNumber" INTEGER NOT NULL,
    "revisionId" TEXT NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DailyPuzzle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Pack" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Pack_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PackItem" (
    "packId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "PackItem_pkey" PRIMARY KEY ("packId","position")
);

-- CreateTable
CREATE TABLE "Attempt" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "revisionId" TEXT NOT NULL,
    "dailyPuzzleId" TEXT,
    "partySessionId" TEXT,
    "partyRoundIndex" INTEGER,
    "mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "version" INTEGER NOT NULL DEFAULT 0,
    "revealedCount" INTEGER NOT NULL DEFAULT 1,
    "wrongGuessCount" INTEGER NOT NULL DEFAULT 0,
    "hintCount" INTEGER NOT NULL DEFAULT 0,
    "score" INTEGER NOT NULL DEFAULT 1000,
    "baseScoreSnapshot" INTEGER NOT NULL DEFAULT 1000,
    "extraStemPenaltySnapshot" INTEGER NOT NULL DEFAULT 125,
    "wrongGuessPenaltySnapshot" INTEGER NOT NULL DEFAULT 50,
    "defaultHintPenaltySnapshot" INTEGER NOT NULL DEFAULT 75,
    "minimumSolvedScoreSnapshot" INTEGER NOT NULL DEFAULT 100,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Attempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AttemptAction" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "expectedVersion" INTEGER NOT NULL,
    "resultVersion" INTEGER NOT NULL,
    "responseJson" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttemptAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Guess" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "submittedText" TEXT NOT NULL,
    "normalizedText" TEXT NOT NULL,
    "correct" BOOLEAN NOT NULL,
    "layerNumber" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Guess_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HintUse" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "hintId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "penalty" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HintUse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartySession" (
    "id" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "ownerSessionId" TEXT NOT NULL,
    "rounds" INTEGER NOT NULL,
    "deckJson" TEXT NOT NULL,
    "eventLogJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartySession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AnonymousSession_tokenHash_key" ON "AnonymousSession"("tokenHash");

-- CreateIndex
CREATE INDEX "RateLimitBucket_expiresAt_idx" ON "RateLimitBucket"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "RateLimitBucket_keyHash_action_windowStart_key" ON "RateLimitBucket"("keyHash", "action", "windowStart");

-- CreateIndex
CREATE INDEX "Artist_normalizedName_idx" ON "Artist"("normalizedName");

-- CreateIndex
CREATE INDEX "ArtistAlias_normalizedValue_idx" ON "ArtistAlias"("normalizedValue");

-- CreateIndex
CREATE UNIQUE INDEX "ArtistAlias_artistId_normalizedValue_key" ON "ArtistAlias"("artistId", "normalizedValue");

-- CreateIndex
CREATE UNIQUE INDEX "Song_slug_key" ON "Song"("slug");

-- CreateIndex
CREATE INDEX "Song_normalizedTitle_idx" ON "Song"("normalizedTitle");

-- CreateIndex
CREATE INDEX "AnswerVariant_normalizedValue_idx" ON "AnswerVariant"("normalizedValue");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerVariant_songId_normalizedValue_key" ON "AnswerVariant"("songId", "normalizedValue");

-- CreateIndex
CREATE UNIQUE INDEX "Genre_slug_key" ON "Genre"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "RightsRecord_songId_key" ON "RightsRecord"("songId");

-- CreateIndex
CREATE UNIQUE INDEX "Arrangement_publicKey_key" ON "Arrangement"("publicKey");

-- CreateIndex
CREATE UNIQUE INDEX "ArrangementRevision_arrangementId_revisionNumber_key" ON "ArrangementRevision"("arrangementId", "revisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_storageKey_key" ON "MediaAsset"("storageKey");

-- CreateIndex
CREATE UNIQUE INDEX "Stem_revisionId_slot_key" ON "Stem"("revisionId", "slot");

-- CreateIndex
CREATE UNIQUE INDEX "Hint_revisionId_position_key" ON "Hint"("revisionId", "position");

-- CreateIndex
CREATE INDEX "ValidationReport_revisionId_checkedAt_idx" ON "ValidationReport"("revisionId", "checkedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DailyPuzzle_dateKey_key" ON "DailyPuzzle"("dateKey");

-- CreateIndex
CREATE UNIQUE INDEX "DailyPuzzle_puzzleNumber_key" ON "DailyPuzzle"("puzzleNumber");

-- CreateIndex
CREATE INDEX "DailyPuzzle_published_dateKey_idx" ON "DailyPuzzle"("published", "dateKey");

-- CreateIndex
CREATE UNIQUE INDEX "Pack_slug_key" ON "Pack"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "PackItem_packId_revisionId_key" ON "PackItem"("packId", "revisionId");

-- CreateIndex
CREATE INDEX "Attempt_sessionId_mode_updatedAt_idx" ON "Attempt"("sessionId", "mode", "updatedAt");

-- CreateIndex
CREATE INDEX "Attempt_revisionId_status_idx" ON "Attempt"("revisionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Attempt_sessionId_dailyPuzzleId_key" ON "Attempt"("sessionId", "dailyPuzzleId");

-- CreateIndex
CREATE UNIQUE INDEX "Attempt_partySessionId_partyRoundIndex_key" ON "Attempt"("partySessionId", "partyRoundIndex");

-- CreateIndex
CREATE UNIQUE INDEX "AttemptAction_attemptId_requestId_key" ON "AttemptAction"("attemptId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "Guess_attemptId_normalizedText_key" ON "Guess"("attemptId", "normalizedText");

-- CreateIndex
CREATE UNIQUE INDEX "HintUse_attemptId_hintId_key" ON "HintUse"("attemptId", "hintId");

-- CreateIndex
CREATE UNIQUE INDEX "PartySession_publicKey_key" ON "PartySession"("publicKey");

-- CreateIndex
CREATE INDEX "PartySession_expiresAt_idx" ON "PartySession"("expiresAt");

-- AddForeignKey
ALTER TABLE "ArtistAlias" ADD CONSTRAINT "ArtistAlias_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Song" ADD CONSTRAINT "Song_artistId_fkey" FOREIGN KEY ("artistId") REFERENCES "Artist"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerVariant" ADD CONSTRAINT "AnswerVariant_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SongGenre" ADD CONSTRAINT "SongGenre_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SongGenre" ADD CONSTRAINT "SongGenre_genreId_fkey" FOREIGN KEY ("genreId") REFERENCES "Genre"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RightsRecord" ADD CONSTRAINT "RightsRecord_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Arrangement" ADD CONSTRAINT "Arrangement_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArrangementRevision" ADD CONSTRAINT "ArrangementRevision_arrangementId_fkey" FOREIGN KEY ("arrangementId") REFERENCES "Arrangement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stem" ADD CONSTRAINT "Stem_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Stem" ADD CONSTRAINT "Stem_mediaAssetId_fkey" FOREIGN KEY ("mediaAssetId") REFERENCES "MediaAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Hint" ADD CONSTRAINT "Hint_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ValidationReport" ADD CONSTRAINT "ValidationReport_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailyPuzzle" ADD CONSTRAINT "DailyPuzzle_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackItem" ADD CONSTRAINT "PackItem_packId_fkey" FOREIGN KEY ("packId") REFERENCES "Pack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackItem" ADD CONSTRAINT "PackItem_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attempt" ADD CONSTRAINT "Attempt_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AnonymousSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attempt" ADD CONSTRAINT "Attempt_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "ArrangementRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attempt" ADD CONSTRAINT "Attempt_dailyPuzzleId_fkey" FOREIGN KEY ("dailyPuzzleId") REFERENCES "DailyPuzzle"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Attempt" ADD CONSTRAINT "Attempt_partySessionId_fkey" FOREIGN KEY ("partySessionId") REFERENCES "PartySession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AttemptAction" ADD CONSTRAINT "AttemptAction_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "Attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guess" ADD CONSTRAINT "Guess_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "Attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HintUse" ADD CONSTRAINT "HintUse_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "Attempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartySession" ADD CONSTRAINT "PartySession_ownerSessionId_fkey" FOREIGN KEY ("ownerSessionId") REFERENCES "AnonymousSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;


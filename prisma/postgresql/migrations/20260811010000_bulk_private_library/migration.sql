-- Preserve evidence for the reviewed release year and prevent two catalogue
-- rows from claiming the same exact source-video observation.
ALTER TABLE "Song" ADD COLUMN "releaseYearEvidenceUrl" TEXT;
CREATE UNIQUE INDEX "Song_youtubeVideoId_key" ON "Song"("youtubeVideoId");

-- Source-bound gameplay revisions are immutable. The fingerprint includes
-- audio input/configuration plus reviewed answer, hint, difficulty, and
-- scoring metadata, so any gameplay change creates a new revision while
-- historical attempts keep the revision they originally referenced.
ALTER TABLE "ArrangementRevision" ADD COLUMN "sourceFingerprint" TEXT;
ALTER TABLE "ArrangementRevision" ADD COLUMN "selectable" BOOLEAN NOT NULL DEFAULT true;
CREATE UNIQUE INDEX "ArrangementRevision_arrangementId_sourceFingerprint_key"
  ON "ArrangementRevision"("arrangementId", "sourceFingerprint");

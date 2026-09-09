-- AlterTable
ALTER TABLE "Song"
ADD COLUMN "youtubeVideoId" TEXT,
ADD COLUMN "youtubeViewCount" BIGINT,
ADD COLUMN "youtubeViewsUpdatedAt" TIMESTAMP(3);

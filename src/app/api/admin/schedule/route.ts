import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { hasScheduleCollision } from "@/lib/game/scheduling";
import { validateStoredStemAssets } from "@/lib/server/admin-arrangements";
import { currentPlayerRevisionWhere } from "@/lib/server/publication-access";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";
const scheduleSchema = z.object({
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
  revisionId: z.string().min(1),
  published: z.boolean().default(true),
});

export async function GET(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const db = await database();
  const access = playerAccessForRequest(request);
  const schedule = await db.dailyPuzzle.findMany({
    include: { revision: { include: { arrangement: { include: { song: { include: { artist: true } } } } } } },
    orderBy: { dateKey: "asc" },
  });
  const revisions = await db.arrangementRevision.findMany({
    where: currentPlayerRevisionWhere(access),
    include: { arrangement: { include: { song: { include: { artist: true } } } } },
    orderBy: { publishedAt: "desc" },
  });
  return noStoreJson({
    schedule: schedule.map((item) => ({
      id: item.id,
      dateKey: item.dateKey,
      puzzleNumber: item.puzzleNumber,
      arrangementId: item.revision.arrangement.id,
      title: item.revision.arrangement.song.title,
      artist: item.revision.arrangement.song.artist.name,
      status: item.published ? "PUBLISHED" : "DRAFT",
    })),
    availableArrangements: revisions.map((revision) => ({
      id: revision.id,
      title: revision.arrangement.song.title,
      artist: revision.arrangement.song.artist.name,
      revision: revision.revisionNumber,
    })),
  });
}

export async function DELETE(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = z.object({ id: z.string().min(1), dateKey: z.string().optional() }).safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const db = await database();
  const existing = await db.dailyPuzzle.findUnique({ where: { id: parsed.data.id } });
  if (!existing) return noStoreJson({ error: { code: "NOT_FOUND", message: "Scheduled puzzle not found" } }, { status: 404 });
  await db.dailyPuzzle.delete({ where: { id: existing.id } });
  return noStoreJson({ deleted: true, id: existing.id });
}

export async function POST(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = scheduleSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const db = await database();
  const access = playerAccessForRequest(request, true);
  const collision = await db.dailyPuzzle.findUnique({ where: { dateKey: parsed.data.dateKey } });
  if (hasScheduleCollision(collision, parsed.data.revisionId)) {
    return noStoreJson({ error: { code: "SCHEDULE_COLLISION", message: "That canonical date already has a puzzle" } }, { status: 409 });
  }
  const revision = await db.arrangementRevision.findFirst({
    where: { id: parsed.data.revisionId, AND: [currentPlayerRevisionWhere(access)] },
    include: {
      stems: { include: { mediaAsset: true }, orderBy: { slot: "asc" } },
      validationReports: { orderBy: { checkedAt: "desc" }, take: 1 },
      arrangement: { include: { song: { include: { rights: true } } } },
    },
  });
  if (
    !revision
    || (revision.arrangement.status === "PUBLISHED" && revision.validationReports[0]?.valid !== true)
  ) {
    return noStoreJson({
      error: { code: "PUBLICATION_BLOCKED", message: "Only a player-accessible revision can be scheduled" },
    }, { status: 422 });
  }
  const mediaIssues = await validateStoredStemAssets(revision.stems);
  if (mediaIssues.length) {
    return noStoreJson({
      error: { code: "PUBLICATION_BLOCKED", message: "The revision's private media failed integrity validation" },
      validation: { valid: false, checkedAt: new Date().toISOString(), issues: mediaIssues },
    }, { status: 422 });
  }
  const latest = await db.dailyPuzzle.findFirst({ orderBy: { puzzleNumber: "desc" }, select: { puzzleNumber: true } });
  const puzzle = await db.dailyPuzzle.upsert({
    where: { dateKey: parsed.data.dateKey },
    create: { ...parsed.data, puzzleNumber: (latest?.puzzleNumber ?? 0) + 1 },
    update: { revisionId: parsed.data.revisionId, published: parsed.data.published },
  });
  return noStoreJson({
    id: puzzle.id,
    dateKey: puzzle.dateKey,
    puzzleNumber: puzzle.puzzleNumber,
    status: puzzle.published ? "PUBLISHED" : "DRAFT",
  }, { status: 201 });
}

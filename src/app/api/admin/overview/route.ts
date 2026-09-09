import type { NextRequest } from "next/server";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson } from "@/lib/server/http";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const db = await database();
  const [songs, arrangements, published, packs, blocked, nextDaily] = await Promise.all([
    db.song.count(),
    db.arrangement.count(),
    db.arrangement.count({ where: { status: "PUBLISHED" } }),
    db.pack.count(),
    db.arrangement.count({ where: { status: { in: ["BLOCKED", "DRAFT"] } } }),
    db.dailyPuzzle.findFirst({
      where: { dateKey: { gte: new Date().toISOString().slice(0, 10) }, published: true },
      include: { revision: { include: { arrangement: { include: { song: true } } } } },
      orderBy: { dateKey: "asc" },
    }),
  ]);
  return noStoreJson({
    counts: { songs, arrangements, published, packs, blocked },
    nextDaily: nextDaily ? {
      dateKey: nextDaily.dateKey,
      title: nextDaily.revision.arrangement.song.title,
      status: "PUBLISHED",
    } : null,
  });
}

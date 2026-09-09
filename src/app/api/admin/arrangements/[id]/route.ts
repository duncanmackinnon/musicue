import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { validateAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";
import { adminArrangementDetailDto } from "@/lib/server/admin-dto";

export const runtime = "nodejs";
const patchSchema = z.object({
  difficulty: z.enum(["EASY", "MEDIUM", "HARD"]).optional(),
  publish: z.boolean().optional(),
  syncConfirmed: z.boolean().optional(),
  genres: z.array(z.string().trim().min(1).max(64)).max(10).optional(),
  trimStartMs: z.number().int().nonnegative().optional(),
  trimEndMs: z.number().int().nonnegative().optional(),
});

async function getArrangement(id: string) {
  const db = await database();
  return db.arrangement.findUnique({
    where: { id },
    include: {
      song: { include: { artist: true, rights: true, genres: { include: { genre: true } }, answerVariants: true } },
      revisions: {
        include: { stems: { include: { mediaAsset: true }, orderBy: { slot: "asc" } }, hints: { orderBy: { position: "asc" } }, validationReports: { orderBy: { checkedAt: "desc" } } },
        orderBy: { revisionNumber: "desc" },
      },
    },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request);
  if (denied) return denied;
  const { id } = await params;
  const arrangement = await getArrangement(id);
  return arrangement
    ? noStoreJson(adminArrangementDetailDto(arrangement))
    : noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = patchSchema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const db = await database();
  const arrangement = await getArrangement(id);
  if (!arrangement) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
  const revision = arrangement.revisions[0];
  if (!revision) return noStoreJson({ error: { code: "BAD_REQUEST", message: "Arrangement has no revision" } }, { status: 422 });
  const editingRevision = parsed.data.syncConfirmed !== undefined
    || parsed.data.trimStartMs !== undefined
    || parsed.data.trimEndMs !== undefined;
  if (editingRevision && revision.publishedAt) {
    return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot be edited" } }, { status: 409 });
  }
  if ((parsed.data.difficulty !== undefined || parsed.data.genres !== undefined)
    && arrangement.revisions.some((candidate) => candidate.publishedAt)) {
    return noStoreJson({
      error: { code: "IMMUTABLE_PUBLISHED_CATALOGUE", message: "Difficulty and genres used by a published revision are immutable" },
    }, { status: 409 });
  }
  if (parsed.data.syncConfirmed !== undefined) {
    await db.arrangementRevision.update({
      where: { id: revision.id },
      data: { syncConfirmedAt: parsed.data.syncConfirmed ? new Date() : null },
    });
  }
  if (parsed.data.difficulty) {
    await db.arrangement.update({ where: { id }, data: { difficulty: parsed.data.difficulty } });
  }
  if (parsed.data.trimStartMs !== undefined || parsed.data.trimEndMs !== undefined) {
    await db.stem.updateMany({
      where: { revisionId: revision.id },
      data: {
        ...(parsed.data.trimStartMs !== undefined ? { trimStartMs: parsed.data.trimStartMs } : {}),
        ...(parsed.data.trimEndMs !== undefined ? { trimEndMs: parsed.data.trimEndMs || null } : {}),
      },
    });
  }
  if (parsed.data.genres) {
    const genreIds: string[] = [];
    for (const label of parsed.data.genres) {
      const slug = label.toLocaleLowerCase().normalize("NFKC").replaceAll(/[^a-z0-9]+/gu, "-").replaceAll(/^-|-$/gu, "");
      const genre = await db.genre.upsert({ where: { slug }, create: { slug, label }, update: { label } });
      genreIds.push(genre.id);
    }
    await db.songGenre.deleteMany({ where: { songId: arrangement.song.id } });
    for (const genreId of genreIds) {
      await db.songGenre.create({ data: { songId: arrangement.song.id, genreId } });
    }
  }
  if (parsed.data.publish) {
    const validated = await validateAdminArrangement(id);
    if (!validated) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
    const { revision: current, report } = validated;
    if (!report.valid) return noStoreJson(report, { status: 422 });
    await db.$transaction([
      db.arrangementRevision.update({ where: { id: current.id }, data: { publishedAt: current.publishedAt ?? new Date() } }),
      db.arrangement.update({ where: { id }, data: { status: "PUBLISHED" } }),
      db.mediaAsset.updateMany({
        where: { id: { in: current.stems.map((stem) => stem.mediaAssetId) } },
        data: { quarantined: false },
      }),
    ]);
  }
  return noStoreJson(adminArrangementDetailDto((await getArrangement(id))!));
}

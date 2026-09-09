import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, loadAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const schema = z.object({ stemId: z.string().min(1), direction: z.union([z.literal(-1), z.literal(1)]) });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const arrangement = await loadAdminArrangement(id);
  const revision = arrangement?.revisions[0];
  if (!revision) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
  if (revision.publishedAt) return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot be edited" } }, { status: 409 });
  const stems = revision.stems;
  const current = stems.find((stem) => stem.id === parsed.data.stemId);
  const adjacent = current ? stems.find((stem) => stem.slot === current.slot + parsed.data.direction) : undefined;
  if (!current || !adjacent) return noStoreJson({ error: { code: "BAD_REQUEST", message: "Stem cannot move in that direction" } }, { status: 422 });
  const db = await database();
  await db.$transaction([
    db.stem.update({ where: { id: current.id }, data: { slot: 99 } }),
    db.stem.update({ where: { id: adjacent.id }, data: { slot: current.slot } }),
    db.stem.update({ where: { id: current.id }, data: { slot: adjacent.slot } }),
  ]);
  return noStoreJson(await adminArrangementDtoById(id));
}

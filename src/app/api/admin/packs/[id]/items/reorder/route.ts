import type { NextRequest } from "next/server";
import { z } from "zod";
import { adminPackDto } from "@/lib/server/admin-dto";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const schema = z.object({ itemId: z.string().min(1), direction: z.union([z.literal(-1), z.literal(1)]) });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const db = await database();
  const items = await db.packItem.findMany({ where: { packId: id }, orderBy: { position: "asc" } });
  const current = items.find((item) => item.revisionId === parsed.data.itemId);
  const adjacent = current ? items.find((item) => item.position === current.position + parsed.data.direction) : undefined;
  if (!current || !adjacent) return noStoreJson({ error: { code: "BAD_REQUEST", message: "Pack item cannot move in that direction" } }, { status: 422 });
  await db.$transaction([
    db.packItem.update({ where: { packId_position: { packId: id, position: current.position } }, data: { position: 9999 } }),
    db.packItem.update({ where: { packId_position: { packId: id, position: adjacent.position } }, data: { position: current.position } }),
    db.packItem.update({ where: { packId_position: { packId: id, position: 9999 } }, data: { position: adjacent.position } }),
  ]);
  const pack = await db.pack.findUnique({
    where: { id },
    include: { items: { include: { revision: { include: { arrangement: { include: { song: { include: { artist: true } } } } } } }, orderBy: { position: "asc" } } },
  });
  return pack ? noStoreJson(adminPackDto(pack)) : noStoreJson({ error: { code: "NOT_FOUND", message: "Pack not found" } }, { status: 404 });
}

import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, loadAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const schema = z.object({ confirmed: z.boolean() });

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const revision = (await loadAdminArrangement(id))?.revisions[0];
  if (!revision || revision.publishedAt) return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot be edited" } }, { status: 409 });
  const db = await database();
  await db.arrangementRevision.update({ where: { id: revision.id }, data: { syncConfirmedAt: parsed.data.confirmed ? new Date() : null } });
  return noStoreJson(await adminArrangementDtoById(id));
}

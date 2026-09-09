import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, validateAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const schema = z.object({ expectedRevision: z.number().int().positive().optional() });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse((await readJson(request)) ?? {});
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const validated = await validateAdminArrangement(id);
  if (!validated) return noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
  if (parsed.data.expectedRevision && parsed.data.expectedRevision !== validated.revision.revisionNumber) {
    return noStoreJson({ error: { code: "VERSION_CONFLICT", message: "A newer revision exists" } }, { status: 409 });
  }
  if (!validated.report.valid) return noStoreJson({ error: { code: "PUBLICATION_BLOCKED", message: "Validation must pass before publication" }, validation: validated.report }, { status: 422 });
  const db = await database();
  await db.$transaction([
    db.arrangementRevision.update({
      where: { id: validated.revision.id },
      data: { publishedAt: validated.revision.publishedAt ?? new Date() },
    }),
    db.arrangement.update({ where: { id }, data: { status: "PUBLISHED" } }),
    db.mediaAsset.updateMany({
      where: { id: { in: validated.revision.stems.map((stem) => stem.mediaAssetId) } },
      data: { quarantined: false },
    }),
  ]);
  return noStoreJson(await adminArrangementDtoById(id));
}

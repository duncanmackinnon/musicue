import type { NextRequest } from "next/server";
import { z } from "zod";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, loadAdminArrangement } from "@/lib/server/admin-arrangements";
import { database } from "@/lib/server/db";
import { noStoreJson, readJson, validationError } from "@/lib/server/http";

export const runtime = "nodejs";
const schema = z.object({ hints: z.array(z.object({
  type: z.string().trim().min(1).max(50).default("TEXT"),
  content: z.string().trim().min(1).max(500),
  penalty: z.number().int().min(0).max(500),
})).min(3).max(10) });

export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const parsed = schema.safeParse(await readJson(request));
  if (!parsed.success) return validationError(parsed.error);
  const { id } = await params;
  const arrangement = await loadAdminArrangement(id);
  const revision = arrangement?.revisions[0];
  if (!revision || revision.publishedAt) return noStoreJson({ error: { code: "IMMUTABLE_REVISION", message: "Published revisions cannot be edited" } }, { status: 409 });
  const db = await database();
  await db.$transaction(async (transaction) => {
    await transaction.hint.deleteMany({ where: { revisionId: revision.id } });
    for (const [index, hint] of parsed.data.hints.entries()) {
      await transaction.hint.create({ data: { revisionId: revision.id, position: index + 1, ...hint } });
    }
  });
  return noStoreJson(await adminArrangementDtoById(id));
}

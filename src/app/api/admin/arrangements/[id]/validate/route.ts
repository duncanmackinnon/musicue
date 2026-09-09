import type { NextRequest } from "next/server";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { adminArrangementDtoById, validateAdminArrangement } from "@/lib/server/admin-arrangements";
import { noStoreJson } from "@/lib/server/http";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const { id } = await params;
  const validated = await validateAdminArrangement(id);
  return validated
    ? noStoreJson(await adminArrangementDtoById(id))
    : noStoreJson({ error: { code: "NOT_FOUND", message: "Arrangement not found" } }, { status: 404 });
}

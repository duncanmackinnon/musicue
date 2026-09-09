import type { NextRequest } from "next/server";
import { adminPackDto } from "@/lib/server/admin-dto";
import { rejectUnauthenticatedAdmin } from "@/lib/server/admin-api";
import { database } from "@/lib/server/db";
import { noStoreJson } from "@/lib/server/http";
import { validateStoredStemAssets } from "@/lib/server/admin-arrangements";
import { currentPlayerRevisionWhere } from "@/lib/server/publication-access";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const denied = rejectUnauthenticatedAdmin(request, true);
  if (denied) return denied;
  const { id } = await params;
  const db = await database();
  let pack = await db.pack.findUnique({
    where: { id },
    include: { items: { include: { revision: { include: { stems: { include: { mediaAsset: true } }, validationReports: { orderBy: { checkedAt: "desc" }, take: 1 }, arrangement: { include: { song: { include: { artist: true, rights: true } } } } } } }, orderBy: { position: "asc" } } },
  });
  if (!pack) return noStoreJson({ error: { code: "NOT_FOUND", message: "Pack not found" } }, { status: 404 });
  const access = playerAccessForRequest(request, true);
  const accessibleRevisionIds = new Set((await db.arrangementRevision.findMany({
    where: {
      id: { in: pack.items.map((item) => item.revision.id) },
      AND: [currentPlayerRevisionWhere(access)],
    },
    select: { id: true },
  })).map((revision) => revision.id));
  const blocked = pack.items.length === 0 || pack.items.some((item) =>
    !accessibleRevisionIds.has(item.revision.id)
    || (item.revision.arrangement.status === "PUBLISHED" && item.revision.validationReports[0]?.valid !== true),
  );
  if (blocked) return noStoreJson({ error: { code: "PUBLICATION_BLOCKED", message: "Every pack item must be player-accessible" } }, { status: 422 });
  for (const item of pack.items) {
    if ((await validateStoredStemAssets(item.revision.stems)).length) {
      return noStoreJson({ error: { code: "PUBLICATION_BLOCKED", message: "Every pack item's private media must pass integrity validation" } }, { status: 422 });
    }
  }
  await db.pack.update({ where: { id }, data: { published: true } });
  pack = await db.pack.findUnique({
    where: { id },
    include: { items: { include: { revision: { include: { stems: { include: { mediaAsset: true } }, validationReports: { orderBy: { checkedAt: "desc" }, take: 1 }, arrangement: { include: { song: { include: { artist: true, rights: true } } } } } } }, orderBy: { position: "asc" } } },
  });
  return noStoreJson(adminPackDto(pack!));
}

import type { NextRequest } from "next/server";
import { apiError, noStoreJson } from "@/lib/server/http";
import { getPublishedPack } from "@/lib/server/public-packs";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const pack = await getPublishedPack(slug, playerAccessForRequest(request));
  return pack
    ? noStoreJson(pack)
    : apiError(404, "NOT_FOUND", "Published pack not found");
}

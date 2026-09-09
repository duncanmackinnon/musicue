import type { NextRequest } from "next/server";
import { listPublishedPacks } from "@/lib/server/public-packs";
import { noStoreJson } from "@/lib/server/http";
import { playerAccessForRequest } from "@/lib/server/player-access";
import type { PublicPackCatalogue } from "@/types/packs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return noStoreJson({
    packs: await listPublishedPacks(playerAccessForRequest(request)),
  } satisfies PublicPackCatalogue);
}

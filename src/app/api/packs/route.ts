import { listPublishedPacks } from "@/lib/server/public-packs";
import { noStoreJson } from "@/lib/server/http";
import type { PublicPackCatalogue } from "@/types/packs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return noStoreJson({ packs: await listPublishedPacks() } satisfies PublicPackCatalogue);
}

import { apiError, noStoreJson } from "@/lib/server/http";
import { getPublishedPack } from "@/lib/server/public-packs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
) {
  const { slug } = await params;
  const pack = await getPublishedPack(slug);
  return pack
    ? noStoreJson(pack)
    : apiError(404, "NOT_FOUND", "Published pack not found");
}

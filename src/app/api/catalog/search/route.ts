import type { NextRequest } from "next/server";
import { normalizeCatalogueText } from "@/lib/catalog/normalize";
import { rankCatalogueMatches } from "@/lib/catalog/search";
import { database } from "@/lib/server/db";
import { noStoreJson, apiError } from "@/lib/server/http";
import { consumeRateLimit, requestIpPrincipal } from "@/lib/server/rate-limit";
import { requireAnonymousSession } from "@/lib/server/session";
import { createCandidateToken } from "@/lib/server/tokens";
import { currentPlayerSongWhere } from "@/lib/server/publication-access";
import { playerAccessForRequest } from "@/lib/server/player-access";
import type { SearchCandidate } from "@/types/game";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams.get("q") ?? "";
  const queryKey = normalizeCatalogueText(query);
  if (queryKey.length < 2 || queryKey.length > 120) return noStoreJson([] satisfies SearchCandidate[]);
  const session = await requireAnonymousSession(request);
  const limit = await consumeRateLimit({
    principal: session?.id ?? requestIpPrincipal(request),
    action: "catalog-search",
    limit: 60,
    windowSeconds: 60,
  });
  if (!limit.allowed) {
    const response = apiError(429, "RATE_LIMITED", "Too many searches; try again shortly");
    response.headers.set("Retry-After", String(limit.retryAfterSeconds));
    return response;
  }
  const db = await database();
  const songs = await db.song.findMany({
    where: currentPlayerSongWhere(playerAccessForRequest(request)),
    include: { artist: { include: { aliases: true } }, answerVariants: true },
    orderBy: [{ youtubeViewCount: "desc" }, { title: "asc" }],
    take: 1_000,
  });
  const matches = rankCatalogueMatches(songs.map((song) => ({
    id: song.id,
    title: song.title,
    normalizedTitle: song.normalizedTitle,
    artist: song.artist.name,
    normalizedArtist: song.artist.normalizedName,
    titleAliases: song.answerVariants.map((variant) => variant.value),
    artistAliases: song.artist.aliases.map((alias) => alias.value),
    youtubeViewCount: song.youtubeViewCount,
  })), query);
  return noStoreJson(matches.map((song): SearchCandidate => ({
    token: createCandidateToken(song.id),
    title: song.title,
    artist: song.artist,
    display: `${song.title} — ${song.artist}`,
  })));
}

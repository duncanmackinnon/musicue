import type { NextRequest } from "next/server";
import { getTodayPuzzle, toPublicPuzzle } from "@/lib/server/attempts";
import { apiError, noStoreJson } from "@/lib/server/http";
import { playerAccessForRequest } from "@/lib/server/player-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const puzzle = await getTodayPuzzle(playerAccessForRequest(request));
  return puzzle
    ? noStoreJson(toPublicPuzzle(puzzle))
    : apiError(404, "NOT_FOUND", "No published puzzle is scheduled for today");
}

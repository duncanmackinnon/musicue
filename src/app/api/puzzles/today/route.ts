import { getTodayPuzzle, toPublicPuzzle } from "@/lib/server/attempts";
import { apiError, noStoreJson } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const puzzle = await getTodayPuzzle();
  return puzzle
    ? noStoreJson(toPublicPuzzle(puzzle))
    : apiError(404, "NOT_FOUND", "No published puzzle is scheduled for today");
}

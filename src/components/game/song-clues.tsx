import type { PublicPuzzle } from "@/types/game";

function formatViewCount(value: string): { compact: string; exact: string } | null {
  if (!/^\d+$/u.test(value)) return null;
  try {
    const count = BigInt(value);
    return {
      compact: new Intl.NumberFormat("en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(count),
      exact: new Intl.NumberFormat("en-US").format(count),
    };
  } catch {
    return null;
  }
}

export function SongClues({ puzzle }: { puzzle: Pick<PublicPuzzle, "releaseYear" | "youtubeViewCount"> }) {
  const youtubeViews = puzzle.youtubeViewCount ? formatViewCount(puzzle.youtubeViewCount) : null;
  if (!puzzle.releaseYear && !youtubeViews) return null;

  return (
    <dl aria-label="Song clues" className="mb-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-muted">
      {puzzle.releaseYear ? (
        <div className="inline-flex gap-1">
          <dt>Released</dt>
          <dd className="font-bold text-foreground tabular-nums">{puzzle.releaseYear}</dd>
        </div>
      ) : null}
      {youtubeViews ? (
        <div className="inline-flex gap-1">
          <dt>YouTube video views</dt>
          <dd className="font-bold text-foreground tabular-nums" title={`${youtubeViews.exact} YouTube video views`}>
            {youtubeViews.compact}
          </dd>
        </div>
      ) : null}
    </dl>
  );
}

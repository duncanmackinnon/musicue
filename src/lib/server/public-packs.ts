import "server-only";

import type { Prisma } from "@/lib/server/generated/sqlite/client";
import { database } from "@/lib/server/db";
import {
  currentPlayerRevisionWhere,
  PUBLIC_PLAYER_ACCESS,
  type PlayerAccessContext,
} from "@/lib/server/publication-access";
import type { PublicPackDetail, PublicPackSummary } from "@/types/packs";

type PublicPackRecord = {
  slug: string;
  title: string;
  description: string | null;
  items: Array<{
    position: number;
    revision: {
      arrangement: {
        difficulty: string;
      };
    };
  }>;
};

function publishedPackWhere(
  access: PlayerAccessContext,
  now = new Date(),
): Prisma.PackWhereInput {
  return {
    published: true,
    items: {
      some: {},
      every: {
        revision: {
          AND: [currentPlayerRevisionWhere(access, now)],
        },
      },
    },
  };
}

const publicPackSelect = {
  slug: true,
  title: true,
  description: true,
  items: {
    orderBy: { position: "asc" },
    select: {
      position: true,
      revision: {
        select: {
          arrangement: {
            select: { difficulty: true },
          },
        },
      },
    },
  },
} as const;

function difficultyLabel(items: PublicPackRecord["items"]): PublicPackSummary["difficulty"] {
  const values = new Set(items.map((item) => item.revision.arrangement.difficulty.toUpperCase()));
  if (values.size !== 1) return "Mixed";
  const [value] = values;
  if (value === "EASY") return "Easy";
  if (value === "HARD") return "Hard";
  return "Medium";
}

function publicPackCopy(pack: Pick<PublicPackRecord, "slug" | "title" | "description">) {
  if (pack.slug === "private-library") {
    return {
      title: "Song Library",
      description: "Popular songs ready to play.",
    };
  }
  return { title: pack.title, description: pack.description };
}

export function toPublicPackDetail(pack: PublicPackRecord): PublicPackDetail {
  const ordered = [...pack.items].sort((left, right) => left.position - right.position);
  const copy = publicPackCopy(pack);
  return {
    slug: pack.slug,
    title: copy.title,
    description: copy.description,
    itemCount: ordered.length,
    difficulty: difficultyLabel(ordered),
    // Pack order is public, but revision/song identifiers remain server-only.
    steps: ordered.map((_, index) => ({ ordinal: index + 1 })),
  };
}

export async function listPublishedPacks(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<PublicPackSummary[]> {
  const db = await database();
  const packs = await db.pack.findMany({
    where: publishedPackWhere(access),
    select: publicPackSelect,
    orderBy: [{ title: "asc" }, { slug: "asc" }],
  });
  return packs.map((pack) => {
    const detail = toPublicPackDetail(pack);
    return {
      slug: detail.slug,
      title: detail.title,
      description: detail.description,
      itemCount: detail.itemCount,
      difficulty: detail.difficulty,
    };
  });
}

export async function getPublishedPack(
  slug: string,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
): Promise<PublicPackDetail | null> {
  const db = await database();
  const pack = await db.pack.findFirst({
    where: { slug, ...publishedPackWhere(access) },
    select: publicPackSelect,
  });
  return pack ? toPublicPackDetail(pack) : null;
}

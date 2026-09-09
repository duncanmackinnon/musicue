import "server-only";

import { productConfig } from "@/config/product";
import { privateLibraryLocalEnvironmentEnabled } from "@/lib/catalog/private-library-local-policy";
import { rightsPermitPublicAccess, type RightsInput } from "@/lib/catalog/publication";
import type { Prisma } from "@/lib/server/generated/sqlite/client";

type PlayerAccessEnvironment = Record<string, string | undefined>;

export type PlayerAccessContext = Readonly<{
  operatorAuthenticated: boolean;
}>;

export const PUBLIC_PLAYER_ACCESS: PlayerAccessContext = Object.freeze({
  operatorAuthenticated: false,
});

type PlayerAccessArrangement = {
  status: string;
  song: {
    demo?: boolean;
    rights?: RightsInput | null;
  };
};

/**
 * The local private-library branch is deliberately fail-closed. It is
 * available only for an explicitly enabled, non-production loopback
 * SQLite/filesystem process and can never itself be activated on Vercel.
 */
export function privateLibraryModeEnabled(
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  return environment.PRIVATE_LIBRARY_MODE === "true"
    && privateLibraryLocalEnvironmentEnabled(environment);
}

/**
 * Hosted private play is a separate, production-only opt-in. The environment
 * gate alone never grants access: a request must also carry a verified
 * administrator session through {@link PlayerAccessContext}.
 */
export function privateLibraryHostedOperatorModeEnabled(
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  return environment.PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE === "true"
    && environment.VERCEL === "1"
    && environment.VERCEL_ENV === "production"
    && environment.NODE_ENV === "production"
    && environment.DATABASE_KIND === "postgresql"
    && environment.MEDIA_STORAGE === "blob";
}

/** Complete private-play gate shared by database filters and media checks. */
export function privateLibraryPlayerAccessEnabled(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  return privateLibraryModeEnabled(environment)
    || (
      access.operatorAuthenticated
      && privateLibraryHostedOperatorModeEnabled(environment)
    );
}

/**
 * Runtime gate for content that was valid when published but may later fall
 * outside a licensed term. Evidence fields are frozen and checked during
 * publication; this query prevents expired or not-yet-active licences from
 * entering any player-facing selection path.
 */
export function currentPublicRightsWhere(now = new Date()): Prisma.RightsRecordWhereInput {
  return {
    OR: [
      { status: "ORIGINAL" },
      { status: "PUBLIC_DOMAIN" },
      {
        status: "LICENSED",
        validUntil: { gt: now },
        OR: [{ validFrom: null }, { validFrom: { lte: now } }],
      },
    ],
  };
}

export function currentPublicSongWhere(
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): Prisma.SongWhereInput {
  const tiers = productConfig.publication.popularity.tiers;
  const popularityTiers: Prisma.SongWhereInput[] = tiers.map((tier, index) => {
    const nextNewerBoundary = index === 0
      ? null
      : tiers[index - 1]?.minimumReleaseYear ?? null;
    const releaseYear = tier.minimumReleaseYear === null
      ? { lt: nextNewerBoundary ?? undefined }
      : {
          gte: tier.minimumReleaseYear,
          ...(nextNewerBoundary === null ? {} : { lt: nextNewerBoundary }),
        };
    return {
      releaseYear,
      youtubeVideoId: { not: null },
      youtubeViewsVerified: true,
      youtubeViewCount: { gte: BigInt(tier.minimumVideoViews) },
    };
  });
  const allowDemonstrationFixtures = environment.ALLOW_DEMO_CATALOGUE === "true";

  return {
    rights: { is: currentPublicRightsWhere(now) },
    OR: [
      ...(allowDemonstrationFixtures ? [{ demo: true }] : []),
      { demo: false, OR: popularityTiers },
    ],
  };
}

function privateLibrarySongWhere(): Prisma.SongWhereInput {
  return {
    demo: false,
    rights: { is: { status: "INTERNAL_TESTING" } },
  };
}

function publicArrangementWhere(
  now: Date,
  environment: PlayerAccessEnvironment,
): Prisma.ArrangementWhereInput {
  return {
    status: "PUBLISHED",
    song: currentPublicSongWhere(now, environment),
  };
}

function privateArrangementWhere(): Prisma.ArrangementWhereInput {
  return {
    status: "PRIVATE",
    song: privateLibrarySongWhere(),
  };
}

/** The complete arrangement-level gate used by player-facing queries. */
export function currentPlayerArrangementWhere(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): Prisma.ArrangementWhereInput {
  const publicBranch = publicArrangementWhere(now, environment);
  return privateLibraryPlayerAccessEnabled(access, environment)
    ? { OR: [publicBranch, privateArrangementWhere()] }
    : publicBranch;
}

/**
 * Public revisions retain the immutable publication marker. PRIVATE status is
 * the separate private-play activation marker, so private revisions intentionally do
 * not need (and should not receive) a public `publishedAt` value.
 */
export function currentPlayerRevisionWhere(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): Prisma.ArrangementRevisionWhereInput {
  const publicBranch: Prisma.ArrangementRevisionWhereInput = {
    publishedAt: { not: null },
    arrangement: publicArrangementWhere(now, environment),
  };
  return privateLibraryPlayerAccessEnabled(access, environment)
    ? {
        OR: [
          publicBranch,
          {
            selectable: true,
            sourceFingerprint: { not: null },
            arrangement: privateArrangementWhere(),
          },
        ],
      }
    : publicBranch;
}

/** Song gate for autocomplete and ambiguity checks. */
export function currentPlayerSongWhere(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): Prisma.SongWhereInput {
  const publicBranch: Prisma.SongWhereInput = {
    AND: [
      currentPublicSongWhere(now, environment),
      {
        arrangements: {
          some: {
            status: "PUBLISHED",
            revisions: { some: { publishedAt: { not: null } } },
          },
        },
      },
    ],
  };
  if (!privateLibraryPlayerAccessEnabled(access, environment)) return publicBranch;
  return {
    OR: [
      publicBranch,
      {
        AND: [
          privateLibrarySongWhere(),
          {
            arrangements: {
              some: {
                status: "PRIVATE",
                revisions: { some: { selectable: true, sourceFingerprint: { not: null } } },
              },
            },
          },
        ],
      },
    ],
  };
}

/** Secondary in-memory media-grant check after the database access filter. */
export function arrangementRightsPermitPlayerAccess(
  arrangement: PlayerAccessArrangement,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  if (arrangement.status === "PRIVATE") {
    return privateLibraryPlayerAccessEnabled(access, environment)
      && arrangement.song.demo !== true
      && arrangement.song.rights?.status === "INTERNAL_TESTING";
  }
  return arrangement.status === "PUBLISHED"
    && rightsPermitPublicAccess(arrangement.song.rights, now);
}

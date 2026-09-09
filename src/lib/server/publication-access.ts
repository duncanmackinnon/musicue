import "server-only";

import { productConfig } from "@/config/product";
import {
  BULK_PRIVATE_LIBRARY_PACK,
  bulkPrivateLibraryDatabaseKeys,
} from "@/lib/catalog/private-library-seed";
import { privateLibraryLocalEnvironmentEnabled } from "@/lib/catalog/private-library-local-policy";
import {
  PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
  rightsPermitPublicAccess,
  type RightsInput,
} from "@/lib/catalog/publication";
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
  publicKey?: string;
  song: {
    slug?: string;
    demo?: boolean;
    youtubeVideoId?: string | null;
    youtubeViewCount?: bigint | null;
    youtubeViewsVerified?: boolean;
    rights?: RightsInput | null;
  };
};

type PlayerAccessRevision = {
  selectable: boolean;
  publishedAt?: Date | null;
  sourceFingerprint?: string | null;
  arrangement: PlayerAccessArrangement;
  stems: Array<{
    slot: number;
    mediaAsset?: {
      storageKind: string;
      quarantined: boolean;
    } | null;
  }>;
  packItems?: Array<{
    pack: {
      slug: string;
      published: boolean;
    };
  }>;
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

function privateLibraryHostedRuntimeEnabled(
  environment: PlayerAccessEnvironment,
): boolean {
  return environment.VERCEL === "1"
    && environment.VERCEL_ENV === "production"
    && environment.NODE_ENV === "production"
    && environment.DATABASE_KIND === "postgresql"
    && environment.MEDIA_STORAGE === "blob";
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
    && privateLibraryHostedRuntimeEnabled(environment);
}

/**
 * Anonymous hosted playback is an explicit, production-only opt-in. It changes
 * player visibility only; arrangements remain PRIVATE, revisions remain
 * unpublished, and rights remain INTERNAL_TESTING in storage.
 */
export function privateLibraryHostedPublicModeEnabled(
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  return environment.PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE === "true"
    && privateLibraryHostedRuntimeEnabled(environment);
}

/** Broad private-play gate for local development or an authenticated operator. */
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

function hostedPublicSongWhere(): Prisma.SongWhereInput {
  return {
    slug: { startsWith: "youtube-" },
    demo: false,
    youtubeVideoId: { not: null },
    youtubeViewCount: { not: null },
    youtubeViewsVerified: true,
    rights: { is: { status: "INTERNAL_TESTING" } },
  };
}

function hostedPublicRevisionMarkerWhere(): Prisma.ArrangementRevisionWhereInput {
  const blobStem = {
    mediaAsset: {
      storageKind: "BLOB",
      quarantined: false,
    },
  } satisfies Prisma.StemWhereInput;
  const exactStemShapes = Array.from({
    length: productConfig.limits.maxStems - productConfig.limits.minStems + 1,
  }, (_, offset): Prisma.ArrangementRevisionWhereInput => {
    const count = productConfig.limits.minStems + offset;
    const slots = Array.from({ length: count }, (_unused, index) => index + 1);
    return {
      AND: [
        ...slots.map((slot) => ({
          stems: { some: { slot, ...blobStem } },
        })),
        { stems: { none: { slot: { notIn: slots } } } },
      ],
    };
  });
  return {
    selectable: true,
    publishedAt: null,
    sourceFingerprint: { startsWith: PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX },
    packItems: {
      some: {
        pack: {
          slug: BULK_PRIVATE_LIBRARY_PACK.slug,
          published: true,
        },
      },
    },
    AND: [
      { stems: { every: blobStem } },
      { OR: exactStemShapes },
    ],
  };
}

function hostedPublicArrangementWhere(): Prisma.ArrangementWhereInput {
  return {
    status: "PRIVATE",
    publicKey: { startsWith: "private-youtube-" },
    song: hostedPublicSongWhere(),
    revisions: { some: hostedPublicRevisionMarkerWhere() },
  };
}

function hostedPublicRevisionWhere(): Prisma.ArrangementRevisionWhereInput {
  return {
    ...hostedPublicRevisionMarkerWhere(),
    arrangement: {
      status: "PRIVATE",
      publicKey: { startsWith: "private-youtube-" },
      song: hostedPublicSongWhere(),
    },
  };
}

/** The complete arrangement-level gate used by player-facing queries. */
export function currentPlayerArrangementWhere(
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): Prisma.ArrangementWhereInput {
  const publicBranch = publicArrangementWhere(now, environment);
  if (privateLibraryPlayerAccessEnabled(access, environment)) {
    return { OR: [publicBranch, privateArrangementWhere()] };
  }
  return privateLibraryHostedPublicModeEnabled(environment)
    ? { OR: [publicBranch, hostedPublicArrangementWhere()] }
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
  if (privateLibraryPlayerAccessEnabled(access, environment)) {
    return {
      OR: [
        publicBranch,
        {
          selectable: true,
          sourceFingerprint: { not: null },
          arrangement: privateArrangementWhere(),
        },
      ],
    };
  }
  return privateLibraryHostedPublicModeEnabled(environment)
    ? { OR: [publicBranch, hostedPublicRevisionWhere()] }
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
  if (privateLibraryPlayerAccessEnabled(access, environment)) {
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
  return privateLibraryHostedPublicModeEnabled(environment)
    ? {
        OR: [
          publicBranch,
          {
            AND: [
              hostedPublicSongWhere(),
              { arrangements: { some: hostedPublicArrangementWhere() } },
            ],
          },
        ],
      }
    : publicBranch;
}

function managedHostedRevisionPermitsAnonymousAccess(
  revision: PlayerAccessRevision,
): boolean {
  const videoId = revision.arrangement.song.youtubeVideoId;
  if (!videoId || !/^[A-Za-z0-9_-]{11}$/u.test(videoId)) return false;
  const keys = bulkPrivateLibraryDatabaseKeys(videoId);
  const slots = [...revision.stems].sort((left, right) => left.slot - right.slot);
  const sourceSuffix = revision.sourceFingerprint?.startsWith(
    PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX,
  )
    ? revision.sourceFingerprint.slice(PRODUCTION_DRAFT_SOURCE_FINGERPRINT_PREFIX.length)
    : "";
  return revision.selectable
    && revision.publishedAt == null
    && /^[a-f\d]{64}:[a-f\d]{64}$/u.test(sourceSuffix)
    && revision.arrangement.status === "PRIVATE"
    && revision.arrangement.publicKey === keys.arrangementPublicKey
    && revision.arrangement.song.slug === keys.songSlug
    && revision.arrangement.song.demo !== true
    && revision.arrangement.song.youtubeViewCount !== null
    && revision.arrangement.song.youtubeViewCount !== undefined
    && revision.arrangement.song.youtubeViewsVerified === true
    && revision.arrangement.song.rights?.status === "INTERNAL_TESTING"
    && slots.length >= productConfig.limits.minStems
    && slots.length <= productConfig.limits.maxStems
    && slots.every((stem, index) =>
      stem.slot === index + 1
      && stem.mediaAsset?.storageKind === "BLOB"
      && stem.mediaAsset.quarantined === false)
    && revision.packItems?.some((item) =>
      item.pack.slug === BULK_PRIVATE_LIBRARY_PACK.slug
      && item.pack.published) === true;
}

/** Revision-level authorization, including the narrow anonymous-hosted allowlist. */
export function revisionPermitsPlayerAccess(
  revision: PlayerAccessRevision,
  access: PlayerAccessContext = PUBLIC_PLAYER_ACCESS,
  now = new Date(),
  environment: PlayerAccessEnvironment = process.env,
): boolean {
  if (arrangementRightsPermitPlayerAccess(revision.arrangement, access, now, environment)) {
    return true;
  }
  return privateLibraryHostedPublicModeEnabled(environment)
    && managedHostedRevisionPermitsAnonymousAccess(revision);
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

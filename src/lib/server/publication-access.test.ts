import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  BULK_PRIVATE_LIBRARY_PACK,
  bulkPrivateLibraryDatabaseKeys,
} from "@/lib/catalog/private-library-seed";
import {
  arrangementRightsPermitPlayerAccess,
  currentPlayerArrangementWhere,
  currentPlayerRevisionWhere,
  currentPlayerSongWhere,
  currentPublicSongWhere,
  privateLibraryHostedOperatorModeEnabled,
  privateLibraryHostedPublicModeEnabled,
  privateLibraryModeEnabled,
  privateLibraryPlayerAccessEnabled,
  revisionPermitsPlayerAccess,
} from "@/lib/server/publication-access";

const now = new Date("2026-08-05T12:00:00.000Z");
const privateEnvironment = {
  ALLOW_DEMO_CATALOGUE: "false",
  DATABASE_KIND: "sqlite",
  MEDIA_STORAGE: "filesystem",
  NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  NODE_ENV: "development",
  PRIVATE_LIBRARY_MODE: "true",
  VERCEL: undefined,
};
const operatorAccess = { operatorAuthenticated: true } as const;
const hostedEnvironment = {
  ALLOW_DEMO_CATALOGUE: "false",
  DATABASE_KIND: "postgresql",
  MEDIA_STORAGE: "blob",
  NEXT_PUBLIC_APP_URL: "https://musicue.example",
  NODE_ENV: "production",
  PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "true",
  PRIVATE_LIBRARY_MODE: "false",
  VERCEL: "1",
  VERCEL_ENV: "production",
};
const hostedPublicEnvironment = {
  ...hostedEnvironment,
  PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "false",
  PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE: "true",
};
const hostedManagedKeys = bulkPrivateLibraryDatabaseKeys("abcdefghijk");
const hostedManagedRevision = {
  selectable: true,
  publishedAt: null,
  sourceFingerprint: `musicue-production-draft-unreviewed-toolchain-v1:${"a".repeat(64)}:${"b".repeat(64)}`,
  arrangement: {
    status: "PRIVATE",
    publicKey: hostedManagedKeys.arrangementPublicKey,
    song: {
      slug: hostedManagedKeys.songSlug,
      demo: false,
      youtubeVideoId: "abcdefghijk",
      youtubeViewCount: BigInt(10_000_000),
      youtubeViewsVerified: true,
      rights: { status: "INTERNAL_TESTING" },
    },
  },
  stems: [1, 2].map((slot) => ({
    slot,
    mediaAsset: { storageKind: "BLOB", quarantined: false },
  })),
  packItems: [{
    pack: { slug: BULK_PRIVATE_LIBRARY_PACK.slug, published: true },
  }],
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("currentPublicSongWhere", () => {
  it("excludes demonstration fixtures and applies monotonic popularity tiers by default", () => {
    const where = currentPublicSongWhere(now);

    expect(where.OR).toEqual([
      {
        demo: false,
        OR: [
          {
            releaseYear: { gte: 2000 },
            youtubeVideoId: { not: null },
            youtubeViewsVerified: true,
            youtubeViewCount: { gte: BigInt(10_000_000) },
          },
          {
            releaseYear: { gte: 1980, lt: 2000 },
            youtubeVideoId: { not: null },
            youtubeViewsVerified: true,
            youtubeViewCount: { gte: BigInt(50_000_000) },
          },
          {
            releaseYear: { gte: 1970, lt: 1980 },
            youtubeVideoId: { not: null },
            youtubeViewsVerified: true,
            youtubeViewCount: { gte: BigInt(101_000_000) },
          },
          {
            releaseYear: { lt: 1970 },
            youtubeVideoId: { not: null },
            youtubeViewsVerified: true,
            youtubeViewCount: { gte: BigInt(500_000_000) },
          },
        ],
      },
    ]);
  });

  it("allows legacy demos only behind an explicit fixture flag", () => {
    vi.stubEnv("ALLOW_DEMO_CATALOGUE", "true");
    expect(currentPublicSongWhere().OR).toEqual(expect.arrayContaining([{ demo: true }]));
  });
});

describe("private-library access", () => {
  it("is enabled only for an explicit local SQLite/filesystem process", () => {
    expect(privateLibraryModeEnabled(privateEnvironment)).toBe(true);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, PRIVATE_LIBRARY_MODE: "false" })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, DATABASE_KIND: undefined })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, DATABASE_KIND: "postgresql" })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, MEDIA_STORAGE: undefined })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, MEDIA_STORAGE: "filesytem" })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, MEDIA_STORAGE: "blob" })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, VERCEL: "1" })).toBe(false);
    expect(privateLibraryModeEnabled({ ...privateEnvironment, NODE_ENV: "production" })).toBe(false);
    expect(privateLibraryModeEnabled({
      ...privateEnvironment,
      NEXT_PUBLIC_APP_URL: "https://musicue.example",
    })).toBe(false);
    expect(privateLibraryModeEnabled({
      ...privateEnvironment,
      NEXT_PUBLIC_APP_URL: "http://localhost.example:3000",
    })).toBe(false);
    expect(privateLibraryModeEnabled({
      ...privateEnvironment,
      NEXT_PUBLIC_APP_URL: "http://127.0.0.2:3000",
    })).toBe(true);
    expect(privateLibraryModeEnabled({
      ...privateEnvironment,
      NEXT_PUBLIC_APP_URL: "http://[::1]:3000",
    })).toBe(true);
  });

  it("keeps the normal player filter public-only when the gate is disabled", () => {
    const where = currentPlayerRevisionWhere(undefined, now, {
      ...privateEnvironment,
      PRIVATE_LIBRARY_MODE: "false",
    });

    expect(where).toEqual({
      publishedAt: { not: null },
      arrangement: {
        status: "PUBLISHED",
        song: currentPublicSongWhere(now, {
          ...privateEnvironment,
          PRIVATE_LIBRARY_MODE: "false",
        }),
      },
    });
  });

  it("adds only PRIVATE, non-demo INTERNAL_TESTING arrangements in local mode", () => {
    const arrangementWhere = currentPlayerArrangementWhere(undefined, now, privateEnvironment);
    const revisionWhere = currentPlayerRevisionWhere(undefined, now, privateEnvironment);
    const songWhere = currentPlayerSongWhere(undefined, now, privateEnvironment);

    expect(arrangementWhere.OR).toEqual(expect.arrayContaining([
      {
        status: "PRIVATE",
        song: {
          demo: false,
          rights: { is: { status: "INTERNAL_TESTING" } },
        },
      },
    ]));
    expect(revisionWhere.OR).toEqual(expect.arrayContaining([
      {
        selectable: true,
        sourceFingerprint: { not: null },
        arrangement: {
          status: "PRIVATE",
          song: {
            demo: false,
            rights: { is: { status: "INTERNAL_TESTING" } },
          },
        },
      },
    ]));
    expect(revisionWhere.OR?.[1]).not.toHaveProperty("publishedAt");
    expect(songWhere.OR).toEqual(expect.arrayContaining([
      {
        AND: [
          {
            demo: false,
            rights: { is: { status: "INTERNAL_TESTING" } },
          },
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
    ]));
  });

  it("grants media to private arrangements only while the same local gate is active", () => {
    const privateArrangement = {
      status: "PRIVATE",
      song: { demo: false, rights: { status: "INTERNAL_TESTING" } },
    };
    expect(arrangementRightsPermitPlayerAccess(privateArrangement, undefined, now, privateEnvironment)).toBe(true);
    expect(arrangementRightsPermitPlayerAccess(privateArrangement, undefined, now, {
      ...privateEnvironment,
      VERCEL: "1",
    })).toBe(false);
    expect(arrangementRightsPermitPlayerAccess({
      status: "PUBLISHED",
      song: { demo: false, rights: { status: "INTERNAL_TESTING" } },
    }, undefined, now, privateEnvironment)).toBe(false);
    expect(arrangementRightsPermitPlayerAccess({
      status: "PRIVATE",
      song: { demo: true, rights: { status: "INTERNAL_TESTING" } },
    }, undefined, now, privateEnvironment)).toBe(false);
  });

  it("requires both the strict Vercel production gate and an authenticated operator", () => {
    expect(privateLibraryModeEnabled(hostedEnvironment)).toBe(false);
    expect(privateLibraryHostedOperatorModeEnabled(hostedEnvironment)).toBe(true);
    expect(privateLibraryPlayerAccessEnabled(operatorAccess, hostedEnvironment)).toBe(true);
    expect(privateLibraryPlayerAccessEnabled(undefined, hostedEnvironment)).toBe(false);

    for (const override of [
      { PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE: "false" },
      { VERCEL: undefined },
      { VERCEL: "0" },
      { VERCEL_ENV: "preview" },
      { NODE_ENV: "development" },
      { DATABASE_KIND: "sqlite" },
      { MEDIA_STORAGE: "filesystem" },
    ]) {
      expect(privateLibraryHostedOperatorModeEnabled({
        ...hostedEnvironment,
        ...override,
      })).toBe(false);
    }
  });

  it("adds the hosted private branch only to authenticated operator queries", () => {
    const publicRevisionWhere = currentPlayerRevisionWhere(undefined, now, hostedEnvironment);
    const operatorRevisionWhere = currentPlayerRevisionWhere(operatorAccess, now, hostedEnvironment);
    const publicSongWhere = currentPlayerSongWhere(undefined, now, hostedEnvironment);
    const operatorSongWhere = currentPlayerSongWhere(operatorAccess, now, hostedEnvironment);

    expect(publicRevisionWhere).not.toHaveProperty("OR");
    expect(publicSongWhere).not.toHaveProperty("OR");
    expect(operatorRevisionWhere.OR).toEqual(expect.arrayContaining([{
      selectable: true,
      sourceFingerprint: { not: null },
      arrangement: {
        status: "PRIVATE",
        song: {
          demo: false,
          rights: { is: { status: "INTERNAL_TESTING" } },
        },
      },
    }]));
    expect(operatorSongWhere.OR).toBeDefined();
    expect(arrangementRightsPermitPlayerAccess({
      status: "PRIVATE",
      song: { demo: false, rights: { status: "INTERNAL_TESTING" } },
    }, operatorAccess, now, hostedEnvironment)).toBe(true);
    expect(arrangementRightsPermitPlayerAccess({
      status: "PRIVATE",
      song: { demo: false, rights: { status: "INTERNAL_TESTING" } },
    }, undefined, now, hostedEnvironment)).toBe(false);
  });

  it("grants anonymous access only under the strict hosted public production gate", () => {
    expect(privateLibraryHostedPublicModeEnabled(hostedPublicEnvironment)).toBe(true);
    expect(privateLibraryPlayerAccessEnabled(undefined, hostedPublicEnvironment)).toBe(false);

    for (const override of [
      { PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE: "false" },
      { PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE: "TRUE" },
      { VERCEL: undefined },
      { VERCEL: "0" },
      { VERCEL_ENV: "preview" },
      { NODE_ENV: "development" },
      { DATABASE_KIND: "sqlite" },
      { MEDIA_STORAGE: "filesystem" },
    ]) {
      expect(privateLibraryHostedPublicModeEnabled({
        ...hostedPublicEnvironment,
        ...override,
      })).toBe(false);
    }
  });

  it("adds hosted PRIVATE records to anonymous queries without changing their status", () => {
    const revisionWhere = currentPlayerRevisionWhere(
      undefined,
      now,
      hostedPublicEnvironment,
    );
    const songWhere = currentPlayerSongWhere(undefined, now, hostedPublicEnvironment);

    expect(revisionWhere.OR).toEqual(expect.arrayContaining([expect.objectContaining({
      selectable: true,
      publishedAt: null,
      sourceFingerprint: {
        startsWith: "musicue-production-draft-unreviewed-toolchain-v1:",
      },
      packItems: {
        some: {
          pack: { slug: "private-library", published: true },
        },
      },
      arrangement: expect.objectContaining({
        status: "PRIVATE",
        publicKey: { startsWith: "private-youtube-" },
        song: expect.objectContaining({
          demo: false,
          slug: { startsWith: "youtube-" },
          youtubeVideoId: { not: null },
          youtubeViewCount: { not: null },
          youtubeViewsVerified: true,
          rights: { is: { status: "INTERNAL_TESTING" } },
        }),
      }),
    })]));
    expect(revisionWhere.OR?.[1]).toHaveProperty("publishedAt", null);
    const managedBranch = revisionWhere.OR?.[1] as {
      AND?: Array<{ OR?: Array<{ AND?: unknown[] }> }>;
    };
    const exactStemShapes = managedBranch.AND?.find((clause) => clause.OR)?.OR;
    expect(exactStemShapes).toHaveLength(5);
    expect(exactStemShapes?.[0]?.AND).toEqual(expect.arrayContaining([{
      stems: { none: { slot: { notIn: [1, 2] } } },
    }]));
    expect(exactStemShapes?.[4]?.AND).toEqual(expect.arrayContaining([{
      stems: { none: { slot: { notIn: [1, 2, 3, 4, 5, 6] } } },
    }]));
    expect(songWhere.OR).toBeDefined();
    expect(arrangementRightsPermitPlayerAccess(
      hostedManagedRevision.arrangement,
      undefined,
      now,
      hostedPublicEnvironment,
    )).toBe(false);
    expect(revisionPermitsPlayerAccess(
      hostedManagedRevision,
      undefined,
      now,
      hostedPublicEnvironment,
    )).toBe(true);
  });

  it("rejects lookalike hosted revisions with malformed stems or unmanaged identity", () => {
    expect(revisionPermitsPlayerAccess({
      ...hostedManagedRevision,
      sourceFingerprint: "musicue-production-draft-unreviewed-toolchain-v1:catalogue:artifact",
    }, undefined, now, hostedPublicEnvironment)).toBe(false);
    expect(revisionPermitsPlayerAccess({
      ...hostedManagedRevision,
      stems: [
        hostedManagedRevision.stems[0]!,
        { ...hostedManagedRevision.stems[1]!, slot: 3 },
      ],
    }, undefined, now, hostedPublicEnvironment)).toBe(false);
    expect(revisionPermitsPlayerAccess({
      ...hostedManagedRevision,
      stems: [
        ...hostedManagedRevision.stems,
        ...[3, 4, 5, 6, 7].map((slot) => ({
          slot,
          mediaAsset: { storageKind: "BLOB", quarantined: false },
        })),
      ],
    }, undefined, now, hostedPublicEnvironment)).toBe(false);
    expect(revisionPermitsPlayerAccess({
      ...hostedManagedRevision,
      arrangement: {
        ...hostedManagedRevision.arrangement,
        publicKey: "private-youtube-lookalike",
      },
    }, undefined, now, hostedPublicEnvironment)).toBe(false);
    expect(revisionPermitsPlayerAccess({
      ...hostedManagedRevision,
      packItems: [{
        pack: { slug: BULK_PRIVATE_LIBRARY_PACK.slug, published: false },
      }],
    }, undefined, now, hostedPublicEnvironment)).toBe(false);
  });
});

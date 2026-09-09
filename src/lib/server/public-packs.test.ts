import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  findFirst: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/server/db", () => ({
  database: async () => ({
    pack: {
      findMany: mocks.findMany,
      findFirst: mocks.findFirst,
    },
  }),
}));

import { getPublishedPack, listPublishedPacks, toPublicPackDetail } from "@/lib/server/public-packs";

const packRecord = {
  id: "private-pack-id",
  slug: "admin-published-pack",
  title: "Admin Published Pack",
  description: "Created through the protected catalogue.",
  items: [
    {
      position: 9,
      revisionId: "private-revision-hard",
      revision: {
        arrangement: {
          difficulty: "HARD",
          songId: "private-song-hard",
          song: { title: "CANARY ANSWER HARD" },
        },
      },
    },
    {
      position: 2,
      revisionId: "private-revision-easy",
      revision: {
        arrangement: {
          difficulty: "EASY",
          songId: "private-song-easy",
          song: { title: "CANARY ANSWER EASY" },
        },
      },
    },
  ],
};

describe("public pack projections", () => {
  beforeEach(() => {
    mocks.findMany.mockReset();
    mocks.findFirst.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("exposes only safe metadata and ordered anonymous steps", () => {
    const detail = toPublicPackDetail(packRecord);

    expect(detail).toEqual({
      slug: "admin-published-pack",
      title: "Admin Published Pack",
      description: "Created through the protected catalogue.",
      itemCount: 2,
      difficulty: "Mixed",
      steps: [{ ordinal: 1 }, { ordinal: 2 }],
    });
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("private-");
    expect(serialized).not.toContain("CANARY ANSWER");
  });

  it("uses clear public copy for the managed song library", () => {
    const detail = toPublicPackDetail({
      ...packRecord,
      slug: "private-library",
      title: "Private Library",
      description: "Review-approved recordings separated locally for private MusiCue play.",
    });

    expect(detail).toMatchObject({
      slug: "private-library",
      title: "Song Library",
      description: "Popular songs ready to play.",
    });
  });

  it("lists only packs whose complete sequence is currently public", async () => {
    mocks.findMany.mockResolvedValue([packRecord]);

    await expect(listPublishedPacks()).resolves.toEqual([
      {
        slug: "admin-published-pack",
        title: "Admin Published Pack",
        description: "Created through the protected catalogue.",
        itemCount: 2,
        difficulty: "Mixed",
      },
    ]);

    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        published: true,
        items: {
          some: {},
          every: {
            revision: {
              AND: [{
                publishedAt: { not: null },
                arrangement: {
                  status: "PUBLISHED",
                  song: expect.objectContaining({
                    rights: {
                      is: {
                        OR: [
                          { status: "ORIGINAL" },
                          { status: "PUBLIC_DOMAIN" },
                          expect.objectContaining({ status: "LICENSED" }),
                        ],
                      },
                    },
                    OR: expect.any(Array),
                  }),
                },
              }],
            },
          },
        },
      },
    }));
  });

  it("returns no detail when no currently published pack matches", async () => {
    mocks.findFirst.mockResolvedValue(null);

    await expect(getPublishedPack("missing-pack")).resolves.toBeNull();
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ slug: "missing-pack", published: true }),
    }));
  });

  it("includes PRIVATE revisions in pack access only under the local gate", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "sqlite");
    vi.stubEnv("MEDIA_STORAGE", "filesystem");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("NODE_ENV", "development");
    delete process.env.VERCEL;
    mocks.findMany.mockResolvedValue([]);

    await listPublishedPacks();

    const call = mocks.findMany.mock.calls[0]?.[0] as {
      where?: { items?: { every?: { revision?: { AND?: Array<{ OR?: unknown[] }> } } } };
    };
    const access = call.where?.items?.every?.revision?.AND?.[0];
    expect(access?.OR).toEqual(expect.arrayContaining([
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
  });

  it("includes PRIVATE revisions on Vercel only for the operator context", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.findMany.mockResolvedValue([]);

    await listPublishedPacks();
    const publicCall = mocks.findMany.mock.calls[0]?.[0] as {
      where?: { items?: { every?: { revision?: { AND?: Array<{ OR?: unknown[] }> } } } };
    };
    expect(publicCall.where?.items?.every?.revision?.AND?.[0]?.OR).toBeUndefined();

    await listPublishedPacks({ operatorAuthenticated: true });
    const operatorCall = mocks.findMany.mock.calls[1]?.[0] as {
      where?: { items?: { every?: { revision?: { AND?: Array<{ OR?: unknown[] }> } } } };
    };
    expect(operatorCall.where?.items?.every?.revision?.AND?.[0]?.OR).toEqual(
      expect.arrayContaining([expect.objectContaining({
        selectable: true,
        arrangement: expect.objectContaining({ status: "PRIVATE" }),
      })]),
    );
  });

  it("includes only managed hosted PRIVATE revisions anonymously in public mode", async () => {
    vi.stubEnv("PRIVATE_LIBRARY_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE", "false");
    vi.stubEnv("PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE", "true");
    vi.stubEnv("DATABASE_KIND", "postgresql");
    vi.stubEnv("MEDIA_STORAGE", "blob");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.findMany.mockResolvedValue([]);

    await listPublishedPacks();

    const call = mocks.findMany.mock.calls[0]?.[0] as {
      where?: { items?: { every?: { revision?: { AND?: Array<{ OR?: unknown[] }> } } } };
    };
    expect(call.where?.items?.every?.revision?.AND?.[0]?.OR).toEqual(
      expect.arrayContaining([expect.objectContaining({
        selectable: true,
        publishedAt: null,
        sourceFingerprint: {
          startsWith: "musicue-production-draft-unreviewed-toolchain-v1:",
        },
        packItems: {
          some: { pack: { slug: "private-library", published: true } },
        },
        arrangement: expect.objectContaining({
          status: "PRIVATE",
          publicKey: { startsWith: "private-youtube-" },
        }),
      })]),
    );
  });
});

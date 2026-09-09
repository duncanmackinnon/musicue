import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  inspectCompletedHybridRecreation,
  parseApprovedAuditionArguments,
  prepareApprovedSymbolicAuditions,
  writeApprovedAuditionIndexAtomically,
} from "@/lib/catalog/private-library-approved-audition";
import {
  reviewedYouTubeCorpusFileSchema,
  youtubeApprovalFingerprint,
  type ReviewedYouTubeCorpusRecord,
} from "@/lib/catalog/youtube-corpus";

const temporaryRoots: string[] = [];

function approved(input: {
  videoId: string;
  title: string;
  artist: string;
  slug: string;
}): ReviewedYouTubeCorpusRecord {
  const identity = {
    videoId: input.videoId,
    videoTitle: `${input.artist} - ${input.title}`,
    channelId: `channel-${input.videoId}`,
  };
  return {
    decision: "APPROVED",
    identity: { ...identity, approvalFingerprint: youtubeApprovalFingerprint(identity) },
    reviewedAt: "2026-09-08T12:00:00.000Z",
    associationConfirmed: true,
    song: {
      slug: input.slug,
      title: input.title,
      artist: input.artist,
      album: null,
      releaseYear: 2000,
      releaseYearEvidenceUrl: `https://example.test/${input.slug}`,
      titleAliases: [],
      artistAliases: [],
      genres: ["Pop"],
      difficulty: "MEDIUM",
    },
  };
}

function rejected(videoId: string): ReviewedYouTubeCorpusRecord {
  const identity = {
    videoId,
    videoTitle: "Rejected fixture",
    channelId: `channel-${videoId}`,
  };
  return {
    decision: "REJECTED",
    identity: { ...identity, approvalFingerprint: youtubeApprovalFingerprint(identity) },
    reviewedAt: "2026-09-08T12:00:00.000Z",
    reason: "Not the official song video.",
  };
}

async function fixtureRoot(records: readonly ReviewedYouTubeCorpusRecord[]): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "musicue-approved-audition-"));
  temporaryRoots.push(root);
  const reviewed = reviewedYouTubeCorpusFileSchema.parse({ schemaVersion: 1, records });
  await mkdir(path.join(root, "private"), { recursive: true });
  await writeFile(
    path.join(root, "private", "reviewed.json"),
    `${JSON.stringify(reviewed, null, 2)}\n`,
    "utf8",
  );
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) =>
    rm(root, { recursive: true, force: true })));
});

describe("approved hybrid audition queue", () => {
  it("parses only local path options and fixes the command to hybrid", () => {
    expect(parseApprovedAuditionArguments([])).toEqual({
      help: false,
      reviewedPath: "var/private-library/reviewed.v1.json",
      inventoryPath: "var/private-library/inventory.v1.json",
      checkpointRoot: "var/media/private/checkpoints",
      mediaRoot: "var/media",
      recreationRoot: "var/private-library/recreations",
      outputRoot: "var/private-library/auditions",
    });
    expect(parseApprovedAuditionArguments([
      "--reviewed", "reviewed.json",
      "--output-root", "auditions",
    ])).toMatchObject({ reviewedPath: "reviewed.json", outputRoot: "auditions" });
    expect(() => parseApprovedAuditionArguments(["--profile", "small"]))
      .toThrow(/Unknown approved-audition option/u);
    expect(() => parseApprovedAuditionArguments(["--video-id", "dQw4w9WgXcQ"]))
      .toThrow(/Unknown approved-audition option/u);
    expect(() => parseApprovedAuditionArguments([
      "--reviewed", "first.json", "--reviewed", "second.json",
    ])).toThrow(/at most once/u);
  });

  it("runs approved completed recreations sequentially, skips missing ones, and continues after failure", async () => {
    const first = approved({
      videoId: "dQw4w9WgXcQ",
      title: "One & <Only>",
      artist: "First Artist",
      slug: "one-only",
    });
    const broken = approved({
      videoId: "_1hgVcNzvzY",
      title: "Broken",
      artist: "Second Artist",
      slug: "broken",
    });
    const missing = approved({
      videoId: "0J2QdDbelmY",
      title: "Missing",
      artist: "Third Artist",
      slug: "missing",
    });
    const last = approved({
      videoId: "1lyu1KKwC74",
      title: "Last Ready",
      artist: "Fourth Artist",
      slug: "last-ready",
    });
    const ignored = rejected("3JWTaaS7LdU");
    const root = await fixtureRoot([first, broken, missing, last, ignored]);
    const inspected: string[] = [];
    const prepared: string[] = [];
    let active = 0;
    let maximumActive = 0;
    const inspectRecreation = vi.fn(async (input: { videoId: string }) => {
      inspected.push(input.videoId);
      return input.videoId === missing.identity.videoId ? "MISSING" as const : "READY" as const;
    });
    const prepareAudition = vi.fn(async (arguments_: { videoId?: string; outputRoot: string }) => {
      const videoId = arguments_.videoId!;
      prepared.push(videoId);
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      try {
        await Promise.resolve();
        if (videoId === broken.identity.videoId) {
          throw new Error(`invalid receipt\n${"x".repeat(800)}`);
        }
        const pagePath = path.join(
          root,
          arguments_.outputRoot,
          "hybrid",
          videoId,
          "fingerprint",
          "index.html",
        );
        await mkdir(path.dirname(pagePath), { recursive: true });
        await writeFile(pagePath, "review", "utf8");
        return {
          status: videoId === first.identity.videoId ? "created" as const : "resumed" as const,
          pagePath,
        };
      } finally {
        active -= 1;
      }
    });

    const result = await prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "audit-output",
    }, {
      projectRoot: root,
      dependencies: { inspectRecreation, prepareAudition },
    });

    expect(inspected).toEqual([
      first.identity.videoId,
      broken.identity.videoId,
      missing.identity.videoId,
      last.identity.videoId,
    ]);
    expect(prepared).toEqual([
      first.identity.videoId,
      broken.identity.videoId,
      last.identity.videoId,
    ]);
    expect(maximumActive).toBe(1);
    expect(result).toMatchObject({
      approvedCount: 4,
      entries: [
        { videoId: first.identity.videoId, status: "created" },
        { videoId: last.identity.videoId, status: "resumed" },
      ],
      skipped: [{ videoId: missing.identity.videoId, reason: "MISSING_HYBRID_RECREATION" }],
    });
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.videoId).toBe(broken.identity.videoId);
    expect(result.failures[0]?.message.length).toBeLessThanOrEqual(400);
    expect(result.failures[0]?.message).not.toMatch(/[\r\n]/u);

    const index = await readFile(result.indexPath, "utf8");
    expect(index).toContain("One &amp; &lt;Only&gt;");
    expect(index).toContain("First Artist");
    expect(index).toContain(`../${first.identity.videoId}/fingerprint/index.html`);
    expect(index).toContain("Last Ready");
    expect(index).not.toContain("Rejected fixture");
    expect(index).not.toContain("invalid receipt");
    expect(index).toContain("does not approve, reconstruct, upload, publish, use the network, or change any database record");

    const repeated = await prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "audit-output",
    }, {
      projectRoot: root,
      dependencies: { inspectRecreation, prepareAudition },
    });
    expect(repeated.indexPath).toBe(result.indexPath);
    expect(await readFile(repeated.indexPath, "utf8")).toBe(index);
  });

  it("rejects an invalid reviewed catalogue before auditioning or writing an index", async () => {
    const root = await fixtureRoot([]);
    const record = approved({
      videoId: "dQw4w9WgXcQ",
      title: "Invalid review",
      artist: "Fixture Artist",
      slug: "invalid-review",
    });
    await writeFile(path.join(root, "private", "reviewed.json"), JSON.stringify({
      schemaVersion: 1,
      records: [{
        ...record,
        identity: { ...record.identity, approvalFingerprint: "a".repeat(64) },
      }],
    }), "utf8");
    const prepareAudition = vi.fn();

    await expect(prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "audit-output",
    }, {
      projectRoot: root,
      dependencies: { prepareAudition },
    })).rejects.toThrow(/approvalFingerprint/u);
    expect(prepareAudition).not.toHaveBeenCalled();
    await expect(readFile(path.join(root, "audit-output", "hybrid", "approved", "index.html")))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects duplicate reviewed identities before auditioning and handles zero approved songs", async () => {
    const root = await fixtureRoot([]);
    const record = approved({
      videoId: "dQw4w9WgXcQ",
      title: "Duplicate",
      artist: "Fixture Artist",
      slug: "duplicate",
    });
    await writeFile(path.join(root, "private", "reviewed.json"), JSON.stringify({
      schemaVersion: 1,
      records: [record, record],
    }), "utf8");
    const inspectRecreation = vi.fn();
    const prepareAudition = vi.fn();
    const arguments_ = {
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "audit-output",
    };
    await expect(prepareApprovedSymbolicAuditions(arguments_, {
      projectRoot: root,
      dependencies: { inspectRecreation, prepareAudition },
    })).rejects.toThrow(/Duplicate/u);
    expect(inspectRecreation).not.toHaveBeenCalled();
    expect(prepareAudition).not.toHaveBeenCalled();

    await writeFile(path.join(root, "private", "reviewed.json"), JSON.stringify({
      schemaVersion: 1,
      records: [rejected("3JWTaaS7LdU")],
    }), "utf8");
    const result = await prepareApprovedSymbolicAuditions(arguments_, {
      projectRoot: root,
      dependencies: { inspectRecreation, prepareAudition },
    });
    expect(result).toMatchObject({
      approvedCount: 0,
      entries: [],
      skipped: [],
      failures: [],
    });
    expect(inspectRecreation).not.toHaveBeenCalled();
    expect(prepareAudition).not.toHaveBeenCalled();
    expect(await readFile(result.indexPath, "utf8"))
      .toContain("No verified hybrid recreations are ready to audition yet.");
  });

  it("keeps the prior index intact and removes staging after an interrupted atomic promotion", async () => {
    const root = await fixtureRoot([]);
    const indexPath = path.join(root, "auditions", "hybrid", "approved", "index.html");
    await mkdir(path.dirname(indexPath), { recursive: true });
    await writeFile(indexPath, "prior complete index", "utf8");
    const renameFile = vi.fn(async () => {
      throw Object.assign(new Error("simulated interruption"), { code: "EACCES" });
    });

    await expect(writeApprovedAuditionIndexAtomically(
      indexPath,
      "replacement index",
      { renameFile },
    )).rejects.toThrow(/simulated interruption/u);
    expect(await readFile(indexPath, "utf8")).toBe("prior complete index");
    expect((await readdir(path.dirname(indexPath))).filter((name) => name.endsWith(".tmp")))
      .toEqual([]);
  });

  it("classifies an absent recreation without creating anything and rejects incomplete receipts", async () => {
    const root = await fixtureRoot([]);
    await expect(inspectCompletedHybridRecreation({
      projectRoot: root,
      recreationRoot: "recreations",
      videoId: "dQw4w9WgXcQ",
    })).resolves.toBe("MISSING");

    const recreation = path.join(root, "recreations", "hybrid", "dQw4w9WgXcQ");
    await mkdir(recreation, { recursive: true });
    await expect(inspectCompletedHybridRecreation({
      projectRoot: root,
      recreationRoot: "recreations",
      videoId: "dQw4w9WgXcQ",
    })).rejects.toThrow(/no completed orchestration receipt/u);
    await writeFile(path.join(recreation, "orchestration.json"), "not json", "utf8");
    await expect(inspectCompletedHybridRecreation({
      projectRoot: root,
      recreationRoot: "recreations",
      videoId: "dQw4w9WgXcQ",
    })).rejects.toThrow(/invalid JSON/u);
  });

  it("rejects symlinked recreation and audition/index roots", async () => {
    const root = await fixtureRoot([]);
    const externalRecreation = path.join(root, "external-recreation");
    const hybridRoot = path.join(root, "recreations", "hybrid");
    await mkdir(externalRecreation, { recursive: true });
    await mkdir(hybridRoot, { recursive: true });
    await symlink(
      externalRecreation,
      path.join(hybridRoot, "dQw4w9WgXcQ"),
      "junction",
    );
    await expect(inspectCompletedHybridRecreation({
      projectRoot: root,
      recreationRoot: "recreations",
      videoId: "dQw4w9WgXcQ",
    })).rejects.toThrow(/real local directory/u);

    const externalOutput = path.join(root, "external-output");
    await mkdir(externalOutput, { recursive: true });
    await symlink(externalOutput, path.join(root, "audition-link"), "junction");
    await expect(prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "audition-link",
    }, { projectRoot: root })).rejects.toThrow(/may not be a symbolic link/u);

    const outputRoot = path.join(root, "real-auditions", "hybrid");
    const externalIndex = path.join(root, "external-index");
    await mkdir(outputRoot, { recursive: true });
    await mkdir(externalIndex, { recursive: true });
    await symlink(externalIndex, path.join(outputRoot, "approved"), "junction");
    await expect(prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "real-auditions",
    }, { projectRoot: root })).rejects.toThrow(/index directory may not be a symbolic link/u);
  });

  it("turns a review page that escapes through a nested symlink into an item failure", async () => {
    const record = approved({
      videoId: "dQw4w9WgXcQ",
      title: "Escape fixture",
      artist: "Fixture Artist",
      slug: "escape-fixture",
    });
    const root = await fixtureRoot([record]);
    const hybridOutput = path.join(root, "auditions", "hybrid");
    const external = path.join(root, "external-page");
    await mkdir(hybridOutput, { recursive: true });
    await mkdir(external, { recursive: true });
    await writeFile(path.join(external, "index.html"), "outside", "utf8");
    await symlink(external, path.join(hybridOutput, record.identity.videoId), "junction");

    const result = await prepareApprovedSymbolicAuditions({
      ...parseApprovedAuditionArguments([]),
      reviewedPath: "private/reviewed.json",
      outputRoot: "auditions",
    }, {
      projectRoot: root,
      dependencies: {
        inspectRecreation: async () => "READY",
        prepareAudition: async () => ({
          status: "resumed",
          pagePath: path.join(
            hybridOutput,
            record.identity.videoId,
            "index.html",
          ),
        }),
      },
    });
    expect(result.entries).toEqual([]);
    expect(result.failures).toMatchObject([{
      videoId: record.identity.videoId,
      message: expect.stringMatching(/escaped the real local audition directory/u),
    }]);
    expect(await readFile(path.join(external, "index.html"), "utf8")).toBe("outside");
  });
});

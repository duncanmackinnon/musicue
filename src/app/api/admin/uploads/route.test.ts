import type { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authorizeAdminMutation: vi.fn(),
  handleUploadPresigned: vi.fn(),
  issueSignedToken: vi.fn(),
  mediaStorageKind: vi.fn(),
  parseAdminUploadGrant: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@vercel/blob", () => ({
  issueSignedToken: mocks.issueSignedToken,
}));
vi.mock("@vercel/blob/client", () => ({
  handleUploadPresigned: mocks.handleUploadPresigned,
}));
vi.mock("@/lib/server/admin-auth", () => ({
  authorizeAdminMutation: mocks.authorizeAdminMutation,
}));
vi.mock("@/lib/server/env", () => ({
  mediaStorageKind: mocks.mediaStorageKind,
}));
vi.mock("@/lib/server/upload-grants", () => ({
  parseAdminUploadGrant: mocks.parseAdminUploadGrant,
}));

import { POST } from "@/app/api/admin/uploads/route";

type PresignedOptions = {
  getSignedToken: (
    pathname: string,
    clientPayload: string | null,
    multipart: boolean,
  ) => Promise<unknown>;
  onUploadCompleted?: (payload: unknown) => Promise<void>;
  webhookPublicKey?: string;
};

function uploadRequest(pathname = "quarantine/arrangement-1/random-stem.wav") {
  return new Request("https://musicue.example/api/admin/uploads", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://musicue.example",
    },
    body: JSON.stringify({
      type: "blob.generate-presigned-url",
      payload: { pathname, clientPayload: "encrypted-upload-grant", multipart: true },
    }),
  }) as NextRequest;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("BLOB_WEBHOOK_PUBLIC_KEY", "test-webhook-public-key");
  mocks.authorizeAdminMutation.mockReturnValue(true);
  mocks.mediaStorageKind.mockReturnValue("blob");
  mocks.issueSignedToken.mockResolvedValue({
    delegationToken: "delegation-token",
    clientSigningToken: "client-signing-token",
    validUntil: 2_000_000_000_000,
  });
  mocks.handleUploadPresigned.mockResolvedValue({
    type: "blob.generate-presigned-url",
    presignedUrlPayload: { presignedUrl: "https://blob.example/upload" },
  });
  mocks.parseAdminUploadGrant.mockReturnValue({
    kind: "admin-stem-upload",
    arrangementId: "arrangement-1",
    key: "quarantine/arrangement-1/random-stem.wav",
    maxBytes: 5_000_000,
    exp: 2_000_000_000,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("presigned private Blob uploads", () => {
  it("uses OIDC-compatible signed tokens with the complete stem constraints", async () => {
    const response = await POST(uploadRequest());

    expect(response.status).toBe(200);
    expect(mocks.handleUploadPresigned).toHaveBeenCalledOnce();
    const options = mocks.handleUploadPresigned.mock.calls[0]?.[0] as PresignedOptions;
    expect(options.webhookPublicKey).toBe("test-webhook-public-key");

    const signed = await options.getSignedToken(
      "quarantine/arrangement-1/random-stem.wav",
      "encrypted-upload-grant",
      true,
    ) as {
      token: unknown;
      urlOptions: Record<string, unknown>;
    };

    const allowedContentTypes = ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"];
    expect(mocks.issueSignedToken).toHaveBeenCalledWith({
      pathname: "quarantine/arrangement-1/random-stem.wav",
      operations: ["put"],
      allowedContentTypes,
      maximumSizeInBytes: 5_000_000,
      validUntil: 2_000_000_000_000,
    });
    expect(mocks.issueSignedToken.mock.calls[0]?.[0]).not.toHaveProperty("token");
    expect(signed.urlOptions).toEqual({
      allowedContentTypes,
      maximumSizeInBytes: 5_000_000,
      validUntil: 2_000_000_000_000,
      addRandomSuffix: false,
      allowOverwrite: false,
      tokenPayload: "encrypted-upload-grant",
    });
  });

  it("binds artwork signing to its exact content type", async () => {
    mocks.parseAdminUploadGrant.mockReturnValue({
      kind: "admin-artwork-upload",
      songId: "song-1",
      key: "artwork/song-1/random.webp",
      maxBytes: 1_000_000,
      contentType: "image/webp",
      exp: 2_000_000_000,
    });
    await POST(uploadRequest("artwork/song-1/random.webp"));
    const options = mocks.handleUploadPresigned.mock.calls[0]?.[0] as PresignedOptions;

    await options.getSignedToken("artwork/song-1/random.webp", "encrypted-upload-grant", true);

    expect(mocks.issueSignedToken).toHaveBeenCalledWith(expect.objectContaining({
      pathname: "artwork/song-1/random.webp",
      allowedContentTypes: ["image/webp"],
      maximumSizeInBytes: 1_000_000,
    }));
  });

  it("rejects an unauthorized or path-mismatched signing request", async () => {
    await POST(uploadRequest());
    const options = mocks.handleUploadPresigned.mock.calls[0]?.[0] as PresignedOptions;

    mocks.authorizeAdminMutation.mockReturnValue(false);
    await expect(options.getSignedToken(
      "quarantine/arrangement-1/random-stem.wav",
      "encrypted-upload-grant",
      true,
    )).rejects.toThrow("Administrator authorization is required");

    mocks.authorizeAdminMutation.mockReturnValue(true);
    await expect(options.getSignedToken(
      "quarantine/arrangement-1/different.wav",
      "encrypted-upload-grant",
      true,
    )).rejects.toThrow("Upload pathname is not authorized");
    expect(mocks.issueSignedToken).not.toHaveBeenCalled();
  });

  it("keeps the local filesystem provider off the Blob signing route", async () => {
    mocks.mediaStorageKind.mockReturnValue("filesystem");

    const response = await POST(uploadRequest());

    expect(response.status).toBe(409);
    expect(mocks.handleUploadPresigned).not.toHaveBeenCalled();
    expect(mocks.issueSignedToken).not.toHaveBeenCalled();
  });
});

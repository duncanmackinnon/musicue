import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@vercel/blob", () => ({
  get: mocks.get,
}));

import { VercelBlobStorageAdapter } from "@/lib/server/storage";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Vercel private Blob storage", () => {
  it("lets the SDK resolve OIDC credentials without requiring a legacy token", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    const stream = new ReadableStream<Uint8Array>();
    mocks.get.mockResolvedValue({
      statusCode: 200,
      stream,
      blob: { contentType: "audio/wav", size: 1234 },
    });

    const object = await new VercelBlobStorageAdapter().get("stems/example.wav");

    expect(mocks.get).toHaveBeenCalledWith("stems/example.wav", {
      access: "private",
      useCache: false,
    });
    expect(object).toEqual({ body: stream, contentType: "audio/wav", size: 1234 });
  });

  it("returns null for missing and conditional responses", async () => {
    mocks.get.mockResolvedValueOnce(null).mockResolvedValueOnce({
      statusCode: 304,
      stream: undefined,
      blob: { contentType: "audio/wav", size: 1234 },
    });
    const storage = new VercelBlobStorageAdapter();

    await expect(storage.get("stems/missing.wav")).resolves.toBeNull();
    await expect(storage.get("stems/not-modified.wav")).resolves.toBeNull();
  });
});

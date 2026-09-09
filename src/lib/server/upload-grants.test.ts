import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createAdminUploadGrant, parseAdminUploadGrant } from "@/lib/server/upload-grants";

describe("admin upload grants", () => {
  it("keeps artwork bindings opaque and rejects token tampering", () => {
    process.env.SESSION_SECRET = "test-session-secret-that-is-long-enough";
    const grant = createAdminUploadGrant({
      kind: "admin-artwork-upload",
      songId: "song-1",
      key: "artwork/song-1/random.png",
      maxBytes: 128,
      contentType: "image/png",
    });
    expect(grant.token).not.toContain("song-1");
    expect(parseAdminUploadGrant(grant.token)).toMatchObject({ songId: "song-1", key: "artwork/song-1/random.png" });
    const parts = grant.token.split(".");
    const body = parts[1] ?? "";
    parts[1] = `${body[0] === "A" ? "B" : "A"}${body.slice(1)}`;
    expect(parseAdminUploadGrant(parts.join("."))).toBeNull();
  });
});

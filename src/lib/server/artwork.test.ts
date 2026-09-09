import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { inspectArtwork } from "@/lib/server/artwork";

describe("artwork inspection", () => {
  it("recognizes supported raster signatures", () => {
    expect(inspectArtwork(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).contentType).toBe("image/png");
    expect(inspectArtwork(Uint8Array.from([0xff, 0xd8, 0xff, 0xdb])).contentType).toBe("image/jpeg");
    expect(inspectArtwork(new TextEncoder().encode("RIFF0000WEBP")).contentType).toBe("image/webp");
  });

  it("accepts inert SVG and rejects active content", () => {
    expect(inspectArtwork(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>')).contentType).toBe("image/svg+xml");
    expect(() => inspectArtwork(new TextEncoder().encode("<svg><script>alert(1)</script></svg>"))).toThrow(/active content/u);
  });
});

import { describe, expect, it } from "vitest";

import { buildTerminalAnswerDetails, type TerminalAnswerSource } from "@/lib/catalog/terminal-answer";

const source: TerminalAnswerSource = {
  title: "Verified Song",
  artist: "Verified Artist",
  album: null,
  releaseYear: 2024,
  youtubeViewCount: BigInt(123_456_789),
  youtubeViewsVerified: true,
  youtubeVideoId: "testVideo01",
  demo: false,
  genre: "Pop",
  artworkUrl: null,
  externalUrl: "https://www.youtube.com/watch?v=testVideo01",
};

describe("buildTerminalAnswerDetails", () => {
  it("serializes a verified YouTube video view count into TerminalResult answer data", () => {
    expect(buildTerminalAnswerDetails(source).youtubeViewCount).toBe("123456789");
  });

  it("serializes stored unverified numbers as null in TerminalResult answer data", () => {
    expect(buildTerminalAnswerDetails({
      ...source,
      youtubeViewsVerified: false,
    }).youtubeViewCount).toBeNull();
  });

  it("never serializes fixture-song views into TerminalResult answer data", () => {
    expect(buildTerminalAnswerDetails({
      ...source,
      demo: true,
    }).youtubeViewCount).toBeNull();
  });

  it("couples the TerminalResult link to the verified selected video", () => {
    expect(buildTerminalAnswerDetails({
      ...source,
      externalUrl: "https://example.test/divergent-link",
    }).externalUrl).toBe("https://www.youtube.com/watch?v=testVideo01");
  });
});

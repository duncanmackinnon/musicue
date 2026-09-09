import { describe, expect, it } from "vitest";

import {
  applyPrivateLibrarySeparationLimit,
  parsePrivateLibrarySeparationArguments,
} from "../../../scripts/separate-private-library";

describe("private-library separation CLI", () => {
  it("processes every entry when --limit is omitted", () => {
    expect(applyPrivateLibrarySeparationLimit([1, 2, 3], undefined))
      .toEqual([1, 2, 3]);
  });

  it("accepts a bounded resumable subset", () => {
    expect(parsePrivateLibrarySeparationArguments([
      "--limit",
      "2",
      "--video-id",
      "dQw4w9WgXcQ",
      "--no-verify-existing",
    ])).toMatchObject({
      limit: 2,
      videoIds: ["dQw4w9WgXcQ"],
      verifyExisting: false,
    });
    expect(applyPrivateLibrarySeparationLimit([1, 2, 3], 2))
      .toEqual([1, 2]);
  });
});

import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { assertTimeZone, puzzleDayAt } from "@/lib/game/time";

describe("puzzle day", () => {
  it("returns the canonical date and absolute next rollover", () => {
    const result = puzzleDayAt(Temporal.Instant.from("2026-08-05T23:30:00Z"), "America/Toronto");
    expect(result).toEqual({
      dateKey: "2026-08-05",
      nextRolloverAt: "2026-08-06T04:00:00Z",
    });
  });

  it("handles DST boundaries", () => {
    const result = puzzleDayAt(Temporal.Instant.from("2026-03-08T06:30:00Z"), "America/Toronto");
    expect(result.dateKey).toBe("2026-03-08");
    expect(result.nextRolloverAt).toBe("2026-03-09T04:00:00Z");
  });

  it("rejects invalid IANA zones", () => {
    expect(() => assertTimeZone("Mars/Olympus_Mons")).toThrow(/Invalid IANA/);
  });
});

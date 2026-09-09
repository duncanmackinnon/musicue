import { describe, expect, it } from "vitest";
import { isSemanticDuplicate, mutationPrecondition } from "@/lib/game/mutation-guards";
import { hasScheduleCollision } from "@/lib/game/scheduling";

describe("attempt mutation guards", () => {
  it("restores an idempotent request before checking its stale version", () => {
    expect(mutationPrecondition({
      requestAlreadyApplied: true,
      status: "ACTIVE",
      actualVersion: 3,
      expectedVersion: 2,
    })).toBe("IDEMPOTENT");
  });

  it("reports stale and terminal requests", () => {
    expect(mutationPrecondition({ requestAlreadyApplied: false, status: "ACTIVE", actualVersion: 3, expectedVersion: 2 })).toBe("VERSION_CONFLICT");
    expect(mutationPrecondition({ requestAlreadyApplied: false, status: "SOLVED", actualVersion: 3, expectedVersion: 3 })).toBe("TERMINAL");
  });

  it("recognizes normalized duplicate guesses without changing game state", () => {
    expect(isSemanticDuplicate(["ode to joy", "greensleeves"], "ode to joy")).toBe(true);
    expect(isSemanticDuplicate(["ode to joy"], "the entertainer")).toBe(false);
  });
});

describe("schedule collision", () => {
  it("allows an idempotent assignment and blocks another revision", () => {
    expect(hasScheduleCollision({ revisionId: "r1" }, "r1")).toBe(false);
    expect(hasScheduleCollision({ revisionId: "r1" }, "r2")).toBe(true);
    expect(hasScheduleCollision(null, "r1")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { initialPartyState, partyReducer, rankedTeams } from "./reducer";

function configured() {
  return partyReducer(initialPartyState, {
    type: "CONFIGURE",
    payload: {
      id: "party-1",
      packKey: "demo",
      targetRounds: 2,
      teamNames: ["Aurora", "Night Shift"],
    },
  });
}

describe("partyReducer", () => {
  it("configures unique teams and clamps round count", () => {
    const state = partyReducer(initialPartyState, {
      type: "CONFIGURE",
      payload: {
        id: "party-1",
        packKey: "demo",
        targetRounds: 20,
        teamNames: ["Aurora", "aurora", "Night Shift"],
      },
    });
    expect(state.targetRounds).toBe(10);
    expect(state.teams).toHaveLength(2);
  });

  it("clears wrong-answer lockouts on reveal", () => {
    let state = configured();
    state = partyReducer(state, {
      type: "START_ROUND",
      payload: { attemptId: "a1", maxStems: 5, availablePoints: 1_000 },
    });
    state = partyReducer(state, {
      type: "LOCK_TEAM",
      payload: { teamId: "team-1" },
    });
    expect(state.teams[0].locked).toBe(true);
    state = partyReducer(state, {
      type: "REVEAL",
      payload: { availablePoints: 875 },
    });
    expect(state.teams.every((team) => !team.locked)).toBe(true);
    expect(state.currentRound?.revealedCount).toBe(2);
  });

  it("awards and ranks teams between rounds", () => {
    let state = configured();
    state = partyReducer(state, {
      type: "START_ROUND",
      payload: { attemptId: "a1", maxStems: 5, availablePoints: 1_000 },
    });
    state = partyReducer(state, {
      type: "AWARD",
      payload: { teamId: "team-2", points: 750 },
    });
    state = partyReducer(state, { type: "SHOW_LEADERBOARD" });
    expect(state.rounds).toHaveLength(1);
    expect(rankedTeams(state.teams)[0].id).toBe("team-2");
  });

  it("records buzzes and prevents a second team from taking the buzzer", () => {
    let state = configured();
    state = partyReducer(state, {
      type: "START_ROUND",
      payload: { attemptId: "a1", maxStems: 5, availablePoints: 1_000 },
    });
    state = partyReducer(state, { type: "BUZZ", payload: { teamId: "team-1" } });
    state = partyReducer(state, { type: "BUZZ", payload: { teamId: "team-2" } });
    expect(state.currentRound?.buzzedTeamId).toBe("team-1");
    expect(state.eventLog.at(-1)?.type).toBe("BUZZED");
  });

  it("reconciles a restored server attempt without adding answer data to local state", () => {
    let state = configured();
    state = partyReducer(state, {
      type: "START_ROUND",
      payload: { attemptId: "a1", maxStems: 5, availablePoints: 1_000 },
    });
    state = partyReducer(state, {
      type: "LOCK_TEAM",
      payload: { teamId: "team-1" },
    });
    state = partyReducer(state, {
      type: "SYNC_ATTEMPT",
      payload: {
        attemptId: "a1",
        revealedCount: 3,
        maxStems: 5,
        availablePoints: 750,
      },
    });

    expect(state.currentRound).toMatchObject({
      attemptId: "a1",
      revealedCount: 3,
      maxStems: 5,
      availablePoints: 750,
    });
    expect(state.teams.every((team) => !team.locked)).toBe(true);
    expect(JSON.stringify(state)).not.toContain("answer");
  });
});

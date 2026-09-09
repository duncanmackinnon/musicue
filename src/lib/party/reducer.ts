import { productConfig } from "@/config/product";
import type { PartyAction, PartyRound, PartyState, PartyTeam } from "./types";

export const initialPartyState: PartyState = {
  id: "",
  phase: "SETUP",
  packKey: "all-published",
  targetRounds: 3,
  teams: [],
  rounds: [],
  eventLog: [],
  updatedAt: new Date(0).toISOString(),
};

function stamp(
  state: PartyState,
  event?: Omit<PartyState["eventLog"][number], "id" | "at">,
): PartyState {
  const now = new Date().toISOString();
  return {
    ...state,
    updatedAt: now,
    eventLog: event
      ? [
          ...state.eventLog,
          {
            ...event,
            id: `${now}-${state.eventLog.length + 1}`,
            at: now,
          },
        ]
      : state.eventLog,
  };
}

function uniqueTeamNames(names: string[]) {
  const seen = new Set<string>();
  return names
    .map((name) => name.trim())
    .filter(Boolean)
    .filter((name) => {
      const key = name.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 6);
}

function unlockAll(teams: PartyTeam[]) {
  return teams.map((team) => ({ ...team, locked: false }));
}

function activeRound(state: PartyState): PartyRound {
  if (!state.currentRound) throw new Error("Party round is not active");
  return state.currentRound;
}

export function partyReducer(state: PartyState, action: PartyAction): PartyState {
  switch (action.type) {
    case "CONFIGURE": {
      const names = uniqueTeamNames(action.payload.teamNames);
      if (names.length < 2) throw new Error("Party mode needs at least two teams");

      return stamp({
        id: action.payload.id,
        phase: "SETUP",
        packKey: action.payload.packKey,
        targetRounds: Math.min(10, Math.max(1, action.payload.targetRounds)),
        teams: names.map((name, index) => ({
          id: `team-${index + 1}`,
          name,
          score: 0,
          locked: false,
        })),
        rounds: [],
        eventLog: [],
        updatedAt: state.updatedAt,
      }, {
        type: "CONFIGURED",
        message: `${names.length} teams / ${action.payload.targetRounds} rounds`,
      });
    }

    case "START_ROUND": {
      if (state.teams.length < 2) throw new Error("Configure teams first");
      if (state.rounds.length >= state.targetRounds) {
        return stamp({ ...state, phase: "COMPLETE", currentRound: undefined });
      }

      return stamp({
        ...state,
        phase: "ROUND_ACTIVE",
        teams: unlockAll(state.teams),
        currentRound: {
          index: state.rounds.length + 1,
          attemptId: action.payload.attemptId,
          revealedCount: 1,
          maxStems: action.payload.maxStems,
          availablePoints: action.payload.availablePoints,
        },
      }, {
        type: "ROUND_STARTED",
        message: `Round ${state.rounds.length + 1} started`,
      });
    }

    case "BUZZ": {
      if (state.phase !== "ROUND_ACTIVE") return state;
      if (state.currentRound?.buzzedTeamId) return state;
      const team = state.teams.find((item) => item.id === action.payload.teamId);
      if (!team || team.locked) return state;
      return stamp({
        ...state,
        currentRound: { ...activeRound(state), buzzedTeamId: team.id },
      }, {
        type: "BUZZED",
        message: `${team.name} buzzed`,
      });
    }

    case "LOCK_TEAM":
      if (state.phase !== "ROUND_ACTIVE") return state;
      return stamp({
        ...state,
        teams: state.teams.map((team) =>
          team.id === action.payload.teamId ? { ...team, locked: true } : team,
        ),
        currentRound: state.currentRound
          ? { ...state.currentRound, buzzedTeamId: undefined }
          : undefined,
      }, {
        type: "LOCKED_OUT",
        message: `${state.teams.find((team) => team.id === action.payload.teamId)?.name ?? "Team"} locked out for this layer`,
      });

    case "SYNC_ATTEMPT": {
      if (
        (state.phase !== "ROUND_ACTIVE" && state.phase !== "ROUND_SCORED") ||
        state.currentRound?.attemptId !== action.payload.attemptId
      ) {
        return state;
      }
      const maxStems = Math.max(1, action.payload.maxStems);
      const revealedCount = Math.min(
        maxStems,
        Math.max(1, action.payload.revealedCount),
      );
      const changedLayer = revealedCount !== state.currentRound.revealedCount;
      return stamp({
        ...state,
        teams: changedLayer ? unlockAll(state.teams) : state.teams,
        currentRound: {
          ...state.currentRound,
          revealedCount,
          maxStems,
          availablePoints: Math.min(
            productConfig.scoring.base,
            Math.max(0, action.payload.availablePoints),
          ),
          ...(changedLayer ? { buzzedTeamId: undefined } : {}),
        },
      }, changedLayer && action.payload.announceReveal ? {
        type: "LAYER_REVEALED",
        message: `Layer ${revealedCount} revealed`,
      } : undefined);
    }

    case "REVEAL": {
      if (state.phase !== "ROUND_ACTIVE") return state;
      const round = activeRound(state);
      if (round.revealedCount >= round.maxStems) return state;
      return stamp({
        ...state,
        teams: unlockAll(state.teams),
        currentRound: {
          ...round,
          revealedCount: round.revealedCount + 1,
          buzzedTeamId: undefined,
          availablePoints: Math.max(
            productConfig.scoring.minimumSolvedScore,
            action.payload.availablePoints,
          ),
        },
      }, {
        type: "LAYER_REVEALED",
        message: `Layer ${round.revealedCount + 1} revealed`,
      });
    }

    case "AWARD": {
      if (state.phase !== "ROUND_ACTIVE") return state;
      const round = activeRound(state);
      const points = Math.min(
        productConfig.scoring.base,
        Math.max(0, action.payload.points ?? round.availablePoints),
      );
      if (!state.teams.some((team) => team.id === action.payload.teamId)) return state;

      return stamp({
        ...state,
        phase: "ROUND_SCORED",
        teams: state.teams.map((team) =>
          team.id === action.payload.teamId
            ? { ...team, score: team.score + points }
            : team,
        ),
        currentRound: {
          ...round,
          awardedTeamId: action.payload.teamId,
          awardedPoints: points,
        },
      }, {
        type: "SCORE_AWARDED",
        message: `${state.teams.find((team) => team.id === action.payload.teamId)?.name ?? "Team"} awarded ${points} points`,
      });
    }

    case "OVERRIDE_SCORE":
      return stamp({
        ...state,
        teams: state.teams.map((team) =>
          team.id === action.payload.teamId
            ? {
                ...team,
                score: Math.min(
                  productConfig.scoring.base * state.targetRounds,
                  Math.max(0, action.payload.score),
                ),
              }
            : team,
        ),
      }, {
        type: "SCORE_OVERRIDDEN",
        message: `${state.teams.find((team) => team.id === action.payload.teamId)?.name ?? "Team"} set to ${action.payload.score} points`,
      });

    case "REPLACE_PUZZLE": {
      if (state.phase !== "ROUND_ACTIVE" || !state.currentRound) return state;
      return stamp({
        ...state,
        teams: unlockAll(state.teams),
        currentRound: {
          ...state.currentRound,
          attemptId: action.payload.attemptId,
          maxStems: action.payload.maxStems,
          revealedCount: 1,
          availablePoints: productConfig.scoring.base,
          buzzedTeamId: undefined,
          replacementCount: (state.currentRound.replacementCount ?? 0) + 1,
        },
      }, {
        type: "PUZZLE_REPLACED",
        message: "Broken puzzle replaced without scoring the round",
      });
    }

    case "SKIP_ROUND": {
      if (state.phase !== "ROUND_ACTIVE") return state;
      return stamp({
        ...state,
        phase: "ROUND_SCORED",
        currentRound: { ...activeRound(state), skipped: true },
      }, {
        type: "ROUND_SKIPPED",
        message: `Round ${activeRound(state).index} skipped`,
      });
    }

    case "SHOW_LEADERBOARD": {
      if (state.phase !== "ROUND_SCORED" || !state.currentRound) return state;
      return stamp({
        ...state,
        phase: "LEADERBOARD",
        rounds: [...state.rounds, state.currentRound],
        currentRound: undefined,
      }, {
        type: "LEADERBOARD_SHOWN",
        message: `Round ${state.currentRound.index} complete`,
      });
    }

    case "ADVANCE":
      if (state.phase !== "LEADERBOARD") return state;
      return stamp({
        ...state,
        phase: state.rounds.length >= state.targetRounds ? "COMPLETE" : "SETUP",
      }, state.rounds.length >= state.targetRounds ? {
        type: "PARTY_COMPLETED",
        message: "Party complete",
      } : undefined);

    case "RESET":
      return { ...initialPartyState, updatedAt: new Date().toISOString() };
  }
}

export function rankedTeams(teams: PartyTeam[]) {
  return [...teams].sort(
    (a, b) => b.score - a.score || a.name.localeCompare(b.name),
  );
}

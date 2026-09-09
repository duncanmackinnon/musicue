export type PartyPhase =
  | "SETUP"
  | "ROUND_ACTIVE"
  | "ROUND_SCORED"
  | "LEADERBOARD"
  | "COMPLETE";

export type PartyTeam = {
  id: string;
  name: string;
  score: number;
  locked: boolean;
};

export type PartyRound = {
  index: number;
  attemptId?: string;
  revealedCount: number;
  maxStems: number;
  availablePoints: number;
  awardedTeamId?: string;
  awardedPoints?: number;
  skipped?: boolean;
  buzzedTeamId?: string;
  replacementCount?: number;
};

export type PartyEvent = {
  id: string;
  at: string;
  type:
    | "CONFIGURED"
    | "ROUND_STARTED"
    | "BUZZED"
    | "LOCKED_OUT"
    | "LAYER_REVEALED"
    | "SCORE_AWARDED"
    | "SCORE_OVERRIDDEN"
    | "ROUND_SKIPPED"
    | "PUZZLE_REPLACED"
    | "LEADERBOARD_SHOWN"
    | "PARTY_COMPLETED";
  message: string;
};

export type PartyState = {
  id: string;
  phase: PartyPhase;
  packKey: string;
  targetRounds: number;
  teams: PartyTeam[];
  rounds: PartyRound[];
  currentRound?: PartyRound;
  eventLog: PartyEvent[];
  updatedAt: string;
};

export type PartyAction =
  | {
      type: "CONFIGURE";
      payload: {
        id: string;
        packKey: string;
        targetRounds: number;
        teamNames: string[];
      };
    }
  | {
      type: "START_ROUND";
      payload: { attemptId: string; maxStems: number; availablePoints: number };
    }
  | { type: "BUZZ"; payload: { teamId: string } }
  | { type: "LOCK_TEAM"; payload: { teamId: string } }
  | {
      type: "SYNC_ATTEMPT";
      payload: {
        attemptId: string;
        revealedCount: number;
        maxStems: number;
        availablePoints: number;
        announceReveal?: boolean;
      };
    }
  | { type: "REVEAL"; payload: { availablePoints: number } }
  | { type: "AWARD"; payload: { teamId: string; points?: number } }
  | { type: "OVERRIDE_SCORE"; payload: { teamId: string; score: number } }
  | { type: "REPLACE_PUZZLE"; payload: { attemptId: string; maxStems: number } }
  | { type: "SKIP_ROUND" }
  | { type: "SHOW_LEADERBOARD" }
  | { type: "ADVANCE" }
  | { type: "RESET" };

export interface PartyTransport {
  snapshot(): PartyState;
  dispatch(action: PartyAction): PartyState;
  subscribe(listener: (state: PartyState) => void): () => void;
}

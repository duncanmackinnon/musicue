export type AudioTransportStatus =
  | "IDLE"
  | "LOADING"
  | "READY"
  | "PLAYING"
  | "PAUSED"
  | "BLOCKED"
  | "ERROR";

export type AudioLoadKind = "initial" | "reveal";

export type AudioTransportState = {
  status: AudioTransportStatus;
  positionSeconds: number;
  durationSeconds: number;
  volume: number;
  revealedSlots: number[];
  loadedSlots: number[];
  generation: number;
  startedAtContextTime: number | null;
  startedOffsetSeconds: number;
  loadingSlot: number | null;
  loadingKind: AudioLoadKind | null;
  needsUserGesture: boolean;
  error: string | null;
};

export type AudioAction =
  | { type: "LOAD_STARTED"; slot: number; kind: AudioLoadKind }
  | {
      type: "LOAD_SUCCEEDED";
      slot: number;
      kind: "initial";
      durationSeconds: number;
    }
  | {
      type: "REVEAL_SUCCEEDED";
      slot: number;
      durationSeconds: number;
    }
  | { type: "LOAD_FAILED"; slot: number; message: string }
  | {
      type: "PLAY_STARTED";
      generation: number;
      contextTime: number;
      offsetSeconds: number;
    }
  | { type: "POSITION_SYNCED"; contextTime: number }
  | { type: "PAUSED"; offsetSeconds: number }
  | { type: "PLAYBACK_ENDED" }
  | { type: "SET_VOLUME"; volume: number }
  | { type: "CONTEXT_BLOCKED"; offsetSeconds: number }
  | { type: "CONTEXT_RESUMED" }
  | { type: "CLEAR_ERROR" }
  | { type: "RESET"; volume?: number };

export type AudioStateListener = (
  state: AudioTransportState,
  action: AudioAction,
) => void;


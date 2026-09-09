import type { AudioAction, AudioTransportState } from "./types";

const DEFAULT_VOLUME = 0.8;

const clamp = (value: number, minimum: number, maximum: number) =>
  Math.min(maximum, Math.max(minimum, value));

const addSlot = (slots: number[], slot: number) =>
  [...new Set([...slots, slot])].sort((left, right) => left - right);

export function createInitialAudioState(
  volume = DEFAULT_VOLUME,
): AudioTransportState {
  return {
    status: "IDLE",
    positionSeconds: 0,
    durationSeconds: 0,
    volume: clamp(volume, 0, 1),
    revealedSlots: [],
    loadedSlots: [],
    generation: 0,
    startedAtContextTime: null,
    startedOffsetSeconds: 0,
    loadingSlot: null,
    loadingKind: null,
    needsUserGesture: false,
    error: null,
  };
}

export const initialAudioState = createInitialAudioState();

export function positionAt(
  state: AudioTransportState,
  contextTime: number,
): number {
  if (state.status !== "PLAYING" || state.startedAtContextTime === null) {
    return state.positionSeconds;
  }

  const elapsed = Math.max(0, contextTime - state.startedAtContextTime);
  return clamp(
    state.startedOffsetSeconds + elapsed,
    0,
    state.durationSeconds,
  );
}

export function audioReducer(
  state: AudioTransportState,
  action: AudioAction,
): AudioTransportState {
  switch (action.type) {
    case "LOAD_STARTED":
      return {
        ...state,
        status: state.loadedSlots.length === 0 ? "LOADING" : state.status,
        loadingSlot: action.slot,
        loadingKind: action.kind,
        error: null,
      };

    case "LOAD_SUCCEEDED":
      return {
        ...state,
        status: "READY",
        durationSeconds: action.durationSeconds,
        positionSeconds: 0,
        startedAtContextTime: null,
        startedOffsetSeconds: 0,
        revealedSlots: addSlot(state.revealedSlots, action.slot),
        loadedSlots: addSlot(state.loadedSlots, action.slot),
        loadingSlot: null,
        loadingKind: null,
        needsUserGesture: false,
        error: null,
      };

    case "REVEAL_SUCCEEDED": {
      const restingStatus =
        state.status === "PAUSED" ? "PAUSED" : ("READY" as const);
      return {
        ...state,
        status: restingStatus,
        durationSeconds:
          state.durationSeconds === 0
            ? action.durationSeconds
            : state.durationSeconds,
        positionSeconds: 0,
        startedAtContextTime: null,
        startedOffsetSeconds: 0,
        revealedSlots: addSlot(state.revealedSlots, action.slot),
        loadedSlots: addSlot(state.loadedSlots, action.slot),
        loadingSlot: null,
        loadingKind: null,
        needsUserGesture: false,
        error: null,
      };
    }

    case "LOAD_FAILED":
      if (action.slot !== state.loadingSlot) {
        return state;
      }
      return {
        ...state,
        status: state.loadedSlots.length === 0 ? "ERROR" : state.status,
        loadingSlot: null,
        loadingKind: null,
        error: action.message,
      };

    case "PLAY_STARTED":
      return {
        ...state,
        status: "PLAYING",
        generation: action.generation,
        positionSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
        startedAtContextTime: action.contextTime,
        startedOffsetSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
        needsUserGesture: false,
        error: null,
      };

    case "POSITION_SYNCED": {
      const positionSeconds = positionAt(state, action.contextTime);
      if (
        state.status === "PLAYING" &&
        state.durationSeconds > 0 &&
        positionSeconds >= state.durationSeconds
      ) {
        return {
          ...state,
          status: "READY",
          positionSeconds: state.durationSeconds,
          startedAtContextTime: null,
          startedOffsetSeconds: state.durationSeconds,
        };
      }
      return { ...state, positionSeconds };
    }

    case "PAUSED":
      return {
        ...state,
        status: "PAUSED",
        positionSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
        startedAtContextTime: null,
        startedOffsetSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
      };

    case "PLAYBACK_ENDED":
      return {
        ...state,
        status: "READY",
        positionSeconds: state.durationSeconds,
        startedAtContextTime: null,
        startedOffsetSeconds: state.durationSeconds,
      };

    case "SET_VOLUME":
      return { ...state, volume: clamp(action.volume, 0, 1) };

    case "CONTEXT_BLOCKED":
      return {
        ...state,
        status: "BLOCKED",
        positionSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
        startedAtContextTime: null,
        startedOffsetSeconds: clamp(
          action.offsetSeconds,
          0,
          state.durationSeconds,
        ),
        needsUserGesture: true,
      };

    case "CONTEXT_RESUMED":
      return state.status === "BLOCKED"
        ? {
            ...state,
            status: state.loadedSlots.length > 0 ? "PAUSED" : "IDLE",
            needsUserGesture: false,
          }
        : { ...state, needsUserGesture: false };

    case "CLEAR_ERROR":
      return { ...state, error: null };

    case "RESET":
      return createInitialAudioState(action.volume ?? state.volume);

    default:
      return state;
  }
}


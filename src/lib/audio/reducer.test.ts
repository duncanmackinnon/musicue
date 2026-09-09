import { describe, expect, it } from "vitest";

import {
  audioReducer,
  createInitialAudioState,
  positionAt,
} from "./reducer";

const readyState = () => {
  const loading = audioReducer(createInitialAudioState(), {
    type: "LOAD_STARTED",
    slot: 1,
    kind: "initial",
  });
  return audioReducer(loading, {
    type: "LOAD_SUCCEEDED",
    slot: 1,
    kind: "initial",
    durationSeconds: 24,
  });
};

describe("audioReducer", () => {
  it("tracks initial loading and a playable first layer", () => {
    const loading = audioReducer(createInitialAudioState(), {
      type: "LOAD_STARTED",
      slot: 1,
      kind: "initial",
    });
    expect(loading).toMatchObject({
      status: "LOADING",
      loadingSlot: 1,
      revealedSlots: [],
    });

    const ready = audioReducer(loading, {
      type: "LOAD_SUCCEEDED",
      slot: 1,
      kind: "initial",
      durationSeconds: 24,
    });
    expect(ready).toMatchObject({
      status: "READY",
      durationSeconds: 24,
      revealedSlots: [1],
      loadedSlots: [1],
    });
  });

  it("derives playback position from the shared audio context clock", () => {
    const playing = audioReducer(readyState(), {
      type: "PLAY_STARTED",
      generation: 1,
      contextTime: 10.075,
      offsetSeconds: 3,
    });

    expect(positionAt(playing, 12.575)).toBeCloseTo(5.5);
    const synced = audioReducer(playing, {
      type: "POSITION_SYNCED",
      contextTime: 12.575,
    });
    expect(synced.positionSeconds).toBeCloseTo(5.5);
  });

  it("preserves a pause offset for a later one-shot source generation", () => {
    const playing = audioReducer(readyState(), {
      type: "PLAY_STARTED",
      generation: 4,
      contextTime: 20,
      offsetSeconds: 2,
    });
    const paused = audioReducer(playing, {
      type: "PAUSED",
      offsetSeconds: 6.25,
    });
    const resumed = audioReducer(paused, {
      type: "PLAY_STARTED",
      generation: 5,
      contextTime: 30.075,
      offsetSeconds: paused.positionSeconds,
    });

    expect(paused).toMatchObject({
      status: "PAUSED",
      positionSeconds: 6.25,
    });
    expect(resumed).toMatchObject({
      status: "PLAYING",
      generation: 5,
      startedOffsetSeconds: 6.25,
    });
  });

  it("restarts from zero when a newly authorized layer joins", () => {
    const playing = audioReducer(readyState(), {
      type: "PLAY_STARTED",
      generation: 1,
      contextTime: 1,
      offsetSeconds: 8,
    });
    const loading = audioReducer(playing, {
      type: "LOAD_STARTED",
      slot: 2,
      kind: "reveal",
    });
    const revealed = audioReducer(loading, {
      type: "REVEAL_SUCCEEDED",
      slot: 2,
      durationSeconds: 24,
    });

    expect(loading.status).toBe("PLAYING");
    expect(revealed).toMatchObject({
      status: "READY",
      positionSeconds: 0,
      revealedSlots: [1, 2],
      loadedSlots: [1, 2],
    });
  });

  it("keeps the prior playable mix when the next layer fails", () => {
    const ready = readyState();
    const loading = audioReducer(ready, {
      type: "LOAD_STARTED",
      slot: 2,
      kind: "reveal",
    });
    const failed = audioReducer(loading, {
      type: "LOAD_FAILED",
      slot: 2,
      message: "Network unavailable",
    });

    expect(failed).toMatchObject({
      status: "READY",
      revealedSlots: [1],
      loadedSlots: [1],
      loadingSlot: null,
      error: "Network unavailable",
    });
  });

  it("clamps volume and marks an interrupted context as gesture-blocked", () => {
    const loud = audioReducer(readyState(), {
      type: "SET_VOLUME",
      volume: 4,
    });
    const blocked = audioReducer(loud, {
      type: "CONTEXT_BLOCKED",
      offsetSeconds: 7,
    });

    expect(loud.volume).toBe(1);
    expect(blocked).toMatchObject({
      status: "BLOCKED",
      positionSeconds: 7,
      needsUserGesture: true,
    });
  });
});

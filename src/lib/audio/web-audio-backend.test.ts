import { describe, expect, it } from "vitest";

import { WebAudioBackend } from "./web-audio-backend";

type AutomationEvent = {
  method: "cancel" | "set" | "linear" | "target";
  value?: number;
  time: number;
};

class FakeAudioParam {
  value = 1;
  readonly events: AutomationEvent[] = [];

  cancelScheduledValues(time: number) {
    this.events.push({ method: "cancel", time });
    return this as unknown as AudioParam;
  }

  setValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "set", value, time });
    return this as unknown as AudioParam;
  }

  linearRampToValueAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "linear", value, time });
    return this as unknown as AudioParam;
  }

  setTargetAtTime(value: number, time: number) {
    this.value = value;
    this.events.push({ method: "target", value, time });
    return this as unknown as AudioParam;
  }
}

class FakeGain {
  readonly gainParam = new FakeAudioParam();
  readonly gain = this.gainParam as unknown as AudioParam;

  connect() {
    return undefined;
  }
}

class FakeSource {
  buffer: AudioBuffer | null = null;
  onended: (() => void) | null = null;
  readonly starts: Array<{ when: number; offset: number }> = [];
  readonly stops: Array<number | undefined> = [];

  connect() {
    return undefined;
  }

  disconnect() {
    return undefined;
  }

  start(when = 0, offset = 0) {
    this.starts.push({ when, offset });
  }

  stop(when?: number) {
    this.stops.push(when);
  }
}

class FakeAudioContext {
  currentTime = 10;
  state: AudioContextState = "running";
  readonly destination = {} as AudioDestinationNode;
  readonly gains: FakeGain[] = [];
  readonly sources: FakeSource[] = [];

  createGain() {
    const gain = new FakeGain();
    this.gains.push(gain);
    return gain as unknown as GainNode;
  }

  createBufferSource() {
    const source = new FakeSource();
    this.sources.push(source);
    return source as unknown as AudioBufferSourceNode;
  }

  async decodeAudioData() {
    return { duration: 24 } as AudioBuffer;
  }

  addEventListener() {
    return undefined;
  }

  removeEventListener() {
    return undefined;
  }

  async resume() {
    this.state = "running";
  }

  async close() {
    this.state = "closed";
  }
}

const createBackend = (
  context: FakeAudioContext,
  fetchAudio: (url: string) => Promise<ArrayBuffer> = async () =>
    new ArrayBuffer(8),
) =>
  new WebAudioBackend({
    contextFactory: () => context as unknown as AudioContext,
    fetchAudio,
    pauseWhenDocumentHidden: false,
  });

describe("WebAudioBackend", () => {
  it("uses a common scheduled start and recreates one-shot sources on resume", async () => {
    const context = new FakeAudioContext();
    const backend = createBackend(context);
    await backend.loadInitialStem(1, "/first-layer");

    await backend.play();
    const firstSource = context.sources[0];
    expect(firstSource.starts).toEqual([{ when: 10.075, offset: 0 }]);

    context.currentTime = 12.575;
    backend.pause();
    expect(backend.getState().positionSeconds).toBeCloseTo(2.5);
    expect(firstSource.stops[0]).toBeCloseTo(12.595);

    context.currentTime = 13;
    await backend.play();
    const resumedSource = context.sources[1];
    expect(resumedSource).not.toBe(firstSource);
    expect(resumedSource.starts[0].when).toBeCloseTo(13.075);
    expect(resumedSource.starts[0].offset).toBeCloseTo(2.5);
    await backend.dispose();
  });

  it("restarts every revealed layer together from zero", async () => {
    const context = new FakeAudioContext();
    const backend = createBackend(context);
    await backend.loadInitialStem(1, "/first-layer");
    await backend.play();

    context.currentTime = 14;
    await backend.revealStem(2, "/second-layer");
    const restarted = context.sources.slice(-2);

    expect(restarted).toHaveLength(2);
    expect(restarted[0].starts[0]).toEqual({ when: 14.075, offset: 0 });
    expect(restarted[1].starts[0]).toEqual({ when: 14.075, offset: 0 });
    expect(context.gains[1].gainParam.events.at(-1)?.value).toBeCloseTo(
      1 / Math.sqrt(2),
    );
    expect(context.gains[2].gainParam.events.at(-1)?.value).toBeCloseTo(
      1 / Math.sqrt(2),
    );
    expect(backend.getState()).toMatchObject({
      status: "PLAYING",
      positionSeconds: 0,
      revealedSlots: [1, 2],
      loadedSlots: [1, 2],
      generation: 2,
    });
    await backend.dispose();
  });

  it("keeps the existing mix playing when an authorized layer cannot load", async () => {
    const context = new FakeAudioContext();
    const backend = createBackend(context, async (url) => {
      if (url.includes("broken")) {
        throw new Error("Layer unavailable");
      }
      return new ArrayBuffer(8);
    });
    await backend.loadInitialStem(1, "/first-layer");
    await backend.play();
    const playingSource = context.sources[0];

    expect(await backend.revealStem(2, "/broken-layer")).toBe(false);
    expect(playingSource.stops).toEqual([]);
    expect(backend.getState()).toMatchObject({
      status: "PLAYING",
      revealedSlots: [1],
      error: "Layer unavailable",
    });
    await backend.dispose();
  });

  it("clamps volume and applies it to the single master gain", async () => {
    const context = new FakeAudioContext();
    const backend = createBackend(context);
    await backend.loadInitialStem(1, "/first-layer");

    backend.setVolume(-2);
    expect(backend.getState().volume).toBe(0);
    expect(context.gains[0].gainParam.events.at(-1)).toMatchObject({
      method: "target",
      value: 0,
    });
    await backend.dispose();
  });
});

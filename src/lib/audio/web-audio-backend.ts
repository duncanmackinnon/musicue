import { audioReducer, createInitialAudioState, positionAt } from "./reducer";
import type {
  AudioAction,
  AudioStateListener,
  AudioTransportState,
} from "./types";

const DEFAULT_SCHEDULE_LEAD_SECONDS = 0.075;
const DEFAULT_FADE_SECONDS = 0.02;
const DEFAULT_DURATION_TOLERANCE_SECONDS = 0.05;

type WebAudioBackendOptions = {
  initialVolume?: number;
  contextFactory?: () => AudioContext;
  fetchAudio?: (url: string) => Promise<ArrayBuffer>;
  scheduleLeadSeconds?: number;
  fadeSeconds?: number;
  durationToleranceSeconds?: number;
  pauseWhenDocumentHidden?: boolean;
};

type ActiveSource = {
  node: AudioBufferSourceNode;
  generation: number;
};

const defaultContextFactory = () => {
  if (typeof AudioContext === "undefined") {
    throw new Error("Web Audio is unavailable in this environment.");
  }
  return new AudioContext();
};

const defaultFetchAudio = async (url: string) => {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!response.ok) {
    throw new Error(`Audio request failed (${response.status}).`);
  }
  return response.arrayBuffer();
};

const friendlyError = (error: unknown) =>
  error instanceof Error ? error.message : "The audio layer could not be loaded.";

export class WebAudioBackend {
  private state: AudioTransportState;
  private readonly listeners = new Set<AudioStateListener>();
  private readonly buffers = new Map<number, AudioBuffer>();
  private readonly stemGains = new Map<number, GainNode>();
  private activeSources: ActiveSource[] = [];
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private animationFrame: number | null = null;
  private disposed = false;

  private readonly contextFactory: () => AudioContext;
  private readonly fetchAudio: (url: string) => Promise<ArrayBuffer>;
  private readonly scheduleLeadSeconds: number;
  private readonly fadeSeconds: number;
  private readonly durationToleranceSeconds: number;
  private readonly pauseWhenDocumentHidden: boolean;

  constructor(options: WebAudioBackendOptions = {}) {
    this.state = createInitialAudioState(options.initialVolume);
    this.contextFactory = options.contextFactory ?? defaultContextFactory;
    this.fetchAudio = options.fetchAudio ?? defaultFetchAudio;
    this.scheduleLeadSeconds =
      options.scheduleLeadSeconds ?? DEFAULT_SCHEDULE_LEAD_SECONDS;
    this.fadeSeconds = options.fadeSeconds ?? DEFAULT_FADE_SECONDS;
    this.durationToleranceSeconds =
      options.durationToleranceSeconds ??
      DEFAULT_DURATION_TOLERANCE_SECONDS;
    this.pauseWhenDocumentHidden = options.pauseWhenDocumentHidden ?? true;

    if (this.pauseWhenDocumentHidden && typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
    }
  }

  getState = () => this.state;

  subscribe = (listener: AudioStateListener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  loadInitialStem = async (slot: number, url: string) => {
    this.dispatch({ type: "LOAD_STARTED", slot, kind: "initial" });
    try {
      const buffer = await this.fetchAndDecode(url);
      this.validateDuration(buffer.duration);
      this.buffers.set(slot, buffer);
      this.dispatch({
        type: "LOAD_SUCCEEDED",
        slot,
        kind: "initial",
        durationSeconds: buffer.duration,
      });
      return true;
    } catch (error) {
      this.dispatch({
        type: "LOAD_FAILED",
        slot,
        message: friendlyError(error),
      });
      return false;
    }
  };

  revealStem = async (slot: number, url: string) => {
    this.dispatch({ type: "LOAD_STARTED", slot, kind: "reveal" });
    let shouldResume = false;

    try {
      const buffer = this.buffers.get(slot) ?? (await this.fetchAndDecode(url));
      this.validateDuration(buffer.duration);
      this.buffers.set(slot, buffer);
      shouldResume = this.state.status === "PLAYING";

      this.dispatch({
        type: "REVEAL_SUCCEEDED",
        slot,
        durationSeconds: buffer.duration,
      });
    } catch (error) {
      this.dispatch({
        type: "LOAD_FAILED",
        slot,
        message: friendlyError(error),
      });
      return false;
    }

    if (shouldResume) {
      try {
        const context = await this.ensureRunningContext();
        const startAt =
          context.currentTime +
          Math.max(this.scheduleLeadSeconds, this.fadeSeconds + 0.01);
        this.fadeOutCurrentMix(context.currentTime, startAt);
        this.scheduleMix(context, 0, startAt);
      } catch {
        this.stopSources();
        this.dispatch({ type: "CONTEXT_BLOCKED", offsetSeconds: 0 });
      }
    } else {
      this.stopSources();
    }
    return true;
  };

  play = async () => {
    if (this.state.loadedSlots.length === 0) {
      return false;
    }

    try {
      const context = await this.ensureRunningContext();
      this.stopSources();
      const offset =
        this.state.positionSeconds >= this.state.durationSeconds
          ? 0
          : this.state.positionSeconds;
      this.restoreMasterVolume(context.currentTime);
      this.scheduleMix(
        context,
        offset,
        context.currentTime + this.scheduleLeadSeconds,
      );
      return true;
    } catch {
      const offset = this.context
        ? positionAt(this.state, this.context.currentTime)
        : this.state.positionSeconds;
      this.dispatch({ type: "CONTEXT_BLOCKED", offsetSeconds: offset });
      return false;
    }
  };

  pause = () => {
    if (!this.context || this.state.status !== "PLAYING") {
      return;
    }
    const offset = positionAt(this.state, this.context.currentTime);
    const stopAt = this.context.currentTime + this.fadeSeconds;
    this.fadeMasterTo(0, stopAt);
    this.dispatch({ type: "PAUSED", offsetSeconds: offset });
    this.stopSources(stopAt);
    this.stopProgressLoop();
  };

  replay = async () => {
    if (this.state.loadedSlots.length === 0) {
      return false;
    }
    this.dispatch({ type: "PAUSED", offsetSeconds: 0 });
    return this.play();
  };

  setVolume = (volume: number) => {
    this.dispatch({ type: "SET_VOLUME", volume });
    if (this.context && this.masterGain) {
      const now = this.context.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.state.volume, now, 0.01);
    }
  };

  syncPosition = () => {
    if (!this.context) {
      return this.state.positionSeconds;
    }
    this.dispatch({
      type: "POSITION_SYNCED",
      contextTime: this.context.currentTime,
    });
    if (this.state.status !== "PLAYING") {
      this.stopProgressLoop();
    }
    return this.state.positionSeconds;
  };

  dispose = async () => {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopProgressLoop();
    this.stopSources();
    this.listeners.clear();
    if (this.pauseWhenDocumentHidden && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.onVisibilityChange);
    }
    if (this.context) {
      this.context.removeEventListener("statechange", this.onContextStateChange);
      await this.context.close();
      this.context = null;
    }
  };

  private dispatch(action: AudioAction) {
    this.state = audioReducer(this.state, action);
    for (const listener of this.listeners) {
      listener(this.state, action);
    }
  }

  private async getContext() {
    if (this.disposed) {
      throw new Error("This audio player has been disposed.");
    }
    if (!this.context) {
      this.context = this.contextFactory();
      this.masterGain = this.context.createGain();
      this.masterGain.gain.value = this.state.volume;
      this.masterGain.connect(this.context.destination);
      this.context.addEventListener("statechange", this.onContextStateChange);
    }
    return this.context;
  }

  private async ensureRunningContext() {
    const context = await this.getContext();
    if (context.state !== "running") {
      await context.resume();
    }
    if (context.state !== "running") {
      throw new Error("Tap to replay audio.");
    }
    this.dispatch({ type: "CONTEXT_RESUMED" });
    return context;
  }

  private async fetchAndDecode(url: string) {
    const context = await this.getContext();
    const encoded = await this.fetchAudio(url);
    return context.decodeAudioData(encoded.slice(0));
  }

  private validateDuration(durationSeconds: number) {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new Error("The audio layer has an invalid duration.");
    }
    if (
      this.state.durationSeconds > 0 &&
      Math.abs(durationSeconds - this.state.durationSeconds) >
        this.durationToleranceSeconds
    ) {
      throw new Error("The audio layer is not aligned with the current mix.");
    }
  }

  private getStemGain(context: AudioContext, slot: number) {
    const existing = this.stemGains.get(slot);
    if (existing) {
      return existing;
    }
    if (!this.masterGain) {
      throw new Error("The master audio output is unavailable.");
    }
    const gain = context.createGain();
    gain.gain.value = 1;
    gain.connect(this.masterGain);
    this.stemGains.set(slot, gain);
    return gain;
  }

  private scheduleMix(
    context: AudioContext,
    offsetSeconds: number,
    commonStartTime: number,
  ) {
    const slots = [...this.state.revealedSlots].sort(
      (left, right) => left - right,
    );
    const available = slots.filter((slot) => this.buffers.has(slot));
    if (available.length === 0) {
      throw new Error("No revealed audio layers are ready.");
    }

    const generation = this.state.generation + 1;
    const normalizedStemGain = 1 / Math.sqrt(available.length);
    const sources: ActiveSource[] = [];
    for (const slot of available) {
      const buffer = this.buffers.get(slot);
      if (!buffer) {
        continue;
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      const stemGain = this.getStemGain(context, slot);
      stemGain.gain.setValueAtTime(normalizedStemGain, commonStartTime);
      source.connect(stemGain);
      source.start(commonStartTime, offsetSeconds);
      sources.push({ node: source, generation });
    }

    this.activeSources = sources;
    this.dispatch({
      type: "PLAY_STARTED",
      generation,
      contextTime: commonStartTime,
      offsetSeconds,
    });
    this.startProgressLoop();
  }

  private fadeOutCurrentMix(now: number, nextStartTime: number) {
    const stopAt = now + this.fadeSeconds;
    this.fadeMasterTo(0, stopAt);
    this.stopSources(stopAt);
    if (this.masterGain) {
      const fadeInAt = Math.max(stopAt, nextStartTime - 0.01);
      this.masterGain.gain.setValueAtTime(0, fadeInAt);
      this.masterGain.gain.linearRampToValueAtTime(
        this.state.volume,
        nextStartTime,
      );
    }
  }

  private fadeMasterTo(value: number, atTime: number) {
    if (!this.context || !this.masterGain) {
      return;
    }
    const now = this.context.currentTime;
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.masterGain.gain.value, now);
    this.masterGain.gain.linearRampToValueAtTime(value, atTime);
  }

  private restoreMasterVolume(now: number) {
    if (!this.masterGain) {
      return;
    }
    this.masterGain.gain.cancelScheduledValues(now);
    this.masterGain.gain.setValueAtTime(this.state.volume, now);
  }

  private stopSources(stopAt?: number) {
    const sources = this.activeSources;
    this.activeSources = [];
    for (const source of sources) {
      try {
        source.node.stop(stopAt);
      } catch {
        // A one-shot source can already have ended; there is nothing to stop.
      }
      source.node.onended = () => source.node.disconnect();
    }
  }

  private startProgressLoop() {
    if (typeof requestAnimationFrame === "undefined") {
      return;
    }
    this.stopProgressLoop();
    const update = () => {
      this.animationFrame = null;
      this.syncPosition();
      if (this.state.status === "PLAYING") {
        this.animationFrame = requestAnimationFrame(update);
      }
    };
    this.animationFrame = requestAnimationFrame(update);
  }

  private stopProgressLoop() {
    if (
      this.animationFrame !== null &&
      typeof cancelAnimationFrame !== "undefined"
    ) {
      cancelAnimationFrame(this.animationFrame);
    }
    this.animationFrame = null;
  }

  private onContextStateChange = () => {
    if (!this.context) {
      return;
    }
    const contextState = this.context.state as AudioContextState | "interrupted";
    if (
      (contextState === "suspended" || contextState === "interrupted") &&
      this.state.status === "PLAYING"
    ) {
      const offset = positionAt(this.state, this.context.currentTime);
      this.stopSources();
      this.stopProgressLoop();
      this.dispatch({ type: "CONTEXT_BLOCKED", offsetSeconds: offset });
    }
  };

  private onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      this.pause();
    }
  };
}

export type { WebAudioBackendOptions };

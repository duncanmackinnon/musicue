"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { createInitialAudioState, WebAudioBackend, type AudioTransportState } from "@/lib/audio";
import type { MediaGrant } from "@/types/game";
import { useSettings } from "@/hooks/use-settings";

export function useAudioPlayer(media: MediaGrant[]) {
  const { settings } = useSettings();
  const backendRef = useRef<WebAudioBackend | null>(null);
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const grantsRef = useRef(media);
  const [state, setState] = useState<AudioTransportState>(() => createInitialAudioState(settings.volume));

  useEffect(() => {
    const backend = new WebAudioBackend({ initialVolume: settings.volume });
    backendRef.current = backend;
    const unsubscribe = backend.subscribe((next) => setState(next));
    return () => {
      unsubscribe();
      backendRef.current = null;
      void backend.dispose();
    };
    // The backend belongs to this mounted game; settings updates are applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    backendRef.current?.setVolume(settings.volume);
  }, [settings.volume]);

  useEffect(() => {
    grantsRef.current = media;
    const backend = backendRef.current;
    if (!backend || media.length === 0) return;
    const ordered = [...media].sort((a, b) => a.slot - b.slot);
    queueRef.current = queueRef.current.then(async () => {
      for (const grant of ordered) {
        if (backend.getState().loadedSlots.includes(grant.slot)) continue;
        if (backend.getState().loadedSlots.length === 0) {
          await backend.loadInitialStem(grant.slot, grant.url);
        } else {
          await backend.revealStem(grant.slot, grant.url);
        }
      }
    });
  }, [media]);

  const toggle = useCallback(async () => {
    const backend = backendRef.current;
    if (!backend) return;
    if (backend.getState().status === "PLAYING") backend.pause();
    else await backend.play();
  }, []);

  const replay = useCallback(async () => {
    await backendRef.current?.replay();
  }, []);

  const retry = useCallback(async () => {
    const backend = backendRef.current;
    if (!backend) return;
    const missing = [...grantsRef.current]
      .sort((a, b) => a.slot - b.slot)
      .find((grant) => !backend.getState().loadedSlots.includes(grant.slot));
    if (!missing) return;
    if (backend.getState().loadedSlots.length === 0) await backend.loadInitialStem(missing.slot, missing.url);
    else await backend.revealStem(missing.slot, missing.url);
  }, []);

  return { state, toggle, replay, retry };
}

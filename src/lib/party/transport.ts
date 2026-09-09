"use client";

import { productConfig } from "@/config/product";
import { initialPartyState, partyReducer } from "./reducer";
import type { PartyAction, PartyState, PartyTransport } from "./types";

export class LocalPartyTransport implements PartyTransport {
  private state: PartyState;
  private readonly listeners = new Set<(state: PartyState) => void>();

  constructor(initial?: PartyState) {
    this.state = initial ?? this.restore();
  }

  snapshot() {
    return this.state;
  }

  dispatch(action: PartyAction) {
    this.state = partyReducer(this.state, action);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(
        productConfig.storageKeys.party,
        JSON.stringify(this.state),
      );
    }
    this.listeners.forEach((listener) => listener(this.state));
    return this.state;
  }

  subscribe(listener: (state: PartyState) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private restore(): PartyState {
    if (typeof window === "undefined") return initialPartyState;
    const stored = window.localStorage.getItem(productConfig.storageKeys.party);
    if (!stored) return initialPartyState;
    try {
      const restored = JSON.parse(stored) as Partial<PartyState>;
      if (!Array.isArray(restored.teams) || !Array.isArray(restored.rounds)) {
        return initialPartyState;
      }
      return {
        ...initialPartyState,
        ...restored,
        eventLog: Array.isArray(restored.eventLog) ? restored.eventLog : [],
      };
    } catch {
      return initialPartyState;
    }
  }
}

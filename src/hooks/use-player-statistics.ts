"use client";

import { useCallback, useEffect, useState } from "react";

import { productConfig } from "@/config/product";
import type { AttemptSnapshot } from "@/types/game";

export type CompletedGame = {
  attemptId: string;
  mode: AttemptSnapshot["mode"];
  puzzleNumber: number;
  dateKey: string;
  completedAt: string;
  solved: boolean;
  score: number;
  stemsRevealed: number;
  wrongGuesses: number;
  hintsUsed: number;
  streak: number;
  genre?: string;
  decade?: number;
  packSlug?: string;
};

const DB_NAME = "musicue-player";
const DB_VERSION = 1;
const STORE_NAME = "completions";
const statisticsEvent = "musicue:statistics-updated";
const packAttemptKey = "musicue.pack-attempts.v1";

function readPackAttempts(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(packAttemptKey);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function tagAttemptWithPack(attemptId: string, packSlug: string) {
  try {
    const entries = Object.entries({ ...readPackAttempts(), [attemptId]: packSlug }).slice(-200);
    window.localStorage.setItem(packAttemptKey, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Pack play remains functional when local progress storage is unavailable.
  }
}

function readFallback(): CompletedGame[] {
  try {
    const raw = window.localStorage.getItem(productConfig.storageKeys.statistics);
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value) ? (value as CompletedGame[]) : [];
  } catch {
    return [];
  }
}

function writeFallback(game: CompletedGame) {
  const existing = readFallback();
  const next = [game, ...existing.filter((entry) => entry.attemptId !== game.attemptId)].slice(0, 500);
  window.localStorage.setItem(productConfig.storageKeys.statistics, JSON.stringify(next));
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: "attemptId" });
        store.createIndex("completedAt", "completedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open player history"));
  });
}

async function writeIndexedDb(game: CompletedGame) {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(game);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save game"));
  });
  database.close();
}

async function readIndexedDb(): Promise<CompletedGame[]> {
  const database = await openDatabase();
  const games = await new Promise<CompletedGame[]>((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as CompletedGame[]);
    request.onerror = () => reject(request.error ?? new Error("Could not read game history"));
  });
  database.close();
  return games.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
}

export async function recordCompletedAttempt(snapshot: AttemptSnapshot) {
  if (snapshot.status === "ACTIVE" || !snapshot.result || typeof window === "undefined") return;
  const completed: CompletedGame = {
    attemptId: snapshot.id,
    mode: snapshot.mode,
    puzzleNumber: snapshot.puzzle.puzzleNumber,
    dateKey: snapshot.puzzle.dateKey,
    completedAt: new Date().toISOString(),
    solved: snapshot.status === "SOLVED",
    score: snapshot.result.score,
    stemsRevealed: snapshot.result.stemsRevealed,
    wrongGuesses: snapshot.result.wrongGuesses,
    hintsUsed: snapshot.result.hintsUsed,
    streak: snapshot.result.streak,
    genre: snapshot.result.answer.genre,
    decade: snapshot.result.answer.releaseYear
      ? Math.floor(snapshot.result.answer.releaseYear / 10) * 10
      : undefined,
    packSlug: readPackAttempts()[snapshot.id],
  };

  try {
    await writeIndexedDb(completed);
  } catch {
    try {
      writeFallback(completed);
    } catch {
      // A completed game should never fail because private storage is unavailable.
    }
  }
  window.dispatchEvent(new Event(statisticsEvent));
}

export async function loadCompletedGames() {
  if (typeof window === "undefined") return [];
  try {
    return await readIndexedDb();
  } catch {
    return readFallback();
  }
}

export function usePlayerStatistics() {
  const [games, setGames] = useState<CompletedGame[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const next = await loadCompletedGames();
    setGames(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    const onUpdate = () => void refresh();
    window.addEventListener(statisticsEvent, onUpdate);
    window.addEventListener("storage", onUpdate);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(statisticsEvent, onUpdate);
      window.removeEventListener("storage", onUpdate);
    };
  }, [refresh]);

  return { games, loading, refresh };
}

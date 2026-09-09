"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { productConfig } from "@/config/product";

export type PlayerSettings = {
  volume: number;
  reducedMotion: boolean;
  soundEffects: boolean;
  highContrast: boolean;
};

const defaultSettings: PlayerSettings = {
  volume: 0.8,
  reducedMotion: false,
  soundEffects: true,
  highContrast: false,
};

type SettingsContextValue = {
  settings: PlayerSettings;
  updateSettings: (patch: Partial<PlayerSettings>) => void;
  resetSettings: () => void;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

function isSettings(value: unknown): value is Partial<PlayerSettings> {
  return Boolean(value && typeof value === "object");
}

function loadSettings(): PlayerSettings {
  if (typeof window === "undefined") return defaultSettings;
  try {
    const raw = window.localStorage.getItem(productConfig.storageKeys.settings);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isSettings(parsed) ? { ...defaultSettings, ...parsed } : defaultSettings;
  } catch {
    return defaultSettings;
  }
}

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [settings, setSettings] = useState<PlayerSettings>(defaultSettings);
  const [storageReady, setStorageReady] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSettings(loadSettings());
      setStorageReady(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.reducedMotion = String(settings.reducedMotion);
    document.documentElement.dataset.highContrast = String(settings.highContrast);
    if (!storageReady) return;
    try {
      window.localStorage.setItem(productConfig.storageKeys.settings, JSON.stringify(settings));
    } catch {
      // Settings still work for the current tab when persistence is unavailable.
    }
  }, [settings, storageReady]);

  const updateSettings = useCallback((patch: Partial<PlayerSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
  }, []);

  const resetSettings = useCallback(() => setSettings(defaultSettings), []);

  const value = useMemo(
    () => ({ settings, updateSettings, resetSettings }),
    [resetSettings, settings, updateSettings],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (!context) throw new Error("useSettings must be used inside SettingsProvider");
  return context;
}

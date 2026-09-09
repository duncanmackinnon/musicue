"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as Switch from "@radix-ui/react-switch";
import { RotateCcw, Settings2, Volume2, X } from "lucide-react";

import { useSettings } from "@/hooks/use-settings";
import { Button } from "@/components/ui/button";

function SettingSwitch({
  checked,
  description,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  description: string;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-14 items-center justify-between gap-4 border-b border-border py-3 last:border-b-0">
      <span>
        <span className="block font-bold text-foreground">{label}</span>
        <span className="block text-sm leading-5 text-muted">{description}</span>
      </span>
      <Switch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="relative h-7 w-12 shrink-0 rounded-full border border-border-strong bg-stage-600 transition-colors duration-[140ms] data-[state=checked]:border-primary data-[state=checked]:bg-primary motion-reduce:transition-none"
      >
        <Switch.Thumb className="block size-5 translate-x-1 rounded-full bg-foreground transition-transform duration-[140ms] data-[state=checked]:translate-x-6 data-[state=checked]:bg-primary-foreground motion-reduce:transition-none" />
      </Switch.Root>
    </label>
  );
}

export function SettingsSheet() {
  const { resetSettings, settings, updateSettings } = useSettings();

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button variant="ghost" size="icon" aria-label="Open settings">
          <Settings2 aria-hidden="true" className="size-5" />
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/72" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-t-xl border border-border-strong bg-surface p-5 focus:outline-none sm:inset-y-0 sm:right-0 sm:left-auto sm:h-full sm:max-h-none sm:w-[24rem] sm:rounded-none sm:border-y-0 sm:border-r-0 sm:p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="font-display text-xl font-semibold tracking-tight">Settings</Dialog.Title>
              <Dialog.Description className="sr-only">Playback and accessibility settings.</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close settings">
                <X aria-hidden="true" className="size-5" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-6">
            <label htmlFor="game-volume" className="flex items-center justify-between gap-3 font-bold">
              <span className="inline-flex items-center gap-2">
                <Volume2 aria-hidden="true" className="size-5 text-primary" />
                Mix volume
              </span>
              <span className="tabular-nums text-sm text-muted">{Math.round(settings.volume * 100)}%</span>
            </label>
            <input
              id="game-volume"
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={settings.volume}
              onChange={(event) => updateSettings({ volume: Number(event.target.value) })}
              className="mt-1 h-12 w-full accent-primary"
            />
          </div>

          <div className="mt-6 border-y border-border">
            <SettingSwitch
              checked={settings.reducedMotion}
              onCheckedChange={(reducedMotion) => updateSettings({ reducedMotion })}
              label="Reduce motion"
              description="Reduce interface movement."
            />
            <SettingSwitch
              checked={settings.soundEffects}
              onCheckedChange={(soundEffects) => updateSettings({ soundEffects })}
              label="Interface sounds"
              description="Play control confirmations."
            />
            <SettingSwitch
              checked={settings.highContrast}
              onCheckedChange={(highContrast) => updateSettings({ highContrast })}
              label="Higher contrast"
              description="Strengthen borders and labels."
            />
          </div>

          <Button variant="outline" className="mt-6 w-full" onClick={resetSettings}>
            <RotateCcw aria-hidden="true" className="size-4" />
            Restore defaults
          </Button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

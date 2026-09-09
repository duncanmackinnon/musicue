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
    <label className="flex min-h-16 items-center justify-between gap-4 border-b border-border py-3 last:border-b-0">
      <span>
        <span className="block font-bold text-foreground">{label}</span>
        <span className="mt-0.5 block text-sm leading-5 text-muted">{description}</span>
      </span>
      <Switch.Root
        checked={checked}
        onCheckedChange={onCheckedChange}
        className="relative h-8 w-14 shrink-0 rounded-full border border-border-strong bg-stage-600 transition-colors data-[state=checked]:border-primary data-[state=checked]:bg-primary"
      >
        <Switch.Thumb className="block size-6 translate-x-1 rounded-full bg-foreground shadow transition-transform data-[state=checked]:translate-x-7 data-[state=checked]:bg-primary-foreground" />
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
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/68 backdrop-blur-[2px] data-[state=open]:animate-[cue-in_180ms_ease-out]" />
        <Dialog.Content className="fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] overflow-y-auto rounded-t-[1.5rem] border border-border-strong bg-surface p-5 shadow-2xl focus:outline-none sm:inset-y-0 sm:right-0 sm:left-auto sm:h-full sm:max-h-none sm:w-[26rem] sm:rounded-none sm:rounded-l-[1.5rem] sm:p-7">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="font-display text-2xl font-semibold tracking-tight">Game settings</Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-6 text-muted">
                Tune playback and make the stage comfortable for you.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button variant="ghost" size="icon" aria-label="Close settings">
                <X aria-hidden="true" className="size-5" />
              </Button>
            </Dialog.Close>
          </div>

          <div className="mt-7">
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
              className="mt-4 h-2 w-full accent-primary"
            />
          </div>

          <div className="mt-7 border-y border-border">
            <SettingSwitch
              checked={settings.reducedMotion}
              onCheckedChange={(reducedMotion) => updateSettings({ reducedMotion })}
              label="Reduce motion"
              description="Removes pulses, transforms, and celebration movement."
            />
            <SettingSwitch
              checked={settings.soundEffects}
              onCheckedChange={(soundEffects) => updateSettings({ soundEffects })}
              label="Interface sounds"
              description="Keeps short control confirmations separate from the mix."
            />
            <SettingSwitch
              checked={settings.highContrast}
              onCheckedChange={(highContrast) => updateSettings({ highContrast })}
              label="Higher contrast"
              description="Strengthens borders and secondary labels."
            />
          </div>

          <Button variant="outline" className="mt-7 w-full" onClick={resetSettings}>
            <RotateCcw aria-hidden="true" className="size-4" />
            Restore defaults
          </Button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

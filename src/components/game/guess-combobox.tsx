"use client";

import { FormEvent, KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Check, LoaderCircle, Music2, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import type { SearchCandidate } from "@/types/game";
import { Button } from "@/components/ui/button";

export type GuessSelection = { text: string; candidateToken?: string };

export function GuessCombobox({
  disabled = false,
  loading = false,
  onSubmit,
}: {
  disabled?: boolean;
  loading?: boolean;
  onSubmit: (guess: GuessSelection) => boolean | void | Promise<boolean | void>;
}) {
  const inputId = useId();
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<SearchCandidate | null>(null);
  const [results, setResults] = useState<SearchCandidate[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [searchError, setSearchError] = useState<string | null>(null);
  const blurTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (selected || query.trim().length < 2 || disabled) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const response = await fetch(`/api/catalog/search?q=${encodeURIComponent(query.trim())}`, {
          cache: "no-store",
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Search is taking a break");
        const next = (await response.json()) as SearchCandidate[];
        setResults(Array.isArray(next) ? next.slice(0, 8) : []);
        setOpen(true);
        setActiveIndex(-1);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setResults([]);
        setSearchError("Search is unavailable. You can still type an exact answer.");
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [disabled, query, selected]);

  const choose = (candidate: SearchCandidate) => {
    setSelected(candidate);
    setQuery(candidate.display || `${candidate.title} — ${candidate.artist}`);
    setOpen(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (!text || disabled || loading) return;
    const accepted = await onSubmit({ text, candidateToken: selected?.token });
    if (accepted === false) return;
    setQuery("");
    setSelected(null);
    setResults([]);
    setOpen(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!open || results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
    } else if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault();
      choose(results[activeIndex]);
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  };

  const hasSearchText = query.trim().length >= 2;
  const showOptions = open && !disabled && hasSearchText && results.length > 0;
  const showEmptyState = open && !disabled && hasSearchText && results.length === 0 && !searchError;

  return (
    <form onSubmit={submit} className="space-y-2.5">
      <label htmlFor={inputId} className="block text-sm font-bold text-foreground">
        Name that song
      </label>
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-4 z-10 size-5 -translate-y-1/2 text-muted" />
        <input
          id={inputId}
          role="combobox"
          aria-expanded={showOptions}
          aria-controls={showOptions ? listboxId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={showOptions && activeIndex >= 0 && results[activeIndex] ? `${listboxId}-${activeIndex}` : undefined}
          aria-describedby={searchError ? `${inputId}-status` : undefined}
          autoComplete="off"
          disabled={disabled}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(null);
            setResults([]);
            setActiveIndex(-1);
            setOpen(true);
          }}
          onFocus={() => results.length && setOpen(true)}
          onBlur={() => {
            blurTimer.current = window.setTimeout(() => setOpen(false), 120);
          }}
          onKeyDown={onKeyDown}
          placeholder="Search title or artist"
          className="h-14 w-full rounded-xl border border-border-strong bg-background/65 pr-12 pl-12 text-base font-bold text-foreground placeholder:font-normal placeholder:text-muted/80 focus:border-focus focus:outline-none disabled:opacity-50"
        />
        {searching && <LoaderCircle aria-label="Searching" className="absolute top-1/2 right-4 size-5 -translate-y-1/2 animate-spin text-primary" />}
        {!searching && selected && <Check aria-hidden="true" className="absolute top-1/2 right-4 size-5 -translate-y-1/2 text-primary" />}

        {showOptions && (
          <div
            id={listboxId}
            role="listbox"
            aria-label="Song suggestions"
            className="relative z-30 mt-2 max-h-64 overflow-y-auto rounded-xl border border-border-strong bg-raised p-1.5 shadow-2xl"
          >
            {results.map((candidate, index) => (
              <button
                id={`${listboxId}-${index}`}
                key={candidate.token}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(candidate)}
                className={cn(
                  "flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
                  index === activeIndex ? "bg-primary/12" : "hover:bg-white/5",
                )}
              >
                <Music2 aria-hidden="true" className="size-4 shrink-0 text-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-bold text-foreground">{candidate.title}</span>
                  <span className="block truncate text-sm text-muted">{candidate.artist}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {showEmptyState && (
          <p role="status" className="relative z-30 mt-2 rounded-xl border border-border-strong bg-raised px-4 py-3 text-sm text-muted shadow-2xl">
            {searching ? "Listening for matches…" : "No catalogue match. Submit an exact title if you know it."}
          </p>
        )}
      </div>
      {searchError && (
        <p id={`${inputId}-status`} role="status" className="text-sm text-score">
          {searchError}
        </p>
      )}
      <Button
        type="submit"
        className="w-full"
        disabled={disabled || loading || query.trim().length === 0}
      >
        {loading && <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />}
        Submit guess
      </Button>
    </form>
  );
}

"use client";

import { Minus, Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import { initialPartyState, LocalPartyTransport } from "@/lib/party";
import type { PublicPackCatalogue, PublicPackSummary } from "@/types/packs";

const DEFAULT_TEAMS = ["Team Mint", "Team Amber"];
const subscribeToHydration = () => () => undefined;
const clientHydrationSnapshot = () => true;
const serverHydrationSnapshot = () => false;

type SessionResponse = {
  id?: string;
  sessionId?: string;
  partySessionId?: string;
};

export function PartySetup() {
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    clientHydrationSnapshot,
    serverHydrationSnapshot,
  );
  const [teamNames, setTeamNames] = useState(DEFAULT_TEAMS);
  const [rounds, setRounds] = useState(3);
  const [packKey, setPackKey] = useState("");
  const [packs, setPacks] = useState<PublicPackSummary[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [transport] = useState(() => new LocalPartyTransport());
  const subscribe = useCallback(
    (listener: () => void) => transport.subscribe(listener),
    [transport],
  );
  const getSnapshot = useCallback(() => transport.snapshot(), [transport]);
  const storedParty = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => initialPartyState,
  );
  const restorableId =
    storedParty.id &&
    storedParty.teams.length >= 2 &&
    storedParty.phase !== "COMPLETE"
      ? storedParty.id
      : undefined;

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/packs", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json()) as PublicPackCatalogue;
        if (Array.isArray(payload.packs)) setPacks(payload.packs);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const canStart = useMemo(
    () =>
      teamNames.length >= 2 &&
      teamNames.every((name) => name.trim().length > 0) &&
      new Set(teamNames.map((name) => name.trim().toLocaleLowerCase())).size ===
        teamNames.length,
    [teamNames],
  );

  function renameTeam(index: number, name: string) {
    setTeamNames((current) =>
      current.map((value, itemIndex) => (itemIndex === index ? name : value)),
    );
  }

  async function createParty() {
    if (!canStart || submitting) return;
    setSubmitting(true);
    setError(undefined);

    try {
      const response = await fetch("/api/party/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(packKey ? { packSlug: packKey } : {}),
          rounds,
        }),
      });
      if (!response.ok) {
        const detail = (await response.json().catch(() => undefined)) as
          | { error?: string }
          | undefined;
        throw new Error(
          detail?.error ?? "The protected party deck could not be created.",
        );
      }
      const payload = (await response.json()) as SessionResponse;
      const id = payload.sessionId ?? payload.partySessionId ?? payload.id;
      if (!id) throw new Error("The party service returned an invalid session.");

      new LocalPartyTransport().dispatch({
        type: "CONFIGURE",
        payload: {
          id,
          packKey: packKey || "all-published",
          targetRounds: rounds,
          teamNames,
        },
      });
      router.push(`/party/${encodeURIComponent(id)}`);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Could not start the party.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-xl py-8 sm:py-12">
      <header>
        <h1 className="font-display text-3xl font-semibold tracking-[-0.04em] sm:text-4xl">
          Party mode
        </h1>
        <p className="mt-2 max-w-md leading-7 text-muted">
          One screen, two to six teams. Scores and the current round stay on this
          device.
        </p>
      </header>

      {restorableId ? (
        <section
          className="mt-7 border-y border-border py-4"
          aria-label="Saved party"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">You have an unfinished party.</p>
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                router.push(`/party/${encodeURIComponent(restorableId)}`)
              }
            >
              Resume party
            </Button>
          </div>
        </section>
      ) : null}

      <form
        className="mt-8"
        onSubmit={(event) => {
          event.preventDefault();
          void createParty();
        }}
      >
        <fieldset disabled={!hydrated || submitting}>
          <legend className="font-display text-lg font-semibold">Teams</legend>
          <div className="mt-3 divide-y divide-border border-y border-border">
            {teamNames.map((teamName, index) => (
              <div key={index} className="flex min-h-16 items-center gap-3 py-2">
                <span
                  aria-hidden="true"
                  className="w-6 shrink-0 text-center text-sm font-bold tabular-nums text-muted"
                >
                  {index + 1}
                </span>
                <label className="sr-only" htmlFor={`team-${index}`}>
                  Team {index + 1} name
                </label>
                <input
                  id={`team-${index}`}
                  value={teamName}
                  maxLength={32}
                  onChange={(event) => renameTeam(index, event.target.value)}
                  className="min-h-12 min-w-0 flex-1 rounded-[var(--radius-control)] border border-border-strong bg-soft px-3 text-base text-foreground outline-none transition-[background-color,border-color] duration-[140ms] ease-[cubic-bezier(0.23,1,0.32,1)] focus:border-focus focus:bg-raised focus:ring-2 focus:ring-focus/25 motion-reduce:transition-none"
                />
                {teamNames.length > 2 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove team ${index + 1}`}
                    onClick={() =>
                      setTeamNames((current) =>
                        current.filter((_, itemIndex) => itemIndex !== index),
                      )
                    }
                  >
                    <Minus aria-hidden="true" className="size-4" />
                  </Button>
                ) : null}
              </div>
            ))}
          </div>

          {teamNames.length < 6 ? (
            <Button
              type="button"
              variant="ghost"
              className="mt-2"
              onClick={() =>
                setTeamNames((current) => [
                  ...current,
                  `Team ${current.length + 1}`,
                ])
              }
            >
              <Plus aria-hidden="true" className="size-4" />
              Add team
            </Button>
          ) : null}

          <div className="mt-7 grid gap-5 sm:grid-cols-2">
            <label className="grid gap-2 text-sm font-bold text-foreground">
              Rounds
              <select
                value={rounds}
                onChange={(event) => setRounds(Number(event.target.value))}
                className="min-h-12 rounded-[var(--radius-control)] border border-border-strong bg-soft px-3 text-base font-normal text-foreground outline-none focus:border-focus focus:ring-2 focus:ring-focus/25"
              >
                {Array.from({ length: 10 }, (_, index) => index + 1).map(
                  (value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ),
                )}
              </select>
            </label>

            <label className="grid gap-2 text-sm font-bold text-foreground">
              Puzzle pack
              <select
                value={packKey}
                onChange={(event) => setPackKey(event.target.value)}
                className="min-h-12 rounded-[var(--radius-control)] border border-border-strong bg-soft px-3 text-base font-normal text-foreground outline-none focus:border-focus focus:ring-2 focus:ring-focus/25"
              >
                <option value="">All songs</option>
                {packs.map((pack) => (
                  <option key={pack.slug} value={pack.slug}>
                    {pack.title} ({pack.itemCount})
                  </option>
                ))}
              </select>
            </label>
          </div>
        </fieldset>

        {!canStart ? (
          <p className="mt-4 text-sm text-score">
            Use two or more distinct team names.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-4 text-sm text-danger-foreground">
            {error}
          </p>
        ) : null}

        <Button
          type="submit"
          size="lg"
          className="mt-7 w-full"
          disabled={!hydrated || !canStart || submitting}
        >
          {submitting ? "Preparing party…" : "Start party"}
        </Button>
      </form>
    </div>
  );
}

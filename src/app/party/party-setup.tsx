"use client";

import { Minus, Plus, Radio, Users } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { initialPartyState, LocalPartyTransport } from "@/lib/party";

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
        body: JSON.stringify({ ...(packKey ? { packSlug: packKey } : {}), rounds }),
      });
      if (!response.ok) {
        const detail = (await response.json().catch(() => undefined)) as
          | { error?: string }
          | undefined;
        throw new Error(detail?.error ?? "The protected party deck could not be created.");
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
      setError(reason instanceof Error ? reason.message : "Could not start the party.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-5rem)] min-w-0 w-full max-w-6xl flex-col pb-[calc(2rem+env(safe-area-inset-bottom))] pt-8 lg:pt-14">
      <div className="grid min-w-0 flex-1 items-center gap-10 lg:grid-cols-[0.85fr_1.15fr]">
        <section aria-labelledby="party-heading" className="min-w-0 max-w-xl">
          <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#88f0c8]/25 bg-[#88f0c8]/10 px-3 py-1.5 text-sm font-semibold text-[#a3f5d7]">
            <Radio aria-hidden="true" className="size-4" />
            One screen · local play
          </div>
          <h1 id="party-heading" className="font-display text-4xl font-bold tracking-[-0.04em] text-white sm:text-6xl">
            Turn the room into a game show.
          </h1>
          <p className="mt-5 max-w-lg text-lg leading-8 text-[#a9b3b0]">
            Add teams, pass the buzzer, and run up to ten protected rounds. Scores,
            lockouts, and the event log restore on this device.
          </p>
          <ul className="mt-7 grid gap-3 text-sm text-[#d7dfdc] sm:grid-cols-2">
            <li className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">2–6 teams</li>
            <li className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">1–10 rounds</li>
            <li className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">Layer-by-layer lockouts</li>
            <li className="rounded-2xl border border-white/10 bg-white/[0.035] p-4">Manual score control</li>
          </ul>
        </section>

        <section aria-labelledby="setup-heading" className="min-w-0 rounded-[2rem] border border-white/10 bg-[#111816]/90 p-5 shadow-2xl shadow-black/30 sm:p-8">
          <div className="flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-2xl bg-[#88f0c8]/12 text-[#88f0c8]">
              <Users aria-hidden="true" className="size-5" />
            </span>
            <div>
              <h2 id="setup-heading" className="text-xl font-bold text-white">Party setup</h2>
              <p className="text-sm text-[#8e9a96]">Everything here stays on this device.</p>
            </div>
          </div>

          <fieldset className="mt-7">
            <legend className="text-sm font-semibold text-[#d7dfdc]">Teams</legend>
            <div className="mt-3 space-y-3">
              {teamNames.map((teamName, index) => (
                <div key={index} className="flex gap-2">
                  <label className="sr-only" htmlFor={`team-${index}`}>Team {index + 1} name</label>
                  <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-xl border border-white/10 bg-black/20 text-sm font-bold text-[#88f0c8]">
                    {index + 1}
                  </span>
                  <input
                    id={`team-${index}`}
                    value={teamName}
                    maxLength={32}
                    disabled={!hydrated || submitting}
                    onChange={(event) => renameTeam(index, event.target.value)}
                    className="min-h-12 min-w-0 flex-1 rounded-xl border border-white/12 bg-black/20 px-4 text-base text-white outline-none transition focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
                  />
                  {teamNames.length > 2 ? (
                    <button
                      type="button"
                      aria-label={`Remove team ${index + 1}`}
                      disabled={!hydrated || submitting}
                      onClick={() => setTeamNames((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                      className="grid size-12 shrink-0 place-items-center rounded-xl border border-white/12 text-[#a9b3b0] transition hover:bg-white/5 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
                    >
                      <Minus aria-hidden="true" className="size-5" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
            {teamNames.length < 6 ? (
              <button
                type="button"
                disabled={!hydrated || submitting}
                onClick={() => setTeamNames((current) => [...current, `Team ${current.length + 1}`])}
                className="mt-3 inline-flex min-h-12 items-center gap-2 rounded-xl px-3 text-sm font-bold text-[#88f0c8] hover:bg-[#88f0c8]/8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
              >
                <Plus aria-hidden="true" className="size-4" /> Add team
              </button>
            ) : null}
          </fieldset>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <label className="grid gap-2 text-sm font-semibold text-[#d7dfdc]">
              Rounds
              <select
                value={rounds}
                disabled={!hydrated || submitting}
                onChange={(event) => setRounds(Number(event.target.value))}
                className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-base text-white outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
              >
                {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-2 text-sm font-semibold text-[#d7dfdc]">
              Puzzle pack
              <select
                value={packKey}
                disabled={!hydrated || submitting}
                onChange={(event) => setPackKey(event.target.value)}
                className="min-h-12 rounded-xl border border-white/12 bg-[#0b100f] px-4 text-base text-white outline-none focus:border-[#59d9f7] focus:ring-2 focus:ring-[#59d9f7]/35"
              >
                <option value="">All eligible songs</option>
              </select>
            </label>
          </div>

          {!canStart ? <p className="mt-4 text-sm text-[#f4ba65]">Use two or more distinct team names.</p> : null}
          {error ? <p role="alert" className="mt-4 rounded-xl border border-[#ff7c78]/30 bg-[#ff7c78]/10 p-3 text-sm text-[#ffaaa7]">{error}</p> : null}

          <button
            type="button"
            disabled={!hydrated || !canStart || submitting}
            onClick={createParty}
            className="mt-6 min-h-14 w-full rounded-2xl bg-[#88f0c8] px-5 text-base font-extrabold text-[#07100d] shadow-lg shadow-[#88f0c8]/10 transition hover:bg-[#a3f5d7] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#59d9f7]"
          >
            {submitting ? "Building protected deck…" : "Start party"}
          </button>

          {restorableId ? (
            <button
              type="button"
              onClick={() => router.push(`/party/${encodeURIComponent(restorableId)}`)}
              className="mt-3 min-h-12 w-full rounded-xl text-sm font-bold text-[#d7dfdc] hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#59d9f7]"
            >
              Resume saved party
            </button>
          ) : null}
        </section>
      </div>
    </div>
  );
}

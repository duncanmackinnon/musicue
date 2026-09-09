# MusiCue implementation plan

MusiCue is a mobile-first daily music game in which synchronized instrument layers are revealed one at a time. The implementation is a full anonymous toy MVP: daily play, practice, packs, local party mode, personal statistics, protected content administration, and PWA installation. Clean local and deployed databases intentionally begin with an empty player catalogue until rights-cleared content is added.

## Delivery order

1. Establish strict Next.js, design-token, dual-database, storage, test, and documentation foundations.
2. Implement the server-authoritative attempt state machine, exact answer matching, daily scheduling, anonymous continuity, and spoiler-safe DTOs.
3. Implement one-context Web Audio playback with common scheduling, restart-on-reveal, resilient loading, and deterministic WAV fixtures for automated tests.
4. Complete daily results, practice, packs, statistics, party mode, and administration.
5. Verify answer secrecy, accessibility, database parity, synchronized audio, primary browser journeys, and the production build.

## Locked defaults

- Working name: MusiCue, centralized in `src/config/product.ts`.
- Canonical rollover: UTC; countdown displays in the player’s local timezone.
- Production: Vercel Functions, Neon Postgres, and private Vercel Blob.
- Local development: SQLite and ignored filesystem media.
- Identity: no player accounts; opaque anonymous session plus local personal statistics.
- Content: no player-facing songs are seeded by default. Procedurally synthesized public-domain arrangements remain fixture-only and require `ALLOW_DEMO_CATALOGUE=true` in disposable automated-test environments; the flag must never be enabled in Preview or Production.
- Catalogue publication: bind the count to one exact selected YouTube video and require at least 10,000,000 views for releases from 2000 onward, 50,000,000 for 1980–1999, 101,000,000 for 1970–1979, and 500,000,000 for releases from 1969 or earlier. Do not claim the uploader is official unless separately evidenced.
- Legal boundary: popularity is only a curation gate. It never replaces the recorded `ORIGINAL`, `PUBLIC_DOMAIN`, or `LICENSED` evidence required to publish content.
- Security: active payloads never include answer identity, answer aliases, hidden hints, or permanent media locations.

## Private local-library addendum

The sole-user local installation may opt into `PRIVATE_LIBRARY_MODE=true`. This path is separate from public publication: it accepts only non-demo `INTERNAL_TESTING` songs through `PRIVATE` arrangements, keeps `publishedAt` unset, and is enabled only for a non-production loopback process using explicit SQLite and filesystem storage. Vercel, PostgreSQL, Blob, production mode, or a non-loopback application URL disable it.

The personal catalogue is derived from an arbitrary ignored folder of operator-supplied recordings whose filenames end in exact YouTube video IDs. Setup hashes and probes every source, binds current Data API facts to that hash, obtains separate catalogue identity/year evidence, approves only deterministic exact agreements, and applies the configured release-year view gate. The pinned Demucs pipeline writes immutable, resumable, aligned 24-second 44.1 kHz PCM fallback checkpoints per track. A separate symbolic-recreation pilot transcribes the original excerpt to multitrack MIDI, renders entirely new aligned PCM layers, and retains immutable model/renderer/evaluation provenance. Symbolic output never replaces a playable fallback until its exact checkpoint receives an explicit listening approval. Neither pipeline downloads source media. Ambiguous and incomplete entries remain excluded. Source recordings, evidence snapshots, symbolic artifacts, rendered assets, and SQLite state remain ignored local data and cannot pass public publication validation.

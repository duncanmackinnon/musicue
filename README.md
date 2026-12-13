# MusiCue

A daily music-guessing game. Each puzzle starts with one instrument from a song. Name the song early for more points, or reveal the next layer of the mix: drums, bass, accompaniment, then vocals.

**Live demo:** [musicue-azure.vercel.app](https://musicue-azure.vercel.app)

## What it does

- **Daily puzzle, practice and packs.** One shared daily puzzle with a UTC rollover, random practice rounds, and curated packs.
- **Party mode.** Two to six local teams play rounds on one screen, with scores and lockouts kept in the browser.
- **Layered audio.** Revealed stems share one Web Audio clock and restart together, so layers never drift apart.
- **No accounts.** A random HttpOnly cookie identifies the player, and only an HMAC of it is stored. Statistics live in the browser.
- **Server-owned scoring.** The server holds each attempt's state, so answers, hints and audio locations never reach the client early.
- **Admin tools.** A password-protected catalogue, arrangement editor, pack builder and daily schedule.
- **Rights checks.** Only original, public-domain or licensed arrangements can be published.

## Built with

Next.js 16 (App Router), React 19, TypeScript, Prisma 7 with Neon Postgres in production and SQLite locally, Vercel Private Blob for audio, Demucs for optional stem separation, Vitest and Playwright.

## Run it locally

You need Node.js 24 and pnpm 10.34.4.

```bash
corepack enable
pnpm setup:local
pnpm dev
```

`setup:local` installs dependencies, fills in `.env.local`, creates local secrets and an admin password, and prepares SQLite. Save the admin password it prints. Then open http://localhost:3000.

A clean database has no songs, so the game screens start empty. Add rights-cleared songs through `/admin`, or see [LOCAL_SETUP.md](LOCAL_SETUP.md) for the content pipeline.

## Tests

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:e2e
```

## Scoring

Each puzzle starts at 1,000 points by default. A wrong guess costs 50 and, before the final layer, also reveals the next layer for another 125. Revealing a layer yourself costs 125, and hints cost 75 by default. A solved puzzle scores at least 100, and a failed one scores zero.

## More documentation

- [Setup, content and operations](docs/OPERATIONS.md): environment variables, the YouTube and private-library pipeline, every command, deployment to Vercel and Neon, and troubleshooting.
- [LOCAL_SETUP.md](LOCAL_SETUP.md): the shortest path to a working local copy.
- [DESIGN.md](DESIGN.md): visual design notes.

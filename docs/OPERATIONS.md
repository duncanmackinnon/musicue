# MusiCue: setup, content and operations

The full reference for running, stocking and deploying MusiCue. For an overview, see the [README](../README.md).

MusiCue is a mobile-first, anonymous music-guessing game. A puzzle starts with one synchronized instrument layer. The player can guess, request a hint, or reveal more of the arrangement. The repository contains the daily game, practice and packs, a local party mode, browser-local statistics, protected administration, and an installable PWA shell.

> **Shortest setup path:** follow [LOCAL_SETUP.md](../LOCAL_SETUP.md). It reduces local preparation to `pnpm setup:local`, the two inputs only you can provide, and `pnpm setup:content`.

The application is designed for Next.js App Router on Vercel, Neon Postgres, and Vercel Private Blob. Local development uses SQLite and filesystem media. The repository includes procedural audio generators for automated tests. Source recordings, generated catalogue audio, and live catalogue data live outside Git. A clean database starts empty and can be populated through protected administration. Before making an arrangement available to players, verify the rights for the song, recording, artwork, and any tools used to create the arrangement.

## Prerequisites

- [Node.js 24 LTS](https://nodejs.org/en/about/previous-releases)
- pnpm 10.34.4 (the version pinned in `package.json`)
- A browser with Web Audio support
- Optional private library: Python 3.10, [uv](https://docs.astral.sh/uv/), FFmpeg/FFprobe, and enough disk space for the pinned Demucs/PyTorch runtime
- Optional for browser tests: Playwright's Chromium and WebKit binaries

Enable the pinned package manager if pnpm is not already available:

```bash
corepack enable
corepack prepare pnpm@10.34.4 --activate
```

## Clean local setup

The recommended one-command bootstrap is:

```bash
pnpm setup:local
```

It installs the frozen lockfile, safely completes `.env.local`, generates missing local secrets and an administrator credential, prepares both Prisma clients and SQLite, and validates the result. It preserves valid existing credentials and data. On a fresh setup, save the generated administrator password when it is shown once.

The underlying dependency and schema commands are shown below for troubleshooting. A manual setup must also complete the secrets and administrator hash described in the next section, so prefer `setup:local` for normal use.

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm db:generate
pnpm db:push
pnpm dev
```

On PowerShell, replace the copy command with:

```powershell
Copy-Item .env.example .env.local
```

Then open [http://localhost:3000](http://localhost:3000). The two database preparation commands do the following:

1. `db:generate` recreates and validates both checked Prisma schemas and clients from `prisma/models.prisma`.
2. `db:push` applies the generated SQLite schema to `prisma/dev.db`.

Daily, Practice, Packs, and Party will have no playable songs after a clean setup. This is expected: use the protected administration routes to add rights-cleared catalogue entries and arrangements. Do not enable the procedural demo catalogue to make a development or deployed environment look populated; it exists only to make automated tests deterministic.

### Local administrator password

Generate a password hash without placing the plaintext in PowerShell history:

```powershell
$securePassword = Read-Host "Admin password (12+ characters)" -AsSecureString
$plainPassword = [Net.NetworkCredential]::new("", $securePassword).Password
$plainPassword | pnpm admin:hash -- --stdin
$plainPassword = $null
Remove-Variable securePassword, plainPassword
```

The shorter `pnpm admin:hash -- "password"` form also works, but can remain in shell history. Copy the complete `scrypt:...` output into `ADMIN_PASSWORD_HASH` in `.env.local`. Also replace `SESSION_SECRET` and `TOKEN_HASH_SECRET` with independent random values of at least 32 characters. One way to generate each secret is:

```bash
node -e "const {randomBytes}=require('node:crypto'); console.log(randomBytes(32).toString('base64url'))"
```

Restart `pnpm dev` after changing environment variables. The admin login is at [http://localhost:3000/admin/login](http://localhost:3000/admin/login).

> Next.js loads `.env.local` for the application. The repository's YouTube, private-library, and database scripts also load it where needed. A value already set in the shell or CI takes precedence. Restart `pnpm dev` and create a new Vercel deployment after changing environment variables.

## Environment variables

The application fails closed on Vercel unless PostgreSQL and private Blob storage are selected explicitly. `POSTGRES_URL` has higher precedence than `DATABASE_URL`; do not leave a stale `POSTGRES_URL` beside a correct Neon-managed `DATABASE_URL`.

| Variable | Local development | Vercel Preview/Production | Secret? | What consumes it |
|---|---|---|---|---|
| `DATABASE_KIND` | `sqlite` | Required: `postgresql` | No | Selects the generated Prisma client and adapter |
| `DATABASE_URL` | `file:./prisma/dev.db` | Neon pooled runtime URL; normally injected by the integration | Yes in PostgreSQL | SQLite and PostgreSQL fallback connection |
| `POSTGRES_URL` | Leave unset | Prefer unset; if present, it must be the same pooled URL as `DATABASE_URL` | Yes | Overrides `DATABASE_URL` for PostgreSQL runtime and Prisma commands |
| `PUZZLE_TIME_ZONE` | `UTC` | Required operational choice; valid IANA name such as `UTC` or `America/Toronto` | No | Canonical daily date and rollover |
| `SESSION_SECRET` | Independent random value, 32+ characters | Required; different value in Preview and Production | Yes | Encrypts/signs admin cookies and private grants |
| `TOKEN_HASH_SECRET` | A different random value, 32+ characters | Required; different from `SESSION_SECRET` and across environments | Yes | HMACs anonymous identities and IP-derived rate-limit keys |
| `ADMIN_PASSWORD_HASH` | Output of `pnpm admin:hash -- --stdin` | Required; use a separate Preview hash | Yes | Password-only admin gateway; plaintext is never stored |
| `MEDIA_STORAGE` | `filesystem` | Required: `blob` | No | Selects local files or Vercel Blob |
| `MEDIA_ROOT` | `var/media` | Do not set | No | Project-relative local media root only |
| `BLOB_STORE_ID` | Empty | Required; injected by an OIDC-connected **private** Blob store | No | Binds SDK operations to the connected store |
| `BLOB_WEBHOOK_PUBLIC_KEY` | Empty | Required; injected by the connected store | No (public key) | Verifies signed upload-completion callbacks |
| `VERCEL_OIDC_TOKEN` | Do not set | Required at runtime and injected/rotated by Vercel | Yes, platform-owned | Short-lived Blob authentication; never paste or manage manually |
| `BLOB_READ_WRITE_TOKEN` | Empty/unset | Optional legacy fallback; OIDC is preferred | Yes | SDK fallback when OIDC is unavailable; still needs the webhook public key for uploads |
| `YOUTUBE_API_KEY` | Required for YouTube verification/corpus commands | Required for admin view refreshes; separate key per environment | Yes | Server-only YouTube Data API v3 calls |
| `NEXT_PUBLIC_APP_URL` | `http://localhost:3000` | Exact canonical HTTPS origin | Public | Metadata URLs and local private-mode gate |
| `ALLOW_DEMO_CATALOGUE` | `false` except isolated automated tests | Must be `false` or unset | No | Enables deterministic test fixtures only |
| `PRIVATE_LIBRARY_MODE` | Optional `true` under the strict local gate | Must be `false` or unset | No | Enables local, publication-blocked arrangements |
| `PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE` | Must be `false` or unset | Optional `true` in Production only | No | Lets a valid 12-hour administrator session play `PRIVATE`/`INTERNAL_TESTING` arrangements without publishing them |
| `PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE` | Must be `false` or unset | Optional `true` in Production only | No | Lets anonymous players access only the managed hosted-library allowlist without changing its database status |
| `PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS` | Optional `true` with private mode | Must be `false` or unset | No | Waives only bulk local-library view floors |
| `PRIVATE_LIBRARY_SOURCE_ROOT` | `var/source-audio/private` | Do not set | No | Local source recordings only |
| `MUSICUE_DEMUCS_MODEL` | `htdemucs_ft` | Do not set | No | Local source-separation model |
| `MUSICUE_DEMUCS_DEVICE` | `auto`, `cuda`, or `cpu` | Do not set | No | Local source-separation device |

Vercel itself supplies `VERCEL` and `NODE_ENV`; do not create them manually. Optional local tool overrides are `MUSICUE_DEMUCS_PYTHON`, `MUSICUE_DEMUCS_COMMAND`, `FFMPEG_PATH`, `FFPROBE_PATH`, and `UV_PATH`. They are needed only when the tools are not discoverable on `PATH`. The Python separator defaults `PYTORCH_NO_CUDA_MEMORY_CACHING=1`; only override it when deliberately tuning the local PyTorch process.

Test/CI variables are separate from the application profile:

| Variable | Meaning |
|---|---|
| `RUN_DB_INTEGRATION=1` | Enables the otherwise skipped database integration cases |
| `E2E_ADMIN_PASSWORD` | Plaintext E2E password matching `ADMIN_PASSWORD_HASH`; never use a production password |
| `E2E_TODAY_ANSWER` | Optional exact answer override for browser fixtures |
| `E2E_DATE_KEY` | Optional fixture date lookup override |
| `CI` | Set by CI providers; changes Playwright retries/reporting and makes it build/start Production mode |

Never commit `.env.local`, Neon credentials, Blob tokens, password hashes, or generated media. Rotating `SESSION_SECRET` invalidates current administrator cookies and private grants. Rotating `TOKEN_HASH_SECRET` also breaks anonymous-session continuity and changes opaque puzzle/rate-limit hashes.

Validate a complete profile without printing secret values or connecting to providers:

```powershell
pnpm env:check -- --target local
pnpm env:check -- --target preview
pnpm env:check -- --target production
pnpm env:check -- --target migration
```

Run only the target whose variables are currently loaded. `migration` expects a direct Neon URL; Preview and Production expect a pooled URL. Warnings are advisory, while any `ERROR` produces a nonzero exit code.

### YouTube Data API v3: exact setup

MusiCue reads public video metadata, so the correct credential is a **standard API key**. Do not create an OAuth client, consent screen, client secret, refresh token, or service-account-bound key. OAuth is for private user data and actions performed for a signed-in YouTube user; this application does neither. See Google's [YouTube authorization guide](https://developers.google.com/youtube/registering_an_application) and [API reference](https://developers.google.com/youtube/v3/docs).

1. Sign in to the [Google Cloud Console](https://console.cloud.google.com/), open the project selector, and create or select a project. A dedicated project such as `MusiCue` makes quota and key rotation easier to audit.
2. Open the [YouTube Data API v3 library entry](https://console.cloud.google.com/apis/library/youtube.googleapis.com), confirm the intended project in the top bar, and select **Enable**. The service name is `youtube.googleapis.com`.
3. Open [APIs & Services -> Credentials](https://console.cloud.google.com/apis/credentials), select **Create credentials -> API key**, and do **not** select OAuth client ID, OAuth client secret, project ID, or the service-account option. The resulting standard key normally begins with `AIza` and is 39 characters long.
4. Name the key `musicue-youtube-local`. Under **API restrictions**, choose **Restrict key** and select only **YouTube Data API v3**. Google's current creation flow requires at least an API restriction, and Google recommends also adding an application restriction. See [Google's API-key restriction instructions](https://cloud.google.com/docs/authentication/api-keys#api_key_restrictions).
5. Choose the application restriction that matches the caller:

   - A machine with a stable public egress IP: choose **IP addresses** and add that public IP. Do not add `localhost`, `127.0.0.1`, or a private LAN address.
   - A local machine with a changing public IP: leave the application restriction unset temporarily, retain the YouTube-only API restriction, and use this key only for development. This is a reduced-security compromise.
   - Vercel with [Static IPs](https://vercel.com/kb/guide/how-to-allowlist-deployment-ip-address) or Secure Compute: choose **IP addresses** and add every configured Function egress IP.
   - Vercel without static egress: Vercel Functions use dynamic outbound addresses, so an IP allowlist will reject valid calls. Use a separate production key with the YouTube-only API restriction, store it only as a Sensitive server variable, monitor quota, and rotate it after suspected exposure.

   Do not choose **Websites/HTTP referrers**. The API call originates in a server function rather than the player's browser, so a referrer restriction is the wrong caller model.

6. Create a second key named `musicue-youtube-production` rather than reusing the development key. Separate Preview again if Preview needs live YouTube access. Separate environment keys are allowed; creating extra projects to evade quota is not.
7. Put only the local key in ignored `.env.local`:

   ```dotenv
   YOUTUBE_API_KEY="paste-the-local-standard-api-key-here"
   ```

   Never rename it to `NEXT_PUBLIC_YOUTUBE_API_KEY`; every `NEXT_PUBLIC_` value can be shipped to browsers.

8. Verify the key through the repository so it is not printed or placed in a request URL:

   ```powershell
   pnpm youtube:verify -- --video-id M7lc1UVf-VE
   ```

   The command must print a public video ID, title, channel, and view count. It sends the key as `X-Goog-Api-Key`, uses `videos.list`, and never prints the credential. If the key was just enabled or restricted, allow several minutes for the change to propagate and retry.

The app uses documented read-only methods only:

| Purpose | YouTube method | Important parameters | Current quota cost |
|---|---|---|---|
| Enumerate configured chart playlists | `playlistItems.list` | `part=contentDetails,snippet`, `playlistId`, `maxResults=50`, then `nextPageToken` | 1 general unit per page |
| Discover a regional chart | `videos.list` | `chart=mostPopular`, `videoCategoryId=10`, `regionCode`, `maxResults=50` | 1 general unit per call |
| Hydrate or verify up to 50 known videos | `videos.list` | `id=id1,id2,...`, `part=snippet,statistics,contentDetails,status` | 1 general unit per call |

As of June 2026, `videos.list` and `playlistItems.list` use the general 10,000-unit daily pool. `search.list` now has a separate 100-calls/day bucket; this repository does not need text search for its configured chart pull. Every page and even an invalid request consumes quota, and quota resets at midnight Pacific Time. Check the live [quota calculator](https://developers.google.com/youtube/v3/determine_quota_cost) and the project's [YouTube quota page](https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas) instead of relying on older articles.

Common setup failures:

| Error/reason | Fix |
|---|---|
| `API_KEY_INVALID` | Confirm the value is the actual standard `AIza…` API key—not its name, a project ID, or an OAuth client ID—then recopy or rotate it |
| `SERVICE_DISABLED` | Enable YouTube Data API v3 in the project that owns this key |
| `API_KEY_SERVICE_BLOCKED` | Change the API restriction to include only `youtube.googleapis.com` |
| `API_KEY_IP_ADDRESS_BLOCKED` | Google sees a different public egress IP; update the allowlist or Vercel networking |
| `API_KEY_HTTP_REFERRER_BLOCKED` | Remove the website restriction from this server-side key |
| `quotaExceeded` | Inspect the applicable quota bucket, reduce calls, or wait for its reset |
| Empty `items` for a known ID | The ID is wrong, deleted, private, or unavailable to the caller |

Public API metadata is YouTube **Non-Authorized Data**. Refresh or delete stored observations within 30 days, label historical observations with their date, and do not parse watch/playlist HTML or download/copy YouTube audiovisual content. `snippet.publishedAt` is the video's upload time—not the song's release year—and `channelTitle` or `licensedContent` is not proof of the canonical artist or official-video relationship. See the [YouTube Developer Policies](https://developers.google.com/youtube/terms/developer-policies).

To rotate a key, create/rotate a replacement with the same restrictions, update `.env.local` or the Vercel environment, restart/redeploy, run `pnpm youtube:verify`, and only then delete the old key. Google documents the full [rotation procedure](https://cloud.google.com/docs/authentication/api-keys#rotate_api_key).

### Pulling a real YouTube song corpus

Use YouTube as a discovery and popularity corpus without turning raw video titles into fake song records:

```powershell
pnpm db:push
pnpm youtube:verify
pnpm corpus:refresh
```

The default pull reads YouTube's configured Top 100 Music Videos playlists for Global, United States, Canada, United Kingdom, and Australia through `playlistItems.list`, deduplicates their entries, and hydrates each exact video through batched `videos.list` calls. The result is checkpointed under ignored `var/corpus/youtube/discovered.v1.json`, then imported into `YouTubeCorpusCandidate`. Counts naturally change with the charts.

`YOUTUBE_API_KEY` is required. Add regional most-popular discovery with repeatable `--region` flags, or limit a first validation pull before doing the full run:

```powershell
pnpm corpus:pull -- --region CA --limit 20
pnpm corpus:pull -- --region CA --region US --region GB --region AU
pnpm corpus:import
```

`corpus:pull` only writes the ignored local snapshot. `corpus:import` writes the database selected by the current environment, so run `pnpm env:check` first and do not point it at Production by accident. Neither command belongs in the Vercel build.

Raw candidates are intentionally **not** `Song`, `Arrangement`, `Pack`, or `DailyPuzzle` rows. They never enter autocomplete or gameplay. YouTube upload time is not treated as a release year, a chart placement is not treated as proof of an official artist channel, and a formatted title is not parsed into an asserted song/artist pair. An approved entry must separately record canonical title, artist, release year with evidence, and the reviewed video/channel identity. The review contract then applies the configured view gate exactly: 10 million views for 2000 onward, 50 million for 1980–1999, 101 million for 1970–1979, and 500 million before 1970.

Review approval is identity-bound: changing the observed video title or channel invalidates it, while a refreshed view count does not. The public corpus review workflow never auto-selects MusicBrainz results. The separate private-library importer may select the earliest complete result only after exact filename, selected-video, and Apple identities agree, while retaining all considered recordings for audit. Automatic approval additionally requires that the selected MusicBrainz year exactly agrees with the Apple catalogue year; an earlier same-name recording is left unresolved for manual evidence review. Stored YouTube evidence receives a 30-day expiry; `corpus:refresh` refreshes it and removes expired rows. No corpus command downloads audio.

### Optional private local library

The current importer is folder-driven rather than hard-coded to five songs.
Put supported recordings under `var/source-audio/private` and end every
filename with its exact YouTube ID:

```text
Artist - Song title [dQw4w9WgXcQ].mp3
```

MP3, WAV, FLAC, M4A, OGG, and AAC inputs are accepted. Run the complete
pipeline with:

```powershell
pnpm setup:content
```

That command inventories and hashes the sources, hydrates exact video facts in
batches of 50, builds rate-limited Apple catalogue suggestions, verifies the
original first-release year through exact MusicBrainz recording evidence,
approves only exact filename + YouTube + Apple + MusicBrainz title/artist and
Apple + MusicBrainz release-year agreements, enforces the release-year view threshold, resumes Demucs separation from per-track
checkpoints, verifies the resulting WAVs, seeds SQLite, retires known v1 MIDI
fixtures, and enables local private mode only after at least one track succeeds.
Ambiguous, unavailable, stale, under-threshold, or unseparated entries are
reported and excluded; they never become fake catalogue rows.

MusicBrainz queries follow its official [recording-search contract](https://musicbrainz.org/doc/MusicBrainz_API/Search)
and [one-request-per-second client limit](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting).
When the same exact title/artist has several recording entities, the importer
keeps every result for audit and selects the earliest complete first-release
date, then uses search score and recording ID only as deterministic tie-breakers.
That selection is auto-approved only when its year equals the exact Apple track's
catalogue year; otherwise it remains unresolved instead of guessing.

For individual stages and diagnostics:

```powershell
pnpm library:inventory
pnpm library:hydrate
pnpm library:suggest
pnpm library:release-evidence
pnpm library:approve-exact
pnpm library:separate
pnpm library:seed -- --dry-run
pnpm library:seed -- --require-at-least-one
pnpm library:status
```

`library:status` is a quick progress counter: its checkpoint total counts valid
receipt shapes but does not reread the large audio files. Use `pnpm content:check`
for the authoritative offline readiness result; that command hashes every source
and WAV and checks the seeded database against the exact current revision.

Entries that cannot pass the exact automatic metadata check are left pending.
Generate their evidence-bound manual queue after the metadata stages finish:

```powershell
pnpm library:review:pending
```

Open the absolute `Review page:` path printed by the command. Each unresolved
card explains the exact conflict and lists the recorded YouTube identity,
Apple candidates, MusicBrainz recording IDs, candidate first-release years,
and their evidence links. After comparing those facts, copy exactly one command
from the card and run it. Approval commands use
`pnpm library:review:catalog -- approve ...` and require the selected recording
ID plus explicit title, artist, release year, reviewer, and association
confirmation. Rejection commands are explicit too; an unchanged old card's
approval command can replace that rejection later.

Do not edit the copied fingerprints. They bind the decision to the current
inventory and evidence, so any changed or stale input makes the command fail
and requires a newly generated page. Both commands are offline: report mode
does not decide anything, and decision mode only atomically updates the ignored
local `reviewed.v1.json`. Neither calls the network, runs audio inference,
accesses a database, uploads, schedules, or publishes content. Re-run
`pnpm library:review:pending` after each decision to refresh the queue.

`library:separate` writes an atomic checkpoint after every recording. A rerun
validates and skips completed work. Stable source/configuration fingerprints
create immutable revisions, so changing a source later cannot rewrite an
attempt or daily puzzle that already used the older audio.

### Clean re-performances instead of separated masters

Demucs keeps the source performance and can introduce separation bleed. It is
therefore the working fallback, not the target sound for a Bandle-style clue.
The symbolic pilot uses [MuScriptor](https://github.com/muscriptor/muscriptor)
to transcribe the original 24-second excerpt into type-1 multitrack MIDI. MIDI
is a private intermediate; gameplay will still receive newly rendered,
sample-aligned WAV layers. Generating a transcription never replaces a working
separated arrangement or changes the database.

MuScriptor's model weights are gated. This is the only setup action the
bootstrap cannot perform for you because accepting the model terms is a
personal agreement:

1. Sign in and accept the terms for both
   [MuScriptor Small](https://huggingface.co/MuScriptor/muscriptor-small) and
   [MuScriptor Medium](https://huggingface.co/MuScriptor/muscriptor-medium).
2. In this repository, run `pnpm symbolic:auth` and complete the Hugging Face
   browser prompt. This uses the pinned CLI already installed for the symbolic
   tool, so it does not resolve a package from PyPI. If prompted for a token,
   use a read token.
3. Install the checksum-pinned renderer once, then create the recommended
   source-assisted recreation on this machine's 4 GB GPU:

```powershell
pnpm symbolic:renderer:setup
pnpm library:recreate -- --video-id 0J2QdDbelmY
```

`library:recreate` now defaults to the quality-oriented hybrid profile. Small
first transcribes every role and determines the accompaniment instrument family.
Its model is then fully released from the 4 GB GPU before Medium refines drums
and, only when Small found one unambiguous family, that accompaniment role.
Bass and vocals remain Small. Ambiguous multi-family accompaniment also remains
Small rather than being forced into the wrong instrument. A Medium-only access,
memory, or inference failure runs the complete Small fallback and records the
reason; malformed input or receipts never trigger fallback.

If both Small and Medium return zero notes for a real, non-empty drums stem,
there is an optional third and final drum-only rescue. It uses Omnizart 0.6.3
at commit `bcd8cb44d4da66ce87df10b6abee5c35a8cc2886` in a separate CPU-only
environment, so it does not compete for this machine's 4 GB GPU or alter the
MuScriptor environment. Install it once, then opt in explicitly:

```powershell
pnpm symbolic:drum-rescue:setup
$env:MUSICUE_OMNIZART_RESCUE_PYTHON = (Resolve-Path "tools\symbolic-recreation\.venv-omnizart\Scripts\python.exe").Path
pnpm library:recreate:batch -- --video-id addABbm5VPo
```

The setup pins the Git commit and verifies all four model files, including the
31 MB weights file (`sha256:9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464`).
Its Windows runtime is fixed to Python 3.10, TensorFlow/Keras 2.10, and the
minimal drum-only dependency set. The installer verifies a clean checkout and
copies exact Git-object bytes without executing Omnizart's dependency-mutating
upstream `setup.py`. Allow roughly 2 GB of final disk space and up to 2.5 GB
during the first install. Omnizart's three beat estimators run serially with a
single thread each to avoid multiplying TensorFlow/madmom memory on Windows;
the consensus calculation and model output are otherwise unchanged.
The [published Omnizart evaluation](https://github.com/Music-and-Culture-Technology-Lab/omnizart/blob/bcd8cb44d4da66ce87df10b6abee5c35a8cc2886/paper.md#drum-transcription)
reports 74% note-level F1 on ENST and 71% on MDB-Drums. The adapter accepts only
the official three-class output and maps it
deterministically to General MIDI 35 (kick), 38 (snare), and 42 (closed
hi-hat). It cannot invent hits with a signal heuristic, use another role, drop
the drums layer, or accept another zero-note result. Input, adapter, checkpoint,
events, and selected MIDI events are independently hash-bound. A successful
rescue uses receipt schema v4; all existing v2/v3 receipts remain valid.

Omnizart's repository declares MIT for the project, and the checkpoint is an
official asset of its `checkpoints-20211001` release; no separate checkpoint
license file is published with that asset. The bundle records that exact fact,
keeps publication clearance false, and retains the normal toolchain-license
review blocker. The higher-scoring lightweight ADTOF-PyTorch port was not used
because its repository does not publish a license. This rescue therefore stays
opt-in, local, noncommercial, and subject to the same listening and publication
review as every other generated arrangement.

If both MuScriptor sizes return zero notes for a verified, meaningful vocals
stem, the hybrid runner has a separate vocals-only rescue using
[Spotify Basic Pitch](https://github.com/spotify/basic-pitch/tree/v0.4.0).
For example, `dsUXAEzaC3Q` (Michael Jackson — Bad) has a 24-second vocals stem
at 90.929 seconds whose RMS is -21.915 dBFS and peak is -4.863 dBFS, so its
zero-note result is not silence. After the GPU batch finishes, install the
small CPU environment and retry only that failed ID:

```powershell
pnpm symbolic:vocal-rescue:setup
$env:MUSICUE_BASIC_PITCH_RESCUE_PYTHON = (Resolve-Path "tools\symbolic-recreation\.venv-basic-pitch\Scripts\python.exe").Path
pnpm library:recreate:batch -- --video-id dsUXAEzaC3Q
```

The setup downloads the exact Basic Pitch 0.4.0 wheel (758,279 bytes,
`sha256:738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0`)
and verifies its bundled ICASSP 2022 ONNX model (230,444 bytes,
`sha256:2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec`).
It uses Python 3.10 and ONNX CPUExecutionProvider in an isolated environment;
it does not reserve GPU memory. Allow roughly 300-500 MB of disk, under 1 GB
of working RAM, and about 10-60 seconds for a 24-second stem on a typical
laptop CPU (the exact time depends on the CPU).

This path runs only after both normal vocal passes are demonstrably empty. It
accepts Basic Pitch's direct model note events in the fixed C2-C6 vocal range,
disables the optional Melodia note-insertion step, preserves integer MIDI
pitches, and maps them only to MuScriptor's `voice`/General MIDI Choir Aahs
program. It cannot run for another role, accept an altered model or setting,
reuse source samples, drop the vocals layer, or accept another zero-note
result. The exact input, wheel, model, settings, adapter, emitted events,
selected hybrid events, and final MIDI are independently hash-bound. A result
using this path writes compatible receipt schema v5; v2-v4 remain valid.

Basic Pitch code and its bundled model are distributed by Spotify under
Apache-2.0 at the pinned `v0.4.0` commit. The production bundle retains that
commit, distribution/model hashes, adapter and settings hashes, mapping, and
the normal `TOOLCHAIN_LICENSE_REVIEW_REQUIRED` publication blocker. This is
still a generated draft until the progressive listening review and all
separate song-rights, SoundFont, synchronization, and publication gates pass.

All selected events are merged on Small's shared beat grid and receive
source-derived note velocities. The separated samples are never copied into
playback. FluidSynth renders entirely new WAV layers from the combined MIDI.
Every source stem, model pass, family decision, setting, weight, MIDI, SoundFont,
renderer, and output WAV is hash-bound in strict receipts under ignored
`var/private-library/recreations/hybrid`. A matching result resumes without
inference; partial, stale, or tampered output is rejected.

For a sequential corpus run, use `pnpm library:recreate:all` (or
`pnpm library:recreate:batch -- --video-id ID`). Every invocation now creates
an immutable private run directory under ignored
`var/private-library/recreation-runs`. It records a fsynced start and terminal
event for each ID, exact unabridged failure messages, timestamps, cumulative
counts, and a final `report.json`. An interruption leaves the completed event
files readable, and a retry creates a new run directory without overwriting the
earlier failure ledger; normal hash-verified recreation resume behavior is
unchanged. `--report-root var/...` can relocate the ledger only within the
project's ignored `var/` tree.

To resume the entire remaining workflow with one command, use:

```powershell
pnpm library:finish
```

This is the normal command for completing the corpus. It skips and verifies
finished recreations, installs the pinned renderer plus drum/vocal rescue tools
when missing, retries unfinished songs sequentially, refreshes resumable
catalogue evidence, and creates the catalogue and progressive-listening review
queues. A temporary network or per-song failure is retained in the normal
private run ledger; rerun the same command to continue. It never guesses an
ambiguous identity or MIDI role, records a listening approval, uploads, imports,
schedules, or publishes content. Use `pnpm library:finish -- --help` for the few
optional repair and diagnostic flags.

#### Resolve a genuinely ambiguous MIDI role

The renderer refuses a MIDI track when its name, channel, and General MIDI
program do not identify one role safely. It never guesses whether an ambiguous
brass, reed, pipe, synth-effect, or ethnic-instrument track is accompaniment or
lead. A failed render saves a local review package containing the exact MIDI,
runner receipt, track names, zero-based channels/programs, finite allowed roles,
and all binding hashes. This is separate from listening approval.

The two failures observed in the current batch were `FTQbiNvZqaY` (Toto —
Africa) and `Gw09tAcNB0Q` (Kasabian — Underdog). Their old temporary render
folders were cleaned safely, so after the active GPU batch has finished, retry
each once to create durable review packages:

```powershell
pnpm library:recreate -- --video-id FTQbiNvZqaY
pnpm library:recreate -- --video-id Gw09tAcNB0Q
pnpm library:classification -- list
pnpm library:classification -- show --video-id FTQbiNvZqaY
pnpm library:classification -- show --video-id Gw09tAcNB0Q
```

Each recreation is expected to stop with `MIDI role classification needs
review`; that is the safe outcome. Read every track shown by `show`, then copy
its printed approval command and replace each `<role|role>` placeholder with
one of the roles displayed for that exact track. Do not infer a role from this
README. The approval command requires a reviewer name and includes the exact
subject hash, for example:

```powershell
pnpm library:classification -- approve --video-id FTQbiNvZqaY --subject-sha256 <digest-printed-by-show> --reviewed-by "Duncan" --assign <track>=<displayed-role>
```

Repeat `--assign` once for every unresolved track. Approval is refused when a
track has no safe candidates, mixes percussion and pitched channels, omits an
unresolved track, adds a resolved track, or would not reproduce the runner's
exact required role set. The decision is immutable. If the source, separation
checkpoint, recreation settings, runner receipt/MIDI, or classifier changes,
the old decision does not match and a new review is required.

After approving both exact subjects, rerun the two recreation commands above.
Inference is deterministic, and the renderer consumes a decision only when all
hashes match the new run byte-for-byte; a changed result is queued as a new
subject instead. `library:classification list` and `show` are offline and
read-only. `approve` writes only the ignored local resolution file. None of the
three commands contacts the network, opens a database, changes game audio,
uploads, schedules, or publishes content.

Create the required progressive listening view after a recreation finishes:

```powershell
pnpm library:audition -- --video-id 0J2QdDbelmY
```

Open the absolute `Review page:` path printed by the command, then play every
prefix from top to bottom. The ignored, content-addressed folder contains one
mix for each revealed layer plus a receipt bound to the exact orchestration,
runner, MIDI, render receipt, and WAV hashes. Re-running the command verifies
and resumes that folder. A changed or clipped artifact fails closed; this step
never records approval, changes the database, uploads, or publishes anything.

To prepare one sequential listening queue for every currently approved song
that already has a completed hybrid recreation, run:

```powershell
pnpm library:audition:approved
```

Open the absolute `Review index:` path it prints. The command reads
`var\private-library\reviewed.v1.json`, ignores rejected catalogue records,
verifies and creates/resumes each available progressive page one at a time,
and links the song title and artist from a local index. Missing recreations are
reported and skipped; invalid ones are reported after the remaining IDs have
been attempted. It has a hard process-execution guard, so it never starts Small,
Medium, FluidSynth, or any reconstruction fallback. It also makes no network,
database, approval, upload, or publication change. Re-run it safely as more
hybrid recreations finish.

### Prepare reviewed recreations as production drafts

The production path has three separate gates: record the human listening
decision, build an offline bundle, then explicitly apply that verified bundle.
For deterministic catalogue approvals, `audit` and `build` independently
re-derive the exact match from the current source inventory, selected-video
metadata, Apple suggestions, and the specifically selected MusicBrainz
recording. An obsolete importer version, changed evidence file, changed source,
or edited title/artist/release evidence is reported as
`STALE_CATALOGUE_EVIDENCE` and cannot enter a bundle. The three evidence-file
hashes are retained in the content-addressed bundle manifest. Rights records
use a separate full catalogue fingerprint covering the selected-video identity,
title, artist, album, release year/evidence, aliases, genres, and difficulty;
changing any of those fields makes the old rights entry stale rather than
silently carrying it onto a different composition identity.
Manual catalogue decisions are likewise bound to the exact selected Apple
track and MusicBrainz recording plus a hash of both current evidence records.
Refreshing or editing either selected record makes the decision stale and
requires the operator to review the newly generated option again.

The bundle also records the exact MuScriptor repository, weights hash, and the
license identifier declared by its runner receipt (`CC-BY-NC-4.0`). When the
drum rescue was used, it additionally records the exact Omnizart commit,
official checkpoint release/hash, MIT project-license identifier, adapter hash,
and General MIDI mapping. It also records the
pinned FluidSynth distribution/archive/executable hashes and the MuseScore
General SoundFont source/hash. This is provenance, not a legal-clearance claim.
When the vocal rescue was used, the bundle also records Spotify Basic Pitch's
pinned commit, Apache-2.0 identifier, wheel/model hashes, ONNX CPU runtime,
settings hash, adapter hash, and direct-note mapping.
When a MIDI role required explicit classification, bundle preparation also
requires the exact saved classification receipt and immutable resolution,
revalidates every track and candidate against the rendered result, and records
only path-free receipt/resolution hashes, subject, MIDI, runner, classifier,
reviewer, timestamp, and selected roles. The raw receipts remain local so their
absolute workstation paths cannot leak into the distributable bundle. Editing,
deleting, or replacing either evidence file invalidates the reviewed recreation
and its audio-review fingerprint.
The SoundFont license identifier is deliberately recorded as unknown, model and
SoundFont publication clearance is recorded as absent, and every item retains a
`TOOLCHAIN_LICENSE_REVIEW_REQUIRED` blocker. Review the applicable terms and
attribution obligations before any public use; the import command cannot clear
that blocker.

One explicit acknowledgement is required before a recreation can enter a draft
bundle. It records the exact pinned provenance and confirms only noncommercial
draft staging; it neither resolves the SoundFont license nor authorizes public
use. Create it once in PowerShell, after reading the acknowledgement text:

```powershell
$ackPath = "var\private-library\production-toolchain-acknowledgement.v1.json"
New-Item -ItemType Directory -Force (Split-Path $ackPath) | Out-Null
Copy-Item production-toolchain-acknowledgement.example.json $ackPath
$ack = Get-Content $ackPath -Raw | ConvertFrom-Json
$ack.reviewedAt = [DateTimeOffset]::UtcNow.ToString("o")
$ack.reviewedBy = "Duncan"
$ack | ConvertTo-Json -Depth 8 | Set-Content $ackPath -Encoding utf8
```

The destination is ignored by Git. Do not change `publicUseAuthorized` or
`legalConclusionRecorded` to `true`; the schema rejects either value. If the
toolchain or its recorded hashes change, create a new reviewed acknowledgement
rather than editing a built bundle.

For a recreation that passed every progressive listening check:

```powershell
pnpm library:bundle -- review --video-id 0J2QdDbelmY --reviewed-by "Duncan" --decision approved --confirm-progressive-listen
pnpm library:bundle -- audit
pnpm library:bundle -- build
```

Use `--decision rejected --reason "concise reason"` instead when it does not
pass. Never approve from metrics alone. `build` prints the content-addressed
bundle directory. Verify its proposed database and Blob work without opening
either remote service:

```powershell
$bundle = "var\private-library\production-bundles\<bundle-id-from-build>"
pnpm library:import -- --bundle $bundle
```

Plan mode is the default. It verifies `bundle.json`, every allowlisted file,
hash, and WAV header, then reports the draft item/asset counts and bytes. It
does not construct a database or Blob client.

Only the final apply needs production credentials. Run the migrations first,
then use a fresh PowerShell window and pull the linked project's Production
environment into the dedicated ignored file:

```powershell
pnpm dlx vercel@latest login
pnpm dlx vercel@latest link
pnpm dlx vercel@latest env pull .env.production-import.local --environment=production
```

Open `.env.production-import.local` and ensure these exact provider guards are
present. It must also contain a PostgreSQL `POSTGRES_URL` or `DATABASE_URL` and
either `BLOB_READ_WRITE_TOKEN`, or both the short-lived `VERCEL_OIDC_TOKEN` and
`BLOB_STORE_ID` supplied by the connected private Blob store:

```dotenv
NODE_ENV="production"
DATABASE_KIND="postgresql"
MEDIA_STORAGE="blob"
PRIVATE_LIBRARY_MODE="false"
VERCEL_ENV="production"
```

Use [`.env.production-import.example`](../.env.production-import.example) as the
field-by-field checklist. It contains placeholders only; never add real
credentials to that committed example.

Pass the dedicated file explicitly; only the ten allowlisted provider/import
variables are loaded from it. All ten inherited values are cleared first, so a
missing entry cannot be silently supplied by `.env.local` or another deployment
profile. `PRIVATE_LIBRARY_MODE=false` is required explicitly. If both database
URL names are present they must be byte-for-byte identical; otherwise remove
`POSTGRES_URL` and keep the intended `DATABASE_URL`.
Re-run the plan, compare its bundle ID with `build`, and then opt in to remote
writes:

```powershell
$bundle = "var\private-library\production-bundles\<bundle-id-from-build>"
pnpm library:import -- --bundle $bundle --env-file .env.production-import.local
pnpm library:import -- --bundle $bundle --env-file .env.production-import.local --apply
```

`--apply` refuses SQLite, filesystem media, Preview credentials, an absent or
enabled private mode flag, conflicting/non-PostgreSQL database URLs, loopback
database hosts, PostgreSQL URLs without `sslmode=require` (or stronger), or
missing/partial/ambiguous private-Blob authentication. Configure exactly one of
the complete token and OIDC methods. Before the
first upload it runs read-only PostgreSQL schema and private-Blob authentication
probes; if either fails, nothing is written. Each WAV is uploaded under an
opaque content-addressed `quarantine/` key with overwrites disabled, downloaded
again, and hash-checked before its item is committed.
Database work is one serializable transaction per item, retries bounded
serialization/unique races, and is safe to resume. The preflight requires the
completed source-bound-draft migration and selects every table/column used by
the importer before the first Blob upload. It creates or
updates only catalogue records that remain unused drafts, an arrangement with
`status=DRAFT`, an unselectable revision with no publication/synchronization
timestamp, quarantined media rows, ordered stems, and hints. It never uploads
the MIDI or receipt evidence, persists workstation paths, creates a Daily/pack
row, confirms synchronization, or publishes. Existing rights are never
replaced; `RIGHTS_UNKNOWN` and `INTERNAL_TESTING` remain publication blockers.
The imported revision keeps a domain-separated source marker bound to both the
reviewed catalogue approval and exact recreation artifact. That marker makes
the ordinary admin publication validator return
`TOOLCHAIN_LICENSE_REVIEW_REQUIRED`; neither synchronization confirmation nor
completed song-rights fields remove that hold. There is intentionally no
import-side clearance switch. A future explicit publication-clearance workflow
must replace the marker only after the recorded model, SoundFont, renderer, and
output obligations have been reviewed. Applying a draft does not itself make
that determination.

Delete `.env.production-import.local` after the one-time import if it contains
long-lived credentials. It is git-ignored, but should still be treated as a
secret. Live YouTube refresh, rights completion, manual synchronization
confirmation, validation, publication, and scheduling remain deliberate admin
steps after import.

The earlier whole-mix diagnostic remains available when investigating model
behavior:

```powershell
pnpm library:transcribe -- --video-id 0J2QdDbelmY
```

That baseline reads the full mix once and writes only a MIDI pilot under
`var/private-library/symbolic`; it does not perform the higher-quality role
passes or automatic rendering.

Small-only remains available when faster preparation or maximum GPU headroom is
more important than the Medium refinements:

```powershell
pnpm library:recreate:small -- --video-id 0J2QdDbelmY
```

Small output is isolated under `var/private-library/recreations/small`; it does
not overwrite the hybrid result. Both profiles produce the same number and
format of gameplay WAVs, so hybrid adds no browser, deployment, or playback
cost. Its cost is local authoring time and the roughly 1.2 GB Medium model cache.
Large is not a practical target for this GPU. The renderer groups only
unambiguous MIDI tracks, retains shared timing, applies a common anti-clipping
gain, and emits exact 24-second 44.1 kHz stereo PCM24 layers.

Automatic transcription is a draft, not a claim of perfect reconstruction.
MuScriptor does not natively recover dynamics, articulation, effects, or mix
decisions. MusiCue estimates note velocities from the aligned role audio, but
that is not a substitute for a musician's editing. A symbolic checkpoint must
pass timing/pitch/harmony checks and an
explicit listening approval before a renderer can supersede its existing
fallback. This mirrors Bandle's actual handmade workflow more closely: its MIDI
author reportedly spends roughly one to three hours per song in Logic Pro.

`PRIVATE_LIBRARY_MODE=true` remains restricted to non-production loopback
SQLite/filesystem processes. Never enable it in Vercel. `setup:content` changes
the flag only after successful seeding; restart `pnpm dev` afterward.

For an intentionally private, single-operator Production deployment, keep
`PRIVATE_LIBRARY_MODE=false` and set `PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE=true`
in the Vercel **Production** scope only. This does not publish an arrangement:
its status remains `PRIVATE`, its revision keeps `publishedAt` unset, and its
rights remain `INTERNAL_TESTING`. The private branch is added to player queries
only while the same browser has a valid encrypted administrator cookie from
`/admin/login`; writes additionally require a same-origin request. Signing out
or allowing the 12-hour cookie to expire immediately conceals catalogue rows,
attempt results, artwork, and audio grants without destroying the attempt.
Vercel Deployment Protection is useful defense in depth, but is not used as the
application authorization check.

To make only the importer-managed hosted library anonymously playable, set
`PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE=true` in the Vercel **Production** scope and
redeploy. The gate activates only inside a Vercel Production Function using
PostgreSQL and private Blob storage. It additionally requires each revision to
retain the exact production-draft fingerprint format, deterministic imported
YouTube identity, verified YouTube metadata, a contiguous two-to-six-stem set
backed only by nonquarantined private Blob objects, and membership in the
published importer-owned `private-library` pack. Other `PRIVATE` records remain
hidden. No administrator cookie is required for player routes in this mode;
`/api/admin/*` remains administrator-authenticated and same-origin protected.

This flag changes anonymous player access only. Arrangement status remains
`PRIVATE`, rights remain `INTERNAL_TESTING`, revision `publishedAt` remains
unset, raw Blob URLs remain private, active responses still omit answer data,
and media is still delivered only through short-lived session/attempt/reveal-
bound grants. Set the flag back to `false` and redeploy for an immediate access
kill switch. The environment checker rejects this flag in Preview and local
development.

To fill that hosted private-record library directly from the verified hybrid
recreations without creating a second 660 MiB bundle, use the dedicated profile
and run the read-only plan first:

```powershell
pnpm library:host -- plan --env-file .env.production-import.local
pnpm library:host -- apply --env-file .env.production-import.local
```

For reconstructed instruments with a neutral synthesized hum as the final cue, run `pnpm symbolic:vocal-rescue:setup` first on Windows. To use a different Python environment, set `MUSICUE_HUMMING_PYTHON` to an interpreter with NumPy, SciPy, SoundFile, and librosa installed.

```powershell
pnpm library:hum
pnpm library:host -- plan --audio humming --env-file .env.production-import.local
pnpm library:host -- apply --audio humming --env-file .env.production-import.local
```

Humming is the hosting default. The explicit `--audio humming` flag is optional.

Run the symbolic recreation tests, including humming, with the locked toolchain and the humming dependency:

```bash
uv run --project tools/symbolic-recreation --locked --with librosa==0.10.2.post1 pytest tools/symbolic-recreation/tests
```

`library:hum` uses the existing verified MIDI renders for the instrumental cues.
It extracts discrete pitch/timing events from the separated melody for analysis,
then generates humming with fixed harmonic oscillators. No original recording
samples, sung words, or singer model enter the output. The final cue is labelled
“Hummed melody”. Role balancing makes this cue audible, and one common gain
protects every progressive mix from clipping. The ignored output directory is
`var/private-library/humming`; each artifact binds the renderer, backing,
analysis, note events, and output hashes. Repeated runs verify completed outputs;
stale outputs require inspection and a fresh directory. Hosting rechecks these
bindings and current song identity before uploading. Technical checks do not
replace listening review or change the existing rights records.

Daily replenishment runs on demand after the explicit schedule ends. It selects
one current revision per song and excludes the previous `song count - 1` daily
entries, allowing the catalogue to cycle without running out of dates. A one-song
catalogue still produces a daily game. Replacing an arrangement does not reset
that song's repeat history.

The default dev/build commands use Next.js's supported webpack builder. The
SQLite Prisma adapter stays external so its nested native driver resolves
through Node instead of being bundled. This avoids the observed Windows
Turbopack worker failure and SQLite binding error.

Add `--limit 1` for a resumable smoke import or `--video-id 0J2QdDbelmY` for one
exact track. Filtered applies are deliberately additive: they keep every other
existing managed playable revision in the pack and schedule. Only a successful,
unfiltered apply is an authoritative inventory reconciliation; it retires
managed revisions omitted from the current eligible corpus without deleting or
rewriting attempted history. If any item fails, that run also stays additive so
it can be resumed safely. The command accepts only catalogue-current,
hash-valid recreations;
an explicit audio rejection, stale catalogue approval, or invalid recreation is
never eligible. It refreshes and re-associates every selected YouTube video
before creating either remote client, then uploads the local rendered WAVs
directly under deterministic hash-only private Blob keys. Reruns verify existing
objects instead of overwriting them. Songs are ordered by release year newest
first, then current views, normalized artist, and normalized title; the same
order is reconciled into the published private-library pack and daily schedule.
The supplied corpus's view floors are not used by this managed hosted import.

The resulting arrangements stay `PRIVATE`, revisions stay publicly unpublished,
rights stay `INTERNAL_TESTING`, and the production-draft source marker is kept.
No missing listening or rights approval is fabricated, and ordinary public
publication validation remains blocked. The
`.env.production-import.example` profile is intentionally token-only: the
command accepts a static `BLOB_READ_WRITE_TOKEN` or a current Vercel
`VERCEL_OIDC_TOKEN` with `BLOB_STORE_ID`
plus the local `.env.local`
`YOUTUBE_API_KEY` (or an explicit profile override), the strict
Production provider guards and `PRIVATE_LIBRARY_MODE=false` in the explicit
file.
The apply command derives missing process-only `NODE_ENV=production` and hosted
operator intent. Its allowlist loader does not preload the profile through
Node: it imports only the named hosting variables and reads only
`YOUTUBE_API_KEY` from `.env.local`. When a Vercel environment pull also
included OIDC/store values, the loader removes those values while selecting the
explicit static Blob token. The deployed Production environment must contain
`PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE=true` for anonymous player access. The
operator flag is independent and may remain `false` unless admin-cookie-scoped
player access is also wanted.

For an operator-supplied library used only on this machine, set
`PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS=true` to waive the bulk seed's discovery
view floor. This exception is active only inside the same private-mode,
non-production loopback SQLite/filesystem boundary. Exact YouTube identity and
public availability, independent MusicBrainz release evidence, review binding,
source hashes, and audio checkpoints remain required. The public catalogue and
admin publication validators never consume this flag.

For the short operator guide, including the exact Google credential flow, see
[LOCAL_SETUP.md](../LOCAL_SETUP.md).

<details>
<summary>Legacy fixed-five implementation notes (obsolete; do not follow for the bulk library)</summary>

The following notes document the earlier fixed-five source pipeline retained
for historical context and tests.

`PRIVATE_LIBRARY_MODE=true` permits local `PRIVATE` arrangements backed by `INTERNAL_TESTING` rights to appear in Daily, Practice, Packs, Party, autocomplete, and protected media delivery. The gate activates only when `DATABASE_KIND=sqlite`, `MEDIA_STORAGE=filesystem`, `NODE_ENV` is not `production`, `VERCEL` is absent, and `NEXT_PUBLIC_APP_URL` uses `localhost`, IPv4 loopback, or IPv6 loopback. Missing, malformed, or mismatched conditions fail closed.

A private revision keeps `publishedAt` unset; the arrangement's `PRIVATE` status is its separate local activation marker. This mode does not weaken public publication validation: `INTERNAL_TESTING` remains blocked from `PUBLISHED` status, verified YouTube popularity remains required for non-demo public songs, and disabling the flag immediately removes private arrangements from player selection and media restoration. Never set this flag in Preview or Production.

The importer never downloads a song and never fabricates a MIDI substitute. Supply one local recording for each catalogue slug under the ignored source directory. WAV, FLAC, MP3, M4A, and OGG inputs are accepted:

```text
var/source-audio/private/blinding-lights.wav
var/source-audio/private/shape-of-you.wav
var/source-audio/private/uptown-funk.wav
var/source-audio/private/bad-guy.wav
var/source-audio/private/as-it-was.wav
```

By default the first 24 seconds are used. To select more recognizable excerpts or filenames, create the ignored `var/source-audio/private/sources.json`:

```json
{
  "version": 1,
  "songs": {
    "blinding-lights": {
      "file": "The Weeknd - Blinding Lights.flac",
      "startSeconds": 42.5
    },
    "bad-guy": {
      "file": "bad-guy.wav",
      "startSeconds": 28
    }
  }
}
```

Every selected recording must contain the complete requested 24-second excerpt. The separator receives up to four seconds of additional context on each side, padding only unavailable context at a file boundary; this reduces audible model artifacts at the game clip boundaries.

Set these values in `.env.local`:

```dotenv
DATABASE_KIND="sqlite"
MEDIA_STORAGE="filesystem"
MEDIA_ROOT="var/media"
PRIVATE_LIBRARY_MODE="true"
PRIVATE_LIBRARY_SOURCE_ROOT="var/source-audio/private"
MUSICUE_DEMUCS_MODEL="htdemucs_ft"
MUSICUE_DEMUCS_DEVICE="auto"
NEXT_PUBLIC_APP_URL="http://localhost:3000"
```

Then run:

```bash
pnpm db:push
pnpm audio:tools:setup
pnpm private:setup
pnpm dev
```

`audio:tools:setup` creates a project-local Python environment and installs the pinned Demucs 4.0.1, PyTorch, and SoundFile runtime. The first separation also downloads the selected Demucs checkpoint. `htdemucs_ft` is the higher-quality four-stem model; it is slower than `htdemucs`. The default six-second segment is intended to fit a 4 GB GPU. `auto` uses CUDA when the pinned runtime can access it and starts a fresh CPU process after a CUDA allocation failure.

`private:setup` separates each source into truthful **Drums**, **Bass**, **Accompaniment**, and **Vocals** layers, extracts an exact 24-second common timeline, checks reconstruction alignment, applies one shared anti-clipping gain, and writes 44.1 kHz stereo 24-bit PCM assets under ignored `var/media/private/v2`. It does not create MIDI. It then seeds **Blinding Lights**, **Shape of You**, **Uptown Funk**, **bad guy**, and **As It Was** into SQLite, creates the Popular Hits pack, and schedules the five tracks from the current canonical day without moving them on later reruns.

To process one song while tuning its excerpt, use `pnpm audio:generate:private -- --slug bad-guy`. The manifest is not seedable until all five entries have been generated together. Existing private assets are immutable: a changed source, cue, model, or configuration receives a content-fingerprinted directory rather than overwriting playable audio.

The seed uses the YouTube Data API at run time, validates the returned video title/channel against the intended song and artist, enforces the configured popularity threshold, and stores only that exact view count and observation time. It requires `YOUTUBE_API_KEY` and stops before any database write if a video is unavailable or mismatched.

</details>

## Useful commands

| Command | Purpose |
|---|---|
| `pnpm setup:local` | Idempotently prepare and validate the complete local runtime |
| `pnpm setup:content` | Verify YouTube, refresh the corpus, separate supplied recordings, seed SQLite, and safely enable the private library |
| `pnpm setup:status` | Print machine-readable local runtime/content readiness without changing anything |
| `pnpm content:check` | Audit current corpus, source recordings, generated media, and database content offline and read-only |
| `pnpm dev` | Run the Next.js development server |
| `pnpm build` | Create a production build |
| `pnpm start` | Serve a completed production build |
| `pnpm db:generate` | Generate both provider schemas and Prisma clients |
| `pnpm db:push` | Apply the SQLite schema for local development |
| `pnpm audio:generate` | Generate deterministic fixture WAVs and checksums for automated tests |
| `pnpm db:seed` | Seed fixtures when `ALLOW_DEMO_CATALOGUE=true`; never run it against Preview or Production |
| `pnpm audio:tools:setup` | Install the pinned local Demucs/PyTorch separation runtime with uv |
| `pnpm library:inventory` | Hash and probe every terminal-video-ID source file without changing it |
| `pnpm library:hydrate` | Fetch allowlisted facts for the exact inventoried YouTube IDs |
| `pnpm library:suggest` | Build resumable Apple catalogue identity suggestions; never approves fuzzy matches |
| `pnpm library:release-evidence` | Cache exact MusicBrainz identities and original first-release years at the documented client rate limit |
| `pnpm library:approve-exact` | Approve only exact filename, selected-video, Apple, and MusicBrainz identity agreements |
| `pnpm library:review:pending` | Build/resume the offline unresolved-metadata evidence page without recording a decision |
| `pnpm library:review:catalog -- <approve\|reject> ...` | Record one copied, evidence-bound local catalogue decision atomically |
| `pnpm library:separate` | Resume high-quality four-stem Demucs separation with per-track checkpoints |
| `pnpm symbolic:auth` | Authenticate the pinned local Hugging Face CLI without resolving a separate PyPI package |
| `pnpm symbolic:drum-rescue:setup` | Install the optional pinned, CPU-only Omnizart drum rescue in an isolated environment |
| `pnpm symbolic:vocal-rescue:setup` | Install the optional pinned, CPU-only Spotify Basic Pitch vocal rescue in an isolated environment |
| `pnpm library:transcribe -- --video-id ID` | Create or resume the baseline whole-mix MuScriptor MIDI diagnostic |
| `pnpm library:recreate -- --video-id ID` | Build the default Small-planned/Medium-refined hybrid MIDI and WAV audition without changing gameplay |
| `pnpm library:recreate:all` | Sequentially recreate the inventory and retain a private immutable per-run outcome/failure ledger |
| `pnpm library:finish` | Resume every automatic metadata, pinned-tool, recreation, rescue, and listening-queue step with one command |
| `pnpm library:recreate:batch -- --video-id ID` | Retry selected IDs with the same durable private reporting and normal artifact resume checks |
| `pnpm library:recreate:small -- --video-id ID` | Build the faster complete Small-only audition in its separate profile directory |
| `pnpm library:classification -- <list\|show\|approve>` | Inspect or explicitly resolve hash-bound ambiguous MIDI tracks without network, database, or production changes |
| `pnpm library:audition -- --video-id ID` | Verify the current hybrid recreation and create/resume its hash-bound progressive listening page |
| `pnpm library:audition:approved` | Sequentially create/resume a local index of verified hybrid auditions for approved catalogue entries |
| `pnpm library:bundle -- <audit\|review\|build\|verify>` | Audit reviews and create/verify an offline `DRAFT_IMPORT_ONLY` bundle |
| `pnpm library:import -- --bundle PATH` | Verify and plan a bundle import without constructing remote clients |
| `pnpm library:import -- --bundle PATH --env-file .env.production-import.local --apply` | Explicitly upload hash-checked quarantine WAVs and upsert production draft rows only |
| `pnpm symbolic:renderer:setup` | Install checksum-pinned local FluidSynth and MuseScore General rendering assets |
| `pnpm symbolic:render -- MIDI OUTPUT` | Render an approved symbolic draft into new aligned PCM layers without source audio |
| `pnpm library:seed -- --dry-run` | Verify the exact safe database intersection without writing |
| `pnpm library:seed -- --require-at-least-one` | Seed eligible private tracks and fail if none qualify |
| `pnpm library:status` | Show source, metadata, review, separation, database, and mode progress |
| `pnpm audio:generate:private` | Alias for `library:separate` |
| `pnpm audio:separate:private` | Alias for `library:separate` |
| `pnpm db:seed:private` | Alias for `library:seed` |
| `pnpm private:setup` | Run the bulk inventory-through-seed stages without toggling the mode flag |
| `pnpm corpus:pull` | Pull and checkpoint raw metadata from the configured YouTube chart corpus |
| `pnpm corpus:import` | Import verified raw evidence into the isolated review queue |
| `pnpm corpus:refresh` | Pull and import the YouTube corpus in one command |
| `pnpm youtube:verify` | Safely verify the configured YouTube Data API key against one public video |
| `pnpm env:check -- --target local` | Validate one loaded environment profile without printing secrets |
| `pnpm deploy:check` | Validate the provider schemas and deployment repository contract without contacting cloud services |
| `pnpm deploy:preflight -- --target production` | Report loaded production-environment and external release blockers without deploying |
| `pnpm migration:preflight` | Validate a loaded direct migration profile and the deployment contract without running a migration |
| `pnpm admin:hash -- --stdin` | Create a scrypt admin password hash from one stdin line |
| `pnpm lint` | Run ESLint |
| `pnpm typecheck` | Run strict TypeScript checking |
| `pnpm test` | Run the Vitest suite once |
| `pnpm test:coverage` | Run Vitest with V8 coverage |
| `pnpm test:e2e` | Run all configured Playwright projects |
| `pnpm test:e2e:prepare` | Reset and seed the isolated Playwright database and media roots |
| `pnpm check` | Generate schemas, lint, typecheck, run Vitest, and build |

`content:check` distinguishes a fully resolved catalogue from a usable subset.
It reports `PARTIAL` (and exits non-zero) while any inventoried recording lacks
an explicit current approval or rejection, even when some approved tracks are
already playable. The audit re-hashes every source and checkpoint WAV and
revalidates each WAV header; file presence or an unchanged byte count alone is
not treated as readiness.

### Automated test fixtures only

The procedural arrangements are fixtures for scoring, audio alignment, restoration, and browser tests. They are deliberately not seeded during clean setup. Playwright prepares them automatically before every web-server run, using only `var/test/musicue-e2e.db` and `var/test/media-e2e`. It deletes and recreates those exact test locations; it refuses `prisma/dev.db`, `var/media`, PostgreSQL, Blob storage, and paths outside `var/test`. It also refuses to reuse an already-running server, so a normal local development process cannot be mistaken for the test application.

For the full local browser suite, install the browsers once and run the tests:

```bash
pnpm exec playwright install chromium webkit
pnpm test:e2e
```

To inspect fixture preparation without starting a browser, run `pnpm test:e2e:prepare`. Never set `ALLOW_DEMO_CATALOGUE=true` in Vercel Preview or Production, and never upload fixture stems to a production Blob store.

The protected-admin scenarios require a matching plaintext test password and hash. In Bash:

```bash
export E2E_ADMIN_PASSWORD="musicue-local-e2e-password"
export ADMIN_PASSWORD_HASH="$(pnpm exec tsx scripts/hash-admin-password.ts "$E2E_ADMIN_PASSWORD")"
pnpm test:e2e
```

In PowerShell:

```powershell
$env:E2E_ADMIN_PASSWORD = "musicue-local-e2e-password"
$env:ADMIN_PASSWORD_HASH = pnpm exec tsx scripts/hash-admin-password.ts $env:E2E_ADMIN_PASSWORD
pnpm test:e2e
```

Without both variables, Playwright intentionally skips only the protected-admin group.

Run only desktop Chromium with:

```bash
pnpm exec playwright test --project=chromium
```

### Database integration tests

The normal `pnpm test` run skips the four provider integration cases. To exercise them safely against an isolated local SQLite file in PowerShell:

```powershell
$env:DATABASE_KIND = "sqlite"
$env:DATABASE_URL = "file:./var/test/musicue-sqlite-integration.db"
$env:RUN_DB_INTEGRATION = "1"
pnpm db:push
pnpm exec vitest run src/lib/server/database.integration.test.ts
```

For the PostgreSQL parity run, start a disposable Postgres 16 container in one terminal:

```bash
docker run --rm --name musicue-postgres-test \
  -e POSTGRES_DB=musicue -e POSTGRES_USER=musicue -e POSTGRES_PASSWORD=musicue \
  -p 5432:5432 postgres:16-alpine
```

Then, in a second terminal, set `DATABASE_KIND=postgresql`, `POSTGRES_URL=postgresql://musicue:musicue@127.0.0.1:5432/musicue?schema=public`, and `RUN_DB_INTEGRATION=1`, followed by:

```bash
pnpm db:generate
pnpm db:migrate:postgres
pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/postgresql/schema.prisma --exit-code
pnpm exec vitest run src/lib/server/database.integration.test.ts
```

The same PostgreSQL 16 migration/parity/integration sequence runs automatically in CI.

## Application routes

Player-facing routes:

| Route | Purpose |
|---|---|
| `/` | Daily status and primary navigation |
| `/play/today` | Start or restore the authoritative daily attempt |
| `/practice` | Choose a filtered random practice puzzle |
| `/play/practice/[attemptId]` | Play or restore a practice attempt |
| `/packs` | Browse published packs |
| `/packs/[slug]` | Play a pack in sequence |
| `/party` | Configure 2-6 local teams and 1-10 rounds |
| `/party/[sessionId]` | Run and restore the local party console |
| `/statistics` | View the completed-attempt ledger stored in this browser |
| `/how-to-play` | Rules, scoring, accessibility, and offline explanation |

Administrator routes:

| Route | Purpose |
|---|---|
| `/admin/login` | Password gateway |
| `/admin` | Validation and catalogue overview |
| `/admin/catalog` | Song, artist, alias, genre, and rights metadata |
| `/admin/arrangements` | Arrangement catalogue and publication status |
| `/admin/arrangements/[id]` | Stem order, hints, previews, validation, and revision publishing |
| `/admin/packs` | Pack composition and order |
| `/admin/schedule` | Daily schedule and collision checks |

The principal public API is under `/api`: puzzle shell and attempt restoration, exact-answer search and mutations, session-bound media grants, protected party rounds, and authenticated admin operations. API, attempt, admin, and audio responses use `private, no-store`; active responses do not contain answer IDs, accepted variants, hidden hints, artwork storage names, or permanent media locations.

## Database workflow

`prisma/models.prisma` is the only provider-neutral model source. Do not edit `prisma/sqlite/schema.prisma`, `prisma/postgresql/schema.prisma`, or either generated client directly.

After changing the model fragment:

```bash
pnpm db:generate
pnpm exec tsx scripts/generate-prisma-schemas.ts --check
```

SQLite deliberately uses `db push` for the simple local database. PostgreSQL uses checked migrations. With a disposable development Postgres database selected in the shell, create a migration with:

```bash
pnpm exec prisma migrate dev --schema prisma/postgresql/schema.prisma --name describe_change
```

Apply checked migrations in staging or production with:

```bash
pnpm exec prisma migrate deploy --schema prisma/postgresql/schema.prisma
```

For those PostgreSQL commands, `DATABASE_KIND=postgresql` and `POSTGRES_URL` must be present in the same process environment. CI starts a real PostgreSQL service, deploys the checked migrations, verifies the resulting database against the schema, and reruns the test suite with the PostgreSQL adapter.

## Vercel, Neon, and Private Blob

This is the supported production topology:

```text
Browser -> Vercel CDN / Next.js Functions -> Neon pooled PostgreSQL
                                      `----> Vercel Private Blob
                                      `----> YouTube Data API v3
Release workstation/CI --------------------> Neon direct PostgreSQL (migrations only)
```

Provisioning changes resources owned by the operator, so the repository does not automate it. Complete the steps in order. Do not run a production seed: a new Production database is intentionally empty.

Before provisioning, validate the repository without contacting any provider:

```powershell
pnpm deploy:check
```

After loading the intended Preview or Production variables and linking the worktree to the intended Vercel project, use the read-only release preflight:

```powershell
pnpm deploy:preflight -- --target preview
pnpm deploy:preflight -- --target production
```

It reports repository/environment failures separately from missing Git history, origin, a clean tree, or `.vercel/project.json`. It never creates a project, links one, runs a migration, uploads media, commits, or deploys.

### 1. Import the project into Vercel

1. In the [Vercel dashboard](https://vercel.com/dashboard), select **Add New... -> Project** and import this Git repository.
2. Confirm these settings before the first useful deployment:

   | Setting | Value |
   |---|---|
   | Framework Preset | `Next.js` |
   | Root Directory | Repository root |
   | Install Command | Automatic (`pnpm install`) |
   | Build Command | `pnpm build` |
   | Output Directory | Automatic |

3. Open **Project -> Settings -> Build and Deployment -> Node.js Version** and select **24.x**. `package.json` also constrains the app to Node 24 and pins `pnpm@10.34.4`; see Vercel's [Node runtime](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) and [package-manager behavior](https://vercel.com/docs/package-managers).
4. Do not add migrations, `db push`, catalogue seeding, corpus imports, or Blob uploads to the build command. Schema migration belongs in a protected release step before compatible application code is promoted.

The first deployment may fail until the required environment variables are present. That is intentional: a Vercel runtime refuses SQLite and filesystem media rather than silently using ephemeral storage.

### 2. Create and connect Neon PostgreSQL

1. Open the MusiCue Vercel project, choose **Storage -> Create Database -> Neon**, then choose **Create New Neon Account** or **Link Existing Neon Account**.
2. Choose a Neon region near the Vercel Function region, name the resource, select a plan, and connect it to the project. Vercel describes this flow in [Marketplace storage](https://vercel.com/docs/marketplace-storage); the integration is listed in the [Neon Marketplace entry](https://vercel.com/marketplace/neon/neon).
3. Connect the production Neon resource to **Production only**. For Preview, use a separate non-production project or a branch rooted in sanitized/schema-only data. A normal branch created from Production prevents Preview writes from changing its parent, but it still contains a readable copy of the parent's data snapshot.
4. Inspect **Project -> Settings -> Environment Variables** after connection. The integration normally injects a pooled `DATABASE_URL`. This repository uses `POSTGRES_URL ?? DATABASE_URL`, so the safest deployment setup is to leave `POSTGRES_URL` absent and use the integration-managed `DATABASE_URL`.

In the Neon console, select **Connect** to see both connection types:

```text
# Pooled runtime host contains -pooler
postgresql://role:password@ep-example-pooler.region.aws.neon.tech/musicue?sslmode=require

# Direct migration host does not contain -pooler
postgresql://role:password@ep-example.region.aws.neon.tech/musicue?sslmode=require
```

Use the **pooled** URL for Vercel Functions. Use the **direct** URL only for migrations, `pg_dump`, or controlled administration. Neon documents why serverless runtime traffic should use [connection pooling](https://neon.com/docs/connect/connection-pooling). This repository does not read `DIRECT_URL` or `DATABASE_URL_UNPOOLED`; setting either name alone has no effect.

If `POSTGRES_URL` is present in Vercel, it overrides `DATABASE_URL`. Delete a stale value or make it exactly equal to the intended pooled URL. A valid Neon URL should use TLS, normally through `sslmode=require` already present in the generated connection string.

For branch-per-Preview databases, enable the Neon integration's Preview branching action and mark it required. Schema migrations are not automatic. If Neon supplies the branch's direct URL as `DATABASE_URL_UNPOOLED`, map it only inside the protected release process before running the checked migration:

```powershell
$env:DATABASE_KIND = "postgresql"
$env:POSTGRES_URL = $env:DATABASE_URL_UNPOOLED
pnpm env:check -- --target migration
pnpm db:migrate:postgres
Remove-Item Env:POSTGRES_URL
```

The repository does not consume `DATABASE_URL_UNPOOLED` directly. If a trusted branch-aware job cannot receive that value, schema-changing ephemeral Preview deployments are unsupported; same-schema previews remain usable.

### 3. Create Vercel Private Blob

1. Open **Project -> Storage -> Create Database -> Blob -> Continue**.
2. Select **Private** access. Access mode cannot be changed after creation, so do not create a public store and plan to fix it later.
3. Choose a nearby region, name the store `musicue-production-media`, connect it to **Production only**, and create it. See Vercel's [Private Blob setup](https://vercel.com/docs/vercel-blob/private-storage).
4. New project connections use OIDC by default. Confirm that the connection exposes `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY`; Vercel injects and rotates `VERCEL_OIDC_TOKEN` inside Functions. Never create or paste that token yourself. See Vercel's [Blob OIDC announcement](https://vercel.com/changelog/vercel-blob-now-supports-oidc-authentication).
5. If Preview uploads are needed, create a second private store such as `musicue-preview-media` and connect it only to Preview.

MusiCue uses OIDC-compatible presigned browser uploads. The server signs one exact pathname, operation, content type, size, and expiry; the browser never receives store-wide credentials. The SDK still supports `BLOB_READ_WRITE_TOKEN` as a legacy fallback, but presigned completion verification also requires `BLOB_WEBHOOK_PUBLIC_KEY`. Prefer the OIDC connection for new deployments.

Keep Vercel's automatic system environment variables enabled so the Blob SDK can form its upload callback URL. If you deliberately test Blob client uploads from a local server, expose that server through an HTTPS tunnel and set `VERCEL_BLOB_CALLBACK_URL` to the public tunnel origin for that process; ordinary local development should stay on `MEDIA_STORAGE=filesystem`.

CLI alternative after `vercel link`:

```powershell
pnpm dlx vercel@latest blob create-store musicue-production-media --access private
```

Vercel Functions do not retain `var/media`. Production must use Blob. The browser uploads WAVs directly after the application grants short-lived authorization; playback remains behind a five-minute, session/attempt/reveal-bound application grant. No permanent Blob URL or storage key is sent to the player.

### 4. Configure Vercel environment variables

Open **Project -> Settings -> Environment Variables**. Add each value to one environment at a time; mark secret values Sensitive where the dashboard permits it. Environment changes do not alter an existing deployment, so redeploy after every change. See [Vercel environment variables](https://vercel.com/docs/environment-variables) and [Sensitive variables](https://vercel.com/docs/environment-variables/sensitive-environment-variables).

Production must resolve to this profile:

```dotenv
# Explicit provider selection
DATABASE_KIND="postgresql"
MEDIA_STORAGE="blob"

# Normally integration-managed
DATABASE_URL="postgresql://...-pooler.../musicue?sslmode=require"
BLOB_STORE_ID="store_..."
BLOB_WEBHOOK_PUBLIC_KEY="connected-store-public-key"
# VERCEL_OIDC_TOKEN is injected and rotated by Vercel; never set it manually.

# Application configuration
PUZZLE_TIME_ZONE="UTC"
NEXT_PUBLIC_APP_URL="https://your-production-domain.example"
ALLOW_DEMO_CATALOGUE="false"
PRIVATE_LIBRARY_MODE="false"
PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE="false"
PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE="false"

# Independent secrets
SESSION_SECRET="at-least-32-random-characters"
TOKEN_HASH_SECRET="a-different-at-least-32-character-secret"
ADMIN_PASSWORD_HASH="scrypt:complete-salt:complete-digest"
YOUTUBE_API_KEY="production-standard-api-key"
```

`DATABASE_URL`, `BLOB_STORE_ID`, and `BLOB_WEBHOOK_PUBLIC_KEY` above illustrate the final environment; prefer the integration-managed entries instead of duplicating them manually. Leave `POSTGRES_URL` unset unless there is a specific reason to override `DATABASE_URL`.

Generate two independent 32-byte secrets in PowerShell:

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Generate the admin hash locally. The plaintext must be at least 12 characters; only paste the resulting single-line `scrypt:...` value into Vercel:

```powershell
$securePassword = Read-Host "Production admin password" -AsSecureString
$plainPassword = [Net.NetworkCredential]::new("", $securePassword).Password
$plainPassword | pnpm admin:hash -- --stdin
$plainPassword = $null
Remove-Variable securePassword, plainPassword
```

Use this environment-scope matrix:

| Name | Production | Preview | Development |
|---|---|---|---|
| Neon URL | Production pooled database | Separate branch/project pooled URL | Local SQLite; do not pull production secrets |
| Blob connection | Production OIDC store ID/webhook key | Separate Preview OIDC store | Local filesystem |
| `SESSION_SECRET` / `TOKEN_HASH_SECRET` | Unique production pair | Different preview pair | Local pair |
| `ADMIN_PASSWORD_HASH` | Production hash | Prefer separate preview hash | Local hash |
| `PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE` | `true` only for a sole-operator private deployment; otherwise `false` | `false` | `false` |
| `PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE` | `true` only to expose the managed hosted library anonymously; otherwise `false` | `false` | `false` |
| `YOUTUBE_API_KEY` | Production key | Separate Preview key | Local key |
| `NEXT_PUBLIC_APP_URL` | Canonical HTTPS domain | Stable branch/custom preview URL | `http://localhost:3000` |

Do not set `MEDIA_ROOT`, `PRIVATE_LIBRARY_SOURCE_ROOT`, Demucs/tool variables, `NODE_ENV`, or `VERCEL` in Vercel. Never configure a Vercel database URL beginning with `file:`.

Dashboard entry is the least error-prone method. The CLI equivalent prompts for each value without putting it in the command line; repeat it for the intended scope:

```powershell
pnpm dlx vercel@latest env add DATABASE_KIND production
pnpm dlx vercel@latest env add MEDIA_STORAGE production
pnpm dlx vercel@latest env add SESSION_SECRET production --sensitive
pnpm dlx vercel@latest env add TOKEN_HASH_SECRET production --sensitive
pnpm dlx vercel@latest env add ADMIN_PASSWORD_HASH production --sensitive
pnpm dlx vercel@latest env add YOUTUBE_API_KEY production --sensitive
pnpm dlx vercel@latest env add NEXT_PUBLIC_APP_URL production
pnpm dlx vercel@latest env add PRIVATE_LIBRARY_HOSTED_OPERATOR_MODE production
pnpm dlx vercel@latest env add PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE production
```

After changing either hosted access flag, create a new Production deployment;
changing a Vercel environment value does not rewrite an already-built
deployment. Treat `PRIVATE_LIBRARY_HOSTED_PUBLIC_MODE=false` followed by a
redeploy as the player-access kill switch.

Integration-managed Neon and Blob values should come from the connected resources rather than being pasted by hand.

To inspect names without downloading secrets:

```powershell
pnpm dlx vercel@latest login
pnpm dlx vercel@latest link
pnpm dlx vercel@latest env ls production
pnpm dlx vercel@latest env ls preview
```

Do not overwrite the repository's local SQLite `.env.local` with deployment credentials. If a non-sensitive Preview export is genuinely needed, use another ignored filename:

```powershell
pnpm dlx vercel@latest env pull .env.vercel-preview.local --environment=preview
```

Sensitive/Marketplace values can be intentionally non-readable and absent from CLI exports. Treat `env pull` as a convenience, not a complete backup or proof of deployment configuration; audit names/scopes with `env ls` and verify real credentials through the deployed smoke tests.

### 5. Apply PostgreSQL migrations

Run committed migrations from a trusted workstation or protected CI release job using Neon's **direct** URL. Do this before deploying code that requires the new schema. Do not store the production direct URL in `.env.local` and never run `prisma db push` against Production.

PowerShell, avoiding the URL in command history:

```powershell
$directUrl = Read-Host "Paste the Neon direct URL" -AsSecureString
$env:DATABASE_KIND = "postgresql"
$env:POSTGRES_URL = [Net.NetworkCredential]::new("", $directUrl).Password

pnpm db:check
pnpm env:check -- --target migration
pnpm db:migrate:postgres
pnpm exec prisma migrate status --schema prisma/postgresql/schema.prisma

Remove-Item Env:DATABASE_KIND
Remove-Item Env:POSTGRES_URL
Remove-Variable directUrl
```

Bash/zsh equivalent:

```bash
read -rsp "Neon direct URL: " POSTGRES_URL && echo
export POSTGRES_URL DATABASE_KIND=postgresql
pnpm db:check
pnpm env:check -- --target migration
pnpm db:migrate:postgres
pnpm exec prisma migrate status --schema prisma/postgresql/schema.prisma
unset POSTGRES_URL DATABASE_KIND
```

`pnpm db:migrate:postgres` runs `prisma migrate deploy` against checked migrations. It does not create a migration or reset data; see [Prisma production migration guidance](https://docs.prisma.io/docs/orm/prisma-client/deployment/deploy-database-changes-with-prisma-migrate). Prefer backward-compatible expand/deploy/contract migrations so application code can be rolled back independently.

### 6. Validate and deploy

Before promoting the release:

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm youtube:verify
pnpm dlx vercel@latest env ls production
```

`pnpm youtube:verify` checks the key loaded into the local/release process; the deployed admin refresh in the post-deployment test checks the actual Production key. Production-only Marketplace credentials may be Sensitive and non-readable through `vercel env run`, so use `env ls` to audit names/scopes and run `env:check --target production` only inside a protected CI job that already receives the real secret values.

Push the configured production branch, or deploy from a linked checkout:

```powershell
pnpm dlx vercel@latest --prod
pnpm dlx vercel@latest inspect <deployment-url> --logs --wait
```

Linked-checkout CLI deployment is protected by the committed
`.vercelignore`, which is an explicit allowlist containing only the package and
build configuration plus `src/` and `public/`. Vercel CLI does not treat this
repository's `.gitignore` as the upload policy. Do not remove or broaden the
allowlist to include `var/`, `prisma/`, `tools/`, `tests/`, `.env*`, `.vercel/`,
or local databases. `pnpm deploy:check` fails if the allowlist changes without
an explicit contract update.

If adding a custom domain after the first deployment, update `NEXT_PUBLIC_APP_URL` to its exact `https://` origin and redeploy. `NEXT_PUBLIC_APP_URL` is embedded at build time.

### 7. Post-deployment smoke test

First verify public shell routes:

```powershell
Invoke-WebRequest https://your-domain.example/
Invoke-WebRequest https://your-domain.example/how-to-play
Invoke-WebRequest https://your-domain.example/manifest.webmanifest
```

Then verify stateful services in this order:

1. Open `/admin/login`; confirm a wrong password fails and the configured password succeeds.
2. In Neon, confirm `_prisma_migrations` exists, or rerun `prisma migrate status` with the direct URL.
3. Open `/admin/catalog`, create a draft song, save an 11-character YouTube video ID, and run **Refresh saved views**. A successful response proves the deployment can use its production API key.
4. In Vercel Storage, confirm the Blob store says **Private**. Create a draft arrangement and upload one small valid WAV through the admin flow; confirm the object appears in the intended environment's store.
5. Confirm a raw private Blob URL is not usable as a permanent public media URL and that game audio is available only through an authorized application media grant.
6. An empty deployment may return no current puzzle until catalogue onboarding and scheduling are complete; that is not a database failure.
7. Inspect **Vercel -> Logs** for Production `5xx` responses. CLI alternatives:

   ```powershell
   pnpm dlx vercel@latest logs --environment production --level error --since "1 h"
   pnpm dlx vercel@latest logs --environment production --status-code 500 --since "1 h"
   ```

### 8. Configure Vercel WAF backstops

The database-backed rate limiter is authoritative. Add WAF rules to reject obvious abuse before it reaches a Function. In **Project -> Firewall**, select **Configure -> New Rule**; start with **Log**, verify matching traffic, then change the action to **Rate Limit**, select **Review Changes**, and **Publish**. See Vercel's [rate-limiting workflow](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting) and [rule reference](https://vercel.com/docs/vercel-firewall/vercel-waf/rule-configuration).

| Rule | Conditions | Fixed window / key | Action |
|---|---|---|---|
| Admin login | Method `POST`; path equals `/api/admin/login`; Production | Enterprise: 5 / 15 min by IP; Hobby/Pro: 5 / 10 min | HTTP 429 |
| Guess mutation | Method `POST`; path regex `^/api/attempts/[^/]+/guess$`; Production | 20 / 60 sec by IP | HTTP 429 |
| Catalogue search | Method `GET`; path equals `/api/catalog/search`; Production | 60 / 60 sec by IP | HTTP 429 |
| Private media | Method `GET`; path regex `^/api/media/[^/]+$`; Production | Enterprise: 360 / 60 min by IP; Hobby/Pro: 60 / 10 min | HTTP 429 |

Hobby permits one rate-limit rule and a maximum 10-minute fixed window; prioritize
login there, or private media when anonymous hosted playback makes Blob egress
the greater operational risk. Pro permits 40 rules but also caps fixed windows
at 10 minutes. Enterprise can express the exact 15-minute login and 60-minute
media windows. The application's database still enforces 5 login attempts per
15 minutes, 20 guesses per minute, 60 searches per minute, plus 120 media reads
per anonymous session per hour and 360 media reads per HMAC-derived IP identity
per hour. Raw IP addresses are not stored.

### 9. Rollback and recovery

Vercel **Instant Rollback** restores an immutable earlier deployment with the environment/configuration captured when that deployment was built. It does not rebuild using current project environment settings, and it does not revert Neon data or Blob objects. Prefer forward-compatible migrations. For an application rollback, select the last known-good Production deployment and use **Instant Rollback**; use **Undo Rollback** or `vercel promote <deployment-url>` when ready to resume. See [Vercel rollback behavior](https://vercel.com/docs/instant-rollback).

Database recovery is separate: use Neon branch restore/time-travel procedures and verify the intended timestamp before replacing production state. Blob deletion is also separate and cannot be undone by a code rollback, so keep source masters elsewhere and use immutable randomized object keys.

### Production catalogue onboarding

A new Preview or Production database is intentionally empty. There is no production demo-seed step. Add each rights-cleared song through the deployed administrator UI:

1. In `/admin/catalog`, create the song with its artist, release year, aliases, accepted answers, genres, and complete rights evidence.
2. Enter the 11-character ID of the exact YouTube source video whose views should be counted, save the entry, and use **Refresh saved views**. The server reads `YOUTUBE_API_KEY`, fetches that video's title, channel, and public statistic, then verifies the complete catalogue title (or an explicit title variant) and artist (or alias) against that metadata before storing the count. The API key is never sent to the browser, and the UI does not claim that Data API metadata proves an official uploader.
3. Create an arrangement, then upload 2–6 professionally rendered, sample-aligned WAV stems to the private Blob store. Add hints, order the reveal layers, preview the progressive mix, and confirm synchronization.
4. Run publication validation and publish the immutable revision only after both the rights and popularity checks pass.
5. Add published revisions to packs and the daily schedule. Resolve date collisions before publishing a schedule entry.

Refresh the selected-video statistic shortly before validation, especially for a song near its required threshold. A successful refresh makes the result link point to that exact counted video. Changing the title, title variants, artist, artist aliases, release year, video ID, or external link invalidates the saved verification and requires another refresh. Popularity eligibility uses the selected video's views, not an aggregate across uploads. Do not download that video or use its audio as source material.

### Deployment security checklist

- Keep the Blob store private and restrict its token to server environments and trusted catalogue-administration workflows.
- Put Vercel WAF rate limits in front of login (5 attempts per 15 minutes), guess mutations (20 per minute), catalogue search (60 per minute), and private media (360 per hour, or 60 per 10 minutes where plan limits require it); database-backed windows keyed by a hashed principal/IP remain the application backstop.
- Use HTTPS, a unique admin password, and independent high-entropy session/HMAC secrets.
- Keep Vercel Preview and Production databases, Blob stores, URLs, and secrets separate.
- Do not log request bodies, candidate tokens, media grants, cookies, answer variants, or storage keys.
- Rotate credentials immediately if a `.env` file or deployment output exposes them.

### Arrangement upload requirements

An arrangement must have 2-6 contiguous WAV stems at 44.1 kHz, no larger than 50 MB each. All stems must share timeline zero and the same trim range, sample rate, and effective duration within 50 ms. The validator records checksums and waveform peaks, but an administrator must still confirm synchronization by listening because file metadata cannot prove musical alignment. Production browser uploads go directly to a private Blob quarantine key using a short-lived server-issued upload token; stem files must not pass through a Vercel Function request body or be placed in `public/`.

The catalogue editor also accepts a JPG, PNG, WebP, or inert SVG cover (5 MB maximum). It uses the same private upload path, and the public player receives only a short-lived cover grant after the attempt reaches a terminal state. Create or edit the song and rights record first, create a draft arrangement from that song, upload and order its stems, add hints, confirm synchronization, validate, and then publish the immutable revision.

## State, scoring, and privacy

- A random HttpOnly cookie represents the player; only an HMAC of its opaque token is persisted. There are no player accounts.
- The server owns each `ACTIVE`, `SOLVED`, or `FAILED` attempt, scoring snapshot, reveal prefix, monotonic version, and idempotent mutation result. Stale tabs receive the authoritative snapshot and synchronize through `BroadcastChannel`.
- A wrong guess costs 50 points and, before the final layer, the automatic new layer costs another 125. A manual reveal costs 125. Hints default to 75. Solved scores are clamped to at least 100; failures score zero.
- Guesses are Unicode-normalized and accepted only against explicit exact variants, exact title-plus-artist forms, or a short-lived selected catalogue candidate. Duplicate semantic guesses do not consume an action.
- Completed personal statistics are kept in IndexedDB, with localStorage as a fallback. They are local to that browser and are not an account or cloud backup.
- Party teams, scores, lockouts, and the event log are local browser state. Server-created round attempts protect answers and audio.
- Clearing browser cookies/storage necessarily resets anonymous continuity and local statistics.

## PWA and audio behavior

The service worker is registered only in production. It precaches How to Play, the offline screen, and brand icons, and it may cache hashed Next.js assets and bundled fonts after they are fetched. Gameplay pages and APIs, admin traffic, attempts, and audio remain network-only by design. Installing the PWA does **not** make a daily or practice game playable offline.

Audio starts only after a user gesture. Revealed stems share one Web Audio clock and are rescheduled together from the beginning whenever a layer is added. If the browser suspends audio in the background, return to the tab and use the displayed replay control. Bluetooth latency affects what reaches the listener but not the shared scheduling time inside the mix.

Before promoting a release, run this short physical-device audio pass on current iOS Safari and Android Chrome: activate audio by gesture; reveal and replay every available layer; background and resume the app; test an interruption such as a call or media handoff; and repeat with the device speaker, wired/headphone output where available, and Bluetooth. Confirm that suspension shows “Tap to replay,” that every revealed mix restarts from zero, and that no layer drifts. Browser automation verifies sample-aligned scheduling, but it cannot substitute for this hardware pass.

## Content and legal boundary

The clean player catalogue is intentionally empty. The repository's pure Node PCM generator and public-domain arrangements are fixture-only and require `ALLOW_DEMO_CATALOGUE=true` to seed into a disposable automated-test environment. The separate private importer accepts only operator-supplied local files, stores its sources and outputs under ignored paths, and cannot run in Preview or Production.

Production publication requires one exact selected YouTube source video and applies these inclusive minimum view counts by independently verified original release year:

- Released in 2000 or later: 10,000,000 views.
- Released from 1980 through 1999: 50,000,000 views.
- Released from 1970 through 1979: 101,000,000 views.
- Released in 1969 or earlier: 500,000,000 views.

These thresholds are a catalogue-popularity floor, not evidence of permission. Meeting a view threshold never overrides the rights validator. Public release is still limited to `ORIGINAL`, documented `PUBLIC_DOMAIN`, or in-term `LICENSED` content; `INTERNAL_TESTING` and `RIGHTS_UNKNOWN` arrangements cannot be published. Private separated assets remain local and publication-blocked.

## Troubleshooting

**`better-sqlite3` did not build**  
Use Node 24, run `pnpm install`, then `pnpm rebuild better-sqlite3`. On Windows, install the current Visual Studio C++ Build Tools if no compatible prebuilt binary is available.

**Prisma reports a missing client or schema drift**  
Run `pnpm db:generate`. Edit only `prisma/models.prisma`; `pnpm exec tsx scripts/generate-prisma-schemas.ts --check` identifies stale checked schemas.

**SQLite says a table is missing**  
Stop the development server if it holds the file, then run `pnpm db:push`. Avoid deleting `prisma/dev.db` if it contains catalogue entries or attempts you want to keep. Use the fixture seed only in a disposable automated-test environment.

**Daily or Practice has no songs after setup**  
That is the secure default, not a failed seed. Create rights-cleared content in `/admin/catalog`, upload and publish an arrangement, then add it to Practice, a pack, or the daily schedule. The procedural fixtures are not a substitute for a production catalogue.

**A puzzle loads but audio is unavailable**  
For local catalogue work, confirm `MEDIA_STORAGE=filesystem`, `MEDIA_ROOT=var/media`, and that the arrangement's uploaded assets still exist. For Vercel, confirm the deployment is connected to the same private OIDC Blob store used for the administrator upload. Run `pnpm audio:generate` only when reproducing automated fixture tests.

**Vercel reports that it requires PostgreSQL and Blob**  
Set `DATABASE_KIND=postgresql` and `MEDIA_STORAGE=blob` in the failing deployment environment, then redeploy. Do not set either variable to its local value on Vercel. Use `vercel env ls preview` to audit names/scopes; Sensitive provider values may not be exportable, so validate them through a protected CI environment or the deployed smoke test.

**PostgreSQL connects to the wrong Neon database or fails unexpectedly**  
Check whether `POSTGRES_URL` exists: it overrides `DATABASE_URL` in both the application and Prisma configuration. Runtime should use the pooled `-pooler` host; migrations should temporarily use the direct host. Confirm `sslmode=require`, the Vercel environment scope, and that Preview is not using Production credentials.

**YouTube verification returns 400/403/429 or a 502 in the admin UI**  
Run `pnpm youtube:verify` locally with the same environment's key. In Google Cloud, confirm that YouTube Data API v3 is enabled in the key's project, the API restriction allows `youtube.googleapis.com`, and an IP restriction matches the caller's public egress. A website/referrer restriction will block this server caller. Inspect the YouTube quota page for exhaustion; Vercel logs intentionally expose only a safe upstream error to the browser.

**Private Blob upload or playback fails on Vercel**  
Confirm the store itself is Private, its project connection targets the failing environment, `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY` are present, and automatic system variables allow Vercel to inject `VERCEL_OIDC_TOKEN`. Create a new deployment after connecting or upgrading the store. Preview and Production should use different stores. A legacy connection may use `BLOB_READ_WRITE_TOKEN`, but it still needs the webhook public key for presigned uploads. A local `MEDIA_ROOT` cannot substitute for Blob on Vercel.

**A deployment was rebuilt after changing an environment value but still uses an old value**  
Check all three Vercel scopes and remove duplicates. In particular, delete a stale `POSTGRES_URL` that masks the integration's `DATABASE_URL`. `NEXT_PUBLIC_APP_URL` is built into the client bundle, so it always requires a new build/deployment.

**Private setup reports a missing source recording**  
Place every expected file under `PRIVATE_LIBRARY_SOURCE_ROOT`, or map its relative filename and excerpt start in `sources.json`. The importer intentionally stops without creating a manifest rather than falling back to guessed notes.

**Demucs cannot use CUDA or runs out of memory**  
Keep `MUSICUE_DEMUCS_DEVICE=auto` to retry in a fresh CPU process, or set it to `cpu` explicitly. Confirm `pnpm audio:tools:setup` completed, FFmpeg and FFprobe are on `PATH`, and the source file is readable. The higher-quality `htdemucs_ft` model is approximately four times slower than `htdemucs`.

**Admin login always fails**  
Ensure `ADMIN_PASSWORD_HASH` contains the complete single-line `scrypt:...` value and restart/redeploy after changing it. Production mutations require the browser's `Origin` to match the actual request URL; reverse-proxy or custom-domain misconfiguration can therefore reject a correct password. `NEXT_PUBLIC_APP_URL` is not used for this origin comparison.

**The daily date is unexpected**  
`PUZZLE_TIME_ZONE` must be an IANA name such as `UTC` or `America/Toronto`, not a numeric offset. The server computes the date and absolute next rollover; the browser only formats the countdown.

**The installed app is offline but a game will not open**  
That is intentional. Only the shell, icons, fonts, and How to Play are cached; attempts and private audio require the network.

**Playwright cannot find a browser executable**  
Run `pnpm exec playwright install chromium webkit`, or `pnpm exec playwright install --with-deps chromium` in Linux CI.

See [`PLAN.md`](../PLAN.md) for the implementation scope and [`docs/brand-guidelines.md`](brand-guidelines.md) for the Signal Stage visual and voice system.

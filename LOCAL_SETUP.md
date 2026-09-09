# MusiCue local setup

Almost everything is automated. The only thing still requiring your Google
account is a valid YouTube Data API key.

## 1. Prepare the app

In PowerShell, from this folder:

```powershell
pnpm setup:local
```

This installs the pinned tools, completes `.env.local`, generates local
secrets, prepares SQLite, and preserves existing files and credentials.

## 2. Add the correct YouTube key

The credential must be a standard Google **API key**. It normally begins with
`AIza`. An OAuth client ID, OAuth client secret, project ID, or key name will
not work.

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Select the project and enable [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
3. Open [Credentials](https://console.cloud.google.com/apis/credentials).
4. Choose **Create credentials → API key**.
5. Edit the new key. Under **API restrictions**, choose **Restrict key**, select
   **YouTube Data API v3**, and save. For a home connection with a changing
   public IP, leave **Application restrictions** as **None**.
6. In `.env.local`, set the complete value:

   ```dotenv
   YOUTUBE_API_KEY="AIza..."
   ```

7. Confirm it without printing the key:

   ```powershell
   pnpm youtube:verify
   ```

If Google says the API was just enabled or the restriction just changed, wait
a few minutes and retry.

## 3. Add recordings

Put each recording in `var/source-audio/private`. MP3, WAV, FLAC, M4A, OGG, and
AAC are accepted. The filename must end with the exact 11-character YouTube
video ID in brackets:

```text
Artist - Song title [dQw4w9WgXcQ].mp3
```

The current folder contains 107 valid recordings. If you intended to add 113,
six files did not reach the folder; they can be added later and the same setup
command will pick them up without redoing completed songs.

## 4. Build the playable library

Run:

```powershell
pnpm setup:content
```

It performs the full safe pipeline:

1. inventories and hashes every source file;
2. fetches the exact YouTube title, channel, views, and availability;
3. obtains title/artist suggestions from Apple’s catalogue;
4. checks the exact identity against MusicBrainz at its one-request-per-second
   limit and requires its earliest complete year to agree with Apple's year;
5. approves only exact cross-provider matches and excludes ambiguous entries;
6. applies the configured year-dependent view gate unless the explicit
   local-owner override is enabled;
7. separates each approved recording into synchronized drums, bass,
   accompaniment, and vocals with `htdemucs_ft`;
8. verifies every WAV and seeds Daily, Practice, Packs, and Party;
9. retires the old generated-MIDI rows and enables private mode only after at
   least one real track is playable.

Audio separation can take hours for a large folder. It is checkpointed after
every song. If the window closes, run `pnpm setup:content` again; completed
songs are verified and skipped.

For this operator-supplied local library,
`PRIVATE_LIBRARY_IGNORE_VIEW_THRESHOLDS="true"` waives only the YouTube view
floor. Exact cross-provider identity, public video availability, original
release evidence, source hashes, and separated-audio validation remain
mandatory. The override fails closed unless private mode is running on
loopback with SQLite and filesystem media outside production/Vercel; it cannot
weaken public publication validation.

Check progress at any time:

```powershell
pnpm library:status
```

## 5. Play

```powershell
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). If the development server
was already open when setup completed, restart it so it reloads `.env.local`.

If you no longer know the local administrator password:

```powershell
pnpm setup:local --skip-install --reset-admin-password
```

The password printed by that command is shown once.

## Optional: create a clean MIDI re-performance pilot

The playable library above uses separated source audio. To test the newer
re-performance path on one song, first complete the only two actions that
cannot be automated:

1. Sign in and accept the model terms at both
   [MuScriptor Small](https://huggingface.co/MuScriptor/muscriptor-small) and
   [MuScriptor Medium](https://huggingface.co/MuScriptor/muscriptor-medium).
2. In this repository, run `pnpm symbolic:auth` and complete the Hugging Face
   browser prompt. This uses the already-installed, pinned CLI and does not
   resolve a package from PyPI. If prompted for a token, use a **read** token.

Then install the checked renderer once and run the source-assisted recreation:

```powershell
pnpm symbolic:renderer:setup
pnpm library:recreate -- --video-id 0J2QdDbelmY
```

This runs Small across every aligned analysis stem, releases it, then uses
Medium to refine drums and an accompaniment family inferred from the Small
result. Ambiguous accompaniment stays Small. If only the Medium stage is
unavailable, the command records and renders the complete Small fallback. It
never copies separated samples into the output, uploads audio, alters the
database, or replaces the current playable version. The command resumes checked
output and rejects stale or partial files. Results are written to
`var/private-library/recreations/hybrid/0J2QdDbelmY` and always require listening
approval.

If a verified drums stem is non-empty but both Small and Medium return zero
notes, install the optional pinned, CPU-only Omnizart rescue and rerun just that
ID:

```powershell
pnpm symbolic:drum-rescue:setup
$env:MUSICUE_OMNIZART_RESCUE_PYTHON = (Resolve-Path "tools\symbolic-recreation\.venv-omnizart\Scripts\python.exe").Path
pnpm library:recreate:batch -- --video-id addABbm5VPo
```

This does not use the GPU. It runs only after both normal drum passes produced
zero notes, accepts only the pinned kick/snare/closed-hi-hat mapping, and still
fails if Omnizart returns zero. Its model and adapter are checksum-verified and
the result still requires the normal listening review. Omnizart's project is
MIT-licensed, while its official checkpoint release has no separate license
file; production publication clearance therefore remains deliberately unset.

If both normal passes return zero vocals for the meaningful `dsUXAEzaC3Q`
excerpt, wait for the GPU batch to finish, then run exactly:

```powershell
pnpm symbolic:vocal-rescue:setup
$env:MUSICUE_BASIC_PITCH_RESCUE_PYTHON = (Resolve-Path "tools\symbolic-recreation\.venv-basic-pitch\Scripts\python.exe").Path
pnpm library:recreate:batch -- --video-id dsUXAEzaC3Q
```

This installs Spotify Basic Pitch 0.4.0 in a separate Python 3.10 environment,
verifies the exact wheel and bundled ONNX model hashes, and uses CPU only. Plan
for roughly 300-500 MB disk, less than 1 GB working RAM, and around 10-60
seconds for this 24-second excerpt on a typical laptop. It runs only after a
double-zero vocal result, disables Basic Pitch's optional Melodia insertion,
accepts only direct C2-C6 model note events mapped to the `voice` instrument,
and still fails if no notes are returned. The result remains review-only and
retains the production toolchain-license blocker.

For the faster Small-only profile:

```powershell
pnpm library:recreate:small -- --video-id 0J2QdDbelmY
```

That result is isolated under `var/private-library/recreations/small` and has
the same player-side WAV count and format as hybrid.

The older whole-mix diagnostic is still available as
`pnpm library:transcribe -- --video-id 0J2QdDbelmY`, but it commonly recovers
fewer roles and is not the recommended recreation path.

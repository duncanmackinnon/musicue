# MusiCue platform review — October 13, 2026

Production rechecked October 18, 2026: the public library still exposes 28 songs, and the daily endpoint still returns 404 for an unscheduled day. The findings below originate in the October 13 investigation; the attachment audit was refreshed on October 18.

The main problem is the content pipeline: too few source songs reach production, and the audio that does reach production is a synthesized approximation without a completed listening approval. The reviewed evidence does **not** show titles accidentally attached to another song's generated files. It also does not establish that those generated files faithfully reproduce the intended recording.

## Verified production and local evidence

Production reviewed: https://musicue-azure.vercel.app. Database reads used the existing production profile; no production catalogue, media, schedule, or deployment was changed.

| Check | Result |
| --- | --- |
| Local source recordings | 107 |
| Approved local title/artist records | 45 |
| Hosted production songs / selectable revisions | 28 / 28 |
| Hosted audio layers | 109 |
| Approved songs missing a completed hybrid recreation | 17 |
| Remaining sources without an approved metadata record | 62 |
| Hosted release-year range | 1965–2013 |
| Production titles/artists inconsistent with their local approved records | 0 |
| Hosted source SHA bindings inconsistent with inventory / actual local source bytes | 0 |
| Database layer checksums/lengths inconsistent with local rendered receipts / actual local rendered bytes | 0 |
| Hosted manifests still marked listening review required and not promoted | 28 |
| Hybrid / explicit Small fallback executions | 27 / 1 |
| Hybrid accompaniment passes retaining Small due to ambiguous families | 23 of 27 |
| Last published daily date | October 6, 2026 |

The production packs endpoint returns a Song Library with 28 entries. The daily endpoint currently returns HTTP 404: `No published puzzle is scheduled for today`.

The checksum comparison covers production **database references** and local audio bytes. It does not independently download and hash all hosted Blob objects. Source identity currently rests on reviewed metadata and binding checks; no independent acoustic identification was performed. No subjective listening accuracy score is claimed.

Evidence is saved locally in `var/operations/attachment-audit.json` and `var/operations/platform-production-catalogue.json`. The latter is an internal catalogue snapshot and should remain ignored.

## Findings and recommended changes

### P1 — The desired songs exist locally but do not reach gameplay

Only 28 of 107 recordings reach production. Seventeen already-approved songs have no completed recreation in the hybrid directory. Examples include **Numb**, **Piano Man**, **Californication**, **The Pretender**, **Chelsea Dagger**, and **Supermassive Black Hole**. These are unavailable because their playable artifacts are missing, rather than because autocomplete has ranked them poorly.

The other 62 sources still need a metadata decision. For example, a Bohemian Rhapsody source file is present, but Queen is absent from the hosted catalogue. The current title/artist approval process deliberately requires exact agreement among filename, selected-video metadata, Apple, and MusicBrainz evidence. Ambiguous versions, reissues, punctuation, and release-year disagreements need explicit resolution.

**Change:** define the intended song roster first. Give every requested song a visible status: source available, identity confirmed, recreation complete, listening approved, hosted, playable. Resolve the pending metadata queue and finish the 17 already-approved missing recreations. Keep identity disagreements visible instead of silently excluding them or accepting fuzzy matches automatically.

Relevant code: `src/lib/catalog/private-library-auto-review.ts`, `src/lib/catalog/private-library-pending-review.ts`, `src/lib/catalog/private-library-approved-audition.ts`, and `src/lib/catalog/private-library-hosting.ts`.

### P1 — Hosting accepts audio before recognizability is established

The ordinary production bundle requires an approved audio review. The separate hosted-library path explicitly allows `MISSING_AUDIO_REVIEW` and `STALE_AUDIO_REVIEW` in `HOSTED_PRIVATE_ALLOWED_READINESS_BLOCKERS` (`src/lib/catalog/private-library-hosting.ts:47`). Anonymous hosted access then permits managed private revisions. All 28 hosted orchestration manifests still say a listening comparison is required and `promoted: false`.

A valid MIDI, aligned WAV files, and matching checksums establish technical integrity. They do not establish the right melody, rhythm, bass riff, or arrangement. This is the clearest quality-control gap relevant to the reported experience.

The default approval ledger, `var/private-library/audio-reviews.v1.json`, is absent from this checkout. Manifest review flags alone are not a complete external-approval audit; no approval in a different ledger or outside this checkout was established.

**Change:** separate operator audition eligibility from player eligibility. Require a current, artifact-bound listening approval for new anonymous-player activations. Record rejection reasons and allow improved immutable revisions to supersede failed ones. Preserve existing attempts and historical revisions during replacement. Review the current 28 before changing their availability; this review did not automatically disable them.

### P1 — The daily schedule exhausts permanently

The schedule ends on October 6. `getTodayPuzzle` requires an exact published date. The import scheduler excludes revisions already represented in preserved rows, including history (`src/lib/catalog/private-library-schedule.ts:47`), so importing the same catalogue again is not a reliable replenishment strategy.

**Change:** add an explicit rolling schedule policy with a configurable repeat window and a minimum future horizon. Make replenishment idempotent and preserve played dates. Alert on missing today or a low future horizon. Keep the editorial choice of repeats separate from catalogue import.

### P2 — The hybrid algorithm underuses its stronger model

Normal hybrid refinement targets drums and accompaniment. Bass and lead retain their Small baseline unless an empty-role rescue is needed. The accompaniment policy retains Small when multiple families are decoded (`tools/symbolic-recreation/symbolic_recreation/hybrid_policy.py:115`). That occurred for 23 of the 27 hosted hybrid tracks. Only four used Medium accompaniment refinement. Yesterday used an explicit Small fallback because no input role was eligible for Medium refinement.

Mixed instrumentation is common in recognizable pop/rock excerpts. Treating ambiguity as a reason to retain the weakest result makes “hybrid complete” a poor proxy for quality. Conversely, automatically choosing Medium simply because it ran also lacks a musical quality comparison.

**Change:** create competing role candidates, compare their timing/pitch behavior against the separated source, and route uncertain results to listening review. Benchmark Medium for bass and lead as well as accompaniment. For accompaniment, try a reviewed multi-family instrument set rather than forcing a single family. Do not assume a larger model will fix every song.

### P2 — The excerpt selector does not select a recognizable hook

`selectDefaultExcerptStart` chooses 35% of recording duration (`scripts/lib/source-audio-inventory.ts:93`). It does not detect choruses, signature riffs, silence, speech, or music-video interludes. A correctly identified track can therefore produce a poor puzzle excerpt.

**Change:** support a reviewed per-song start time. Generate a small set of candidate excerpts using music activity and repetition analysis, then audition them. Bind the chosen start time into the source/recreation fingerprint and rebuild affected artifacts. Keep all instrument layers on the same timeline.

### P2 — Mixing protects peaks but does not target useful loudness

The renderer's common gain only reduces peaks; it never raises a quiet render (`tools/symbolic-recreation/symbolic_recreation/renderer.py:188`). Its RMS silence floor is `1e-8`. The browser additionally scales each layer by `1 / sqrt(layerCount)` (`src/lib/audio/web-audio-backend.ts:327`), lowering a four-layer mix by about 6 dB relative to its unattenuated sum.

Several rendered lead layers have average RMS around −43 to −45 dBFS. RMS alone is not a perceptual loudness measure and does not prove inaudibility, but the current checks do not require the signature melody to be useful relative to accompaniment. Turning up the master volume cannot fix a poor balance between instruments.

**Change:** measure complete and progressive mixes, preserve intentional inter-role balance, and use one calibrated common gain with peak headroom. Flag a missing or overwhelmed signature part. Avoid normalizing every role independently, which can amplify separation residue. Treat browser attenuation and offline normalization as one gain strategy rather than stacking them without a target.

### P2 — Metadata identity is not acoustic identity

The deterministic importer validates names and provider evidence. It does not identify the recording from its sound. Renaming a wrongly sourced recording consistently could therefore satisfy metadata checks despite the SHA binding being correct.

**Change:** optionally identify the original source using Chromaprint/AcoustID and compare returned MusicBrainz recording IDs with reviewed identity. Store no-match and conflicting-match results for review. Chromaprint is designed for near-identical recordings; it is not a fidelity score for a newly synthesized MIDI recreation. See the [Chromaprint project](https://github.com/acoustid/chromaprint) and [AcoustID lookup API](https://acoustid.org/webservice).

### P2 — Technical tests do not measure the product's central promise

The suite verifies synchronization, rights/access rules, immutability, hashes, game state, and rendering contracts. Those checks are useful, but the existing fixture-driven game tests do not determine whether a real popular song is recognizable from its cues. Passing them cannot establish catalogue completeness or transcription quality.

**Change:** add a content release check against the intended roster, a rolling-schedule check, and a reviewed real-song benchmark. Measure recognition rate by reveal stage, not just whether WAV files exist. Keep file-integrity checks alongside those product checks.

## Proposed more accurate audio pipeline

Use two separate evaluation stages: **identify the source recording**, then **evaluate how faithfully the game arrangement represents it**.

1. Confirm source identity and a useful 24-second excerpt before inference.
2. Keep the existing fine-tuned Demucs separation as the baseline. Trial higher overlap and multiple shifts on a small representative set; these are documented quality/runtime controls, not a guaranteed recognizability fix. See [Demucs documentation](https://github.com/facebookresearch/demucs/blob/main/README.md).
3. Produce role-specific transcription candidates: current Small, Medium with reviewed instrument conditioning, and a dedicated lead/bass alternative where appropriate. Basic Pitch already exists in this repository as a vocal rescue; trial it as a competing candidate for inaccurate nonempty pitched roles. Its documentation says it works best on one instrument at a time, making separated roles a useful evaluation setting. See [Basic Pitch](https://github.com/spotify/basic-pitch).
4. Compare candidates using aligned pitch-class trajectories, monophonic melody/bass pitch where applicable, onset timing, note density, and musical activity. Preserve original absolute timing. Use these as diagnostics/ranking aids; calibrate thresholds against listening judgments. Do not compare synthesized PCM directly with the source using waveform correlation as a universal quality score.
5. Render with deliberate timbre and dynamics. MuScriptor does not predict note velocity, so the current inferred velocity and General MIDI SoundFont cannot reproduce original expression automatically. Its authors also document transcription errors on dense/processed mixes. See the [MuScriptor model card](https://huggingface.co/MuScriptor/muscriptor-medium).
6. Require listening approval of the exact final artifact, including all progressive cues, before attaching a replacement to player selection.

This is a proposed pipeline improvement, not an implemented or benchmark-proven replacement algorithm. Start with six contrasting tracks, including a signature bass riff, sparse vocal ballad, dense guitar mix, strings, electronic production, and a currently missing requested song. Compare candidates blindly at matched loudness, record recognizability after each reveal, and promote only demonstrated improvements.

## Delivery order

1. Agree the intended roster and expose its pipeline status. Finish identity decisions and missing artifacts for requested songs.
2. Listen to the 28 existing attachments and record artifact-bound approvals/rejections. Replace failed arrangements without rewriting old attempts.
3. Repair daily scheduling with a replenishment policy and horizon check.
4. Benchmark excerpt selection, role transcription, instrument balance, and loudness together on the six-song pilot.
5. Add roster, audio approval, and schedule checks to the release workflow.

The repository's existing rights/toolchain staging flags remain separate prerequisites for ordinary public publication. Hosted visibility is not evidence of publication readiness; this audit did not change those records or infer new permissions.

## Review artifacts and validation

- `var/operations/listening-comparison.html`: 28 local source-excerpt versus synthesized-full-mix pairs, with links to every progressive cue. Source and render playback are not loudness matched; adjust volume before judging timbre. The source controls use the selected start/end times from the inventory.
- `var/private-library/auditions/hybrid/approved/index.html`: verified audition queue; 28 ready, 17 missing, zero invalid.
- `var/operations/attachment-audit.json`: per-song identity bindings, per-layer hashes/lengths, execution choices, refinement decisions, and measured RMS.
- Unit/component tests: 88 files passed, one skipped; 488 tests passed, four skipped. Database integration tests were not enabled in this run.
- Typecheck: passed.
- Production build: passed on October 18 against the current local checkout. This does not deploy it or validate the production catalogue.
- Repository-wide lint did not complete during the review and was stopped; no lint-pass claim is made.

The analysis is read-only with respect to production. Generated listening pages and internal snapshots remain local and ignored. Existing uncommitted product changes were preserved.

The comparison page was checked in headless Chromium at desktop and mobile widths: 28 comparison cards, 56 audio controls, no page script errors, and no horizontal overflow at 390 pixels. This verifies the review interface, not subjective audio fidelity.

## Resolution

- Rolling daily puzzle replenishment, UI/API updates, and production deployment were shipped in commit `e54bc7c` on `main`.

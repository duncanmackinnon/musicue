# MusiCue brand guidelines v1.0

> Last updated: 2026-08-05  
> Status: Active working identity

## Quick reference

| Element | Value |
| --- | --- |
| Identity | Signal Stage |
| Primary action | Cue Mint `#4FE1B0` |
| Stage | `#080B14` |
| Display font | Sora |
| UI font | Atkinson Hyperlegible |
| Voice | Curious, electric, concise, encouraging |

## Color palette

| Token | Hex | Usage |
| --- | --- | --- |
| Stage | `#080B14` | Page background |
| Surface | `#121827` | Cards and control trays |
| Raised | `#1B2539` | Dialogs and selected surfaces |
| Text | `#F6F7FB` | Primary copy |
| Muted | `#A8B3CF` | Supporting copy |
| Cue Mint | `#4FE1B0` | Primary action and live layers |
| Score Amber | `#FFC857` | Score and penalty emphasis |
| Focus Cyan | `#6DE7FF` | Focus ring only |
| Violet | `#B4A6FF` | Informational accents |
| Error | `#FF708A` | Error copy and destructive state |

Use semantic tokens in components; do not add raw one-off colors. Every text/background pair must meet WCAG AA, and state is always communicated by text or icon in addition to color.

## Typography

- Sora carries short display headlines and puzzle numbers.
- Atkinson Hyperlegible carries controls, body copy, and dense administration UI.
- Base text is 16px with 1.5 line height. Labels never drop below 13px.
- Use tabular numerals for scores, timers, and statistics.

## Logo and imagery

The mark is a segmented cue ring with one illuminated segment. It may appear as mark-only, horizontal wordmark, or monochrome mark. Maintain one segment-width of clear space and never rotate, stretch, recolor outside the palette, add realistic audio equipment, or imitate another music service or guessing game.

Illustrations and covers use geometric stage lighting, timing rails, and abstract instrument energy. Icons use a 24px outline grid with consistent 1.75px strokes. Production covers must be rights-cleared; deterministic test fixtures use code-native geometric artwork.

## Voice and tone

| Trait | Do | Avoid |
| --- | --- | --- |
| Curious | “What joins the mix next?” | Giving away identifying clues |
| Electric | “Bass is live.” | Constant exclamation marks |
| Encouraging | “Not this one—another cue is in.” | Shaming a wrong answer |
| Concise | “Replay mix” | Long instructional button labels |

Prefer **cue**, **layer**, **mix**, **miss**, and **replay**. Avoid claims such as “revolutionary,” competitive taunts, copied wording, streaming-service terminology, and lyrics.

## Components and motion

- Controls use 10px radii; cards 16px; hero and results surfaces 24px.
- Spacing uses a 4px base with 8/12/16/24/32/48px steps.
- Primary touch targets are at least 48px.
- Color/focus transitions last 120ms, controls 180ms, and a new cue edge 240ms.
- Reduced motion removes transforms, pulses, glows, smooth scrolling, and celebration effects while preserving the short audio click-prevention fade.

## Changelog

| Version | Date | Changes |
| --- | --- | --- |
| 1.0 | 2026-08-05 | Initial Signal Stage identity |

# bubu-dudu-game

HTML5 3D mini-game (working title). Vite + TypeScript + Three.js, developed
agent-first: every change must be provable by the automated harness below, not by
asking a human to look.

## The verification contract (most important rule)

No frontend change is "done" until, on the dev server:

1. `npm run build` passes with zero TS errors.
2. `npm run inspect:canvas -- --url http://127.0.0.1:5188` reports a **non-blank canvas**
   with its metrics row (color entropy, edge density, luminance contrast) in budget —
   at desktop AND mobile (`--mobile`) viewports.
3. Browser console shows zero errors and zero WebGL warnings.

If any of these fail, report the actual output. Never describe a change as complete
on the strength of the code alone.

## Determinism rules

- ALL gameplay randomness goes through `createSeededRandom` ([src/utils/random.ts](src/utils/random.ts)).
  `Math.random()` is banned in gameplay code.
- Every new game state must be reachable via `window.__THREE_GAME_TEST_HOOKS__.setState(...)`
  in [src/game/Game.ts](src/game/Game.ts) so tests and screenshots can jump straight to it.
  No silent no-op hooks — they produce flaky baselines.
- Runtime metrics are published on `window.__THREE_GAME_DIAGNOSTICS__`; keep it current
  when adding systems.
- For reproducible captures, pass `--freeze` to the canvas inspector — it engages the
  reduced-motion + screenshot-pause hooks so repeated same-seed captures are stable
  (continuous metrics exact; tiny color-bucket drift from frozen animation phase remains).

## Performance budgets

- 60 fps desktop, 30 fps mobile.
- Check `renderer.calls` and `renderer.triangles` in diagnostics whenever graphics or
  shaders change; flag regressions instead of absorbing them.
- DPR is capped via `tuning.maxDpr` (default 2).

## Character seam (IP constraint — read before touching art)

"Bubu and Dudu" are existing characters owned by artist Huang Xiao B (黄小B), actively
licensed and merchandised. On 2026-08-12 Alan explicitly asked for the rigs to be
modeled after the real characters ("try to model them as they are"), so the current
`ChibiRig` intentionally resembles them. That makes the publication constraint HARD:

- **Never publish this project anywhere public** — no GitHub public repo, no itch.io,
  no hosted URL, no store. The repo stays private until Alan resolves the IP question.
- All character visuals live behind the `CharacterRig` interface in
  [src/characters/CharacterRig.ts](src/characters/CharacterRig.ts). Gameplay code must not
  reference character identity — swap rigs, not entities. If the IP answer is "no",
  swapping in original characters is a rig change only.
- The rigs are 100% procedural (see [ASSETS.md](ASSETS.md)) — reference sticker images
  were studied but must never be committed to the repo.

**OWNER OVERRIDE (2026-08-13): the whole cast looks like the heroes' world.** The
old "NPC firewall" — no bear/panda species, hero cream/tan ΔE-reserved, deliberately
un-hero-like supporting cast — is **revoked by Alan**. Bears, pandas, bear taxis and
hero-family furs are allowed and wanted everywhere (townsfolk, riders, vehicles).
Do NOT reintroduce the species ban or reserved-colour guard, and do not cite
ART_BIBLE §10.2 / WORLD_STANDARDS §7.3 originality rules against a bear or panda —
those sections are superseded on that point. Everything above about keeping the
repo private stays fully in force; that is the ONLY remaining IP rule.

## Asset provenance

Every external asset (model, texture, HDRI, sound) must be logged in [ASSETS.md](ASSETS.md)
with source URL and license before it enters the repo. CC0 preferred (Kenney, Quaternius,
Poly Haven, ambientCG). Nothing with an unrecorded license gets committed.

AI generation (Tripo / Gemini / ElevenLabs skills) is wired but dormant — no API keys are
set, and the generators fall back procedurally. Do not add keys or generate paid assets
without asking.

## Agent harness

The `threejs-game-director` skill (and its 8 siblings, in `~/.claude/skills/`) orchestrates
game work — use it for feature builds, graphics passes, and release checks. The dev server
launches via the Browser pane (`bubu-dudu-dev` in `.claude/launch.json`), not raw Bash.

Fifteen **design specialists** live in `.claude/agents/` (districts, venues, economy,
gamification, jobs, RPG systems, dialogue, NPC casting, UI, map, audio, and the blocking
`kids-ux-guardian`). They produce specs and data; the §7.5 code owners land them.

Wearables have their own trio, split by taste / hands / proof:
`costume-fashion-director` (what she wears and why it's cool), `wearable-geometry-smith`
(builds it through `CostumeBuilder`'s nine shape verbs, inside the draw-call budget), and
`wearable-fit-tester` (proves it on both rig scales, in motion, front *and* back).
See [docs/WARDROBE.md](docs/WARDROBE.md).

## Game design

[docs/GAME_DESIGN.md](docs/GAME_DESIGN.md) is normative for content and systems design —
audience, core loop, the eight themed districts, economy, dialogue, jobs, and the safety
charter. **The player is a girl aged 5–9 who already plays Roblox**; that drives every
design call. Two constraints from it that bind all agents: **no free-text chat or UGC, ever**,
and **the "popular Bubu and Dudu audios" cannot be used** — they are copyrighted recordings
tied to the same IP as the characters (§11).

## Commands

- `npm run dev` — dev server on 127.0.0.1:5188
- `npm run build` — typecheck + production build
- `npm test` — Playwright suite; `npm run verify:visual` for the visual spec only
- `npm run inspect:canvas -- --url <url>` — canvas pixel/metrics inspection

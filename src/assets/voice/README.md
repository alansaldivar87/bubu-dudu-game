# Character voice samples

Bubu and Dudu do not speak words — they **babble**. Their voices are built by
pitching, trimming and re-timing a small bank of nonsense-syllable samples, one
folder per character:

```
src/assets/voice/
  bubu/*.mp3      <- Bubu's syllable bank
  dudu/*.mp3      <- Dudu's syllable bank
```

## How the bank is discovered

[`src/systems/VoiceBank.ts`](../../systems/VoiceBank.ts) picks these up with a
build-time `import.meta.glob`, **not** a runtime fetch. That matters:

- Drop a file in the folder, and it is in the game on the next dev reload — no
  manifest to edit, no registration step.
- Leave the folder empty and the glob is empty: nothing is requested, nothing
  404s, the console stays clean, and the bank falls back to **procedural
  babble** synthesised with oscillators. A clean clone still builds, still runs
  and still passes the canvas/console gates with no audio files present.

Filenames carry no meaning. Every file in a character's folder is one
interchangeable babble syllable; the flavour of a line (happy / effort /
surprise / chirp) comes from playback rate, trim and envelope, not from picking
a different file.

## ⚠ These files are NOT committed

`.gitignore` excludes `src/assets/voice/**/*.{mp3,ogg,wav,m4a}`.

`docs/GAME_DESIGN.md` §11 is explicit: the popular Bubu and Dudu audio clips are
copyrighted recordings tied to the same IP as the characters, and committing
them would compound the exposure that already forces this repo to stay private.
Until a sample's provenance is recorded in [`ASSETS.md`](../../../ASSETS.md) —
original recording, CC0 source, or licensed generation — it stays a local-only
working file.

**Before any sample here can be committed** it needs, in `ASSETS.md`: what it
is, who made it, the source URL, and the licence.

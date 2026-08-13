# GAME_DESIGN.md — Bubu and Dudu World

**Status: NORMATIVE for content and systems design.** Subordinate to
[CLAUDE.md](../CLAUDE.md) and [WORLD_STANDARDS.md](WORLD_STANDARDS.md) — where this file
disagrees with either on scale, physics, budgets, determinism, file ownership or IP, **they
win**. This file is the authority on *what the game is*: who plays it, what they do, which
districts exist, and what every design agent is allowed to invent.

Every design agent in [`.claude/agents/`](../.claude/agents/) MUST read §0, §1, §11 and
§12 before producing anything.

---

## 0. The player (this changes every other decision)

> **Girls aged 5–9 who already play Roblox.**

That is not a demographic footnote, it is the spec. It has hard consequences:

| They are used to (from Roblox) | So we MUST ship | And we MUST NOT ship |
|---|---|---|
| Avatar dress-up as the main hobby | Wardrobe, colours, accessories, emotes | Locked-behind-payment cosmetics |
| Roleplay: "you be the mum, I'm the vet" | Jobs, uniforms, props, roleplay verbs (§8) | Combat, KO screens, health bars |
| Owning a currency and a shop | One soft currency, real shops (§6) | Premium currency, loot boxes, IAP |
| Badges / inventory / a collection screen | The Sticker Book (§5) | Ranked leaderboards, PvP scoring |
| A map and teleports | Interactive map + fast travel (§10) | Getting lost with no way home |
| Talking to NPCs | Choice-bubble dialogue (§7) | **Free-text chat of any kind** |

**Reading level.** A five-year-old may not read at all; a nine-year-old reads fluently. So
**every label is icon-first, text-second**, and every line of dialogue is short enough to be
read aloud in one breath. Nothing may be *only* text. Nothing may be *only* colour.

**No losing.** There is no death, no game over, no timer that takes something away. The
worst outcome in this game is "let's try that again!" said cheerfully. Failure states are
banned; *retry-with-help* replaces them.

---

## 1. Pillars

1. **A world that likes you back.** Everything you walk up to reacts — NPCs wave, critters
   look at you, doors open. The §9 "not North Korea" checklist in
   [ART_BIBLE.md](ART_BIBLE.md) is the graphics half of this pillar; NPC schedules and
   greetings are the systems half.
2. **Dress up, then go be somebody.** Customisation is the hook; jobs and roleplay are what
   you do with it. A firefighter outfit should be *earnable in ten minutes*.
3. **Every district is a different toy.** Mario's worlds are not re-skins — Bob-omb
   Battlefield and Jolly Roger Bay play differently. So does every district here: each one
   owns a **signature mechanic** nothing else has (§4).

## 2. The core loop

```
arrive in a district  →  a resident asks for help (§7 dialogue)
      →  do the district's signature mechanic (§4)
      →  earn Petals + a Sticker (§5)
      →  spend Petals on clothes / furniture / a pet (§6)
      →  the Sticker unlocks the next thing to do
```

A full loop MUST be completable in **under 4 minutes**. Sessions are short and
interruptible; the game autosaves on every Sticker.

## 3. World structure — hub and themed districts

Mario travels *between* themed worlds; he does not walk across one continuous map. We do
the same, for a hard technical reason as well as a design one: `WORLD.size = 512` is
normative (§1.1) and MUST NOT change, and the §6 draw-call budget is already allocated
across six owners for **one** city. Eight districts cannot share one 512 m sandbox at
quality.

> **DECISION NEEDED — Alan.** Default assumed by all agents until he says otherwise:
>
> **Hub-and-portal.** Bubu Town (the existing `CITY`) is the hub. Each other district is a
> **separately loaded scene** with its own full §6 budget, entered through a portal (a train
> platform, a rainbow bridge, a park gate) or the map (§10). The alternative — one
> contiguous world subdivided — is cheaper to build and worse to play, because each district
> would get ~150 m and a sixth of the budget.

Districts therefore each get: their own seed stream, their own sky/palette preset, their own
NPC cast, their own music bed, and their own `hooks.setState('district:<id>')` entry
(§5.2 — a district that cannot be jumped to by name does not exist as far as the harness is
concerned).

## 4. The district roster

Eight districts. Each row is a contract: an agent may deepen a district but MUST NOT
re-theme one or add a ninth without an edit to this table.

| # | District | Theme | Signature mechanic (nothing else has it) | Collectible | Anchor venues | Job (§8) |
|---|---|---|---|---|---|---|
| 1 | **Bubu Town** | Cosy pastel town — the existing `CITY`. Home, town square, high street | Free-roam errands; the tutorial | Town Stickers | Home, bakery, post, grocer, salon, town hall | Baker, Postie |
| 2 | **Unicornland** | Pastel cloud-meadow, rainbow bridge, crystal stable, candy-floss trees | **Riding.** Mount a unicorn; canter and glide the rainbow bridges | Star Shards | Unicorn Stable, Cloud Candy Cart, Wishing Well | Stable Keeper |
| 3 | **Fiesta Verde** | Mexican quarter — mercado stalls, papel picado over the plaza, tiled fountain, *Taquería La Estrella* | **Cooking.** Take an order, assemble it against a picture recipe | Recipe Cards | Taquería, mercado, panadería, plaza bandstand | Cocinera |
| 4 | **Rescue Row** | Civic block — fire station, police station, clinic, ambulance bay | **Call-outs.** A siren sounds, you drive/run to the marker and help | Duty Badges | Fire station, police station, clinic | Firefighter, Lost-&-Found Officer, Nurse |
| 5 | **Torre Bubu** | The corporation — glass tower, lobby, lifts, rooftop garden, mailroom | **Sorting.** Mail, files and lift routing; tidy-the-desk puzzles | Office Stamps | Tower lobby, mailroom, boardroom, roof garden | Office Helper, Boss-for-a-Day |
| 6 | **Sunny Pier** | Seaside amusement park — ferris wheel, carousel, teacups, boardwalk stalls | **Rides & carnival games.** Spend tickets, win prizes | Prize Plushies | Ferris wheel, carousel, hook-a-duck, ice cream | Ride Attendant |
| 7 | **Curio Hall** | Museum quarter — dinosaur hall, art gallery, planetarium, marble steps | **Scavenger hunt.** An audio guide describes an exhibit; go find it | Exhibit Cards | Natural history, art gallery, planetarium, gift shop | Junior Curator |
| 8 | **Blossom Park** | Big green park — pond, playground, treehouse, picnic lawn, pet meadow | **Photography.** A camera; snap critters and NPCs to fill an album | Critter Photos | Bandstand, boathouse, playground, pet meadow | Park Ranger |

**Themeing rules, per district (all eight signals, every time — this is the §7.5 venue rule
scaled up to a district):**
1. a **palette** of 3 hero colours drawn from [ART_BIBLE.md](ART_BIBLE.md) §6, never
   re-using another district's trio;
2. a **sky preset** (time of day, fog colour, sun angle) — §5.5;
3. a **ground signature** (cloud-turf, terracotta tile, boardwalk plank, marble);
4. a **silhouette landmark** visible from the district's entry point;
5. an **NPC cast** of 6–10 named residents (§ the `npc-cast-director` agent);
6. a **music bed** and an ambience loop (§11);
7. a **signature prop** that appears nowhere else (papel picado, ride ticket, museum rope);
8. a **collectible** from the table above.

## 5. Gamification — the Sticker Book

- **Stickers** are the unit of achievement. One sticker per completed loop. They live in the
  **Sticker Book**, which is the collection screen, the quest log and the progress bar in
  one. Roblox-literate kids read this instantly.
- **Heart Stars** are the Mario-star analog: one per district, awarded for its sticker set.
  Heart Stars soft-unlock the next district — *soft*, meaning a locked district shows you
  exactly what to do to open it and is never more than one loop away.
- **Daily visit**, not daily *streak*: a small gift for showing up, with **no penalty for
  missing a day and no visible streak counter to break**. Streaks are a retention dark
  pattern and are banned for this audience.
- **No leaderboards, no scores, no timers on the HUD.**

## 6. Economy

- **One currency: Petals.** Earned only by playing. There is **no** premium currency, no
  purchase, no ads, no trading with strangers, no gambling mechanic (that includes prize
  wheels with hidden odds — Sunny Pier's carnival games MUST show what you win before you
  play).
- **Prices** are tuned so a 4-minute loop buys a small item and ~4 loops buy a hero item.
  Nothing costs more than a week of casual play.
- **What you buy:** clothes and accessories, home furniture, pets, ride tickets, district
  decorations. **Never** progression, energy, or time-skips.

## 7. Talking to NPCs

Alan asked for "conversational NLP, RPG-alike". The shipped form is:

- **Choice bubbles, not a text box.** The player taps one of 2–4 bubbles, each carrying an
  **icon + short line**, so a pre-reader can play. Free-text input is banned outright — for
  this age group it is a moderation and safety liability with no upside.
- **Authored branching trees** with state (an NPC remembers you helped them, and says so).
  This gives the "conversational" feel deterministically, which the §5 determinism standard
  requires and a runtime language model cannot provide.
- **No LLM at runtime.** A model may be used *offline, at authoring time*, to draft and vary
  lines that are then reviewed, frozen into the repo, and shipped as data. Nothing generates
  dialogue on the player's machine.
- **Tone:** warm, silly, never sarcastic. Never condescending. NPCs celebrate the player.
- Every line is **≤ 12 words**, voice-over-ready, and carries a mood tag for the portrait.

## 8. Jobs and roleplay

A job is: a **uniform** (visible reward), a **workplace**, a **shift** (3–5 tasks using the
district's signature mechanic), and a **boss NPC** who thanks you by name. Jobs are the
roleplay engine — after the shift, the uniform stays on and the props stay usable, because
"being a firefighter with my friends" is the actual play.

**Rescue Row is written carefully.** Firefighters rescue *cats, balloons and picnic baskets*
— no fire endangering people, no injury, no smoke you can choke on. The police role is
**Lost-&-Found Officer**: directions, lost puppies, and helping at the crossing. There are
no weapons, no arrests, no crime and no chases in this game.

## 9. UI

Full spec belongs to the `game-ui-designer` agent; the non-negotiables are: touch-first with
≥ 44 px targets, icon-first labels, one-screen settings (volume, music, motion, text size,
language, and a **parental gate** for anything destructive), a pause that actually pauses,
and no UI element that depends on reading to be understood.

## 10. Map

An interactive map is the district selector, the fast-travel system and the quest log's
spatial half. It MUST show: where you are, where your current sticker task is, which
districts are open, and a **Go Home** button that always works.

## 11. Audio — read before sourcing anything

> **Alan asked for "popular Bubu and Dudu audios". We cannot use them.** Those clips are
> copyrighted recordings tied to the same IP as the characters (CLAUDE.md, §8.5). Sourcing,
> downloading or committing them would compound the existing IP exposure that already forces
> this repo to stay private.

The supported route is **original music written to the same brief** — cosy, chiming,
lo-fi-cute, 60–90 s loops, one per district — either composed as procedural/CC0 material or
generated with the dormant ElevenLabs skill **after Alan approves a key and a budget** (§8.4).
Every audio file gets an [ASSETS.md](../ASSETS.md) row before it enters the repo.

## 12. Safety charter (non-negotiable, applies to every agent)

1. **No free-text chat, no user-generated content, no usernames, no player-to-player
   messaging.** Not now, not behind a flag.
2. **No data collection.** No analytics SDK, no telemetry, no account, no email capture.
3. **No real money.** No IAP, no ads, no external links, no store.
4. **No fear content.** No darkness the player cannot leave, no jump scares, no monsters, no
   injury, no death — including for animals and NPCs.
5. **No dark patterns.** No streaks, no FOMO timers, no artificial scarcity, no "watch to
   continue", no confirm-shaming.
6. **Nothing published.** CLAUDE.md's publication ban covers screenshots and artifact links
   as well as builds.
7. **Accessibility is a gate, not a nice-to-have**: reduced motion, text size, colourblind-safe
   signalling (never colour alone), and full playability with sound off.

## 13. The design agent roster

Design agents live in [`.claude/agents/`](../.claude/agents/). They **produce specs and data,
not merge commits into files they do not own** — §7.5 sole file ownership still rules. Each
one names the code owner who lands its work.

| Agent | Designs | Lands through |
|---|---|---|
| `world-district-architect` | District layout, portals, themeing contract | R (roads) + C (city) + H (registry) |
| `venue-shop-designer` | Shop/venue exteriors and interiors | C |
| `economy-shop-designer` | Petals, prices, shop UI, wardrobe | H (new system) |
| `gamification-designer` | Stickers, Heart Stars, quests, daily gift | H |
| `jobs-roleplay-designer` | Jobs, uniforms, shifts, bosses | H + C (workplaces) |
| `rpg-systems-designer` | Save, inventory, companion bond, progression maths | H |
| `dialogue-designer` | Dialogue trees, NPC voice, choice bubbles | H (data) + N (delivery) |
| `npc-cast-director` | Per-district casts, appearance, schedules | N |
| `game-ui-designer` | HUD, menus, settings, touch layout | H |
| `map-navigation-designer` | Interactive map, minimap, fast travel | H |
| `audio-music-director` | Music beds, SFX, ambience, IP-safe sourcing | H |
| `kids-ux-guardian` | Reviews everything against §0 and §12 | — (blocking reviewer) |

## 14. Open decisions for Alan

1. **§3 hub-and-portal vs. one contiguous world.** Agents assume hub-and-portal.
2. **§11 music.** Original composition is the only lawful route; approve a budget/key for the
   ElevenLabs skill, or we ship procedural chimes.
3. **District order.** Roster assumes Unicornland is district 2 (first after the hub) because
   it is the strongest hook for the audience.
4. **Scope.** Eight districts is a long build. Recommended first slice: **Bubu Town (hub) +
   Unicornland**, end-to-end with stickers, a shop, a job and a map — proving the whole loop
   before widening.

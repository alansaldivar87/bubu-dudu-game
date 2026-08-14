export const meta = {
  name: 'night-shift',
  description: 'One autonomous iteration: land what is green, decide what the game needs next, gate it for a six-year-old, build it, verify it, merge it',
  whenToUse: 'Unattended continuous development of bubu-dudu-game. One call = one feature, designed, built, verified and merged.',
  phases: [
    { title: 'Sweep', detail: 'warden lands anything already green, reports what other sessions hold' },
    { title: 'Design', detail: 'design specialists each propose the next thing to build' },
    { title: 'Gate', detail: 'kids-ux-guardian blocks or picks one, and names its cuts' },
    { title: 'Build', detail: 'implement the winner and prove it against the verification contract' },
    { title: 'Land', detail: 'warden merges only if the integrated result is green' },
  ],
};

// --- inputs -----------------------------------------------------------------
// args: { iteration, repo, worktree, designers: [agentType], avoid: [string] }
const iteration = args?.iteration ?? 1;
const REPO = args?.repo ?? 'C:/Users/Emerald/github/personal/bubu-dudu-game';
const WORKTREE = args?.worktree ?? `${REPO}/.claude/worktrees/night-shift`;
// Clean checkout of origin/main that carries the tooling. The main clone is usually
// stale and dirty (a live session works in it), so the warden must never run there.
const WARDEN_DIR = args?.wardenDir ?? `${REPO}/.claude/worktrees/warden`;
const AVOID = args?.avoid ?? [];
const DESIGNERS = args?.designers ?? ['gamification-designer', 'npc-cast-director', 'venue-shop-designer'];

// The one thing that is not negotiable, restated to every agent in the chain.
const SPIRIT = `
THE SPIRIT (sacred — a proposal that misses this is rejected outright):
Bubu and Dudu are a chubby brown bear and a panda who love each other, snacks, naps and
small kindnesses. Their world is cosy, wordless-cute, gentle and slightly silly. Comfort,
not conflict. Hearts, flowers, food, hugs, tiny daily rituals. Nothing edgy, nothing
scary, nothing competitive-cruel, no scores that shame, no loss that stings. If a feature
would not fit on a sticker of the two of them sharing a cake, it is wrong.

HARD CONSTRAINTS (docs/GAME_DESIGN.md is normative):
- The player is a girl aged 5-9 who already plays Roblox. Icon-first, one short sentence max.
- No free-text chat and no user-generated content, ever.
- The "popular Bubu and Dudu audios" are copyrighted and cannot be used (GAME_DESIGN §11).
- The repo is PRIVATE and stays private. Never publish anything anywhere.
- All gameplay randomness goes through createSeededRandom; Math.random() is banned.
- Every new game state must be reachable via window.__THREE_GAME_TEST_HOOKS__.setState(...).
`;

const PROPOSAL_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'pitch', 'whyNow', 'scope', 'files', 'testState', 'risk'],
  properties: {
    title: { type: 'string', description: 'Short feature name a child would recognise' },
    pitch: { type: 'string', description: '2-3 sentences: what the player sees and does' },
    whyNow: { type: 'string', description: 'Why this is the best next thing given what already exists' },
    scope: {
      type: 'array',
      items: { type: 'string' },
      description: 'Concrete implementation steps, small enough to land in one PR',
    },
    files: { type: 'array', items: { type: 'string' }, description: 'Existing files this touches' },
    testState: { type: 'string', description: 'Name of the __THREE_GAME_TEST_HOOKS__ state that shows it off' },
    risk: { type: 'string', description: 'What could regress' },
  },
};

const GATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['pick', 'verdict', 'requiredChanges', 'rejected'],
  properties: {
    pick: { type: 'string', description: 'title of the winning proposal' },
    verdict: { type: 'string', enum: ['pass', 'pass-with-changes', 'block-all'] },
    requiredChanges: { type: 'array', items: { type: 'string' } },
    rejected: { type: 'array', items: { type: 'string' }, description: 'title: one-line reason' },
  },
};

const LAND_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['landed', 'held', 'mainSha', 'summary'],
  properties: {
    landed: { type: 'array', items: { type: 'string' } },
    held: { type: 'array', items: { type: 'string' } },
    mainSha: { type: 'string' },
    summary: { type: 'string' },
  },
};

// --- 1. sweep ---------------------------------------------------------------
phase('Sweep');
const sweep = await agent(
  `You are the integration warden for ${REPO}. Run your sweep now.

Run everything from ${WARDEN_DIR} — a clean checkout of origin/main that has the tooling.
Do NOT run in ${REPO} itself; a live session has uncommitted work there.

1. cd "${WARDEN_DIR}" && node scripts/pipeline/scan.mjs
2. Land every actionable branch and open PR that passes the gate, following your rules
   exactly (integrate.mjs first, one shell command per call, never touch a dirty checkout,
   never push to main).
3. Report what you landed, what you held and why, and what other sessions are holding.

Other agent sessions are working in this repo RIGHT NOW in their own worktrees. Dirty
checkouts and branches whose commits already landed are not yours to touch. Be conservative:
holding something for one more sweep costs nothing, clobbering a live session costs a night.

STALENESS RULE: a branch whose last commit predates the five most recently merged PRs is
abandoned or superseded, not pending. Report it for Alan and move on — do NOT land it.
Old work that merges cleanly is the most dangerous thing you will see all night, because
it compiles against a tree that no longer exists. Landing tonight is for work written
tonight, plus anything a live session finishes while you watch.`,
  { label: 'warden:sweep', phase: 'Sweep', agentType: 'integration-warden' },
);

// --- 2. design --------------------------------------------------------------
phase('Design');
const avoidText = AVOID.length
  ? `\nALREADY BUILT OR IN FLIGHT — do not propose these again:\n${AVOID.map((a) => `- ${a}`).join('\n')}\n`
  : '';

const proposals = (
  await parallel(
    DESIGNERS.map((designer) => () =>
      agent(
        `Iteration ${iteration} of the night shift on bubu-dudu-game (${REPO}).

Read docs/GAME_DESIGN.md and enough of src/ to know what ALREADY exists, then answer one
question: **what is the single best next thing to build in this game?**

${SPIRIT}${avoidText}
Propose from your own specialism. It must be:
- Small enough that one engineer can land it in one PR tonight (roughly 200-600 lines).
- Visible: a player can SEE the difference within ten seconds of loading the game.
- Buildable with what the repo already has — procedural Three.js geometry, the existing
  rigs, systems and catalogues. No new dependencies, no external assets, no API keys.
- Grounded: name the real files it touches, having actually looked at them.

READ-ONLY. Do not create, edit or delete a single file — not the code, not a spec, not a
design doc, not a scratch note. Your working directory is a checkout another agent session
has uncommitted work in, and a stray file there is somebody's lost night. Everything you
have to say goes in the returned proposal.`,
        { label: `design:${designer}`, phase: 'Design', agentType: designer, schema: PROPOSAL_SCHEMA },
      ),
    ),
  )
).filter(Boolean);

if (!proposals.length) {
  return { iteration, error: 'no design proposals survived', sweep };
}

// --- 3. gate ----------------------------------------------------------------
phase('Gate');
const gate = await agent(
  `Iteration ${iteration}. Three designers each proposed the next feature for bubu-dudu-game.
Review all of them against the 5-9 audience and the safety charter, then pick exactly one
to build tonight.

${SPIRIT}

PROPOSALS:
${JSON.stringify(proposals, null, 2)}

Judge on: can a five-year-old operate it unaided; does it hold the cosy Bubu-and-Dudu
spirit; is it kind (no shame, no loss that stings, no dark pattern); is it genuinely the
best use of one night. Prefer the one that makes the world feel more alive and loved over
the one that adds the most systems.

Return the winner, any changes that are REQUIRED before it is safe to build, and a
one-line reason for each rejection. Use verdict "block-all" only if every proposal fails —
that stops the night, so use it honestly but sparingly.`,
  { label: 'gate:kids-ux', phase: 'Gate', agentType: 'kids-ux-guardian', schema: GATE_SCHEMA },
);

if (!gate || gate.verdict === 'block-all') {
  return { iteration, blocked: true, gate, proposals, sweep };
}

const winner = proposals.find((p) => p.title === gate.pick) ?? proposals[0];

// --- 4. build ---------------------------------------------------------------
phase('Build');
const slug = winner.title
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-|-$/g, '')
  .slice(0, 40);
const branch = `night/${slug}`;

const build = await agent(
  `Build this feature in bubu-dudu-game and prove it works. You are the engineer; the
design is settled, so implement it rather than redesigning it.

FEATURE: ${winner.title}
${winner.pitch}

SCOPE:
${winner.scope.map((s, i) => `${i + 1}. ${s}`).join('\n')}

LIKELY FILES: ${winner.files.join(', ')}
TEST STATE TO ADD: ${winner.testState}
KNOWN RISK: ${winner.risk}

REQUIRED CHANGES from the kids-UX guardian (these are not optional):
${(gate.requiredChanges ?? []).map((c) => `- ${c}`).join('\n') || '- (none)'}

${SPIRIT}

HOW TO WORK — follow exactly:
1. Work ONLY in the night-shift worktree: ${WORKTREE}. Never edit ${REPO} itself; another
   session has uncommitted work there and you would destroy it.
2. In that worktree: git fetch origin, then git checkout -B ${branch} origin/main
3. Read CLAUDE.md first. Obey it — especially: seeded randomness only, a real (never
   no-op) __THREE_GAME_TEST_HOOKS__ state named ${winner.testState}, and keep
   __THREE_GAME_DIAGNOSTICS__ current if you add a system.
4. Implement. Match the surrounding code's style, comment density and naming. Read the
   files you are changing before you change them.
5. Prove it, and do not skip this:
      cd "${WORKTREE}" && node scripts/pipeline/verify.mjs --dir "${WORKTREE}" --label ${slug}
   It must exit 0: build, non-blank canvas at desktop AND mobile, in-budget metrics, zero
   console errors, and the Playwright suite green. Fix what it reports and run it again.
   If you cannot get it green, STOP and report the failure with its output — do not commit
   a red tree, do not delete or weaken tests to make it pass, and do not lower a budget to
   fit your change.
6. Commit on ${branch} with a message in this repo's voice: a concrete sentence about
   what changed, no "feat:" prefix, no emoji. Do NOT push and do NOT open a PR — the
   warden does that after re-verifying against main.

Report: what you built, the verify.mjs verdict, the branch name and the commit SHA.`,
  { label: `build:${slug}`, phase: 'Build', agentType: 'general-purpose' },
);

// --- 5. land ----------------------------------------------------------------
phase('Land');
const land = await agent(
  `You are the integration warden. The night-shift engineer just finished "${winner.title}"
on branch ${branch} in ${WORKTREE}.

Engineer's report:
${build ?? '(the engineer returned nothing — treat the branch as unproven)'}

Do your job on that branch, running from ${WARDEN_DIR} (never from ${REPO}):
1. cd "${WARDEN_DIR}" && node scripts/pipeline/integrate.mjs --branch ${branch} --json artifacts/warden-${slug}.json
   (this merges origin/main in and re-runs the whole gate on the result)
2. If and only if it exits 0, land it: push the branch, open the PR with a real title and
   a body that says what a player will notice, then squash-merge and delete the branch.
   One shell command per call. Use GH_TOKEN=$(gh auth token --user alansaldivar87) per
   command; never gh auth switch. Run the merge from OUTSIDE any checkout with
   --repo alansaldivar87/bubu-dudu-game (see your agent brief — inside a checkout it
   fails after the merge already succeeded, and retrying reports a false failure).
3. If it fails, do not fix it and do not merge it. Report the failing stage and the tail
   of its output so the next iteration can pick it up.

Then report the state of origin/main.`,
  { label: `warden:land:${slug}`, phase: 'Land', agentType: 'integration-warden', schema: LAND_SCHEMA },
);

return {
  iteration,
  sweep,
  chosen: winner.title,
  branch,
  rejected: gate.rejected,
  requiredChanges: gate.requiredChanges,
  build,
  land,
};

# The night shift — autonomous design → build → verify → merge

This is the machine that works on the game while nobody is watching. One iteration =
one feature: the design specialists say what the game needs next, the kids-UX guardian
picks and gates it, an engineer builds it, and the integration warden merges it **only**
if the integrated result passes the verification contract in [CLAUDE.md](../CLAUDE.md).

It exists because the repo is worked by many agent sessions in parallel. The danger is
never "no work gets done" — it is two individually-correct changes that regress together,
or an agent clobbering a checkout somebody else is mid-thought in.

## The pieces

| Piece | What it is |
| --- | --- |
| [scripts/pipeline/scan.mjs](../scripts/pipeline/scan.mjs) | Read-only survey: open PRs, branches genuinely ahead of `origin/main`, worktrees and their dirty state |
| [scripts/pipeline/verify.mjs](../scripts/pipeline/verify.mjs) | The gate. Build → dev server on a free port → canvas at desktop + mobile → Playwright. JSON verdict, exit 0 only if all green |
| [scripts/pipeline/integrate.mjs](../scripts/pipeline/integrate.mjs) | Merges `origin/main` into a candidate and runs the gate on the **result**. Never pushes |
| [.claude/agents/integration-warden.md](../.claude/agents/integration-warden.md) | The only role allowed to merge. Blocks on red, holds on dirty, never touches another agent's branch |
| [.claude/workflows/night-shift.js](../.claude/workflows/night-shift.js) | One full iteration, as a workflow |

## Running one iteration

```bash
node scripts/pipeline/scan.mjs
```

Then invoke the `night-shift` workflow with the iteration number and a list of things
already built, so it doesn't re-propose them. It runs five phases: Sweep → Design →
Gate → Build → Land.

## The rules that keep it safe

**Verification is the only currency.** Nothing merges because it looks right. The gate
runs `npm run build`, then a dev server on a free port in the 5200s (never 5188/5189 —
parallel sessions hold those, and a suite pointed at another checkout is green about the
wrong code), then the canvas inspector at both viewports, then Playwright. The inspector's
exit code already covers blank canvas, console errors, page errors and a half-streamed
world, so those are gate failures for free.

**The candidate is verified after main is merged into it, not before.** A branch that
was green in isolation says nothing about the tree it is about to land on.

**Dirty checkouts are sacred.** Uncommitted files mean a live session. The pipeline
reports them and moves on — it does not stash, reset, clean or commit another agent's
work, and it does not delete or force-push another agent's branch.

**Squash-merged branches stay "ahead" forever.** Commit count alone would resurrect
landed work, so actionability is decided by `git cherry origin/main <branch>` — all `-`
means the patch is already upstream and the branch is spent.

**Pushing stays in the open.** The scripts never push, open a PR or merge from inside
node. Alan's `block-push-to-main` and `git-account-guard` PreToolUse hooks only see shell
commands, so those steps stay explicit shell calls the hooks can inspect. A script that
pushed from inside node would slip past both. That hook also blocks the *entire* chained
command, so never chain a commit onto a push — the commit dies with it.

**Merge from outside the repo.** `gh pr merge --delete-branch` run inside any checkout
tries to switch the local clone to `main` and dies with `'main' is already used by
worktree at ...` — the main clone holds `main` permanently. It fails *after* the
server-side merge succeeds, so the error is a lie about the outcome. Always merge from a
directory outside the repo with `--repo alansaldivar87/bubu-dudu-game`, and on that error
check `gh pr view <N> --json state` rather than retrying.

**`gh` account.** The machine default is `cgc-church`, which cannot see this private repo.
Pass `GH_TOKEN=$(gh auth token --user alansaldivar87)` per command rather than
`gh auth switch`, which is global and would yank the account out from under every other
session on the machine.

## The spirit clause

Every design prompt in the workflow carries the same non-negotiable paragraph: Bubu and
Dudu's world is cosy, wordless-cute, gentle and slightly silly — comfort, not conflict.
If a feature would not fit on a sticker of the two of them sharing a cake, it is wrong.
That, plus [docs/GAME_DESIGN.md](GAME_DESIGN.md)'s hard constraints (a 5–9-year-old
player, no free-text chat or UGC ever, no copyrighted Bubu & Dudu audio, seeded
randomness only, a real test-hook state for every new game state), is restated to the
designers, the guardian and the engineer, because a chain of agents drifts otherwise.

The repo stays private. Nothing in this pipeline publishes anything anywhere.

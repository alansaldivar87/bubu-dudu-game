#!/usr/bin/env node
/**
 * Prepare an integration candidate and prove it is green — the anti-regression
 * half of the warden's job.
 *
 *   node scripts/pipeline/integrate.mjs --branch <name> [--dir <checkout>] [--json <file>]
 *
 * What it does:
 *   1. fetch origin
 *   2. merge origin/main INTO the candidate (in its own checkout, never the main
 *      clone) — a branch that was green in isolation is not evidence about the
 *      tree it is about to land on
 *   3. npm install if that checkout has no node_modules (fresh worktrees don't)
 *   4. run the full verification gate there (scripts/pipeline/verify.mjs)
 *
 * What it deliberately does NOT do: push, open a PR, or merge. Those stay as
 * explicit shell commands run by the agent so Alan's block-push-to-main and
 * git-account-guard hooks can inspect them. A script that pushed from inside
 * node would slip past both, and the whole point of the guard is that nothing
 * reaches a remote unseen.
 *
 * Exit 0 = candidate is mergeable and green. Exit 1 = do not merge; the JSON
 * says which step failed and shows the tail of its output.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const IS_WINDOWS = process.platform === 'win32';
const REPO = process.cwd();

function parseArgs(argv) {
  const args = { branch: null, dir: null, json: null, skipTests: false };
  for (let i = 0; i < argv.length; i += 1) {
    const v = argv[i];
    if (v === '--branch') args.branch = argv[++i];
    else if (v === '--dir') args.dir = path.resolve(argv[++i]);
    else if (v === '--json') args.json = argv[++i];
    else if (v === '--skip-tests') args.skipTests = true;
    else throw new Error(`Unknown argument: ${v}`);
  }
  if (!args.branch) throw new Error('--branch is required');
  return args;
}

function sh(cmd, argv, cwd = REPO, timeout = 20 * 60_000) {
  const res = spawnSync(cmd, argv, {
    cwd,
    encoding: 'utf8',
    shell: IS_WINDOWS,
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    ok: res.status === 0,
    code: res.status,
    stdout: (res.stdout ?? '').trim(),
    stderr: (res.stderr ?? '').trim(),
  };
}

function fail(stage, detail, extra = {}) {
  const verdict = { branch: args.branch, pass: false, stage, detail, ...extra };
  emit(verdict);
  process.exit(1);
}

function emit(verdict) {
  const out = JSON.stringify(verdict, null, 2);
  if (args.json) writeFileSync(args.json, out);
  console.log(out);
}

const args = parseArgs(process.argv.slice(2));

sh('git', ['fetch', 'origin', '--quiet']);

// Where does this candidate live? Prefer an existing worktree for the branch —
// it already has node_modules and the agent's context.
let dir = args.dir;
if (!dir) {
  const listing = sh('git', ['worktree', 'list', '--porcelain']).stdout;
  for (const block of listing.split(/\r?\n\r?\n/)) {
    const wtDir = /^worktree (.+)$/m.exec(block)?.[1];
    const wtBranch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (wtBranch === args.branch && wtDir) dir = path.resolve(wtDir);
  }
}
if (!dir) {
  dir = path.join(REPO, '.claude', 'worktrees', `integrate-${args.branch.replace(/[^\w.-]/g, '-')}`);
  if (!existsSync(dir)) {
    const add = sh('git', ['worktree', 'add', dir, args.branch]);
    if (!add.ok) fail('worktree', `${add.stdout}\n${add.stderr}`);
  }
}

// A dirty candidate checkout is somebody's work in progress. Merging into it
// would mix uncommitted edits into the verification and possibly destroy them.
const status = sh('git', ['status', '--porcelain'], dir);
if (status.stdout) {
  fail('dirty-checkout', `${dir} has uncommitted changes; refusing to touch it`, {
    dir,
    dirtyFiles: status.stdout.split(/\r?\n/).length,
  });
}

// Merge main in. Conflicts are a human-shaped problem: report and abort clean.
const merge = sh('git', ['merge', '--no-edit', 'origin/main'], dir);
if (!merge.ok) {
  const conflicts = sh('git', ['diff', '--name-only', '--diff-filter=U'], dir).stdout;
  sh('git', ['merge', '--abort'], dir);
  fail('merge-conflict', merge.stdout || merge.stderr, { dir, conflicts: conflicts.split(/\r?\n/).filter(Boolean) });
}

if (!existsSync(path.join(dir, 'node_modules'))) {
  const install = sh('npm', ['install', '--no-audit', '--no-fund'], dir, 20 * 60_000);
  if (!install.ok) fail('npm-install', `${install.stdout}\n${install.stderr}`.slice(-4000), { dir });
}

const verifyArgs = [
  path.join(REPO, 'scripts', 'pipeline', 'verify.mjs'),
  '--dir',
  dir,
  '--label',
  args.branch.replace(/[^\w.-]/g, '-'),
];
if (args.skipTests) verifyArgs.push('--skip-tests');

const verify = sh('node', verifyArgs, dir, 45 * 60_000);
let report = null;
try {
  report = JSON.parse(verify.stdout.slice(verify.stdout.indexOf('{')));
} catch {
  /* keep raw */
}

const verdict = {
  branch: args.branch,
  dir,
  pass: verify.ok,
  stage: verify.ok ? 'verified' : 'verify',
  mergedMain: sh('git', ['rev-parse', '--short', 'origin/main']).stdout,
  verification: report ?? { raw: `${verify.stdout}\n${verify.stderr}`.slice(-4000) },
  // Deliberately printed, not executed — see the header.
  nextCommands: verify.ok
    ? [
        `git -C "${dir}" push origin ${args.branch}`,
        `gh pr create --head ${args.branch} --base main --fill`,
        `gh pr merge --squash --delete-branch`,
      ]
    : [],
};
emit(verdict);
process.exit(verify.ok ? 0 : 1);

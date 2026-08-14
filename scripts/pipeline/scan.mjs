#!/usr/bin/env node
/**
 * Survey what the other agent sessions are doing.
 *
 *   node scripts/pipeline/scan.mjs [--json <file>]
 *
 * Reports, as JSON:
 *   - open PRs (number, branch, mergeStateStatus, draft, check rollup)
 *   - every local branch ahead of origin/main, and whether its content is
 *     already IN origin/main (squash-merged branches stay "ahead" by commit
 *     count forever — counting commits alone would resurrect merged work)
 *   - worktrees, with dirty/clean state, so a checkout somebody is actively
 *     editing is never mistaken for abandoned work
 *   - whether origin/main moved since the local main
 *
 * Read-only. Nothing here pushes, merges or deletes.
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const IS_WINDOWS = process.platform === 'win32';
const REPO = process.cwd();

function git(...argv) {
  const res = spawnSync('git', argv, { cwd: REPO, encoding: 'utf8', shell: IS_WINDOWS });
  return (res.stdout ?? '').trim();
}

/** The personal account owns this repo; cgc-church is the machine default and cannot see it. */
function ghToken() {
  const res = spawnSync('gh', ['auth', 'token', '--user', 'alansaldivar87'], {
    encoding: 'utf8',
    shell: IS_WINDOWS,
  });
  return (res.stdout ?? '').trim();
}

function gh(...argv) {
  const res = spawnSync('gh', argv, {
    cwd: REPO,
    encoding: 'utf8',
    shell: IS_WINDOWS,
    env: { ...process.env, GH_TOKEN: ghToken() },
  });
  return { ok: res.status === 0, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() };
}

function openPrs() {
  const res = gh(
    'pr',
    'list',
    '--state',
    'open',
    '--json',
    'number,title,headRefName,mergeStateStatus,isDraft,updatedAt,statusCheckRollup',
  );
  if (!res.ok) return { error: res.err };
  try {
    return JSON.parse(res.out || '[]');
  } catch {
    return { error: 'unparseable gh output' };
  }
}

function branches() {
  git('fetch', 'origin', '--quiet');
  const names = git('for-each-ref', '--format=%(refname:short)', 'refs/heads/')
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((n) => n !== 'main');

  return names.map((name) => {
    const ahead = Number(git('rev-list', '--count', `origin/main..${name}`) || 0);
    const behind = Number(git('rev-list', '--count', `${name}..origin/main`) || 0);
    // `git cherry` marks a commit '-' when an equivalent patch is already
    // upstream. All-'-' means the work landed (squash merge) and the branch is
    // spent, however far "ahead" it looks.
    const cherry = ahead
      ? git('cherry', 'origin/main', name)
          .split(/\r?\n/)
          .filter(Boolean)
      : [];
    const unlanded = cherry.filter((l) => l.startsWith('+')).length;
    return {
      name,
      ahead,
      behind,
      unlandedCommits: unlanded,
      // The only branches worth a warden's attention.
      actionable: ahead > 0 && unlanded > 0,
      // %n rather than a space: under shell:true on Windows a format string
      // containing a space is re-split into two arguments and git prints nothing.
      lastCommit: git('log', '-1', '--format=%ci%n%s', name).replace(/\r?\n/, ' '),
    };
  });
}

function worktrees() {
  const blocks = git('worktree', 'list', '--porcelain').split(/\r?\n\r?\n/);
  return blocks
    .map((b) => {
      const dir = /^worktree (.+)$/m.exec(b)?.[1];
      const branch = /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] ?? '(detached)';
      if (!dir) return null;
      const status = spawnSync('git', ['status', '--porcelain'], {
        cwd: dir,
        encoding: 'utf8',
        shell: IS_WINDOWS,
      });
      const dirtyFiles = (status.stdout ?? '').split(/\r?\n/).filter(Boolean).length;
      return { dir, branch, dirtyFiles, dirty: dirtyFiles > 0 };
    })
    .filter(Boolean);
}

const report = {
  generatedFrom: REPO,
  localMain: git('rev-parse', '--short', 'main'),
  originMain: git('rev-parse', '--short', 'origin/main'),
  localMainBehind: Number(git('rev-list', '--count', 'main..origin/main') || 0),
  openPrs: openPrs(),
  branches: branches(),
  worktrees: worktrees(),
};
report.busy =
  (Array.isArray(report.openPrs) ? report.openPrs.length : 0) +
  report.branches.filter((b) => b.actionable).length +
  report.worktrees.filter((w) => w.dirty).length;

const out = JSON.stringify(report, null, 2);
const jsonFlag = process.argv.indexOf('--json');
if (jsonFlag > -1 && process.argv[jsonFlag + 1]) writeFileSync(process.argv[jsonFlag + 1], out);
console.log(out);

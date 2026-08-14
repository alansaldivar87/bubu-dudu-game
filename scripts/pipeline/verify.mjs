#!/usr/bin/env node
/**
 * The verification contract (CLAUDE.md) as one runnable gate.
 *
 *   node scripts/pipeline/verify.mjs [--dir <checkout>] [--port <n>] [--json <file>]
 *                                    [--skip-tests] [--state <name>] [--seed <n>]
 *
 * Runs, in order:
 *   1. npm run build            — tsc + vite build, zero TS errors
 *   2. dev server on a FREE port (never 5188/5189 — parallel sessions hold those,
 *      and verifying against another checkout is how a green run measures the
 *      wrong code; see the port note in playwright.config.ts)
 *   3. inspect:canvas desktop   — non-blank canvas, in-budget metrics, and the
 *      inspector's own exit code covers console errors + page errors + world.ready
 *   4. inspect:canvas mobile
 *   5. playwright suite retargeted at the same server via BUBU_BASE_URL
 *
 * Prints a JSON verdict on stdout and exits 0 only if every step passed. This is
 * the single thing the integration warden is allowed to trust: nothing merges on
 * the strength of the code alone.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const IS_WINDOWS = process.platform === 'win32';

function parseArgs(argv) {
  const args = {
    dir: process.cwd(),
    port: 0,
    json: null,
    skipTests: false,
    state: null,
    seed: undefined,
    label: 'verify',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const v = argv[i];
    if (v === '--dir') args.dir = path.resolve(argv[++i]);
    else if (v === '--port') args.port = Number(argv[++i]);
    else if (v === '--json') args.json = argv[++i];
    else if (v === '--skip-tests') args.skipTests = true;
    else if (v === '--state') args.state = argv[++i];
    else if (v === '--seed') args.seed = Number(argv[++i]);
    else if (v === '--label') args.label = argv[++i];
    else if (v === '-h' || v === '--help') {
      console.log('Usage: verify.mjs [--dir D] [--port N] [--json F] [--skip-tests]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${v}`);
  }
  return args;
}

/** 5188/5189/5190 belong to interactive sessions. The night shift starts at 5200. */
function findFreePort(start = 5200, end = 5260) {
  return new Promise((resolve, reject) => {
    let port = start;
    const attempt = () => {
      if (port > end) return reject(new Error(`no free port in ${start}-${end}`));
      const srv = createServer();
      srv.once('error', () => {
        port += 1;
        attempt();
      });
      srv.once('listening', () => srv.close(() => resolve(port)));
      srv.listen(port, '127.0.0.1');
    };
    attempt();
  });
}

function run(cmd, argv, opts = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, argv, {
    cwd: opts.cwd,
    env: { ...process.env, ...opts.env },
    encoding: 'utf8',
    shell: IS_WINDOWS,
    maxBuffer: 64 * 1024 * 1024,
    timeout: opts.timeout ?? 15 * 60_000,
  });
  return {
    ok: res.status === 0,
    code: res.status,
    ms: Date.now() - started,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

/** Last N lines of combined output — enough for an agent to act on, small enough to quote. */
function tail(step, n = 40) {
  return `${step.stdout}\n${step.stderr}`
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-n)
    .join('\n');
}

async function waitForServer(url, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
      if (res.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WINDOWS) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: true });
  else child.kill('SIGTERM');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const port = args.port || (await findFreePort());
  const url = `http://127.0.0.1:${port}`;
  const steps = [];
  let server = null;

  const record = (name, result, extra = {}) => {
    steps.push({ name, ok: result.ok, ms: result.ms, detail: result.ok ? '' : tail(result), ...extra });
    return result.ok;
  };

  try {
    // 1. Build — a type error is a hard stop; nothing downstream is meaningful.
    if (!record('build', run('npm', ['run', 'build'], { cwd: args.dir }))) return finish();

    // 2. Dev server for this checkout, on a port nobody else holds.
    server = spawn('npm', ['run', 'dev', '--', '--port', String(port), '--strictPort'], {
      cwd: args.dir,
      env: process.env,
      shell: IS_WINDOWS,
      stdio: 'ignore',
      detached: !IS_WINDOWS,
    });
    const up = await waitForServer(url);
    steps.push({ name: 'dev-server', ok: up, ms: 0, detail: up ? '' : `server never answered on ${url}` });
    if (!up) return finish();

    // 3/4. Canvas at both viewports. Exit code covers blank canvas, console
    // errors, page errors and a half-streamed world.
    const inspectorArgs = (mobile) => {
      const a = ['scripts/inspect-threejs-canvas.mjs', '--url', url, '--freeze', '--out', `artifacts/night-shift/${args.label}`];
      if (mobile) a.push('--mobile');
      if (args.state) a.push('--state', args.state);
      if (args.seed !== undefined) a.push('--seed', String(args.seed));
      return a;
    };
    const desktop = run('node', inspectorArgs(false), { cwd: args.dir, timeout: 5 * 60_000 });
    record('canvas-desktop', desktop, { report: safeJson(desktop.stdout) });
    const mobile = run('node', inspectorArgs(true), { cwd: args.dir, timeout: 5 * 60_000 });
    record('canvas-mobile', mobile, { report: safeJson(mobile.stdout) });

    // 5. Suite, pointed at the same server (reuseExistingServer keeps it from racing).
    if (!args.skipTests) {
      record(
        'playwright',
        run('npx', ['playwright', 'test'], {
          cwd: args.dir,
          env: { BUBU_BASE_URL: url },
          timeout: 20 * 60_000,
        }),
      );
    }
  } finally {
    killTree(server);
  }

  return finish();

  function finish() {
    // process.exit() below skips the `finally`, so the server has to die here or
    // a failed run leaks a vite process holding a port for the rest of the night.
    killTree(server);
    const verdict = {
      label: args.label,
      dir: args.dir,
      url,
      pass: steps.length > 0 && steps.every((s) => s.ok),
      failed: steps.filter((s) => !s.ok).map((s) => s.name),
      steps,
    };
    const out = JSON.stringify(verdict, null, 2);
    if (args.json) writeFileSync(args.json, out);
    console.log(out);
    process.exit(verdict.pass ? 0 : 1);
  }
}

function safeJson(text) {
  try {
    const start = text.indexOf('{');
    return start < 0 ? null : JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

main().catch((error) => {
  console.log(JSON.stringify({ pass: false, error: String(error?.stack ?? error) }, null, 2));
  process.exit(1);
});

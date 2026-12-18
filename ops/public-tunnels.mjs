// Puts this machine's Blitz on the internet for a website hosted on Vercel: the screens run on Vercel, everything
// else (engine, MCP, Fiber nodes, the watcher door) keeps running here.
//
// It opens four Cloudflare quick tunnels (free, no account; cloudflared must be installed) to the parts a visitor
// needs, then points everything at them:
//   engine  8460  the API. Vercel passes every /api call to it (ENGINE_URL)
//   mcp     8451  the hosted MCP server, for AI apps (MCP_URL)
//   hub     8428  our Fiber node's websocket: each browser wallet opens its pay line through it (wss)
//   door    8439  the safety watcher door the browser wallets use (wss)
// Then it saves the hub and door addresses (ops/.env) and the site's address (SITE_URL), restarts the engine so it
// hands out the new addresses, sets ENGINE_URL, MCP_URL and ENGINE_PROXY_SECRET on the Vercel project and rebuilds
// the live site.
//
// A quick tunnel's address changes every time it starts. Run this again after a restart or sleep of this machine:
// it reuses tunnels that still run and only updates Vercel when an address changed.
//
//   node public-tunnels.mjs --site https://blitz-xyz.vercel.app [--project blitz] [--no-vercel]
//   node public-tunnels.mjs --off        stop the tunnels (the site on Vercel then cannot reach this machine)
//
// Safety: only these four ports are reachable. Fiber RPC ports (which can move money) stay on 127.0.0.1. The engine
// still checks keys, passwords and judge codes itself; anyone can reach it straight through its tunnel, as they could
// through the site.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DOOR_PORT, NODES, nodesDir, opsDir, opsEnvFile, engineEnvFile, repoRoot } from './lib/paths.mjs';
import { readEnv, upsertEnv } from './lib/env.mjs';
import { ownedPid, startDetached, stopOwned } from './lib/proc.mjs';
import { sleep } from './lib/rpc.mjs';

const TUNNELS = {
  engine: 8460,
  mcp: 8451,
  hub: NODES.hub.p2pPort,
  door: DOOR_PORT,
};

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const say = (s) => console.log(s);
const pidFileOf = (name) => path.join(nodesDir, `tunnel-${name}.pid`);
const logFileOf = (name) => path.join(nodesDir, `tunnel-${name}.log`);
const urlFileOf = (name) => path.join(nodesDir, `tunnel-${name}.url`);

/** cloudflared on PATH, or where public-tunnels' own download put it (Windows: %LOCALAPPDATA%\cloudflared). */
function findCloudflared() {
  const candidates = [process.env.CLOUDFLARED];
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'cloudflared', 'cloudflared.exe'));
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['cloudflared'], { encoding: 'utf8' });
  const found = r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
  if (found) return found;
  throw new Error('cloudflared was not found. Install it: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
}

/** The https://<name>.trycloudflare.com address a quick tunnel printed, read from its log (only lines after `from`). */
function urlInLog(logFile, from) {
  if (!fs.existsSync(logFile)) return null;
  const text = fs.readFileSync(logFile, 'utf8').slice(from);
  const all = [...text.matchAll(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g)].map((m) => m[0]);
  return all.at(-1) ?? null;
}

/** A tunnel's address, starting the tunnel if it is not running. */
async function tunnel(exe, name, port) {
  const pidFile = pidFileOf(name);
  const urlFile = urlFileOf(name);
  if (ownedPid(pidFile) && fs.existsSync(urlFile)) {
    const url = fs.readFileSync(urlFile, 'utf8').trim();
    say(`  ${name}: already open at ${url}`);
    return { url, fresh: false };
  }
  const logFile = logFileOf(name);
  const from = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  const pid = await startDetached({
    exe,
    args: ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`],
    cwd: nodesDir,
    env: process.env,
    logFile,
    pidFile,
    what: `tunnel ${name}`,
  });
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(1000)) {
    const url = urlInLog(logFile, from);
    if (url) {
      fs.writeFileSync(urlFile, `${url}\n`);
      say(`  ${name}: opened at ${url} (PID ${pid})`);
      return { url, fresh: true };
    }
  }
  await stopOwned(pidFile);
  throw new Error(`tunnel ${name} gave no address within 60 s. Look at ${logFile}`);
}

/** Waits until a public address answers, so nothing is pointed at a tunnel Cloudflare has not finished setting up. */
async function reachable(url, seconds = 90) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(2000)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (res.status < 500) return true;
    } catch { /* DNS for a new name can take a little while */ }
  }
  return false;
}

function vercel(args, input) {
  // Windows runs vercel.cmd through cmd.exe, which would split an address at '&': every argument is quoted there.
  const win = process.platform === 'win32';
  const r = spawnSync('vercel', win ? args.map((a) => `"${a}"`) : args, { cwd: repoRoot, input, encoding: 'utf8', shell: win, env: process.env });
  if (r.status !== 0) throw new Error(`vercel ${args[0]} ${args[1] ?? ''} failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return r.stdout + r.stderr;
}

async function stopAll() {
  for (const name of Object.keys(TUNNELS)) {
    const r = await stopOwned(pidFileOf(name));
    fs.rmSync(urlFileOf(name), { force: true });
    say(`  ${name}: ${r.stopped ? 'stopped' : r.reason}`);
  }
}

if (process.argv.includes('--off')) {
  await stopAll();
  process.exit(0);
}

const ops = readEnv(opsEnvFile);
const site = (arg('--site') || ops.PUBLIC_SITE_URL || '').replace(/\/$/, '');
if (!/^https:\/\/[a-z0-9.-]+$/i.test(site)) throw new Error('Give the site address: --site https://<project>.vercel.app');
const project = arg('--project') || ops.VERCEL_PROJECT || 'blitz';
const withVercel = !process.argv.includes('--no-vercel');

say('1. Tunnels');
const exe = findCloudflared();
const open = {};
for (const [name, port] of Object.entries(TUNNELS)) open[name] = await tunnel(exe, name, port);
const host = (u) => new URL(u).host;

say('2. Waiting for the new addresses to answer');
if (!(await reachable(`${open.engine.url}/api/health`))) throw new Error(`the engine does not answer at ${open.engine.url}/api/health`);
say('  engine answers');

say('3. Settings on this machine');
const before = readEnv(opsEnvFile);
const want = {
  HUB_DOMAIN: host(open.hub.url),
  WATCH_DOOR_PUBLIC_URL: `wss://${host(open.door.url)}`,
  PUBLIC_SITE_URL: site,
  VERCEL_PROJECT: project,
};
const changed = Object.entries(want).some(([k, v]) => before[k] !== v);
upsertEnv(opsEnvFile, want);
// write-env turns HUB_DOMAIN into the hub address browsers dial (/dns4/<name>/tcp/443/wss/p2p/<id>) and stores
// SITE_URL (from BLITZ_APP_URL) for invite links and alerts.
const env = { ...process.env, BLITZ_APP_URL: site };
const w = spawnSync(process.execPath, ['-e', "import('./write-env.mjs').then((m) => m.writeEnvAndState({ log: () => {} }))"], { cwd: opsDir, env, stdio: 'inherit' });
if (w.status !== 0) throw new Error('writing the settings failed (see above)');
const engineEnv = readEnv(engineEnvFile);
say(`  hub for browsers: ${engineEnv.HUB_WS_ADDR}`);
say(`  watcher door: ${engineEnv.WATCH_DOOR_URL}`);

if (changed) {
  say('4. Restarting the engine so it hands out the new addresses');
  const r = await stopOwned(path.join(nodesDir, 'run-engine.pid'));
  if (!r.stopped) say(`  engine was ${r.reason}`);
  const run = spawnSync(process.execPath, ['run-all.mjs'], { cwd: opsDir, env, stdio: 'inherit' });
  if (run.status !== 0) throw new Error('run-all.mjs reported a problem (see above)');
} else {
  say('4. Addresses unchanged: the engine keeps running');
}

if (withVercel) {
  say(`5. Vercel project ${project}`);
  const secret = engineEnv.ENGINE_PROXY_SECRET;
  if (!secret) throw new Error('engine/.env has no ENGINE_PROXY_SECRET: run node write-env.mjs once');
  // NEXT_PUBLIC_PAY_COIN: the browser wallet's token list is built from it. Without it a wallet refuses a pay line
  // in the token ("Invalid UDT type script") and no worker can be paid.
  const coin = readEnv(path.join(repoRoot, 'app', '.env.local')).NEXT_PUBLIC_PAY_COIN || engineEnv.PAY_COIN;
  if (!coin) throw new Error('no pay coin found in app/.env.local: run node write-env.mjs once');
  const vars = { ENGINE_URL: open.engine.url, MCP_URL: open.mcp.url, ENGINE_PROXY_SECRET: secret, NEXT_PUBLIC_PAY_COIN: coin };
  const previous = readEnv(opsEnvFile).VERCEL_SYNCED;
  // What was last sent, as a hash (the secret is not written down a second time).
  const synced = crypto.createHash('sha256').update(JSON.stringify(vars)).digest('hex').slice(0, 16);
  for (const [k, v] of Object.entries(vars)) {
    // The value goes in on stdin, never on the command line (where other programs on this machine could read it).
    vercel(['env', 'add', k, 'production', '--force', '--yes', '--project', project, ...(k === 'ENGINE_PROXY_SECRET' ? ['--sensitive'] : [])], v);
    say(`  ${k} set`);
  }
  upsertEnv(opsEnvFile, { VERCEL_SYNCED: synced });
  // Settings are read when the site is built, so a change of any of them needs a rebuild.
  if (changed || previous !== synced || process.argv.includes('--rebuild')) {
    // The addresses are read when the site is built (next.config.mjs rewrites), so the live site is rebuilt.
    // Rebuilt from its GitHub source, never uploaded from this folder: this folder holds node keys and .env files.
    const list = vercel(['api', `/v6/deployments?projectId=${encodeURIComponent(project)}&target=production&state=READY&limit=1`]);
    const last = list.match(/"uid"\s*:\s*"(dpl_[A-Za-z0-9]+)"/)?.[1];
    if (!last) {
      say('  no live build yet: push to GitHub main and Vercel builds it with these settings');
    } else {
      say('  rebuilding the live site from GitHub (a few minutes)');
      vercel(['redeploy', last, '--target', 'production']);
      say('  done');
    }
  }
}

say('');
say(`Site: ${site}`);
say('Keep this machine on and awake: the site needs the engine, the nodes and these tunnels.');

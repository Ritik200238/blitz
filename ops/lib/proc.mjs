// Starting and stopping background programs safely.
// Rule: we only ever stop a process we started ourselves. A PID alone is not proof
// (the OS reuses PIDs), so the PID file also stores the program path and the exact
// start time, and both must still match before we touch the process.
import fs from 'node:fs';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { readJson, writeJson } from './env.mjs';
import { sleep } from './rpc.mjs';

/** { exe, started } for a live PID, or null when no such process exists. */
export function procIdentity(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (process.platform === 'win32') {
    const script = `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.Path; $p.StartTime.ToFileTimeUtc() }; exit 0`;
    // A PowerShell that fails or hangs (this PC runs low on memory) is NOT the same as "no such process": answering
    // null then would delete the PID file of a live program and a second copy would be started. Try twice, then stop loudly.
    let r;
    for (let i = 0; i < 2; i++) {
      r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
      if (!r.error && r.status === 0) break;
    }
    if (r.error || r.status !== 0) throw new Error(`could not check process ${pid} (PowerShell failed or took too long): ${r.error?.message ?? `exit ${r.status}`}`);
    const [exe, started] = (r.stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return exe && started ? { exe, started } : null;
  }
  if (process.platform === 'linux') {
    try {
      const exe = fs.readlinkSync(`/proc/${pid}/exe`);
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      // Field 22 (start time in clock ticks since boot). The name in field 2 may hold spaces, so count from the last ')'.
      const started = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return { exe, started };
    } catch {
      return null;
    }
  }
  // macOS and other Unix: ps gives the start time and the command path.
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'lstart=,comm='], { encoding: 'utf8' });
  const line = (r.stdout ?? '').trim();
  if (r.status !== 0 || !line) return null;
  return { exe: line.slice(24).trim(), started: line.slice(0, 24).trim() };
}

const sameExe = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The PID in a PID file, but only if that exact process (same program, same start time) is still alive. */
export function ownedPid(pidFile) {
  const saved = readJson(pidFile);
  if (!saved?.pid) return null;
  const now = procIdentity(saved.pid);
  if (!now || !sameExe(now.exe, saved.exe) || now.started !== saved.started) return null;
  return saved.pid;
}

/**
 * Start a program that keeps running after this script exits. Output goes to a log file.
 * Writes the PID file. `env` is passed to the program only; it is never logged.
 */
export async function startDetached({ exe, args, cwd, env, logFile, pidFile, what }) {
  const out = fs.openSync(logFile, 'a');
  const child = spawn(exe, args, { cwd, env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
  fs.closeSync(out);
  // A program that dies at once (bad config, wrong password) must not leave a PID file behind.
  await sleep(700);
  const id = procIdentity(child.pid);
  if (!id) throw new Error(`${what} stopped right after starting. Look at the end of ${logFile}`);
  writeJson(pidFile, { pid: child.pid, exe: id.exe, started: id.started, startedAt: new Date().toISOString(), what });
  return child.pid;
}

/**
 * Stop the process named in a PID file, if (and only if) we started it.
 * Linux/macOS: asks politely first (SIGTERM, the same as Ctrl+C for fnn), then forces after `graceMs`.
 * Windows: a background program has no console to receive Ctrl+C, so it is ended directly.
 * fnn's database survives this (our spike tests stopped nodes the same way), but an
 * in-flight payment may need the peers to reconnect afterwards.
 */
export async function stopOwned(pidFile, { graceMs = 15_000 } = {}) {
  const pid = ownedPid(pidFile);
  if (!pid) {
    const stale = fs.existsSync(pidFile);
    if (stale) fs.rmSync(pidFile, { force: true });
    return { stopped: false, reason: stale ? 'not running (old PID file removed)' : 'not running (no PID file)' };
  }
  try {
    process.kill(pid, process.platform === 'win32' ? undefined : 'SIGTERM');
  } catch (e) {
    return { stopped: false, pid, reason: `could not signal: ${e.message}` };
  }
  const t0 = Date.now();
  let forced = false;
  while (procIdentity(pid)) {
    if (!forced && Date.now() - t0 > graceMs && process.platform !== 'win32') {
      forced = true;
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    if (Date.now() - t0 > graceMs + 15_000) return { stopped: false, pid, reason: 'still running after waiting' };
    await sleep(300);
  }
  fs.rmSync(pidFile, { force: true });
  return { stopped: true, pid, forced };
}

/** True when something already listens on 127.0.0.1:port. */
export function portInUse(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (used) => { socket.destroy(); resolve(used); };
    socket.setTimeout(1500, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

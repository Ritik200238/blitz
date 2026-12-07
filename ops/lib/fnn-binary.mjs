// Gets the Fiber node program (fnn v0.10.1) into ops/bin.
// Order: keep what is there -> copy the one our spike already downloaded -> download the
// official release file, check its SHA-256, unpack it.
// The download and unpack use only Node (no `tar` program), because GNU tar under Git Bash
// reads "C:\..." as a remote host and fails. That is why the fiber-pay installer fails there.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { binDir, fnnExe, repoRoot, FNN_VERSION } from './paths.mjs';

// Official files of https://github.com/nervosnetwork/fiber/releases/tag/v0.10.1 with the
// SHA-256 that GitHub lists for each (read from the GitHub releases API on 7 Dec 2026).
const ASSETS = {
  'win32-x64': ['fnn_v0.10.1-x86_64-windows.tar.gz', 'd4830db4d73e398d20531a512590f1231c694e4d9d42e3fe882bfd0acb5241ac'],
  'linux-x64': ['fnn_v0.10.1-x86_64-linux-portable.tar.gz', 'a60206ba5f7056ba939cb889c9468f9892f9279c4e735ff3cdd555a692586bd7'],
  'linux-arm64': ['fnn_v0.10.1-aarch64-linux-portable.tar.gz', '015241859f52abfd3d3c3debb4081f879b97fca73700ec007488c1468e34e06b'],
  'darwin-x64': ['fnn_v0.10.1-x86_64-darwin-portable.tar.gz', 'cf61e8023aca89d19b02a4a5d8faf328715501c9076a9cde7322c8402bf05be2'],
  'darwin-arm64': ['fnn_v0.10.1-aarch64-darwin-portable.tar.gz', '8562ae74db9182412f1bc5032f490a061b63aae22d9ce9038d0bfed340f518c8'],
};
const RELEASE_URL = `https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/`;
const spikeCopy = path.join(repoRoot, 'spike', 'ai-test', 'bin', 'fnn.exe');

/** What `fnn --version` prints, or '' if the file is missing or will not run. */
export function fnnVersion(exe = fnnExe) {
  try {
    return execFileSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
  } catch {
    return '';
  }
}
const isWanted = (versionText) => versionText.includes(FNN_VERSION);

/** Files inside a .tar (already gunzipped). Enough of the format for release archives: plain files, long names. */
function* tarFiles(buf) {
  const text = (start, len) => {
    const slice = buf.subarray(start, start + len);
    const end = slice.indexOf(0);
    return slice.subarray(0, end === -1 ? len : end).toString('utf8');
  };
  let longName = null;
  for (let off = 0; off + 512 <= buf.length;) {
    if (buf.subarray(off, off + 512).every((b) => b === 0)) break; // end marker
    const size = parseInt(text(off + 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(buf[off + 156] || 48);
    const prefix = text(off + 345, 155);
    const data = buf.subarray(off + 512, off + 512 + size);
    if (type === 'L') {
      longName = data.toString('utf8').replace(/\0.*$/s, ''); // GNU: the next entry's real name
    } else {
      const name = longName ?? (prefix ? `${prefix}/${text(off, 100)}` : text(off, 100));
      longName = null;
      if (type === '0' || type === '\0') yield { name, data };
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
}

async function download(platformKey) {
  const asset = ASSETS[platformKey];
  if (!asset) throw new Error(`no official fnn ${FNN_VERSION} file for ${platformKey}. Build it from source (see the Fiber docs) and put it at ${fnnExe}`);
  const [file, sha256] = asset;
  console.log(`  downloading ${file} from the official Fiber release page ...`);
  const res = await fetch(RELEASE_URL + file, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status} for ${file}`);
  const archive = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha256').update(archive).digest('hex');
  if (got !== sha256) throw new Error(`${file}: SHA-256 is ${got}, expected ${sha256}. Not installing it.`);
  console.log(`  SHA-256 matches the release (${(archive.length / 1e6).toFixed(1)} MB)`);

  // We need the node program; fnn-cli is handy for humans, so keep it too when present.
  const wanted = process.platform === 'win32' ? ['fnn.exe', 'fnn-cli.exe'] : ['fnn', 'fnn-cli'];
  const found = [];
  for (const { name, data } of tarFiles(zlib.gunzipSync(archive))) {
    const base = name.split('/').pop();
    if (!wanted.includes(base)) continue;
    const target = path.join(binDir, base);
    fs.writeFileSync(`${target}.part`, data, { mode: 0o755 });
    fs.renameSync(`${target}.part`, target);
    found.push(base);
  }
  if (!found.includes(wanted[0])) throw new Error(`${file} did not contain ${wanted[0]}`);
  return file;
}

/**
 * Make sure ops/bin holds fnn v0.10.1. Returns how it got there.
 * `source`: 'auto' (default), 'copy' or 'download' (BLITZ_FNN_SOURCE) to force one way.
 */
export async function ensureFnn(source = process.env.BLITZ_FNN_SOURCE || 'auto') {
  fs.mkdirSync(binDir, { recursive: true });
  const have = fnnVersion();
  if (isWanted(have)) return { how: 'already there', version: have };
  if (have) throw new Error(`${fnnExe} is "${have}", not ${FNN_VERSION}. Stop the nodes, move that file away, and run setup again.`);

  if (source !== 'download' && process.platform === 'win32' && isWanted(fnnVersion(spikeCopy))) {
    fs.copyFileSync(spikeCopy, fnnExe);
    return { how: 'copied from spike/ai-test/bin', version: fnnVersion() };
  }
  if (source === 'copy') throw new Error(`no ${FNN_VERSION} program to copy at ${spikeCopy}`);

  const file = await download(`${process.platform}-${process.arch}`);
  const version = fnnVersion();
  if (!isWanted(version)) throw new Error(`downloaded program reports "${version}", expected ${FNN_VERSION}`);
  return { how: `downloaded ${file}`, version };
}

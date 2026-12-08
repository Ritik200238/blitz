// Opens the local Blitz on an Android phone plugged in by USB, for testing on a real phone.
//
// The wallet only runs on a secure page. A phone reaching this computer by its Wi-Fi address gets a plain
// http page, where the wallet cannot start. Instead this forwards the phone's own localhost ports to this
// computer over USB (adb reverse), and localhost counts as secure on the phone too. Nothing leaves the
// cable: no tunnel service, no public link.
//
// Ports forwarded: the screens (3000), our server's wallet for the browser (8428, websocket) and the
// safety watcher door (8439). The screens reach the engine themselves, so 8460 is not needed.
//
//   node phone-link.mjs          set up the forwards, then open http://localhost:3000/start on the phone
//   node phone-link.mjs --off    remove them
//
// Needs: Android platform-tools (adb) on PATH, USB debugging on, the phone allowed to debug this computer.
import { execFileSync } from 'node:child_process';
import { DOOR_PORT, NODES } from './lib/paths.mjs';

const PORTS = [3000, NODES.hub.p2pPort, DOOR_PORT];

function adb(...args) {
  return execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

try {
  adb('version');
} catch {
  console.error('adb was not found. Install Android platform-tools and put adb on PATH:');
  console.error('  https://developer.android.com/tools/releases/platform-tools');
  process.exit(1);
}

const devices = adb('devices')
  .split('\n')
  .slice(1)
  .map((l) => l.trim().split(/\s+/))
  .filter((p) => p[0]);
const ready = devices.filter((p) => p[1] === 'device');
if (!ready.length) {
  const unauthorized = devices.some((p) => p[1] === 'unauthorized');
  console.error(
    unauthorized
      ? 'The phone is plugged in but has not allowed this computer yet. Unlock it and tap "Allow USB debugging".'
      : 'No phone found. Plug it in by USB and turn on USB debugging (Settings > Developer options).',
  );
  process.exit(1);
}
if (ready.length > 1) {
  console.error('More than one phone is plugged in. Unplug all but one.');
  process.exit(1);
}

if (process.argv.includes('--off')) {
  for (const port of PORTS) {
    try {
      adb('reverse', '--remove', `tcp:${port}`);
    } catch {
      /* was not set */
    }
  }
  console.log('Removed the forwards.');
  process.exit(0);
}

for (const port of PORTS) adb('reverse', `tcp:${port}`, `tcp:${port}`);
console.log(`Forwarded on the phone: ${PORTS.map((p) => `localhost:${p}`).join(', ')}`);
console.log('On the phone, open in Chrome:  http://localhost:3000/start');
console.log('To see the phone page from this computer: chrome://inspect/#devices in desktop Chrome.');

// Starts the demo AI program:  npm run service   (from ai/)
// Settings: see src/config.ts. It listens on 127.0.0.1 only.
import { ckbText, setMoneyUnit } from '../words.ts';
import { ConfigError, loadConfig } from '../config.ts';
import { createAskHuman } from '../index.ts';
import { createService } from './server.ts';

let config;
try {
  config = loadConfig();
  setMoneyUnit(config.blitz.coin ?? 'ckb');
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  console.error(`[ai] ${e.message}`);
  process.exit(2);
}

const stamp = () => new Date().toISOString().slice(11, 23);
const log = (line: string) => console.log(`${stamp()} [ai] ${line}`);

const blitz = createAskHuman(config.blitz);
const server = createService({ blitz, token: config.serviceToken, log });

server.listen(config.port, '127.0.0.1', async () => {
  const { limit } = config.blitz;
  log(`demo AI program on http://127.0.0.1:${config.port}`);
  log(`Blitz server: ${config.blitz.engineUrl} | pays with: ${config.blitz.nodeRpcUrl ? `own node ${config.blitz.nodeRpcUrl}` : 'prepaid balance'}`);
  for (const note of config.notes) log(note);
  log(`spending limit (lives in this program, not in the wallet): ${ckbText(limit.maxPerPayment)} per payment, ${ckbText(limit.maxPerWindow)} per hour`);
  const status = await blitz.status();
  if (status.payWith === 'prepaid') {
    if (status.prepaid === null) log('WARNING: could not read the prepaid balance from the Blitz server.');
    else if (!status.prepaid.prepaid) log('WARNING: this API key pays with its own node, but no node is set up. Asks will be refused.');
    else log(`prepaid balance: ${ckbText(status.prepaid.available)} free of ${ckbText(status.prepaid.balance)}`);
  } else if (status.payLine === null) log('WARNING: the AI wallet does not answer. Asks will be refused until it does.');
  else if (!status.payLine.ready) log('WARNING: the AI wallet has no ready pay line. Asks will be refused until it does.');
  else log(`money in the pay line (the hard cap): ${ckbText(status.payLine.balance)}`);
});

const stop = () => {
  log('stopping');
  server.close(() => process.exit(0));
  // Open keep-alive connections would otherwise hold the process.
  setTimeout(() => process.exit(0), 1500).unref();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

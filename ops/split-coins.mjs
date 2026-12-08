// Gives the hub its pay token in several coin cells instead of one.
//
// Why: opening a pay line spends one of the hub's token cells, and that cell stays tied up until the opening is
// over. With a single cell, one visitor who left half way blocked every other new pay line (seen live, 9 Dec 2026:
// "can not find enough UDT owner cells for funding transaction").
//
// The token comes from the funding wallet (for cWBTC testnet: claim at https://faucet-cwbtc.ckb.dev for the
// funding wallet's address first, see status.mjs). Each piece also holds about 146 CKB, taken from the same wallet.
//
// Usage: node split-coins.mjs [pieces=5]
import { ccc } from '@ckb-ccc/core';
import { coinText, payCoin } from './lib/coins.mjs';
import { fiber } from './lib/rpc.mjs';
import { rpcUrl } from './lib/paths.mjs';
import { cccClient, fundingWallet, waitCommitted } from './lib/wallet.mjs';

const pieces = Number(process.argv[2] ?? 5);
if (!Number.isInteger(pieces) || pieces < 1 || pieces > 20) throw new Error('pieces must be a number from 1 to 20');
const coin = payCoin();
if (!coin.udt) {
  console.log('The pay coin is CKB, not a token: nothing to split.');
  process.exit(0);
}

const client = cccClient();
const type = ccc.Script.from({ codeHash: coin.udt.code_hash, hashType: coin.udt.hash_type, args: coin.udt.args });
const dep = coin.cellDep.cell_dep;
if (!dep) throw new Error(`${coin.symbol} needs a type-id cell dep, which this script does not build yet`);

const hubLock = (await fiber(rpcUrl('hub'), 'node_info', [])).default_funding_lock_script;
const hub = ccc.Script.from({ codeHash: hubLock.code_hash, hashType: hubLock.hash_type, args: hubLock.args });
const { signer, address } = await fundingWallet();
const own = (await signer.getRecommendedAddressObj()).script;

let held = 0n;
for await (const cell of client.findCells({ script: own, scriptType: 'lock', scriptSearchMode: 'exact' })) {
  if (cell.cellOutput.type?.eq(type)) held += ccc.numLeFromBytes(ccc.bytesFrom(cell.outputData).slice(0, 16));
}
const each = held / BigInt(pieces);
if (each === 0n) {
  console.log(`The funding wallet holds no ${coin.symbol}. Claim or send some to ${address}, then run this again.`);
  process.exit(1);
}

const tx = ccc.Transaction.from({
  cellDeps: [{ outPoint: { txHash: dep.out_point.tx_hash, index: dep.out_point.index }, depType: dep.dep_type === 'dep_group' ? 'depGroup' : 'code' }],
});
for (let i = 0; i < pieces; i++) tx.addOutput({ lock: hub, type }, ccc.numLeToBytes(each, 16));
const rest = held - each * BigInt(pieces);
if (rest > 0n) tx.addOutput({ lock: own, type }, ccc.numLeToBytes(rest, 16));

// All of the funding wallet's token goes in, so what is not sent out comes back as change above.
for await (const cell of client.findCells({ script: own, scriptType: 'lock', scriptSearchMode: 'exact' })) {
  if (cell.cellOutput.type?.eq(type)) tx.addInput({ previousOutput: cell.outPoint });
}
await tx.completeInputsByCapacity(signer);
await tx.completeFeeBy(signer, 1000);
const hash = await signer.sendTransaction(tx);
console.log(`sent ${pieces} pieces of ${coinText(each)} ${coin.symbol} to the hub: ${hash}`);
const seconds = await waitCommitted(hash);
console.log(seconds === null ? 'not confirmed yet: look it up on the testnet explorer' : `confirmed after ${seconds} s`);
process.exit(0);

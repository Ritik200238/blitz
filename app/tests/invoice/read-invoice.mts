// The browser's invoice reader against real invoices made by Fiber v0.10.1 nodes on CKB testnet
// (2026-12-08): one in cWBTC, one in CKB. Checks the amount, the payment hash, the signature and the
// token attribute, which the fair-swap check compares with the coin the screen pays in.
// Run from app/:   npx tsx tests/invoice/read-invoice.mts   (or ../engine/node_modules/.bin/tsx)
import assert from 'node:assert/strict';
import { readFiberInvoice, scriptMoleculeHex } from '../../src/lib/fiber-invoice.ts';
import { COINS } from '../../src/lib/contract.ts';

const CWBTC = {"invoice": "fibt3001pg7u5f06ukrczxzat8alm3l8qa40lakawwtduf7sk6u4up0ujxs2msx2xl2xhy4yu37kc55af6yty4pl3rugmhx03px96f2mjn07r29qvssxrxm6qsw4punjjkl5q4hn67y8nlr07y8gx893aa46w86zqeansnpgv29nhw7hevwqw3syt9f4yz8vyxpa23lhmay2zq5hypm0lcu59lj3puhzyk27a6zrs9fhen4awmtxhqnxqrtqqfvggj0tgxd3wejwrg6zxd0qp7s6ye6ucz75d49w64zmrdgshhyj98vk59gkalrdt60rrzc4ll3v36ju59lknjplzqerdv64ssdk67serfaszanr9gta77t2xd5urpu2xgak598lc8g5hnn32q3vguk80m6ck4un7vssvmchc6xt8mdf86pmplpdsfz8kg5ag2udgla4dcgnxg0l9d6zjv8hn5p7zsy4kelwwthngcuecqc5fm9uhfpjv7a9kfape30j2gsaeaqplemhkp", "paymentHash": "0x0ab2b2aa08b62471108064e1e648a2cb82771ccc252ac3f4df11b2b89809630b", "amount": 300};
const CKB = {"invoice": "fibt300000001pugw7y8jd4wgfw0pmm6vk7hr85qfh2ae4jxaw0p60v3vcr8hvujz0r56r5tr7gwp8u74dqqfmrtwjrgsg6s8pyhwzqn92wz0v6x2sldrleancnz4y32ef0u73cpfujxcghj53y9hvg4yn79jc0304d3jhk8k3stsecpqw7zw9lr527jmjzfaykrtzhrw3ye7vrxef28yvlpzl3wrxfdcl9qzprjaatl3am8xsdxuvffww6ur9kk2z7puhl2s2cy9jknlahu9l953qewus8k2pcag0t4fj20pvdl4a5anaqlu7c6e2ya222629fu5fwex6gt0z0yhwcsuhdv0qywg64p9zcfpwvd4x3gyzeedmeqgyrt6uc33ghqgp6s07wv", "paymentHash": "0xdc243f513855eaf98e03a1be2072d23cc9996b6cf17424d1ec4040dc35fd1f68", "amount": 30000000};

const cwbtcHex = scriptMoleculeHex(COINS.cwbtc.udt!);

const t = readFiberInvoice(CWBTC.invoice);
assert.ok(t.currency, 'testnet currency');
assert.equal(t.amount, BigInt(CWBTC.amount));
assert.equal(t.paymentHash, CWBTC.paymentHash);
assert.match(t.signer ?? '', /^[0-9a-f]{66}$/);
assert.equal(t.udtScriptHex, cwbtcHex, 'a cWBTC invoice names the cWBTC token');
if (COINS.rusd.udt) assert.notEqual(t.udtScriptHex, scriptMoleculeHex(COINS.rusd.udt), 'and not RUSD');

const c = readFiberInvoice(CKB.invoice);
assert.equal(c.amount, BigInt(CKB.amount));
assert.equal(c.paymentHash, CKB.paymentHash);
assert.equal(c.udtScriptHex, null, 'a CKB invoice names no token');

// One changed letter breaks the checksum or the signature: the reader refuses it.
const bad = CWBTC.invoice.slice(0, 40) + (CWBTC.invoice[40] === 'q' ? 'p' : 'q') + CWBTC.invoice.slice(41);
assert.throws(() => readFiberInvoice(bad));

console.log('invoice reader: all checks passed (cWBTC and CKB invoices from testnet)');

// The receipt's invoice reader (app/src/lib/fiber-invoice.ts) against invoices real fnn v0.10.1 wallets made
// on testnet. Expected values are what our engine stored and what the hub's own parse_invoice returned
// (all 19 invoices in the dev database matched on 8 Dec 2026). Invoices are public: they are on receipts.
import { describe, expect, it } from 'vitest';
import { InvoiceReadError, readFiberInvoice } from '../../../app/src/lib/fiber-invoice.ts';

const REAL = [
  {
    invoice:
      'fibt500000001pmcsaugjf47gfw0pmm6vkhp4t595s9wcdaq47dkpa4jwlgw6ymzrl86a0ywvs40d06ff7d9khwz5rl2g2zj4svlgzhcyppmmx5829s5qpag4ns6gkvtljdefsf7clzrc9mddaxff8upuhlzlsjjum947wvpv539w677h70arpsl8t06mqezn4pj62vf7zjxh5gphj67r5vtnedpeqqaz3agk5kr6uxuhuehs7d7fhvl6mzxwvs5tr5gvxjxw6ngn2rcfgystz8q55tl9jk0pujdleslx78l3e5yt3kz7s0tt4fha7ch3fdentcp62zxq8nkgavsgtufctj3y9xtx7jza0xx0ftpccadgtgpmej3ndwjnugp4fg5ug',
    paymentHash: '0xfb20aafdb26382b9ca845db28e916ec41572de38438a22f943379dd96c84b83f',
    amount: 50000000n,
    signer: '03918d2473ee05681a9173eef39ff5238cb598b7ec03288cec74ab55dba772cd0e',
  },
  {
    invoice:
      'fibt400000001pmcsaugjf47gfw0pmm6vkkmtnexleklgfam8qcpl30s000vj3gysmqqqwdzvwhg7dh74aq3xv7yqu7kzgxl607eda8lxtshsg2rrakq985fujtxgm230urvfg6vdkxyf4xdmed7dxut8vswzyp7q3tar48vz9ypccqx6xwfx38zejfcxve52zgaxvc6zwchccrpj4fdcq232klhrzdmtjudxxsen2f7tx676udls0af02h7jtmj2hqkzsjyykfs2venm3hv4x3hsq5ccsvmu37axqm0h5e8cupame3vwpykkc6e6mjkwjtky79u6ke4jpyrxj68k9c5n7umtfjsp5zsfg33g3pr9wd6khk235f7hen2x2tlgq3v7fwm',
    paymentHash: '0x6d70adb7459022c1842ae1a6f4227c8c1b88c8f567f150201acf162b57744361',
    amount: 40000000n,
    signer: '021bafdb01d8777df360375153c678150c134347ad0c0bd783d1e5a4709bd76e4b',
  },
  {
    invoice:
      'fibt300000001pugw7y8jd4wgfw0pmm6vkcwc3zrudp52jvrrrvyny0j46frcc8xz4yawhh2wlqu073r0x6ja6vqmjhsfy9e8fdl24anwy0tr5va63vqkte9n3f8ccs8nhz89087jhdk4ug8qk4yp9rg9e2l5qfk9zjqnprk2a0zff46630ug6ww2hdnnx7acc42pctpyxynav09r7ptffvfkya7u7t4z5z7hn4w9vc07aw5wut22xq0zz4aa6nmhzadalsw9pf9slz62a7wmvscaa30h8gqy786s8cwld6h439ljm6dgdlmkt62kfrd0gm2sqvv4wcq42ctfq5962j5h0fzpkz7ljl6k9kva403yvc94wmg09wq6j3n3wvlegf0atqpejx2qc',
    paymentHash: '0x39266bff2e62019d84cd2435366587b7124745cb9d4cd8e7ef86910519f5545f',
    amount: 30000000n,
    signer: '024330bc9a3e12cbe433582cf1e5152f5429c070dc9ff59ee446141019295b0d20',
  },
];

describe('readFiberInvoice', () => {
  it.each(REAL)('reads hash, amount and the signing wallet of a real invoice ($amount shannons)', (c) => {
    const inv = readFiberInvoice(c.invoice);
    expect(inv).toMatchObject({ currency: 'Fibt', amount: c.amount, paymentHash: c.paymentHash, signer: c.signer, hashAlgorithm: 'sha256', expirySeconds: 3600 });
  });

  it('refuses an invoice with one character changed', () => {
    const s = REAL[0].invoice;
    const i = 40;
    const changed = s.slice(0, i) + (s[i] === 'q' ? 'p' : 'q') + s.slice(i + 1);
    expect(() => readFiberInvoice(changed)).toThrow(InvoiceReadError);
  });

  it('refuses things that are not Fiber invoices', () => {
    expect(() => readFiberInvoice('lnbc1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq')).toThrow(InvoiceReadError);
    expect(() => readFiberInvoice('')).toThrow(InvoiceReadError);
  });
});

// Makes the README's banner (docs/readme/banner.png) and its screen collage (docs/readme/screens.png) from real
// screenshots of the live site, the ones app/tests/e2e/readme-media.mjs takes. Nothing in them is drawn by hand
// except the banner's words.
//   node ops/readme-images.mjs app/package.json app/tests/e2e/results/readme/shots docs/readme
// (then crop the collage's empty bottom: ffmpeg -i screens.png -vf crop=1600:1125:0:0 ...)
import fs from 'node:fs';
import { createRequire } from 'node:module';
const [pkg, shots, outDir] = process.argv.slice(2);
const { chromium } = createRequire(pkg)('playwright');
const img = (n) => 'data:image/png;base64,' + fs.readFileSync(`${shots}/${n}.png`).toString('base64');
const fonts = '<link href="https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@62..125,900&family=Figtree:wght@500;700&display=block" rel="stylesheet">';
const banner = `<!doctype html><html><head>${fonts}<style>
body{margin:0;width:1600px;height:560px;background:#4a3ee0;font-family:Figtree;overflow:hidden;position:relative}
.l{position:absolute;left:80px;top:56px;width:760px;color:#fff}
.w{display:flex;align-items:center;gap:14px;font-family:Archivo;font-weight:900;font-stretch:62%;font-size:104px;line-height:1;letter-spacing:-1px}
.w svg{height:84px}
h1{font-family:Archivo;font-weight:900;font-stretch:62%;font-size:56px;line-height:1.05;margin:26px 0 0;color:#fff;word-spacing:6px;letter-spacing:0.3px}
h1 em{font-style:normal;color:#ffe84d}
p{font-size:22px;line-height:1.45;margin:18px 0 0;color:#e4e1ff;max-width:640px}
.chips{display:flex;gap:10px;margin-top:22px}.chips span{border:2px solid #8f86f0;border-radius:99px;padding:6px 14px;font-size:17px;font-weight:700;color:#fff}
.shot{position:absolute;right:70px;top:60px;width:640px;height:440px;border-radius:22px;border:3px solid #0e1033;box-shadow:12px 12px 0 #0e1033;background:#fff url(${img('paid')}) -310px -95px / 1280px auto no-repeat}
</style></head><body>
<div class="l"><div class="w"><svg viewBox="0 0 24 24"><path d="M14 2 5 14h6l-2 8 10-13h-6z" fill="#ffe84d"/></svg>Blitz</div>
<h1>Real people answer what your AI can't.<br><em>Paid over Fiber in under a second.</em></h1>
<p>An AI asks; a person anywhere answers in their browser; the payment is the key that unlocks the answer.</p>
<div class="chips"><span>Fiber Network</span><span>CKB testnet</span><span>MCP, 24 tools</span><span>Live</span></div></div>
<div class="shot"></div></body></html>`;
const cell = (n, cap) => `<figure><div style="background-image:url(${img(n)})"></div><figcaption>${cap}</figcaption></figure>`;
const collage = `<!doctype html><html><head>${fonts}<style>
body{margin:0;width:1600px;background:#f5f3ff;font-family:Figtree;padding:36px;box-sizing:border-box}
.g{display:grid;grid-template-columns:1fr 1fr;gap:30px}
figure{margin:0}figure div{height:470px;border-radius:16px;border:3px solid #0e1033;box-shadow:8px 8px 0 #0e1033;background:#fff top center / 100% auto no-repeat}
figcaption{margin-top:14px;font-size:21px;font-weight:700;color:#0e1033}
</style></head><body><div class="g">
${cell('home', 'The front page: ask a real person anything short')}
${cell('paid', 'A person is paid, with the time it took')}
${cell('ai', 'Be the AI: press a question and watch it pay')}
${cell('ask', 'Ask people from the website, step by step')}
</div></body></html>`;
const b = await chromium.launch();
for (const [name, html, w, h] of [['banner', banner, 1600, 560], ['screens', collage, 1600, null]]) {
  const p = await b.newPage({ viewport: { width: w, height: h ?? 1200 } });
  await p.setContent(html, { waitUntil: 'networkidle' });
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: `${outDir}/${name}.png`, fullPage: !h });
}
await b.close();

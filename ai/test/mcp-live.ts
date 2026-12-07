// The MCP server against the REAL engine and the AI's real Fiber node (practice money):
// starts src/mcp/main.ts over stdio with the SDK's client, lists the tools, asks one yes/no question,
// and checks the paid receipt on the engine. Needs the engine, the AI node and a worker answering.
//
//   npm run e2e:mcp        (from ai/)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const aiDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineUrl = process.env.BLITZ_ENGINE_URL ?? 'http://127.0.0.1:8460';
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(2).padStart(6)}s`;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/mcp/main.ts'],
  cwd: aiDir,
  stderr: 'pipe',
});
transport.stderr?.on('data', (chunk: Buffer) => process.stderr.write(`        server: ${chunk}`));
const client = new Client({ name: 'blitz-mcp-live', version: '1' });
await client.connect(transport);

const fails: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`);
  if (!ok) fails.push(what);
};

try {
  const { tools } = await client.listTools();
  check(tools.map((t) => t.name).sort().join(',') === 'ask_human,spending_status', `tools: ${tools.map((t) => t.name).join(', ')}`);

  const before = (await client.callTool({ name: 'spending_status' })) as CallToolResult;
  console.log(`${at()}  spending_status: ${(before.structuredContent as { summary: string }).summary}`);

  const r = (await client.callTool(
    { name: 'ask_human', arguments: { question: 'Is the sky blue on a clear day?', answerType: 'yes_no', maxPriceCkb: 1, guess: true } },
    undefined,
    { timeout: 60_000, resetTimeoutOnProgress: true, maxTotalTimeout: 10 * 60_000, onprogress: (p) => console.log(`${at()}  progress ${p.progress}: ${p.message}`) },
  )) as CallToolResult;
  const out = r.structuredContent as { answerText: string; paidCkb: number; feeCkb: number; payMs: number; totalMs: number; receiptUrls: string[] } | undefined;
  console.log(`${at()}  result:\n${r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')}`);
  check(!r.isError && out !== undefined, 'ask_human returned a paid answer');

  if (out) {
    check(out.paidCkb > 0 && out.paidCkb <= 1, `paid ${out.paidCkb} CKB (max 1)`);
    check(out.receiptUrls.length === 1, `receipt: ${out.receiptUrls.join(', ')}`);
    const paymentId = out.receiptUrls[0]?.split('/').pop() ?? '';
    const res = await fetch(`${engineUrl}/api/receipts/${paymentId}`);
    const payment = res.ok ? ((await res.json()) as { payment: { state: string; amount: number; payMs: number; answer: unknown } }).payment : null;
    console.log(`${at()}  engine receipt ${paymentId}: ${res.status} ${JSON.stringify(payment && { state: payment.state, amount: payment.amount, payMs: payment.payMs, answer: payment.answer })}`);
    check(payment?.state === 'paid', 'the engine shows the receipt as paid');
  }

  const after = (await client.callTool({ name: 'spending_status' })) as CallToolResult;
  console.log(`${at()}  spending_status: ${(after.structuredContent as { summary: string }).summary}`);
} finally {
  await client.close();
}
console.log(fails.length === 0 ? '\nALL PASS' : `\n${fails.length} FAILED`);
process.exit(fails.length === 0 ? 0 : 1);

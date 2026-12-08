// Makes one judge code from the command line and prints it once.
//   cd engine
//   npx tsx src/judge/make-code.ts --label "Judge 1" --budget 200
//   npx tsx src/judge/make-code.ts --label "Judge 1" --budget 200 --site https://blitz.example.com
// Uses the same database as the engine (DB_PATH from engine/.env). --budget is in whole pay coins (PAY_COIN).
// The code is shown only here and on the admin page: keep it private, it is the judge's key.
import { PAY } from '../coin.ts';
import { HTTPException } from 'hono/http-exception';
import { config } from '../config.ts';
import { getDb } from '../db.ts';
import { shannonsToCkb } from '../util.ts';
import { createJudgeCode } from './codes.ts';

function option(name: string): string | undefined {
  const args = process.argv.slice(2);
  const inline = args.find((a) => a.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const at = args.indexOf(`--${name}`);
  return at >= 0 && at + 1 < args.length && !args[at + 1].startsWith('--') ? args[at + 1] : undefined;
}

async function main(): Promise<number> {
  const label = option('label');
  const budgetText = option('budget');
  if (!label || !budgetText) {
    console.error('Usage: npx tsx src/judge/make-code.ts --label "Judge 1" --budget 200 [--site https://your-site]');
    return 2;
  }
  const site = (option('site') ?? 'http://localhost:3000').replace(/\/+$/, '');
  getDb(); // opens (and if needed creates) the database
  try {
    const code = createJudgeCode({ label, budgetCoins: Number(budgetText) });
    console.log(`Judge code for "${code.label}" (database: ${config.DB_PATH})`);
    console.log(`  Code:   ${code.code}`);
    console.log(`  Budget: ${shannonsToCkb(code.budget)} ${PAY.symbol}`);
    console.log(`  Link:   ${site}/judge?code=${encodeURIComponent(code.code)}`);
    console.log('This is shown once here. It also stays visible on the admin page.');
    return 0;
  } catch (err) {
    if (err instanceof HTTPException) {
      const body = (await err.getResponse().json()) as { message?: string };
      console.error(`Not made: ${body.message ?? 'the input was refused'}`);
      return 1;
    }
    throw err;
  }
}

process.exitCode = await main();

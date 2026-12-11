import { defineConfig } from 'vitest/config';
// Tests never depend on the developer's engine/.env: the money settings they rely on are pinned here
// (real environment values win over engine/.env, see src/config.ts). A test that needs another coin stubs it.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    env: { PAY_COIN: 'ckb', START_COINS_CKB: '163', WORKER_CHANNEL_CKB: '250', USD_PER_CKB: '0.0009', MINIMUM_HOURLY_USD: '8', FEE_PERCENT: '0', TEXT_TASKS: 'off' },
    unstubEnvs: true,
  },
});

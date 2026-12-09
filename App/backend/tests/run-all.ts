import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const suites = ['money.test.ts', 'hash.test.ts', 'totp.test.ts', 'guardrails.test.ts', 'api.test.ts'];
let failed = 0;
for (const suite of suites) {
  console.log('== SUITE ' + suite + ' ==');
  const res = spawnSync(process.execPath, [require.resolve('ts-node/dist/bin'), join('tests', suite)], {
    stdio: 'inherit',
    env: process.env
  });
  if (res.status !== 0) failed += 1;
}
if (failed > 0) {
  console.error(failed + ' suite(s) falharam');
  process.exit(1);
}
console.log('TODAS AS SUITES PASSARAM');

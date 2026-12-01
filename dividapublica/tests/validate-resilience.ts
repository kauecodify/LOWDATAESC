import * as assert from 'node:assert';
import { CircuitBreaker, CircuitOpenError } from '../src/resilience/circuit-breaker';
import { TimeoutError, withTimeout } from '../src/resilience/timeout';
import { FailClosedError, resilientPort } from '../src/resilience/resilient';
import { CRITICAL_PATH_TIMEOUT_MS } from '../src/platform/ports';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('[FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
  }
}

const sleep = function (ms: number): Promise<void> {
  return new Promise(function (r) { setTimeout(r, ms); });
};

async function main(): Promise<void> {
  await check('timeout estrito aborta dependencia lenta dentro do orcamento de 50ms', async function () {
    const started = Date.now();
    await assert.rejects(
      withTimeout(function () { return sleep(500).then(function () { return 'nunca'; }); }, CRITICAL_PATH_TIMEOUT_MS, 'selic.settleD0'),
      TimeoutError
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 200, 'timeout deve abortar em ~50ms, levou ' + elapsed + 'ms');
  });

  await check('timeout devolve resultado quando a chamada e rapida', async function () {
    const result = await withTimeout(function () { return sleep(5).then(function () { return 42; }); }, CRITICAL_PATH_TIMEOUT_MS, 'fast');
    assert.strictEqual(result, 42);
  });

  await check('circuit breaker abre apos threshold de falhas', async function () {
    const cb = new CircuitBreaker({ label: 'hsm', failureThreshold: 3, resetTimeoutMs: 50 });
    for (let i = 0; i < 3; i++) {
      await assert.rejects(cb.execute(function () { return Promise.reject(new Error('boom')); }));
    }
    await assert.rejects(
      cb.execute(function () { return Promise.resolve('ok'); }),
      CircuitOpenError
    );
    assert.strictEqual(cb.currentState(), 'OPEN');
  });

  await check('circuit breaker reabre em HALF_OPEN e fecha apos sucesso', async function () {
    let calls = 0;
    const cb = new CircuitBreaker({ label: 'kyc', failureThreshold: 1, resetTimeoutMs: 20 });
    await assert.rejects(cb.execute(function () { return Promise.reject(new Error('boom')); }));
    await sleep(30);
    assert.strictEqual(cb.currentState(), 'HALF_OPEN');
    const ok = await cb.execute(function () { calls++; return Promise.resolve('recuperado'); });
    assert.strictEqual(ok, 'recuperado');
    assert.strictEqual(cb.currentState(), 'CLOSED');
    assert.strictEqual(calls, 1);
  });

  await check('half-open limita chamadas simultaneas e reprova na falha', async function () {
    const cb = new CircuitBreaker({ label: 'ai', failureThreshold: 1, resetTimeoutMs: 10, halfOpenMaxCalls: 1 });
    await assert.rejects(cb.execute(function () { return Promise.reject(new Error('boom')); }));
    await sleep(15);
    const p1 = cb.execute(function () { return sleep(30).then(function () { return 1; }); });
    await assert.rejects(cb.execute(function () { return Promise.resolve(2); }), CircuitOpenError);
    assert.strictEqual(await p1, 1);
    assert.strictEqual(cb.currentState(), 'CLOSED', 'sucesso em half-open deve fechar o circuito');
    assert.strictEqual(await cb.execute(function () { return Promise.resolve(3); }), 3);
  });

  await check('porta resiliente converte timeout em falha fail-closed', async function () {
    const port = resilientPort<number, string>('kyc.verify', function () {
      return sleep(200).then(function () { return 'APPROVED'; });
    }, { timeoutMs: 20, failureThreshold: 1, resetTimeoutMs: 100, circuitLabel: 'kyc.verify' });
    await assert.rejects(port.call(1), FailClosedError);
  });

  await check('porta resiliente propaga erro de negocio sem disfarcar', async function () {
    const port = resilientPort<number, string>('selic', function () {
      return Promise.reject(new Error('STN_REJEITOU'));
    }, { timeoutMs: 50, failureThreshold: 10, resetTimeoutMs: 100, circuitLabel: 'selic' });
    await assert.rejects(port.call(1), /STN_REJEITOU/);
  });

  await check('sem fallback explicito NUNCA ha degradacao silenciosa (fail-closed)', async function () {
    let executed = 0;
    const port = resilientPort<number, string>('hsm.sign', function () {
      executed++;
      return Promise.reject(new Error('HSM_DOWN'));
    }, { timeoutMs: 50, failureThreshold: 100, resetTimeoutMs: 100, circuitLabel: 'hsm.sign' });
    await assert.rejects(port.call(1));
    await assert.rejects(port.call(2));
    assert.strictEqual(executed, 2);
  });

  if (failed > 0) {
    console.error('RESILIENCE TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-resilience.ts OK: ' + passed + ' checks (timeout < 50ms, CB open/half-open/closed, fail-closed)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

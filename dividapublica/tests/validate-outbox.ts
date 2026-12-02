import * as assert from 'node:assert';
import { commitLedgerAndEvent, OutboxRelay, buildOutboxRecord } from '../src/platform/outbox';
import { OutboxRecord } from '../src/platform/ports';
import { FaultInjector, InMemoryOutboxStore, InMemoryUnitOfWork } from '../src/adapters/in-memory-durable';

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

interface FakeClockState { offset: number; }
function fakeClock(state: FakeClockState) {
  return {
    nowIso: function (): string { return new Date(Date.parse('2025-06-01T12:00:00.000Z') + state.offset).toISOString(); },
    sleep: async function (ms: number) { state.offset += ms; }
  };
}

async function main(): Promise<void> {
  await check('ledger + evento de auditoria gravam de forma atomica: crash no meio da tx nao deixa estado orfao', async function () {
    const faults = new FaultInjector();
    faults.arm({ crashOnPhase: 'mid-tx' });
    const uow = new InMemoryUnitOfWork(faults);
    const outbox = new InMemoryOutboxStore();
    let ledgerRows = 0;
    await assert.rejects(
      commitLedgerAndEvent({
        uow: uow,
        ledgerWrite: async function () { ledgerRows++; },
        outbox: outbox,
        record: { eventId: 'EVT-tx-1', tenant: 'GOV', txId: 'tx-1', eventType: 'AUDIT', payload: { cents: 100 } }
      }),
      /CHAOS_CRASH_MID_TX/
    );
    assert.strictEqual(ledgerRows, 0, 'ledger write nao deve persistir quando a tx aborta');
    assert.strictEqual(outbox.records.size, 0, 'evento orfao detectado no outbox');
  });

  await check('queda do broker apos commit: evento fica PENDING e o relay publica apos recuperacao (zero perda)', async function () {
    const clockState: FakeClockState = { offset: 0 };
    const clock = fakeClock(clockState);
    const outbox = new InMemoryOutboxStore(clock);
    const uow = new InMemoryUnitOfWork();
    const published: string[] = [];
    let brokerUp = false;
    const relay = new OutboxRelay(outbox, async function (rec: OutboxRecord) {
      if (!brokerUp) throw new Error('BROKER_DOWN');
      published.push(rec.eventId);
    }, { maxAttempts: 10, backoffMs: 1000, clock: clock });

    await commitLedgerAndEvent({
      uow: uow,
      ledgerWrite: async function () { void 0; },
      outbox: outbox,
      record: { eventId: 'EVT-tx-2', tenant: 'GOV', txId: 'tx-2', eventType: 'AUDIT', payload: { cents: 200 } },
      clock: clock
    });

    const r1 = await relay.runOnce();
    assert.strictEqual(r1.published.length, 0);
    assert.strictEqual(r1.retried.length, 1);

    brokerUp = true;
    clockState.offset += 2000;
    const r2 = await relay.runOnce();
    assert.deepStrictEqual(r2.published, ['OBX-EVT-tx-2']);
    assert.deepStrictEqual(published, ['EVT-tx-2']);
    assert.strictEqual(outbox.publishedIds().length, 1);
  });

  await check('mensagem poison vai a FAILED apos max tentativas com alerta', async function () {
    const clockState: FakeClockState = { offset: 0 };
    const clock = fakeClock(clockState);
    const outbox = new InMemoryOutboxStore(clock);
    await outbox.enqueue(null, { eventId: 'EVT-bad', tenant: 'GOV', txId: 'tx-bad', eventType: 'AUDIT', payload: {} }, clock.nowIso());
    const poisoned: string[] = [];
    const relay = new OutboxRelay(outbox, async function () {
      throw new Error('SCHEMA_INCOMPATIVEL');
    }, {
      maxAttempts: 3, backoffMs: 1000, clock: clock,
      onPoison: function (rec) { poisoned.push(rec.eventId); }
    });
    await relay.runOnce();
    clockState.offset += 2000;
    await relay.runOnce();
    clockState.offset += 4000;
    await relay.runOnce();
    assert.deepStrictEqual(poisoned, ['EVT-bad']);
    const rec = Array.from(outbox.records.values())[0];
    assert.strictEqual(rec.status, 'FAILED');
    assert.strictEqual(rec.attempts, 3);
  });

  await check('buildOutboxRecord gera id deterministico e payload canonico', function () {
    const a = buildOutboxRecord({ eventId: 'E', tenant: 'T', txId: 'X', eventType: 'E1', payload: { b: 1, a: 2 } }, '2025-01-01T00:00:00.000Z');
    const b = buildOutboxRecord({ eventId: 'E', tenant: 'T', txId: 'X', eventType: 'E1', payload: { a: 2, b: 1 } }, '2025-01-01T00:00:00.000Z');
    assert.strictEqual(a.id, b.id);
    assert.strictEqual(a.payloadCanonical, b.payloadCanonical);
  });

  await check('relay com backoff crescente nao reentrega antes do next_attempt_at', async function () {
    const clockState: FakeClockState = { offset: 0 };
    const clock = fakeClock(clockState);
    const outbox = new InMemoryOutboxStore(clock);
    await outbox.enqueue(null, { eventId: 'EVT-bk', tenant: 'T', txId: 'tx-bk', eventType: 'AUDIT', payload: {} }, clock.nowIso());
    let attempts = 0;
    const relay = new OutboxRelay(outbox, async function () {
      attempts++;
      throw new Error('down');
    }, { maxAttempts: 5, backoffMs: 1000, clock: clock });
    await relay.runOnce();
    clockState.offset += 500;
    const scanned = await relay.runOnce();
    assert.strictEqual(scanned.scanned, 0, 'nao deve escanear antes do backoff');
    assert.strictEqual(attempts, 1);
  });

  if (failed > 0) {
    console.error('OUTBOX TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-outbox.ts OK: ' + passed + ' checks (atomicidade, broker down, poison, backoff)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

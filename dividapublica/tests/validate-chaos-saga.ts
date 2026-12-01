import * as assert from 'node:assert';
import { SagaStep } from '../src/saga';
import { DurableSaga } from '../src/platform/saga-durable';
import { FaultInjector, InMemoryJournalStore, InMemoryOutboxStore, InMemoryUnitOfWork } from '../src/adapters/in-memory-durable';
import { commitLedgerAndEvent, OutboxRelay } from '../src/platform/outbox';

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

interface LedgerWorld {
  txId: string;
  amortBucket: number;
  fractionMicro: number;
  residualCents: number;
  dustApplied: number;
  escrowBalance: number;
  stockMicro: number;
  dustCents: number;
  auditEvents: number;
}

const ESCROW_INITIAL = 1_000_00;
const STOCK_INITIAL = 4_000_000;
const AMORT_BUCKET = 750;
const FRACTION = 500;
const RESIDUAL = 250;

function makeSteps(world: LedgerWorld, faults: FaultInjector, failAtStep: string | null): Array<SagaStep<LedgerWorld>> {
  const boom = function (step: string): void {
    if (failAtStep === step) throw new Error('CHAOS_STEP: ' + step + ' derrubado por injecao de falha');
  };
  return [
    {
      name: 'escrow.credit',
      do: async function (ctx) {
        await faults.beforeQuery();
        boom('escrow.credit');
        ctx.escrowBalance += ctx.amortBucket;
      },
      undo: async function (ctx) {
        ctx.escrowBalance -= ctx.amortBucket;
        ctx.amortBucket = 0;
      }
    },
    {
      name: 'amort.baixa',
      do: async function (ctx) {
        await faults.beforeQuery();
        boom('amort.baixa');
        ctx.stockMicro -= ctx.fractionMicro;
      },
      undo: async function (ctx) {
        ctx.stockMicro += ctx.fractionMicro;
        ctx.fractionMicro = 0;
      }
    },
    {
      name: 'escrow.debit',
      do: async function (ctx) {
        await faults.beforeQuery();
        boom('escrow.debit');
        ctx.escrowBalance -= ctx.amortBucket;
      },
      undo: async function (ctx) {
        ctx.escrowBalance += ctx.amortBucket;
      }
    },
    {
      name: 'dust.apply',
      do: async function (ctx) {
        await faults.beforeQuery();
        boom('dust.apply');
        ctx.dustCents += ctx.residualCents;
        ctx.dustApplied = ctx.residualCents;
      },
      undo: async function (ctx) {
        ctx.dustCents -= ctx.dustApplied;
        ctx.dustApplied = 0;
      }
    },
    {
      name: 'audit.append',
      do: async function (ctx) {
        await faults.beforeQuery();
        boom('audit.append');
        ctx.auditEvents++;
      },
      undo: async function (ctx) {
        ctx.auditEvents = Math.max(0, ctx.auditEvents - 1);
      }
    }
  ];
}

function initialWorld(txId: string): LedgerWorld {
  return {
    txId: txId,
    amortBucket: AMORT_BUCKET,
    fractionMicro: FRACTION,
    residualCents: RESIDUAL,
    dustApplied: 0,
    escrowBalance: ESCROW_INITIAL,
    stockMicro: STOCK_INITIAL,
    dustCents: 0,
    auditEvents: 0
  };
}

function assertLedgerIntact(world: LedgerWorld, label: string): void {
  assert.strictEqual(world.escrowBalance, ESCROW_INITIAL, label + ': escrow divergiu de ' + ESCROW_INITIAL + ' para ' + world.escrowBalance);
  assert.strictEqual(world.stockMicro, STOCK_INITIAL, label + ': estoque divergiu');
  assert.strictEqual(world.dustCents, 0, label + ': dust divergiu');
}

async function main(): Promise<void> {
  const stepNames = ['escrow.credit', 'amort.baixa', 'escrow.debit', 'dust.apply', 'audit.append'];

  for (const stepName of stepNames) {
    await check('caos: queda em ' + stepName + ' -> journal compensa e restaura consistencia contabil (zero centavo perdido/duplicado)', async function () {
      const faults = new FaultInjector();
      const journal = new InMemoryJournalStore(undefined, faults);
      const world = initialWorld('tx-' + stepName);
      const saga = new DurableSaga<LedgerWorld>(makeSteps(world, faults, stepName), journal);
      const outcome = await saga.run(world);
      assert.strictEqual(outcome.ok, false, 'saga deveria falhar em ' + stepName);
      assert.strictEqual(outcome.failedAt, stepName);
      const entries = await journal.entries(world.txId);
      const undos = entries.filter(function (e) { return e.phase === 'UNDO'; }).length;
      const expectedUndos = stepNames.indexOf(stepName);
      assert.strictEqual(undos, expectedUndos, 'compensacoes incompletas no journal: ' + undos + '/' + expectedUndos);
      assertLedgerIntact(world, 'apos compensacao de ' + stepName);
      assert.strictEqual(world.auditEvents, 0, 'evento de auditoria orfao apos compensacao');
    });
  }

  await check('caos: crash do container no meio da saga -> recovery via journal restaura estado (zero orfao)', async function () {
    const faults = new FaultInjector();
    const journal = new InMemoryJournalStore(undefined, faults);
    const world = initialWorld('tx-crash');
    const saga = new DurableSaga<LedgerWorld>(makeSteps(world, faults, null), journal);
    const partial = await saga.run(world);
    assert.strictEqual(partial.ok, true, 'sem injecao a saga completa');

    const crashedWorld = initialWorld('tx-crash-2');
    const journal2 = new InMemoryJournalStore();
    const saga2 = new DurableSaga<LedgerWorld>(makeSteps(crashedWorld, faults, 'escrow.debit'), journal2);
    await saga2.run(crashedWorld);
    assertLedgerIntact(crashedWorld, 'compensacao sincrona');

    const recoveredWorld = initialWorld('tx-interrupcao');
    const journal3 = new InMemoryJournalStore();
    await journal3.beginSaga(recoveredWorld.txId, { amortBucket: 0, fractionMicro: 0 });
    await journal3.append(recoveredWorld.txId, [
      { txId: recoveredWorld.txId, step: 'escrow.credit', phase: 'DO', at: new Date().toISOString() },
      { txId: recoveredWorld.txId, step: 'escrow.credit', phase: 'OK', at: new Date().toISOString() }
    ]);
    await journal3.updateCtx(recoveredWorld.txId, { amortBucket: AMORT_BUCKET, fractionMicro: FRACTION, escrowBalance: ESCROW_INITIAL + AMORT_BUCKET, stockMicro: STOCK_INITIAL, dustCents: 0, dustApplied: 0, residualCents: RESIDUAL, auditEvents: 0 });
    await journal3.closeSaga(recoveredWorld.txId, 'INTERRUPTED');

    const saga3 = new DurableSaga<LedgerWorld>(makeSteps(recoveredWorld, faults, null), journal3);
    const recovery = await saga3.recover(recoveredWorld.txId);
    assert.strictEqual(recovery.ok, false);
    assert.strictEqual(recovery.recovered, true);
    assert.strictEqual(recoveredWorld.escrowBalance, ESCROW_INITIAL, 'recovery deixou escrow orfao: ' + recoveredWorld.escrowBalance);
    const state = await journal3.openSagaState(recoveredWorld.txId);
    assert.strictEqual(state!.status, 'COMPENSATED');
  });

  await check('caos: queda do broker apos commit do ledger -> outbox publica exatamente uma vez (sem duplicacao de evento)', async function () {
    const clockState = { offset: 0 };
    const clock = {
      nowIso: function (): string { return new Date(Date.parse('2025-06-01T12:00:00.000Z') + clockState.offset).toISOString(); },
      sleep: async function (ms: number) { clockState.offset += ms; }
    };
    const faults = new FaultInjector();
    const outbox = new InMemoryOutboxStore(clock, faults);
    faults.arm({ failPublish: 2 });
    const published: string[] = [];
    const uow = new InMemoryUnitOfWork();
    const relay = new OutboxRelay(outbox, async function (rec) {
      await faults.beforePublish();
      published.push(rec.eventId);
    }, { maxAttempts: 10, backoffMs: 500, clock: clock });

    await commitLedgerAndEvent({
      uow: uow,
      ledgerWrite: async function () { void 0; },
      outbox: outbox,
      record: { eventId: 'EVT-chaos-1', tenant: 'GOV', txId: 'tx-chaos', eventType: 'AMORTIZACAO_PARCIAL_EXECUTADA', payload: { grossCents: 100000 } },
      clock: clock
    });

    clockState.offset += 1000;
    await relay.runOnce();
    clockState.offset += 2000;
    await relay.runOnce();
    clockState.offset += 4000;
    const final = await relay.runOnce();
    assert.strictEqual(final.published.length, 1);
    assert.deepStrictEqual(published, ['EVT-chaos-1'], 'evento duplicado ou perdido: ' + JSON.stringify(published));
    assert.strictEqual(outbox.records.size, 1);
  });

  await check('caos: timeout do banco durante journal -> saga falha sem corromper journal', async function () {
    const faults = new FaultInjector();
    faults.arm({ failNextQueries: 1 });
    const journal = new InMemoryJournalStore(undefined, faults);
    const world = initialWorld('tx-dbtime');
    const saga = new DurableSaga<LedgerWorld>(makeSteps(world, faults, null), journal);
    await assert.rejects(saga.run(world), /CHAOS_DB_TIMEOUT/, 'saga deveria falhar com banco indisponivel');
    assertLedgerIntact(world, 'timeout de banco');
  });

  if (failed > 0) {
    console.error('CHAOS SAGA TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-chaos-saga.ts OK: ' + passed + ' checks (queda por passo, crash+recovery, broker, timeout DB)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

import * as assert from 'node:assert';
import {
  createDebtControlStack, ISIN_DEFAULT, TENANT_GOVERNMENTAL_DEFAULT
} from '../src/factory';
import { EngineCode } from '../src/engine';
import { buildLedgerOps } from '../src/engine';
import { SplitAmortCtx } from '../src/saga';
import { Cents, MicroFraction, assertCents } from '../src/money';
import { runTransactional, isRetryablePgError } from '../src/platform/transactional-executor';
import { InsufficientStockDb, LedgerEntryOp, NegativeBalanceError, UnitOfWork } from '../src/platform/ports';
import {
  FaultInjector, InMemoryDistributedLock, InMemoryIdempotencyStoreAsync, InMemoryLedgerStore,
  InMemoryOutboxStore, InMemoryStockStore, InMemoryUnitOfWork
} from '../src/adapters/in-memory-durable';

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

class FlakyUow implements UnitOfWork {
  public attempts = 0;
  public committed = 0;
  constructor(private readonly failFirst: number, private readonly sqlstate: string = '40001') {}

  async run<T>(fn: (tx: never) => Promise<T>): Promise<T> {
    this.attempts++;
    if (this.attempts <= this.failFirst) {
      const err = new Error('could not serialize access due to concurrent update') as Error & { code: string };
      err.code = this.sqlstate;
      throw err;
    }
    this.committed++;
    return fn({} as never);
  }
}

function zeroTrustCtx(): { deviceSig: string; kycToken: string; antifraudScore: number } {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    deviceSig: 'LOWDATAESC-SIG-V2:' + 'a'.repeat(48),
    kycToken: 'KYC-KYB.V2.PGE-SP.' + String(exp),
    antifraudScore: 95
  };
}

function buildStack(): ReturnType<typeof createDebtControlStack> & { ledger: InMemoryLedgerStore; stock: InMemoryStockStore; outbox: InMemoryOutboxStore } {
  const ledger = new InMemoryLedgerStore();
  const stock = new InMemoryStockStore();
  const outbox = new InMemoryOutboxStore();
  const stack = createDebtControlStack({
    durable: {
      idemAsync: new InMemoryIdempotencyStoreAsync(),
      lock: new InMemoryDistributedLock(),
      outbox: outbox,
      transactional: {
        uow: new InMemoryUnitOfWork(),
        ledger: ledger,
        stock: stock
      }
    }
  });
  return Object.assign(stack, { ledger: ledger, stock: stock, outbox: outbox });
}

async function main(): Promise<void> {
  await check('runTransactional faz retry em 40001 e commita na tentativa seguinte', async function () {
    const uow = new FlakyUow(2);
    let retries = 0;
    const result = await runTransactional({ uow: uow, onRetry: function () { retries++; } }, async function () {
      return 'commitado';
    });
    assert.strictEqual(result, 'commitado');
    assert.strictEqual(retries, 2);
    assert.strictEqual(uow.committed, 1);
  });

  await check('runTransactional esgota retries e propaga conflito persistente', async function () {
    const uow = new FlakyUow(99);
    await assert.rejects(
      runTransactional({ uow: uow, maxRetries: 3 }, async function () { return 1; }),
      /could not serialize access/
    );
    assert.strictEqual(uow.attempts, 3);
  });

  await check('erro de negocio NAO e re-tentado (fail-closed imediato)', async function () {
    const uow = new FlakyUow(0);
    let attempts = 0;
    await assert.rejects(
      runTransactional({ uow: uow }, async function () {
        attempts++;
        throw new Error('SALDO_INVALIDO');
      }),
      /SALDO_INVALIDO/
    );
    assert.strictEqual(attempts, 1);
  });

  await check('isRetryablePgError reconhece 40001, 40P01 e mensagens do PostgreSQL', function () {
    assert.strictEqual(isRetryablePgError({ code: '40001' }), true);
    assert.strictEqual(isRetryablePgError({ code: '40P01' }), true);
    const err = new Error('could not serialize access due to concurrent update');
    assert.strictEqual(isRetryablePgError(err), true);
    assert.strictEqual(isRetryablePgError(new Error('SALDO_INVALIDO')), false);
  });

  await check('buildLedgerOps conserva centavos: credito + debito + dust fecham com o bruto', function () {
    const ctx: SplitAmortCtx = {
      txId: 'tx-1', tenant: 'GOV', isin: ISIN_DEFAULT, operation: 'SPLIT_D0_AMORTIZACAO_LFT',
      grossCents: assertCents(100000), bps: [7500, 1700, 750, 50], escrowAccount: 'FUNDO_AMORTIZACAO_DIVIDA',
      policy: { minFractionMicro: 1 as unknown as MicroFraction, onResidual: 'ACCUMULATE', onBelowMinFraction: 'ACCUMULATE' },
      puCents: 1500000, buckets: [assertCents(75000), assertCents(17000), assertCents(7500), assertCents(500)], amortBucket: assertCents(7500),
      escrowAfter: 0 as unknown as Cents, fractionMicro: 66666 as unknown as MicroFraction, stockMicroBefore: 4000000, stockMicroAfter: 3993334,
      consumedCents: assertCents(99999), residualCents: assertCents(1), dustApplied: assertCents(1), seal: null
    };
    const ops = buildLedgerOps(ctx, 'FUNDO_AMORTIZACAO_DIVIDA');
    const escrow = ops.filter(function (o) { return o.account === 'FUNDO_AMORTIZACAO_DIVIDA'; });
    const credit = escrow.reduce(function (s, o) { return s + (o.credit || 0); }, 0);
    const debit = escrow.reduce(function (s, o) { return s + (o.debit || 0); }, 0);
    assert.strictEqual(credit, ctx.amortBucket);
    assert.strictEqual(debit, ctx.amortBucket);
    assert.strictEqual(credit - debit, 0);
    const dust = ops.filter(function (o) { return o.account.startsWith('DUST:'); });
    assert.strictEqual(dust.reduce(function (s, o) { return s + (o.credit || 0); }, 0), ctx.dustApplied);
    assert.strictEqual(ctx.buckets.reduce(function (a, b) { return a + b; }, 0), ctx.grossCents);
  });

  await check('dois clientes no mesmo milissegundo: 120 execute() com a mesma chave -> exatamente 1 execucao contabil', async function () {
    const stack = buildStack();
    await stack.ledger.ensureAccounts(null, ['FUNDO_AMORTIZACAO_DIVIDA', 'DUST:' + TENANT_GOVERNMENTAL_DEFAULT + ':' + ISIN_DEFAULT], TENANT_GOVERNMENTAL_DEFAULT);
    await stack.stock.ensureBond(null, ISIN_DEFAULT, 4000000);
    const req = {
      tenant: TENANT_GOVERNMENTAL_DEFAULT,
      operation: 'SPLIT_D0_AMORTIZACAO_LFT',
      isin: ISIN_DEFAULT,
      amountCents: assertCents(100000),
      txId: 'tx-race-mesmo-ms',
      nonce: 'nonce-unico-1',
      zeroTrust: zeroTrustCtx()
    };
    const calls = Array.from({ length: 120 }, function () { return stack.engine.execute(req); });
    const results = await Promise.all(calls);
    const executed = results.filter(function (r) { return r.code === EngineCode.OK; });
    const replayed = results.filter(function (r) { return r.code === EngineCode.IDEMPOTENT_REPLAY; });
    assert.strictEqual(executed.length, 1, 'execucoes: ' + executed.length);
    assert.strictEqual(replayed.length, 119, 'replays: ' + replayed.length);
    const escrow = (await stack.ledger.balances(null, ['FUNDO_AMORTIZACAO_DIVIDA'])).get('FUNDO_AMORTIZACAO_DIVIDA') || 0;
    assert.ok(escrow >= 0, 'escrow negativo');
  });

  await check('saldo consistente sob 60 clientes simultaneos com chaves distintas: escrow, dust e estoque fecham exatamente', async function () {
    const stack = buildStack();
    const escrowAccount = 'FUNDO_AMORTIZACAO_DIVIDA';
    const dustAccount = 'DUST:' + TENANT_GOVERNMENTAL_DEFAULT + ':' + ISIN_DEFAULT;
    await stack.ledger.ensureAccounts(null, [escrowAccount, dustAccount], TENANT_GOVERNMENTAL_DEFAULT);
    await stack.stock.ensureBond(null, ISIN_DEFAULT, 4000000);
    const initialStock = await stack.stock.stock(null, ISIN_DEFAULT);

    const requests = Array.from({ length: 60 }, function (_, i) {
      return {
        tenant: TENANT_GOVERNMENTAL_DEFAULT,
        operation: 'SPLIT_D0_AMORTIZACAO_LFT',
        isin: ISIN_DEFAULT,
        amountCents: assertCents(100000),
        txId: 'tx-conc-' + i,
        nonce: 'nonce-conc-' + i,
        zeroTrust: zeroTrustCtx()
      };
    });
    const results = await Promise.all(requests.map(function (r) { return stack.engine.execute(r); }));
    const okCount = results.filter(function (r) { return r.code === EngineCode.OK; }).length;
    assert.strictEqual(okCount, 60, 'todas as 60 transacoes deveriam commitar; falhas: ' +
      results.filter(function (r) { return r.code !== EngineCode.OK; }).map(function (r) { return r.code; }).join(','));

    const dustBalance = (await stack.ledger.balances(null, [dustAccount])).get(dustAccount) || 0;
    const expectedDust = results.reduce(function (s, r) { return s + (r.dustApplied || 0); }, 0);
    assert.strictEqual(dustBalance, expectedDust, 'dust divergiu: ' + dustBalance + ' != ' + expectedDust);

    const finalStock = await stack.stock.stock(null, ISIN_DEFAULT);
    const fractions = results.map(function (r) { return r.fraction === undefined ? 0 : (r.fraction as number); }).reduce(function (a: number, b: number) { return a + b; }, 0);
    assert.strictEqual(initialStock - finalStock, fractions, 'estoque nao bate com a soma das fracoes');

    const escrowBalance = (await stack.ledger.balances(null, [escrowAccount])).get(escrowAccount) || 0;
    assert.strictEqual(escrowBalance, 0, 'escrow liquido divergiu: ' + escrowBalance);

    const ledgerSum = stack.ledger.entries.reduce(function (s, e) { return s + (e.op.credit || 0) - (e.op.debit || 0); }, 0);
    assert.strictEqual(ledgerSum, dustBalance, 'soma do ledger-diaforico divergiu do saldo de dust');
  });

  await check('debito que deixaria saldo negativo e rejeitado pelo ledger com lock (fail-closed)', async function () {
    const ledger = new InMemoryLedgerStore();
    await ledger.ensureAccounts(null, ['CONTA_X'], 'T');
    const ops: LedgerEntryOp[] = [{ account: 'CONTA_X', debit: 500, memo: 'saque' }];
    await assert.rejects(ledger.apply({ query: async function () { return { rows: [], rowCount: 0 }; } } as never, 'tx-neg', 'T', ops), NegativeBalanceError);
  });

  await check('NegativeBalanceError e InsufficientStockDb existem para o caminho SQL', function () {
    const neg = new NegativeBalanceError('C1', -5);
    const stock = new InsufficientStockDb('ISIN', 10, 20);
    assert.strictEqual(neg.name, 'NegativeBalanceError');
    assert.strictEqual(stock.name, 'InsufficientStockDb');
  });

  if (failed > 0) {
    console.error('TRANSACTIONAL LEDGER TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-transactional-ledger.ts OK: ' + passed + ' checks (retry SERIALIZABLE, mesmo-ms, saldo sob concorrencia)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

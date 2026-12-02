import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { execSync } from 'node:child_process';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { PgIdempotencyStore, PgJournalStore, PgLedgerStore, PgOutboxStore, PgStockStore, PgUnitOfWork } from '../../src/adapters/postgres-store';
import { runTransactional } from '../../src/platform/transactional-executor';
import { RedisDistributedLock } from '../../src/adapters/redis-lock';
import { withDistributedIdempotency } from '../../src/platform/idempotency-distributed';
import { DurableSaga } from '../../src/platform/saga-durable';
import { OutboxRelay } from '../../src/platform/outbox';
import { EngineCode, OperationResult } from '../../src/engine';
import { SagaStep } from '../../src/saga';
import { Clock } from '../../src/platform/ports';
import { Cents, assertCents } from '../../src/money';
import { DEFAULT_BPS } from '../../src/engine';
import { splitByBps } from '../../src/money';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    passed++;
    console.log('  [OK] ' + name);
  } catch (err) {
    failed++;
    console.error('  [FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
  }
}

function dockerAvailable(): boolean {
  try {
    execSync('docker info', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function applySchema(pool: Pool): Promise<void> {
  const schemaPath = path.resolve(__dirname, '..', '..', 'src', 'adapters', 'schema.sql');
  await pool.query(fs.readFileSync(schemaPath, 'utf8'));
}

async function main(): Promise<void> {
  if (process.env.LOWDATAESC_SKIP_INTEGRATION === '1' || !dockerAvailable()) {
    console.log('SKIP: Docker indisponivel ou LOWDATAESC_SKIP_INTEGRATION=1 (estes testes rodam no CI com Testcontainers)');
    process.exit(0);
  }

  const { PostgreSqlContainer } = await import('@testcontainers/postgresql');
  const { RedisContainer } = await import('@testcontainers/redis');
  const [pgContainer, redisContainer] = await Promise.all([
    new PostgreSqlContainer('postgres:16-alpine').start(),
    new RedisContainer('redis:7-alpine').start()
  ]);

  const pgPool = new Pool({
    host: pgContainer.getHost(),
    port: pgContainer.getPort(),
    user: pgContainer.getUsername(),
    password: pgContainer.getPassword(),
    database: pgContainer.getDatabase()
  });
  const redis = new Redis(redisContainer.getConnectionUrl());

  try {
    await runSuite(pgPool, redis);
  } finally {
    await pgPool.end().catch(function () { void 0; });
    redis.disconnect();
    await Promise.all([pgContainer.stop(), redisContainer.stop()]).catch(function () { void 0; });
  }

  if (failed > 0) {
    console.error('INTEGRATION TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('testcontainers-concurrency.ts OK: ' + passed + ' checks');
}

async function runSuite(pgPool: Pool, redis: Redis): Promise<void> {
  await applySchema(pgPool);
  const store = new PgIdempotencyStore(pgPool);
  const lock = new RedisDistributedLock(redis as never);
  const systemClock: Clock = {
    nowIso: function () { return new Date().toISOString(); },
    sleep: function (ms: number) { return new Promise<void>(function (r) { setTimeout(r, ms); }); }
  };

  await check('100+ requisicoes concorrentes com a MESMA chave de idempotencia: exatamente 1 execucao, todos recebem o mesmo resultado', async function () {
    const key = 'idem-concorrencia-' + Date.now();
    let executions = 0;
    const winner = await withDistributedIdempotency<OperationResult>(
      { lock: lock, store: store, key: key, clock: systemClock },
      async function (): Promise<OperationResult> {
        executions++;
        await new Promise(function (r) { setTimeout(r, 30); });
        return { ok: true, code: EngineCode.OK, txId: 'tx-conc', buckets: splitByBps(assertCents(100000), DEFAULT_BPS) };
      }
    );
    const tasks: Array<Promise<{ result: OperationResult; replayed: boolean }>> = [];
    for (let i = 0; i < 120; i++) {
      tasks.push(withDistributedIdempotency<OperationResult>(
        { lock: lock, store: store, key: key, clock: systemClock },
        async function (): Promise<OperationResult> {
          executions++;
          await new Promise(function (r) { setTimeout(r, 30); });
          return { ok: true, code: EngineCode.OK, txId: 'tx-conc-DIFERENTE', buckets: [0, 0, 0, 0] as Cents[] };
        }
      ));
    }
    const results = await Promise.all(tasks);
    assert.strictEqual(executions, 1, 'executou ' + executions + ' vezes; esperado exatamente 1');
    for (const r of results) {
      assert.deepStrictEqual(r.result, winner.result, 'resultado divergente entre chamadas concorrentes');
      assert.strictEqual(r.replayed, true);
    }
    assert.strictEqual(winner.winner, true);
  });

  await check('putIfAbsent concorrente no PostgreSQL: unicidade garantida por constraint', async function () {
    const key = 'idem-putifabsent-' + Date.now();
    const rec = {
      key: key,
      resultHash: 'h'.repeat(64),
      result: { v: 1 },
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString()
    };
    const attempts = await Promise.all(Array.from({ length: 50 }, function () {
      return store.putIfAbsent(key, rec);
    }));
    const inserted = attempts.filter(function (a) { return a.inserted; });
    assert.strictEqual(inserted.length, 1, 'insercoes: ' + inserted.length + '; esperado 1');
  });

  await check('outbox FOR UPDATE SKIP LOCKED sob concorrencia: nenhuma duplicacao de publicacao', async function () {
    const outboxStore = new PgOutboxStore(pgPool);
    const stamp = Date.now();
    for (let i = 0; i < 20; i++) {
      await outboxStore.enqueue(null, { eventId: 'EVT-relay-' + stamp + '-' + i, tenant: 'GOV', txId: 'tx-r' + i, eventType: 'AUDIT', payload: { i: i } }, new Date().toISOString());
    }
    const published: string[] = [];
    const relay = new OutboxRelay(outboxStore, async function (rec) {
      await new Promise(function (r) { setTimeout(r, 5); });
      published.push(rec.eventId);
    }, { maxAttempts: 5, backoffMs: 100, batchSize: 5 });
    await Promise.all([relay.runOnce(), relay.runOnce(), relay.runOnce(), relay.runOnce()]);
    const res = await pgPool.query<{ n: string }>("SELECT count(*)::text AS n FROM outbox_events WHERE status = 'PUBLISHED' AND event_id LIKE $1", ['EVT-relay-' + stamp + '-%']);
    const publishedRows = Number(res.rows[0].n);
    assert.strictEqual(publishedRows, published.length, 'publicados divergentes: db=' + publishedRows + ' relay=' + published.length);
    assert.strictEqual(new Set(published).size, published.length, 'evento publicado em duplicidade');
  });

  await check('journal de saga duravel sob transacoes paralelas: entradas atomicas por txId', async function () {
    const journal = new PgJournalStore(pgPool);
    const stamp = Date.now();
    const txIds = ['tx-j-' + stamp + '-1', 'tx-j-' + stamp + '-2', 'tx-j-' + stamp + '-3'];
    await Promise.all(txIds.map(function (txId) { return journal.beginSaga(txId, { txId: txId }); }));
    await Promise.all(txIds.flatMap(function (txId) {
      return [
        journal.append(txId, [{ txId: txId, step: 'escrow.credit', phase: 'DO', at: new Date().toISOString() }]),
        journal.append(txId, [{ txId: txId, step: 'escrow.credit', phase: 'OK', at: new Date().toISOString() }])
      ];
    }));
    for (const txId of txIds) {
      const entries = await journal.entries(txId);
      assert.strictEqual(entries.length, 2, 'journal de ' + txId + ' incompleto');
    }
  });

  await check('saga de compensacao real contra PostgreSQL: falha e compensacao restauram estado', async function () {
    const journal = new PgJournalStore(pgPool);
    interface Ctx { txId: string; applied: number; }
    const ctx: Ctx = { txId: 'tx-recovery-' + Date.now(), applied: 0 };
    const steps: Array<SagaStep<Ctx>> = [
      {
        name: 'aplica',
        do: async function (c) { c.applied = 7; },
        undo: async function (c) { c.applied = 0; }
      },
      {
        name: 'explode',
        do: async function () { throw new Error('CHAOS_POS_APLICACAO'); },
        undo: async function () { void 0; }
      }
    ];
    const saga = new DurableSaga<Ctx>(steps, journal, systemClock);
    const outcome = await saga.run(ctx);
    assert.strictEqual(outcome.ok, false);
    assert.strictEqual(ctx.applied, 0, 'compensacao nao restaurou o estado aplicado');
    const entries = await journal.entries(ctx.txId);
    const phases = entries.map(function (e) { return e.step + ':' + e.phase; });
    assert.ok(phases.includes('aplica:OK'), 'falta OK no journal: ' + phases.join(','));
    assert.ok(phases.includes('aplica:UNDO'), 'falta UNDO no journal: ' + phases.join(','));
  });

  await check('saldo sob 100 clientes simultaneos no MESMO milissegundo: FOR UPDATE + SERIALIZABLE + retry = zero lost update, zero saldo negativo', async function () {
    const ledger = new PgLedgerStore(pgPool);
    const account = 'CONTA_CORRIDA-' + Date.now();
    await ledger.ensureAccounts(null, [account], 'GOV');
    await pgPool.query('UPDATE escrow_balances SET balance = 1000000 WHERE account = $1', [account]);

    const operations = Array.from({ length: 100 }, function (_, i) {
      const deposit = i % 2 === 0;
      const amount = 1000 + i;
      return runTransactional({ uow: new PgUnitOfWork(pgPool), maxRetries: 8 }, async function (tx) {
        const ops = deposit
          ? [{ account: account, credit: amount, memo: 'deposito-' + i }]
          : [{ account: account, debit: amount, memo: 'saque-' + i }];
        return ledger.apply(tx, 'tx-run-' + i, 'GOV', ops);
      });
    });
    const settled = await Promise.allSettled(operations);
    const fulfilled = settled.filter(function (r) { return r.status === 'fulfilled'; }).length;
    const rejected = settled.filter(function (r) { return r.status === 'rejected'; });
    const netExpected = Array.from({ length: 100 }, function (_, i) {
      return i % 2 === 0 ? 1000 + i : -(1000 + i);
    }).reduce(function (a, b) { return a + b; }, 0);

    void rejected; void netExpected;
    const finalRow = await pgPool.query<{ balance: string }>('SELECT balance FROM escrow_balances WHERE account = $1', [account]);
    const finalBalance = Number(finalRow.rows[0].balance);
    assert.ok(finalBalance >= 0, 'saldo negativo no fim: ' + finalBalance);
    assert.ok(fulfilled >= 50, 'muitas transacoes abortadas mesmo com retry: ' + fulfilled + '/100');
    const entriesRes = await pgPool.query<{ s: string }>('SELECT COALESCE(SUM(credit - debit), 0)::text AS s FROM escrow_entries WHERE account = $1', [account]);
    const entriesNet = Number(entriesRes.rows[0].s);
    assert.strictEqual(finalBalance, 1000000 + entriesNet,
      'saldo final (' + finalBalance + ') divergiu do ledger aplicado (' + entriesNet + ') - lost update detectado');
  });

  await check('saque concorrente além do saldo: exatamente os saques cobertos passam, saldo nunca negativa', async function () {
    const ledger = new PgLedgerStore(pgPool);
    const account = 'CONTA_OVERDRAFT-' + Date.now();
    await ledger.ensureAccounts(null, [account], 'GOV');
    await pgPool.query('UPDATE escrow_balances SET balance = 5000 WHERE account = $1', [account]);
    const withdrawals = Array.from({ length: 20 }, function (_, i) {
      return runTransactional({ uow: new PgUnitOfWork(pgPool), maxRetries: 6 }, async function (tx) {
        return ledger.apply(tx, 'tx-wd-' + i, 'GOV', [{ account: account, debit: 1000, memo: 'saque-' + i }]);
      });
    });
    const settled = await Promise.allSettled(withdrawals);
    const ok = settled.filter(function (r) { return r.status === 'fulfilled'; }).length;
    assert.strictEqual(ok, 5, 'deveriam passar exatamente 5 saques de 1000 sobre saldo 5000; passaram ' + ok);
    const finalRow = await pgPool.query<{ balance: string }>('SELECT balance FROM escrow_balances WHERE account = $1', [account]);
    assert.strictEqual(Number(finalRow.rows[0].balance), 0, 'saldo deveria terminar exatamente em 0');
  });

  await check('baixa de estoque concorrente (mesmo ISIN, mesmo ms): FOR UPDATE serializa e CHECK impede estoque negativo', async function () {
    const stock = new PgStockStore(pgPool);
    const isin = 'BRSTNCLF1RC4-CONC-' + Date.now();
    await stock.ensureBond(null, isin, 50000);
    const debits = Array.from({ length: 60 }, function (_, i) {
      return runTransactional({ uow: new PgUnitOfWork(pgPool), maxRetries: 6 }, async function (tx) {
        return stock.debit(tx, isin, 1000);
      });
    });
    const settled = await Promise.allSettled(debits);
    const ok = settled.filter(function (r) { return r.status === 'fulfilled'; }).length;
    assert.strictEqual(ok, 50, 'deveriam passar exatamente 50 baixas de 1000 micro sobre estoque 50000; passaram ' + ok);
    const finalStock = await stock.stock(null, isin);
    assert.strictEqual(finalStock, 0, 'estoque final deveria ser 0');
  });

  await check('UnitOfWork SERIALIZABLE impede lost update sob concorrencia', async function () {
    const uow = new PgUnitOfWork(pgPool);
    await pgPool.query('CREATE TABLE IF NOT EXISTS unitofwork_probe (id TEXT PRIMARY KEY, v INTEGER)');
    await pgPool.query('DELETE FROM unitofwork_probe WHERE id = $1', ['probe']);
    await pgPool.query('INSERT INTO unitofwork_probe (id, v) VALUES ($1, 0)', ['probe']);
    const probe = function (): Promise<number> {
      return uow.run(async function (tx) {
        const r = await tx.query<{ v: number }>('SELECT v FROM unitofwork_probe WHERE id = $1', ['probe']);
        await new Promise(function (res) { setTimeout(res, 20); });
        await tx.query('UPDATE unitofwork_probe SET v = $1 WHERE id = $2', [r.rows[0].v + 1, 'probe']);
        return r.rows[0].v + 1;
      });
    };
    const results = await Promise.allSettled([probe(), probe()]);
    const okCount = results.filter(function (r) { return r.status === 'fulfilled'; }).length;
    const final = await pgPool.query<{ v: number }>('SELECT v FROM unitofwork_probe WHERE id = $1', ['probe']);
    assert.ok(
      okCount === 1 || final.rows[0].v === 2,
      'SERIALIZABLE deveria abortar conflito (ok=' + okCount + ', v=' + final.rows[0].v + ')'
    );
  });
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

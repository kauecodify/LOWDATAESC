import {
  IdempotencyRecord, InsufficientStockDb, JournalEntryInput, JournalStore, LedgerEntryOp,
  LedgerStore, NegativeBalanceError, OutboxRecord, OutboxRecordInput,
  OutboxStore, PutIfAbsentOutcome, SagaStateRow, SqlExecutor, StockStore, UnitOfWork
} from '../platform/ports';

export interface PgPoolLike {
  query<T = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
  connect(): Promise<PgClientLike>;
}

export interface PgClientLike {
  query<T = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
  release(err?: boolean): void;
}

export class PgUnitOfWork implements UnitOfWork {
  constructor(private readonly pool: PgPoolLike) {}

  async run<T>(fn: (tx: SqlExecutor) => Promise<T>, opts?: { isolation?: 'SERIALIZABLE' | 'REPEATABLE READ' | 'READ COMMITTED' }): Promise<T> {
    const client = await this.pool.connect();
    const isolation = opts?.isolation === undefined ? 'SERIALIZABLE' : opts.isolation;
    try {
      await client.query('BEGIN ISOLATION LEVEL ' + isolation);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { void 0; }
      throw err;
    } finally {
      client.release();
    }
  }
}

export class PgIdempotencyStore {
  constructor(private readonly pool: PgPoolLike) {}

  async get(key: string): Promise<IdempotencyRecord | null> {
    const res = await this.pool.query<{
      key: string; result_hash: string; result: unknown; created_at: string; expires_at: string;
    }>('SELECT key, result_hash, result, created_at, expires_at FROM idempotency_keys WHERE key = $1', [key]);
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    if (Date.parse(row.expires_at) <= Date.now()) return null;
    return {
      key: row.key,
      resultHash: row.result_hash,
      result: typeof row.result === 'string' ? JSON.parse(row.result) : row.result,
      createdAt: row.created_at,
      expiresAt: row.expires_at
    };
  }

  async putIfAbsent(key: string, rec: IdempotencyRecord): Promise<PutIfAbsentOutcome> {
    const res = await this.pool.query<{ key: string }>(
      'INSERT INTO idempotency_keys (key, result_hash, result, created_at, expires_at) VALUES ($1, $2, $3, $4, $5) ' +
      'ON CONFLICT (key) DO NOTHING RETURNING key',
      [key, rec.resultHash, JSON.stringify(rec.result), rec.createdAt, rec.expiresAt]
    );
    if (res.rows.length > 0) return { inserted: true };
    const existing = await this.get(key);
    if (!existing) {
      const expired = await this.pool.query(
        'DELETE FROM idempotency_keys WHERE key = $1 AND expires_at <= now()',
        [key]
      );
      if ((expired.rowCount || 0) > 0) return this.putIfAbsent(key, rec);
      throw new Error('IDEMPOTENCY_RACE: registro ' + key + ' ausente apos conflito');
    }
    return { inserted: false, existing: existing };
  }
}

interface JournalRow {
  tx_id: string; step: string; phase: string; at: string; seq: string;
}

interface BalanceRow { account: string; balance: string; }

export class PgLedgerStore implements LedgerStore {
  constructor(private readonly pool: PgPoolLike) {}

  async ensureAccounts(tx: SqlExecutor | null, accounts: readonly string[], tenant: string): Promise<void> {
    const executor = tx || this.pool;
    for (const account of accounts) {
      await executor.query(
        'INSERT INTO escrow_balances (account, tenant, balance) VALUES ($1, $2, 0) ON CONFLICT (account) DO NOTHING',
        [account, tenant]
      );
    }
  }

  async balances(tx: SqlExecutor | null, accounts: readonly string[]): Promise<Map<string, number>> {
    const executor = tx || this.pool;
    const res = await executor.query<BalanceRow>(
      'SELECT account, balance FROM escrow_balances WHERE account = ANY($1)',
      [accounts as unknown as string[]]
    );
    const map = new Map<string, number>();
    for (const row of res.rows) map.set(row.account, Number(row.balance));
    return map;
  }

  async apply(tx: SqlExecutor, txId: string, tenant: string, ops: readonly LedgerEntryOp[]): Promise<Map<string, number>> {
    if (ops.length === 0) return new Map();
    const accounts = Array.from(new Set(ops.map(function (o) { return o.account; }))).sort();
    const locked = await tx.query<BalanceRow>(
      'SELECT account, balance FROM escrow_balances WHERE account = ANY($1) ORDER BY account FOR UPDATE',
      [accounts as unknown as string[]]
    );
    const balances = new Map<string, number>();
    for (const row of locked.rows) balances.set(row.account, Number(row.balance));
    for (const account of accounts) {
      if (!balances.has(account)) {
        throw new Error('ESCROW_ACCOUNT_MISSING: conta ' + account + ' nao registrada (chame ensureAccounts)');
      }
    }
    const after = new Map(balances);
    for (const op of ops) {
      const debit = op.debit === undefined ? 0 : op.debit;
      const credit = op.credit === undefined ? 0 : op.credit;
      const next = after.get(op.account)! + credit - debit;
      if (!Number.isInteger(next)) throw new Error('LEDGER_NON_INTEGER: lancamento nao inteiro para ' + op.account);
      if (next < 0) throw new NegativeBalanceError(op.account, next);
      after.set(op.account, next);
    }
    for (const account of accounts) {
      await tx.query('UPDATE escrow_balances SET balance = $2, updated_at = now() WHERE account = $1', [account, after.get(account)!]);
    }
    for (const op of ops) {
      await tx.query(
        'INSERT INTO escrow_entries (tx_id, tenant, account, isin, debit, credit, memo) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [txId, tenant, op.account, op.isin || null, op.debit === undefined ? 0 : op.debit, op.credit === undefined ? 0 : op.credit, op.memo]
      );
    }
    return after;
  }
}

interface StockRow { isin: string; stock_micro: string; }

export class PgStockStore implements StockStore {
  constructor(private readonly pool: PgPoolLike) {}

  async ensureBond(tx: SqlExecutor | null, isin: string, initialStockMicro: number): Promise<void> {
    const executor = tx || this.pool;
    await executor.query(
      'INSERT INTO bond_stock (isin, stock_micro) VALUES ($1, $2) ON CONFLICT (isin) DO NOTHING',
      [isin, initialStockMicro]
    );
  }

  async stock(tx: SqlExecutor | null, isin: string): Promise<number> {
    const executor = tx || this.pool;
    const res = await executor.query<StockRow>('SELECT stock_micro FROM bond_stock WHERE isin = $1', [isin]);
    if (res.rows.length === 0) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    return Number(res.rows[0].stock_micro);
  }

  async debit(tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number> {
    const res = await tx.query<StockRow>(
      'SELECT stock_micro FROM bond_stock WHERE isin = $1 FOR UPDATE',
      [isin]
    );
    if (res.rows.length === 0) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    const current = Number(res.rows[0].stock_micro);
    if (current < fractionMicro) throw new InsufficientStockDb(isin, current, fractionMicro);
    const after = current - fractionMicro;
    await tx.query('UPDATE bond_stock SET stock_micro = $2, updated_at = now() WHERE isin = $1', [isin, after]);
    return after;
  }

  async credit(tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number> {
    const res = await tx.query<StockRow>(
      'SELECT stock_micro FROM bond_stock WHERE isin = $1 FOR UPDATE',
      [isin]
    );
    if (res.rows.length === 0) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    const after = Number(res.rows[0].stock_micro) + fractionMicro;
    await tx.query('UPDATE bond_stock SET stock_micro = $2, updated_at = now() WHERE isin = $1', [isin, after]);
    return after;
  }
}

export class PgJournalStore implements JournalStore {
  constructor(private readonly pool: PgPoolLike) {}

  async beginSaga(txId: string, ctx: unknown): Promise<void> {
    await this.pool.query(
      'INSERT INTO saga_state (tx_id, status, ctx) VALUES ($1, $2, $3) ON CONFLICT (tx_id) DO NOTHING',
      [txId, 'RUNNING', JSON.stringify(ctx === undefined ? null : ctx)]
    );
  }

  async updateCtx(txId: string, ctx: unknown): Promise<void> {
    await this.pool.query('UPDATE saga_state SET ctx = $2, updated_at = now() WHERE tx_id = $1', [txId, JSON.stringify(ctx === undefined ? null : ctx)]);
  }

  async append(txId: string, entries: readonly JournalEntryInput[]): Promise<void> {
    if (entries.length === 0) return;
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [txId]);
      for (const e of entries) {
        await client.query(
          'INSERT INTO saga_entries (tx_id, step, phase, at) VALUES ($1, $2, $3, $4)',
          [e.txId, e.step, e.phase, e.at]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { void 0; }
      throw err;
    } finally {
      client.release();
    }
  }

  async entries(txId: string): Promise<JournalEntryInput[]> {
    const res = await this.pool.query<JournalRow>(
      'SELECT tx_id, step, phase, at FROM saga_entries WHERE tx_id = $1 ORDER BY seq ASC',
      [txId]
    );
    return res.rows.map(function (row) {
      return { txId: row.tx_id, step: row.step, phase: row.phase as JournalEntryInput['phase'], at: row.at };
    });
  }

  async closeSaga(txId: string, status: SagaStateRow['status']): Promise<void> {
    await this.pool.query('UPDATE saga_state SET status = $2 WHERE tx_id = $1', [txId, status]);
  }

  async openSagaState(txId: string): Promise<SagaStateRow | null> {
    const res = await this.pool.query<{ tx_id: string; status: string; ctx: unknown }>(
      'SELECT tx_id, status, ctx FROM saga_state WHERE tx_id = $1 FOR UPDATE',
      [txId]
    );
    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    return {
      txId: row.tx_id,
      status: row.status as SagaStateRow['status'],
      ctx: typeof row.ctx === 'string' ? JSON.parse(row.ctx) : row.ctx
    };
  }

  async interruptedTxIds(limit?: number): Promise<Array<{ txId: string; ctx: unknown }>> {
    const res = await this.pool.query<{ tx_id: string; ctx: unknown }>(
      'SELECT tx_id, ctx FROM saga_state WHERE status IN ($1, $2) ORDER BY tx_id LIMIT $3',
      ['RUNNING', 'INTERRUPTED', limit === undefined ? 100 : limit]
    );
    return res.rows.map(function (row) {
      return { txId: row.tx_id, ctx: typeof row.ctx === 'string' ? JSON.parse(row.ctx) : row.ctx };
    });
  }
}

interface OutboxRow {
  id: string; event_id: string; tenant: string; tx_id: string; event_type: string;
  payload_canonical: string; status: string; attempts: number; next_attempt_at: string;
  last_error: string | null; created_at: string;
}

function rowToOutbox(row: OutboxRow): OutboxRecord {
  return {
    id: row.id,
    eventId: row.event_id,
    tenant: row.tenant,
    txId: row.tx_id,
    eventType: row.event_type,
    payloadCanonical: row.payload_canonical,
    status: row.status as OutboxRecord['status'],
    attempts: Number(row.attempts),
    nextAttemptAt: row.next_attempt_at,
    lastError: row.last_error,
    createdAt: row.created_at
  };
}

export class PgOutboxStore implements OutboxStore {
  constructor(private readonly pool: PgPoolLike) {}

  async enqueue(tx: SqlExecutor | null, record: OutboxRecordInput, at: string): Promise<OutboxRecord> {
    const executor = tx || this.pool;
    const res = await executor.query<OutboxRow>(
      'INSERT INTO outbox_events (event_id, tenant, tx_id, event_type, payload_canonical, status, attempts, next_attempt_at, created_at) ' +
      'VALUES ($1, $2, $3, $4, $5, $6, 0, $7, $7) RETURNING *',
      [record.eventId, record.tenant, record.txId, record.eventType, JSON.stringify(record.payload), 'PENDING', at]
    );
    return rowToOutbox(res.rows[0]);
  }

  async pollPending(limit: number, now: string): Promise<OutboxRecord[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<OutboxRow>(
        'SELECT * FROM outbox_events WHERE status = $1 AND next_attempt_at <= $2 ORDER BY created_at ASC LIMIT $3 FOR UPDATE SKIP LOCKED',
        ['PENDING', now, limit]
      );
      await client.query('COMMIT');
      return res.rows.map(rowToOutbox);
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch { void 0; }
      throw err;
    } finally {
      client.release();
    }
  }

  async markPublished(ids: readonly string[], at: string): Promise<void> {
    if (ids.length === 0) return;
    await this.pool.query('UPDATE outbox_events SET status = $1, last_error = NULL WHERE id = ANY($2::text[])', ['PUBLISHED', ids]);
    void at;
  }

  async markFailed(id: string, error: string, nextAttemptAt: string, at: string): Promise<void> {
    await this.pool.query(
      'UPDATE outbox_events SET attempts = attempts + 1, last_error = $2, next_attempt_at = $3, updated_at = $4 WHERE id = $1',
      [id, error, nextAttemptAt, at]
    );
  }

  async markPoisoned(id: string, error: string, at: string): Promise<void> {
    await this.pool.query(
      'UPDATE outbox_events SET attempts = attempts + 1, last_error = $2, status = $3, next_attempt_at = $4, updated_at = $4 WHERE id = $1',
      [id, error, 'FAILED', at]
    );
  }
}

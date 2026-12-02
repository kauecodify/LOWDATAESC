import { canonicalJson } from '../canonical';
import {
  Clock, IdempotencyRecord, InsufficientStockDb, JournalEntryInput, JournalStore, LedgerEntryOp,
  LedgerStore, NegativeBalanceError, OutboxRecord, OutboxRecordInput,
  OutboxStore, PutIfAbsentOutcome, SagaStateRow, SqlExecutor, StockStore, SystemClock
} from '../platform/ports';

export interface FaultConfig {
  failNextQueries?: number;
  latencyPerQueryMs?: number;
  crashOnPhase?: string;
  failPublish?: number;
}

export class FaultInjector {
  private cfg: FaultConfig = {};
  private remainingFails = 0;

  arm(cfg: FaultConfig): void {
    this.cfg = cfg;
    this.remainingFails = cfg.failNextQueries === undefined ? 0 : cfg.failNextQueries;
  }

  disarm(): void {
    this.cfg = {};
    this.remainingFails = 0;
  }

  shouldCrash(phase: string): boolean {
    return this.cfg.crashOnPhase === phase;
  }

  async beforeQuery(): Promise<void> {
    const latency = this.cfg.latencyPerQueryMs || 0;
    if (latency > 0) {
      await new Promise<void>(function (r) { setTimeout(r, latency); });
    }
    if (this.remainingFails > 0) {
      this.remainingFails--;
      throw new Error('CHAOS_DB_TIMEOUT: banco indisponivel (injecao de falha)');
    }
  }

  async beforePublish(): Promise<void> {
    if ((this.cfg.failPublish === undefined ? 0 : this.cfg.failPublish) > 0) {
      this.cfg.failPublish = this.cfg.failPublish! - 1;
      throw new Error('CHAOS_BROKER_DOWN: broker indisponivel (injecao de falha)');
    }
  }
}

export class InMemoryJournalStore implements JournalStore {
  readonly entriesByTx = new Map<string, JournalEntryInput[]>();
  readonly stateByTx = new Map<string, SagaStateRow>();
  private seq = 0;

  constructor(private readonly clock: Clock = new SystemClock(), private readonly faults?: FaultInjector) {}

  async append(txId: string, entries: readonly JournalEntryInput[]): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    let list = this.entriesByTx.get(txId);
    if (!list) { list = []; this.entriesByTx.set(txId, list); }
    for (const e of entries) {
      this.seq++;
      list.push({ txId: e.txId, step: e.step, phase: e.phase, at: e.at || this.clock.nowIso() });
    }
  }

  async entries(txId: string): Promise<JournalEntryInput[]> {
    if (this.faults) await this.faults.beforeQuery();
    return (this.entriesByTx.get(txId) || []).slice();
  }

  async beginSaga(txId: string, ctx: unknown): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    this.stateByTx.set(txId, { txId: txId, status: 'RUNNING', ctx: ctx });
  }

  async updateCtx(txId: string, ctx: unknown): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    const row = this.stateByTx.get(txId);
    if (row) row.ctx = JSON.parse(JSON.stringify(ctx));
  }

  async closeSaga(txId: string, status: SagaStateRow['status']): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    const row = this.stateByTx.get(txId);
    if (row) row.status = status;
  }

  async openSagaState(txId: string): Promise<SagaStateRow | null> {
    if (this.faults) await this.faults.beforeQuery();
    return this.stateByTx.get(txId) || null;
  }

  async interruptedTxIds(limit?: number): Promise<Array<{ txId: string; ctx: unknown }>> {
    if (this.faults) await this.faults.beforeQuery();
    const out: Array<{ txId: string; ctx: unknown }> = [];
    for (const row of this.stateByTx.values()) {
      if (row.status === 'RUNNING' || row.status === 'INTERRUPTED') {
        out.push({ txId: row.txId, ctx: row.ctx });
        if (limit !== undefined && out.length >= limit) break;
      }
    }
    return out;
  }

  currentSeq(): number { return this.seq; }
}

export class InMemoryIdempotencyStoreAsync {
  readonly records = new Map<string, IdempotencyRecord>();
  private readonly faults?: FaultInjector;

  constructor(faults?: FaultInjector) { this.faults = faults; }

  async get(key: string): Promise<IdempotencyRecord | null> {
    if (this.faults) await this.faults.beforeQuery();
    const rec = this.records.get(key);
    if (!rec) return null;
    if (Date.parse(new Date().toISOString()) >= Date.parse(rec.expiresAt)) return null;
    return rec;
  }

  async putIfAbsent(key: string, rec: IdempotencyRecord): Promise<PutIfAbsentOutcome> {
    if (this.faults) await this.faults.beforeQuery();
    const existing = this.records.get(key);
    if (existing) return { inserted: false, existing: existing };
    this.records.set(key, rec);
    return { inserted: true };
  }
}

interface LockRow { token: string; expiresAtMs: number; }

export class InMemoryDistributedLock {
  private readonly locks = new Map<string, LockRow>();
  private readonly faults?: FaultInjector;

  constructor(faults?: FaultInjector) { this.faults = faults; }

  async acquire(key: string, ttlMs: number): Promise<{ release(): Promise<void> }> {
    if (this.faults) await this.faults.beforeQuery();
    const self = this;
    const token = 'tok-' + Math.random().toString(36).slice(2) + '-' + Date.now();
    const deadline = Date.now() + 5000;
    for (;;) {
      const existing = this.locks.get(key);
      if (!existing || existing.expiresAtMs <= Date.now()) {
        this.locks.set(key, { token: token, expiresAtMs: Date.now() + ttlMs });
        return {
          release: async function (): Promise<void> {
            if (self.faults) await self.faults.beforeQuery();
            const row = self.locks.get(key);
            if (row && row.token === token) self.locks.delete(key);
          }
        };
      }
      if (Date.now() > deadline) throw new Error('LOCK_ACQUISITION_TIMEOUT: ' + key);
      await new Promise<void>(function (r) { setTimeout(r, 5); });
    }
  }
}

export class InMemoryOutboxStore implements OutboxStore {
  readonly records = new Map<string, OutboxRecord>();
  private readonly faults?: FaultInjector;
  private readonly clock: Clock;

  constructor(clock: Clock = new SystemClock(), faults?: FaultInjector) {
    this.clock = clock;
    this.faults = faults;
  }

  async enqueue(tx: SqlExecutor | null, record: OutboxRecordInput, at: string): Promise<OutboxRecord> {
    if (this.faults) await this.faults.beforeQuery();
    void tx;
    const rec: OutboxRecord = {
      id: 'OBX-' + record.eventId,
      eventId: record.eventId,
      tenant: record.tenant,
      txId: record.txId,
      eventType: record.eventType,
      payloadCanonical: canonicalJson(record.payload),
      status: 'PENDING',
      attempts: 0,
      nextAttemptAt: at,
      lastError: null,
      createdAt: at
    };
    this.records.set(rec.id, rec);
    return rec;
  }

  async pollPending(limit: number, now: string): Promise<OutboxRecord[]> {
    if (this.faults) await this.faults.beforeQuery();
    const nowMs = Date.parse(now);
    const out: OutboxRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.status === 'PENDING' && Date.parse(rec.nextAttemptAt) <= nowMs) {
        out.push(rec);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  async markPublished(ids: readonly string[], at: string): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    for (const id of ids) {
      const rec = this.records.get(id);
      if (rec) { rec.status = 'PUBLISHED'; rec.nextAttemptAt = at; }
    }
  }

  async markFailed(id: string, error: string, nextAttemptAt: string, _at: string): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    const rec = this.records.get(id);
    if (!rec) return;
    rec.attempts++;
    rec.lastError = error;
    rec.nextAttemptAt = nextAttemptAt;
  }

  async markPoisoned(id: string, error: string, at: string): Promise<void> {
    if (this.faults) await this.faults.beforeQuery();
    const rec = this.records.get(id);
    if (!rec) return;
    rec.attempts++;
    rec.lastError = error;
    rec.nextAttemptAt = at;
    rec.status = 'FAILED';
  }

  publishedIds(): string[] {
    return Array.from(this.records.values()).filter(function (r) { return r.status === 'PUBLISHED'; }).map(function (r) { return r.id; });
  }
}

export class InMemoryLedgerStore implements LedgerStore {
  readonly balancesByAccount = new Map<string, number>();
  readonly entries: Array<{ txId: string; tenant: string; op: LedgerEntryOp; at: string }> = [];

  async ensureAccounts(_tx: SqlExecutor | null, accounts: readonly string[], _tenant: string): Promise<void> {
    for (const account of accounts) {
      if (!this.balancesByAccount.has(account)) this.balancesByAccount.set(account, 0);
    }
  }

  async balances(_tx: SqlExecutor | null, accounts: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const account of accounts) {
      out.set(account, this.balancesByAccount.get(account) || 0);
    }
    return out;
  }

  async apply(tx: SqlExecutor, txId: string, tenant: string, ops: readonly LedgerEntryOp[]): Promise<Map<string, number>> {
    void tx;
    const after = new Map<string, number>();
    for (const [account, balance] of this.balancesByAccount) after.set(account, balance);
    for (const op of ops) {
      const current = after.get(op.account);
      if (current === undefined) throw new Error('ESCROW_ACCOUNT_MISSING: ' + op.account);
      const next = current + (op.credit || 0) - (op.debit || 0);
      if (next < 0) throw new NegativeBalanceError(op.account, next);
      after.set(op.account, next);
    }
    for (const [account, balance] of after) this.balancesByAccount.set(account, balance);
    for (const op of ops) {
      this.entries.push({ txId: txId, tenant: tenant, op: op, at: new Date().toISOString() });
    }
    return after;
  }
}

export class InMemoryStockStore implements StockStore {
  readonly stockByIsin = new Map<string, number>();

  async ensureBond(_tx: SqlExecutor | null, isin: string, initialStockMicro: number): Promise<void> {
    if (!this.stockByIsin.has(isin)) this.stockByIsin.set(isin, initialStockMicro);
  }

  async stock(_tx: SqlExecutor | null, isin: string): Promise<number> {
    const v = this.stockByIsin.get(isin);
    if (v === undefined) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    return v;
  }

  async debit(_tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number> {
    const current = this.stockByIsin.get(isin);
    if (current === undefined) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    if (current < fractionMicro) throw new InsufficientStockDb(isin, current, fractionMicro);
    const after = current - fractionMicro;
    this.stockByIsin.set(isin, after);
    return after;
  }

  async credit(_tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number> {
    const current = this.stockByIsin.get(isin);
    if (current === undefined) throw new Error('BOND_NOT_REGISTERED: ' + isin);
    const after = current + fractionMicro;
    this.stockByIsin.set(isin, after);
    return after;
  }
}

export class InMemoryUnitOfWork {
  private readonly faults?: FaultInjector;
  public rolledBack = 0;
  public committed = 0;

  constructor(faults?: FaultInjector) { this.faults = faults; }

  async run<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    const tx: SqlExecutor = {
      query: async function () { return { rows: [], rowCount: 0 }; }
    };
    try {
      if (this.faults && this.faults.shouldCrash('mid-tx')) {
        throw new Error('CHAOS_CRASH_MID_TX: processo morreu no meio da transacao');
      }
      const result = await fn(tx);
      this.committed++;
      return result;
    } catch (err) {
      this.rolledBack++;
      throw err;
    }
  }
}

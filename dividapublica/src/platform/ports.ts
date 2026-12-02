export const CRITICAL_PATH_TIMEOUT_MS = 50;
export const DEFAULT_LOCK_TTL_MS = 10_000;
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export interface SqlExecutor {
  query<T = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<{ rows: T[]; rowCount: number | null }>;
}

export interface UnitOfWork {
  run<T>(fn: (tx: SqlExecutor) => Promise<T>, opts?: { isolation?: 'SERIALIZABLE' | 'REPEATABLE READ' | 'READ COMMITTED' }): Promise<T>;
}

export interface IdempotencyRecord {
  key: string;
  resultHash: string;
  result: unknown;
  createdAt: string;
  expiresAt: string;
}

export interface PutIfAbsentOutcome {
  inserted: boolean;
  existing?: IdempotencyRecord;
}

export interface IdempotencyStoreAsync {
  get(key: string): Promise<IdempotencyRecord | null>;
  putIfAbsent(key: string, rec: IdempotencyRecord): Promise<PutIfAbsentOutcome>;
}

export interface DistributedLock {
  acquire(key: string, ttlMs: number): Promise<LockHandle>;
}

export interface LockHandle {
  release(): Promise<void>;
}

export class LockAcquisitionTimeout extends Error {
  readonly key: string;
  constructor(key: string, waitedMs: number) {
    super('LOCK_ACQUISITION_TIMEOUT: ' + key + ' (esperou ' + waitedMs + 'ms) - fail-closed');
    this.name = 'LockAcquisitionTimeout';
    this.key = key;
  }
}

export async function withLock<T>(lock: DistributedLock, key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const handle = await lock.acquire(key, ttlMs);
  try {
    return await fn();
  } finally {
    await handle.release();
  }
}

export type SagaPhase = 'DO' | 'OK' | 'UNDO' | 'FAIL' | 'COMPENSATED';

export interface JournalEntryInput {
  txId: string;
  step: string;
  phase: SagaPhase;
  at: string;
}

export interface SagaStateRow {
  txId: string;
  status: 'RUNNING' | 'COMMITTED' | 'COMPENSATED' | 'INTERRUPTED';
  ctx: unknown;
}

export interface JournalStore {
  append(txId: string, entries: readonly JournalEntryInput[]): Promise<void>;
  entries(txId: string): Promise<JournalEntryInput[]>;
  beginSaga(txId: string, ctx: unknown): Promise<void>;
  updateCtx(txId: string, ctx: unknown): Promise<void>;
  closeSaga(txId: string, status: SagaStateRow['status']): Promise<void>;
  openSagaState(txId: string): Promise<SagaStateRow | null>;
  interruptedTxIds(limit?: number): Promise<Array<{ txId: string; ctx: unknown }>>;
}

export interface OutboxRecord {
  id: string;
  eventId: string;
  tenant: string;
  txId: string;
  eventType: string;
  payloadCanonical: string;
  status: 'PENDING' | 'PUBLISHED' | 'FAILED';
  attempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  createdAt: string;
}

export interface OutboxRecordInput {
  eventId: string;
  tenant: string;
  txId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export interface OutboxStore {
  enqueue(tx: SqlExecutor | null, record: OutboxRecordInput, at: string): Promise<OutboxRecord>;
  pollPending(limit: number, now: string): Promise<OutboxRecord[]>;
  markPublished(ids: readonly string[], at: string): Promise<void>;
  markFailed(id: string, error: string, nextAttemptAt: string, at: string): Promise<void>;
  markPoisoned(id: string, error: string, at: string): Promise<void>;
}

export interface LedgerEntryOp {
  account: string;
  isin?: string;
  debit?: number;
  credit?: number;
  memo: string;
}

export interface LedgerStore {
  ensureAccounts(tx: SqlExecutor | null, accounts: readonly string[], tenant: string): Promise<void>;
  apply(tx: SqlExecutor, txId: string, tenant: string, ops: readonly LedgerEntryOp[]): Promise<Map<string, number>>;
  balances(tx: SqlExecutor | null, accounts: readonly string[]): Promise<Map<string, number>>;
}

export interface StockStore {
  ensureBond(tx: SqlExecutor | null, isin: string, initialStockMicro: number): Promise<void>;
  debit(tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number>;
  credit(tx: SqlExecutor, isin: string, fractionMicro: number): Promise<number>;
  stock(tx: SqlExecutor | null, isin: string): Promise<number>;
}

export class NegativeBalanceError extends Error {
  readonly account: string;
  readonly balance: number;
  constructor(account: string, balance: number) {
    super('NEGATIVE_BALANCE: conta ' + account + ' ficaria com ' + balance + ' centavos - transacao rejeitada sob lock');
    this.name = 'NegativeBalanceError';
    this.account = account;
    this.balance = balance;
  }
}

export class InsufficientStockDb extends Error {
  readonly isin: string;
  constructor(isin: string, stockMicro: number, requested: number) {
    super('INSUFFICIENT_STOCK_DB: estoque de ' + isin + ' (' + stockMicro + ') insuficiente para baixa de ' + requested);
    this.name = 'InsufficientStockDb';
    this.isin = isin;
  }
}

export interface HsmSignature {
  keyId: string;
  algorithm: 'HMAC-SHA256' | 'ECDSA-P256' | 'RSA-PSS';
  signatureHex: string;
  signedAt: string;
}

export interface HsmSigner {
  sign(canonicalPayload: string, keyRef: string): Promise<HsmSignature>;
  verify(canonicalPayload: string, signature: HsmSignature, keyRef: string): Promise<boolean>;
}

export interface SelicSettlementOrder {
  txId: string;
  tenant: string;
  isin: string;
  amountCents: number;
  operation: string;
}

export interface SelicSettlementReceipt {
  txId: string;
  stnProtocol: string;
  status: 'SETTLED_D0' | 'QUEUED' | 'REJECTED';
  settledAt: string | null;
}

export interface SelicSettlementGateway {
  settleD0(order: SelicSettlementOrder): Promise<SelicSettlementReceipt>;
}

export interface KycVerdict {
  approved: boolean;
  provider: string;
  reason: string | null;
  degraded: boolean;
  checkedAt: string;
}

export interface KycProvider {
  verify(input: { tenant: string; txId: string; deviceFingerprint: string; nationalId: string }): Promise<KycVerdict>;
}

export interface BehavioralScore {
  score: number;
  model: string;
  recommendedAction: 'ALLOW' | 'REVIEW' | 'DENY';
  degraded: boolean;
  scoredAt: string;
}

export interface BehavioralAiEngine {
  score(input: { tenant: string; txId: string; deviceFingerprint: string; amountCents: number }): Promise<BehavioralScore>;
}

export class ExternalPortError extends Error {
  readonly port: string;
  readonly cause?: unknown;
  constructor(port: string, message: string, cause?: unknown) {
    super('EXTERNAL_PORT_ERROR [' + port + ']: ' + message);
    this.name = 'ExternalPortError';
    this.port = port;
    this.cause = cause;
  }
}

export interface Clock {
  nowIso(): string;
  sleep(ms: number): Promise<void>;
}

export class SystemClock implements Clock {
  nowIso(): string {
    return new Date().toISOString();
  }
  sleep(ms: number): Promise<void> {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }
}

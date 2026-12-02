import { canonicalJson } from '../canonical';
import { sha256Hex } from '../audit-trail';
import {
  Clock, OutboxRecord, OutboxRecordInput, OutboxStore, SqlExecutor, SystemClock, UnitOfWork
} from './ports';

export class OutboxPoisonMessage extends Error {
  readonly recordId: string;
  readonly attempts: number;
  constructor(recordId: string, attempts: number, lastError: string) {
    super('OUTBOX_POISON: registro ' + recordId + ' falhou ' + attempts + ' vezes; ultimo erro: ' + lastError);
    this.name = 'OutboxPoisonMessage';
    this.recordId = recordId;
    this.attempts = attempts;
  }
}

export function buildOutboxRecord(input: OutboxRecordInput, at: string): OutboxRecord {
  return {
    id: 'OBX-' + sha256Hex(input.eventId + '|' + input.txId).slice(0, 24),
    eventId: input.eventId,
    tenant: input.tenant,
    txId: input.txId,
    eventType: input.eventType,
    payloadCanonical: canonicalJson(input.payload),
    status: 'PENDING',
    attempts: 0,
    nextAttemptAt: at,
    lastError: null,
    createdAt: at
  };
}

export function canonicalOutboxPayload(record: OutboxRecord): string {
  return canonicalJson({
    eventId: record.eventId,
    tenant: record.tenant,
    txId: record.txId,
    eventType: record.eventType,
    payload: JSON.parse(record.payloadCanonical)
  });
}

export async function commitLedgerAndEvent(deps: {
  uow: UnitOfWork;
  ledgerWrite: (tx: SqlExecutor) => Promise<void>;
  outbox: OutboxStore;
  record: OutboxRecordInput;
  clock?: Clock;
}): Promise<OutboxRecord> {
  const clock = deps.clock || new SystemClock();
  return deps.uow.run(async function (tx) {
    await deps.ledgerWrite(tx);
    return deps.outbox.enqueue(tx, deps.record, clock.nowIso());
  });
}

export interface RelaySummary {
  scanned: number;
  published: string[];
  retried: string[];
  poisoned: string[];
}

export interface OutboxRelayOptions {
  batchSize?: number;
  maxAttempts: number;
  backoffMs: number;
  clock?: Clock;
  onPoison?: (record: OutboxRecord, error: string) => void;
}

export class OutboxRelay {
  private readonly store: OutboxStore;
  private readonly publish: (record: OutboxRecord) => Promise<void>;
  private readonly opts: OutboxRelayOptions;
  private readonly clock: Clock;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(store: OutboxStore, publish: (record: OutboxRecord) => Promise<void>, opts: OutboxRelayOptions) {
    this.store = store;
    this.publish = publish;
    this.opts = opts;
    this.clock = opts.clock || new SystemClock();
  }

  async runOnce(): Promise<RelaySummary> {
    const now = this.clock.nowIso();
    const pending = await this.store.pollPending(this.opts.batchSize === undefined ? 100 : this.opts.batchSize, now);
    const summary: RelaySummary = { scanned: pending.length, published: [], retried: [], poisoned: [] };
    for (const record of pending) {
      try {
        await this.publish(record);
        await this.store.markPublished([record.id], this.clock.nowIso());
        summary.published.push(record.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const attempts = record.attempts + 1;
        if (attempts >= this.opts.maxAttempts) {
          await this.store.markPoisoned(record.id, message, this.clock.nowIso());
          summary.poisoned.push(record.id);
          if (this.opts.onPoison) this.opts.onPoison(record, message);
        } else {
          const nextAt = new Date(Date.parse(this.clock.nowIso()) + this.opts.backoffMs * attempts).toISOString();
          await this.store.markFailed(record.id, message, nextAt, this.clock.nowIso());
          summary.retried.push(record.id);
        }
      }
    }
    return summary;
  }

  start(intervalMs: number): void {
    if (this.running) return;
    this.running = true;
    const self = this;
    const tick = function (): void {
      if (!self.running) return;
      self.runOnce().catch(function () { void 0; }).then(function () {
        if (self.running) {
          self.timer = setTimeout(tick, intervalMs);
          if (typeof self.timer!.unref === 'function') self.timer!.unref();
        }
      });
    };
    tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

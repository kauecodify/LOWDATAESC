import {
  canonicalJson,
  ChainRecordLike,
  GENESIS_HASH,
  hashRecord,
  sha256Hex,
  verifyChain
} from '../../dividapublica/src/canonical';

export type JournalEntryKind =
  | 'OFFLINE_OPERATION'
  | 'POOL_YIELD_SETTLE'
  | 'LINK_EVENT'
  | 'ATTESTATION'
  | 'SYNC_ACK';

export interface JournalEntry {
  sequence: number;
  timestamp: string;
  kind: JournalEntryKind;
  txId: string | null;
  payload: Record<string, unknown>;
  prevHash: string;
  recordHash: string;
}

export type SyncItemKind = 'OPERATION' | 'YIELD';
export type SyncItemStatus = 'PENDING' | 'SYNCING' | 'CONFIRMED' | 'COMPENSATED';

export interface SyncItem {
  idempotencyKey: string;
  kind: SyncItemKind;
  sequence: number;
  payload: Record<string, unknown>;
  status: SyncItemStatus;
  attempts: number;
  lastError: string | null;
  coreReceiptHash: string | null;
  enqueuedAtMs: number;
  syncedAtMs: number | null;
}

export interface CoreReceipt {
  receiptHash: string;
  coreSequence: number;
  duplicate: boolean;
}

export interface CoreSink {
  apply(item: SyncItem): Promise<CoreReceipt>;
}

export interface SyncReport {
  confirmed: number;
  failed: number;
  duplicatesInCore: number;
  queueDepth: number;
  chainOk: boolean;
  compensated: number;
}

export interface SyncQueueMetricsSnapshot {
  queueDepth: number;
  pending: number;
  syncing: number;
  confirmed: number;
  compensated: number;
  syncAttemptsTotal: number;
  syncFailuresTotal: number;
  journalEntriesTotal: number;
  chainOk: boolean;
  generatedAtMs: number;
}

export class SyncJournalError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[SYNC_JOURNAL] ' + code + ': ' + message);
    this.name = 'SyncJournalError';
    this.code = code;
  }
}

export interface OfflineJournalOptions {
  genesis?: string;
  clock?: () => string;
}

export class OfflineJournal {
  private readonly entries: JournalEntry[] = [];
  private readonly genesis: string;
  private readonly clock: () => string;

  constructor(options: OfflineJournalOptions = {}) {
    this.genesis = options.genesis ?? GENESIS_HASH;
    this.clock = options.clock ?? (() => new Date().toISOString());
    const genesisPayload = { event: 'OFFLINE_JOURNAL_GENESIS', cano: 'v1' };
    const prev = this.genesis;
    this.entries.push({
      sequence: 0,
      timestamp: this.clock(),
      kind: 'LINK_EVENT',
      txId: null,
      payload: genesisPayload,
      prevHash: prev,
      recordHash: hashRecord(prev, genesisPayload)
    });
  }

  append(kind: JournalEntryKind, payload: Record<string, unknown>, txId: string | null): JournalEntry {
    const prevEntry = this.entries[this.entries.length - 1];
    const prevHash = prevEntry.recordHash;
    const recordHash = hashRecord(prevHash, payload);
    const entry: JournalEntry = {
      sequence: prevEntry.sequence + 1,
      timestamp: this.clock(),
      kind,
      txId,
      payload,
      prevHash,
      recordHash
    };
    this.entries.push(entry);
    return entry;
  }

  verify(): { ok: boolean; brokenAt?: number; count: number } {
    const like: ChainRecordLike[] = this.entries.map((e) => ({
      prevHash: e.prevHash,
      payload: e.payload,
      recordHash: e.recordHash
    }));
    const result = verifyChain(like, this.genesis);
    return { ok: result.ok, brokenAt: result.brokenAt, count: this.entries.length };
  }

  head(): string {
    return this.entries[this.entries.length - 1].recordHash;
  }

  size(): number {
    return this.entries.length;
  }

  export(): readonly JournalEntry[] {
    return this.entries.slice();
  }
}

export function buildIdempotencyKey(input: {
  tenantId: string;
  operationId: string;
  nonce: string;
}): string {
  return sha256Hex(input.tenantId + '|' + input.operationId + '|' + input.nonce);
}

export interface OfflineSyncQueueOptions {
  maxAttempts?: number;
  clock?: () => number;
  journal?: OfflineJournal;
}

export class OfflineSyncQueue {
  private readonly items = new Map<string, SyncItem>();
  private readonly order: string[] = [];
  private readonly maxAttempts: number;
  private readonly clock: () => number;
  private readonly journal: OfflineJournal | null;
  private syncAttemptsTotal = 0;
  private syncFailuresTotal = 0;
  private duplicatesInCoreTotal = 0;

  constructor(options: OfflineSyncQueueOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 5;
    this.clock = options.clock ?? (() => Date.now());
    this.journal = options.journal ?? null;
  }

  enqueue(input: {
    idempotencyKey: string;
    kind: SyncItemKind;
    sequence: number;
    payload: Record<string, unknown>;
  }): { enqueued: boolean; duplicate: boolean; item: SyncItem } {
    const existing = this.items.get(input.idempotencyKey);
    if (existing) {
      return { enqueued: false, duplicate: true, item: existing };
    }
    const item: SyncItem = {
      idempotencyKey: input.idempotencyKey,
      kind: input.kind,
      sequence: input.sequence,
      payload: input.payload,
      status: 'PENDING',
      attempts: 0,
      lastError: null,
      coreReceiptHash: null,
      enqueuedAtMs: this.clock(),
      syncedAtMs: null
    };
    this.items.set(item.idempotencyKey, item);
    this.order.push(item.idempotencyKey);
    return { enqueued: true, duplicate: false, item };
  }

  get(idempotencyKey: string): SyncItem | null {
    const item = this.items.get(idempotencyKey);
    return item ? { ...item } : null;
  }

  queueDepth(): number {
    let depth = 0;
    for (const item of this.items.values()) {
      if (item.status === 'PENDING' || item.status === 'SYNCING') depth += 1;
    }
    return depth;
  }

  compensate(idempotencyKey: string, reason: string): SyncItem {
    const item = this.items.get(idempotencyKey);
    if (!item) throw new SyncJournalError('ITEM_UNKNOWN', 'item nao encontrado: ' + idempotencyKey);
    item.status = 'COMPENSATED';
    item.lastError = reason;
    item.syncedAtMs = this.clock();
    if (this.journal) {
      this.journal.append(
        'SYNC_ACK',
        { event: 'SYNC_COMPENSATED', idempotencyKey, reason },
        null
      );
    }
    return { ...item };
  }

  async sync(core: CoreSink, batchLimit?: number): Promise<SyncReport> {
    let confirmed = 0;
    let failed = 0;
    let duplicatesInCore = 0;
    let processed = 0;
    for (const key of this.order) {
      if (batchLimit !== undefined && processed >= batchLimit) break;
      const item = this.items.get(key);
      if (!item || item.status !== 'PENDING') continue;
      if (item.attempts >= this.maxAttempts) continue;
      processed += 1;
      item.status = 'SYNCING';
      item.attempts += 1;
      this.syncAttemptsTotal += 1;
      try {
        const receipt = await core.apply({ ...item, status: 'SYNCING' });
        item.status = 'CONFIRMED';
        item.coreReceiptHash = receipt.receiptHash;
        item.syncedAtMs = this.clock();
        confirmed += 1;
        if (receipt.duplicate) this.duplicatesInCoreTotal += 1;
        if (this.journal) {
          this.journal.append(
            'SYNC_ACK',
            {
              event: 'SYNC_CONFIRMED',
              idempotencyKey: item.idempotencyKey,
              coreSequence: receipt.coreSequence,
              coreReceiptHash: receipt.receiptHash
            },
            null
          );
        }
      } catch (err) {
        item.status = 'PENDING';
        item.lastError = err instanceof Error ? err.message : String(err);
        this.syncFailuresTotal += 1;
        failed += 1;
        if (this.journal) {
          this.journal.append(
            'SYNC_ACK',
            { event: 'SYNC_RETRY_SCHEDULED', idempotencyKey: item.idempotencyKey, attempts: item.attempts },
            null
          );
        }
      }
    }
    duplicatesInCore = this.duplicatesInCoreTotal;
    const chain = this.journal ? this.journal.verify() : { ok: true };
    return {
      confirmed,
      failed,
      duplicatesInCore,
      queueDepth: this.queueDepth(),
      chainOk: chain.ok,
      compensated: this.countByStatus('COMPENSATED')
    };
  }

  private countByStatus(status: SyncItemStatus): number {
    let count = 0;
    for (const item of this.items.values()) {
      if (item.status === status) count += 1;
    }
    return count;
  }

  coreDuplicateTotal(): number {
    return this.duplicatesInCoreTotal;
  }

  markCoreDuplicate(idempotencyKey: string): void {
    const item = this.items.get(idempotencyKey);
    if (!item) throw new SyncJournalError('ITEM_UNKNOWN', 'item nao encontrado: ' + idempotencyKey);
    this.duplicatesInCoreTotal += 1;
  }

  itemsByStatus(status: SyncItemStatus): SyncItem[] {
    const out: SyncItem[] = [];
    for (const item of this.items.values()) {
      if (item.status === status) out.push({ ...item });
    }
    return out;
  }

  metricsSnapshot(): SyncQueueMetricsSnapshot {
    const chain = this.journal ? this.journal.verify() : { ok: true };
    return {
      queueDepth: this.queueDepth(),
      pending: this.countByStatus('PENDING'),
      syncing: this.countByStatus('SYNCING'),
      confirmed: this.countByStatus('CONFIRMED'),
      compensated: this.countByStatus('COMPENSATED'),
      syncAttemptsTotal: this.syncAttemptsTotal,
      syncFailuresTotal: this.syncFailuresTotal,
      journalEntriesTotal: this.journal ? this.journal.size() : 0,
      chainOk: chain.ok,
      generatedAtMs: this.clock()
    };
  }

  toPrometheusText(): string {
    const snap = this.metricsSnapshot();
    const lines: string[] = [];
    lines.push('# HELP offline_sync_queue_depth Tamanho da fila de sincronizacao offline');
    lines.push('# TYPE offline_sync_queue_depth gauge');
    lines.push('offline_sync_queue_depth ' + String(snap.queueDepth));
    lines.push('offline_sync_pending ' + String(snap.pending));
    lines.push('offline_sync_confirmed_total ' + String(snap.confirmed));
    lines.push('offline_sync_compensated_total ' + String(snap.compensated));
    lines.push('# HELP offline_sync_attempts_total Tentativas de sincronizacao');
    lines.push('# TYPE offline_sync_attempts_total counter');
    lines.push('offline_sync_attempts_total ' + String(snap.syncAttemptsTotal));
    lines.push('# HELP offline_sync_failures_total Falhas de sincronizacao');
    lines.push('# TYPE offline_sync_failures_total counter');
    lines.push('offline_sync_failures_total ' + String(snap.syncFailuresTotal));
    lines.push('# HELP offline_journal_entries_total Entradas no journal append-only');
    lines.push('# TYPE offline_journal_entries_total gauge');
    lines.push('offline_journal_entries_total ' + String(snap.journalEntriesTotal));
    lines.push('# HELP offline_journal_chain_ok Integridade da cadeia SHA-256');
    lines.push('# TYPE offline_journal_chain_ok gauge');
    lines.push('offline_journal_chain_ok ' + (snap.chainOk ? '1' : '0'));
    return lines.join('\n') + '\n';
  }
}

export function canonicalPayload(payload: Record<string, unknown>): string {
  return canonicalJson(payload);
}

/**
 * Trilha de auditoria WORM (Write Once Read Many) do Engine BRLIA.
 *
 * Encadeamento criptografico SHA-256 append-only:
 *   recordHash = SHA-256(canonicalJson({sequence, timestamp, event, payload, prevHash}))
 *   prevHash   = recordHash do registro anterior (genesis = 0x000...0)
 *
 * - Append-only: nao existe API de remocao ou edicao de registros.
 * - WORM persistence: quando `SOVEREIGN_AUDIT_PATH` esta definido, cada registro
 *   e adicionalmente anexado em JSONL (fs.appendFileSync, sem truncate/rewrite),
 *   replicavel para storage imutavel (ex.: bucket WORM/CEPH do BRLIA-Sovereign-Cloud).
 */

import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import {
  ENGINE_CANON_VERSION,
  ENGINE_GENESIS_HASH,
  canonicalJson,
  hashCanonical,
} from './canonical';

export interface WormRecord {
  sequence: number;
  timestamp: string;
  event: string;
  txId: string | null;
  payload: Record<string, unknown>;
  prevHash: string;
  recordHash: string;
}

export interface WormSeal {
  length: number;
  headHash: string;
  digestSha256: string;
}

export interface WormAuditTrailOptions {
  clock?: () => string;
  genesis?: string;
  wormPath?: string;
  source?: string;
}

export class WormIntegrityError extends Error {
  readonly sequence: number;
  constructor(message: string, sequence: number) {
    super('WORM_INTEGRITY_ERROR: ' + message);
    this.name = 'WormIntegrityError';
    this.sequence = sequence;
  }
}

export class WormAuditTrail {
  private readonly records: WormRecord[] = [];
  private readonly clock: () => string;
  private readonly genesis: string;
  private readonly source: string;

  constructor(options: WormAuditTrailOptions = {}) {
    this.clock = options.clock || (() => new Date().toISOString());
    this.genesis = options.genesis || ENGINE_GENESIS_HASH;
    this.source = options.source || 'engine';
    const genesisPayload = {
      event: 'ENGINE_GENESIS',
      cano: ENGINE_CANON_VERSION,
      source: this.source,
    };
    const timestamp = this.clock();
    const record: WormRecord = {
      sequence: 0,
      timestamp,
      event: 'ENGINE_GENESIS',
      txId: null,
      payload: genesisPayload,
      prevHash: this.genesis,
      recordHash: hashCanonical({
        sequence: 0,
        timestamp,
        event: 'ENGINE_GENESIS',
        txId: null,
        payload: genesisPayload,
        prevHash: this.genesis,
      }),
    };
    this.records.push(record);
    this.persist(record);
  }

  append(event: string, payload: Record<string, unknown>, txId: string | null = null): WormRecord {
    const prev = this.records[this.records.length - 1];
    const timestamp = this.clock();
    const sequence = prev.sequence + 1;
    const record: WormRecord = {
      sequence,
      timestamp,
      event,
      txId,
      payload,
      prevHash: prev.recordHash,
      recordHash: hashCanonical({
        sequence,
        timestamp,
        event,
        txId,
        payload,
        prevHash: prev.recordHash,
      }),
    };
    this.records.push(record);
    this.persist(record);
    return record;
  }

  private persist(record: WormRecord): void {
    if (!this.wormPath) return;
    if (!existsSync(this.wormPath)) {
      writeFileSync(this.wormPath, '', { flag: 'wx' });
    }
    appendFileSync(this.wormPath, canonicalJson(record) + '\n', { flag: 'a' });
  }

  private wormPath?: string;

  setWormPath(path: string): void {
    this.wormPath = path;
  }

  get recordsView(): readonly WormRecord[] {
    return this.records;
  }

  get headHash(): string {
    return this.records[this.records.length - 1].recordHash;
  }

  get length(): number {
    return this.records.length;
  }

  /** Percorre a cadeia validando prevHash + recordHash de cada registro. */
  verify(): boolean {
    let expectedPrev = this.genesis;
    for (const record of this.records) {
      if (record.prevHash !== expectedPrev) return false;
      const recomputed = hashCanonical({
        sequence: record.sequence,
        timestamp: record.timestamp,
        event: record.event,
        txId: record.txId,
        payload: record.payload,
        prevHash: record.prevHash,
      });
      if (recomputed !== record.recordHash) return false;
      expectedPrev = record.recordHash;
    }
    return true;
  }

  /** Sela a trilha: head + digest da cadeia inteira (evidencia exportavel para o enclave). */
  seal(): WormSeal {
    return {
      length: this.records.length,
      headHash: this.headHash,
      digestSha256: hashCanonical(this.records.map((r) => r.recordHash)),
    };
  }

  findEvents(event: string): WormRecord[] {
    return this.records.filter((r) => r.event === event);
  }
}

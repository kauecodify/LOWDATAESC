/**
 * Cadeia de auditoria append-only do plano de controle INMETRO (padrao WORM).
 *
 * recordHash = SHA-256(canon({sequence, timestamp, tenant, event, payload, prevHash}))
 * Genesis = '0x0000...0000'. Sem API de remocao/edicao.
 * Cada tenant mantem cadeia propria (isolamento logico estrito).
 */

import { createHash } from 'node:crypto';

export const AUDIT_GENESIS_HASH = '0x' + '0'.repeat(64);

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return '{' + entries.map(([k, v]) => JSON.stringify(k) + ':' + canonicalJson(v)).join(',') + '}';
}

export function hashCanonical(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export interface AuditRecord {
  sequence: number;
  timestamp: string;
  tenantSlug: string;
  actor: string;
  event: string;
  payload: Record<string, unknown>;
  prevHash: string;
  recordHash: string;
}

export class AuditIntegrityError extends Error {
  readonly sequence: number;
  constructor(message: string, sequence: number) {
    super('AUDIT_INTEGRITY_ERROR: ' + message + ' (sequence ' + sequence + ')');
    this.name = 'AuditIntegrityError';
    this.sequence = sequence;
  }
}

export class TenantAuditChain {
  private readonly records: AuditRecord[] = [];

  constructor(
    private readonly tenantSlug: string,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  get headHash(): string {
    return this.records.length
      ? this.records[this.records.length - 1].recordHash
      : AUDIT_GENESIS_HASH;
  }

  append(event: string, actor: string, payload: Record<string, unknown>): AuditRecord {
    const prevHash = this.headHash;
    const timestamp = this.clock();
    const sequence = this.records.length + 1;
    const recordHash = hashCanonical({ sequence, timestamp, tenantSlug: this.tenantSlug, actor, event, payload, prevHash });
    const record: AuditRecord = {
      sequence,
      timestamp,
      tenantSlug: this.tenantSlug,
      actor,
      event,
      payload,
      prevHash,
      recordHash,
    };
    this.records.push(record);
    return record;
  }

  verify(): { valid: boolean; length: number; headHash: string; brokenAt?: number } {
    let prevHash = AUDIT_GENESIS_HASH;
    for (let i = 0; i < this.records.length; i++) {
      const r = this.records[i];
      const expected = hashCanonical({
        sequence: r.sequence,
        timestamp: r.timestamp,
        tenantSlug: r.tenantSlug,
        actor: r.actor,
        event: r.event,
        payload: r.payload,
        prevHash,
      });
      if (r.prevHash !== prevHash || r.recordHash !== expected) {
        return { valid: false, length: this.records.length, headHash: prevHash, brokenAt: r.sequence };
      }
      prevHash = r.recordHash;
    }
    return { valid: true, length: this.records.length, headHash: prevHash };
  }

  list(): readonly AuditRecord[] {
    return [...this.records];
  }
}

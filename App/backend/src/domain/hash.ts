import { createHash } from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return '[' + value.map(canonicalJson).join(',') + ']';
  }
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const keys = Object.keys(source).sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(source[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export function chainHash(previousHash: string, payload: unknown): string {
  return sha256Hex(previousHash + canonicalJson(payload));
}

export interface ChainRecord {
  sequence: number;
  previousHash: string;
  hash: string;
  payload: unknown;
}

export function verifyChain(records: ChainRecord[]): boolean {
  let prev = GENESIS_HASH;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.sequence !== i) return false;
    if (r.previousHash !== prev) return false;
    if (chainHash(prev, r.payload) !== r.hash) return false;
    prev = r.hash;
  }
  return true;
}

export function hashChain(items: unknown[]): string {
  let acc = GENESIS_HASH;
  for (const item of items) {
    acc = sha256Hex(acc + canonicalJson(item));
  }
  return acc;
}

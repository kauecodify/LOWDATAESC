/**
 * Serializacao canonica deterministica para hashing do Engine BRLIA.
 * Mesmo contrato C1-C3 de dividapublica/src/canonical.ts, estendido para
 * suportar bigint (aritmetica monetaria do engine) de forma deterministica:
 * bigint e serializado como digitos puros, sem sinal negativo.
 */

import { createHash } from 'node:crypto';

export const ENGINE_CANON_VERSION = 'eng-v1';
export const ENGINE_GENESIS_HASH: string = '0x' + '0'.repeat(64);

export class CanonicalError extends Error {
  constructor(message: string) {
    super('CANONICAL_ERROR: ' + message);
    this.name = 'CanonicalError';
  }
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function hmacSha256Hex(key: string, input: string): string {
  return createHash('sha256').update(key + input, 'utf8').digest('hex');
}

// C1: chaves em ordem lexicografica ascendente em todos os niveis.
// C2: numeros monetarios/fatores apenas como inteiros (bigint e number inteiro).
// C3: UTF-8 compacto, sem espacos, sem newline; float e rejeitado.
export function canonicalJson(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') {
    if (!Number.isInteger(v)) throw new CanonicalError('float proibido em canonicalJson: ' + String(v));
    return String(v);
  }
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
  if (typeof v === 'object') {
    const source = v as Record<string, unknown>;
    const keys = Object.keys(source).sort();
    const parts: string[] = [];
    for (const key of keys) {
      if (source[key] === undefined) continue;
      parts.push(JSON.stringify(key) + ':' + canonicalJson(source[key]));
    }
    return '{' + parts.join(',') + '}';
  }
  throw new CanonicalError('tipo nao suportado: ' + typeof v);
}

export function hashCanonical(v: unknown): string {
  return sha256Hex(canonicalJson(v));
}

import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalJson } from '../canonical';

export const REQUEST_SIGNATURE_PREFIX = 'LOWDATAESC-REQSIG-V1:';
export const DEFAULT_MAX_SKEW_MS = 30_000;

export interface CanonicalRequest {
  method: string;
  path: string;
  tenant: string;
  txId: string;
  nonce: string;
  timestamp: string;
  body: unknown;
}

export class SignatureValidationError extends Error {
  readonly code: 'MALFORMED' | 'TIMESTAMP_SKEW' | 'BAD_SIGNATURE' | 'REPLAYED_NONCE';
  readonly codeField: string;
  constructor(code: 'MALFORMED' | 'TIMESTAMP_SKEW' | 'BAD_SIGNATURE' | 'REPLAYED_NONCE', detail: string) {
    super('SIGNATURE_VALIDATION_ERROR [' + code + ']: ' + detail);
    this.name = 'SignatureValidationError';
    this.codeField = code;
    this.code = code;
  }
}

export function canonicalRequestString(req: CanonicalRequest): string {
  return canonicalJson({
    method: req.method,
    path: req.path,
    tenant: req.tenant,
    txId: req.txId,
    nonce: req.nonce,
    timestamp: req.timestamp,
    body: req.body
  });
}

export function createRequestSignature(secret: string, req: CanonicalRequest): string {
  return REQUEST_SIGNATURE_PREFIX + createHmac('sha256', secret).update(canonicalRequestString(req), 'utf8').digest('hex');
}

export function verifyRequestSignature(
  secret: string,
  req: CanonicalRequest,
  presented: string,
  opts?: { nowMs?: number; maxSkewMs?: number }
): void {
  if (typeof presented !== 'string' || !presented.startsWith(REQUEST_SIGNATURE_PREFIX)) {
    throw new SignatureValidationError('MALFORMED', 'assinatura ausente ou com prefixo desconhecido');
  }
  const maxSkew = opts?.maxSkewMs === undefined ? DEFAULT_MAX_SKEW_MS : opts.maxSkewMs;
  const now = opts?.nowMs === undefined ? Date.now() : opts.nowMs;
  const ts = Date.parse(req.timestamp);
  if (!Number.isFinite(ts)) throw new SignatureValidationError('MALFORMED', 'timestamp invalido');
  if (Math.abs(now - ts) > maxSkew) {
    throw new SignatureValidationError('TIMESTAMP_SKEW', 'timestamp fora da janela de ' + maxSkew + 'ms (replay)');
  }
  const expected = createHmac('sha256', secret).update(canonicalRequestString(req), 'utf8').digest('hex');
  const given = presented.slice(REQUEST_SIGNATURE_PREFIX.length);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new SignatureValidationError('BAD_SIGNATURE', 'hmac nao confere com payload canonico');
  }
}

export interface ReplayChecker {
  hasSeen(nonce: string, nowMs: number): Promise<boolean>;
  remember(nonce: string, nowMs: number): Promise<void>;
}

export async function assertFreshNonce(replay: ReplayChecker, nonce: string, nowMs: number): Promise<void> {
  if (!nonce || nonce.length < 8) throw new SignatureValidationError('MALFORMED', 'nonce ausente ou curto demais');
  if (await replay.hasSeen(nonce, nowMs)) {
    throw new SignatureValidationError('REPLAYED_NONCE', 'nonce ja utilizado');
  }
  await replay.remember(nonce, nowMs);
}

export function hmacReplayChecker(secret: string): ReplayChecker {
  const seen = new Map<string, number>();
  function fingerprintOf(nonce: string): string {
    return createHmac('sha256', secret).update(nonce, 'utf8').digest('hex');
  }
  return {
    hasSeen: async function (nonce) { return seen.has(fingerprintOf(nonce)); },
    remember: async function (nonce, nowMs) {
      for (const [k, v] of seen) {
        if (nowMs - v > DEFAULT_MAX_SKEW_MS * 2) seen.delete(k);
      }
      seen.set(fingerprintOf(nonce), nowMs);
    }
  };
}

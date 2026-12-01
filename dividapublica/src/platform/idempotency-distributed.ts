import { canonicalJson } from '../canonical';
import { sha256Hex } from '../audit-trail';
import {
  Clock, DEFAULT_IDEMPOTENCY_TTL_MS, DEFAULT_LOCK_TTL_MS, DistributedLock, IdempotencyRecord,
  IdempotencyStoreAsync, LockAcquisitionTimeout, SystemClock, withLock
} from './ports';

export interface DistributedIdempotencyDeps {
  lock: DistributedLock;
  store: IdempotencyStoreAsync;
  key: string;
  ttlMs?: number;
  lockTtlMs?: number;
  clock?: Clock;
}

export interface DistributedIdempotencyOutcome<T> {
  result: T;
  replayed: boolean;
  winner: boolean;
}

export async function withDistributedIdempotency<T>(
  deps: DistributedIdempotencyDeps,
  fn: () => Promise<T>
): Promise<DistributedIdempotencyOutcome<T>> {
  const clock = deps.clock || new SystemClock();
  const ttl = deps.ttlMs === undefined ? DEFAULT_IDEMPOTENCY_TTL_MS : deps.ttlMs;
  const lockTtl = deps.lockTtlMs === undefined ? DEFAULT_LOCK_TTL_MS : deps.lockTtlMs;

  const existingBefore = await deps.store.get(deps.key);
  if (existingBefore && Date.parse(existingBefore.expiresAt) > Date.parse(clock.nowIso())) {
    return { result: existingBefore.result as T, replayed: true, winner: false };
  }

  return withLock(deps.lock, 'idem:' + deps.key, lockTtl, async function (): Promise<DistributedIdempotencyOutcome<T>> {
    const existing = await deps.store.get(deps.key);
    if (existing && Date.parse(existing.expiresAt) > Date.parse(clock.nowIso())) {
      return { result: existing.result as T, replayed: true, winner: false };
    }
    const result = await fn();
    const now = clock.nowIso();
    const record: IdempotencyRecord = {
      key: deps.key,
      resultHash: sha256Hex(safeCanonical(result)),
      result: result,
      createdAt: now,
      expiresAt: new Date(Date.parse(now) + ttl).toISOString()
    };
    const outcome = await deps.store.putIfAbsent(deps.key, record);
    if (!outcome.inserted && outcome.existing) {
      return { result: outcome.existing.result as T, replayed: true, winner: false };
    }
    return { result: result, replayed: false, winner: true };
  });
}

function safeCanonical(value: unknown): string {
  try {
    return canonicalJson(value);
  } catch {
    return JSON.stringify(value);
  }
}

export class InFlightTimeout extends LockAcquisitionTimeout {
  constructor(key: string, waitedMs: number) {
    super(key, waitedMs);
  }
}

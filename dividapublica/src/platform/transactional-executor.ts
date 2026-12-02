import { Clock, DistributedLock, SqlExecutor, SystemClock, UnitOfWork, withLock } from './ports';

export class SerializationConflict extends Error {
  readonly sqlstate: string | null;
  readonly attempt: number;
  readonly cause?: unknown;
  constructor(sqlstate: string | null, attempt: number, cause: unknown) {
    super('SERIALIZATION_CONFLICT: banco abortou a transacao (estado ' + String(sqlstate) + ') na tentativa ' + attempt + ' - retry agendado');
    this.name = 'SerializationConflict';
    this.sqlstate = sqlstate;
    this.attempt = attempt;
    this.cause = cause;
  }
}

export function isRetryablePgError(err: unknown): boolean {
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') {
    if (code === '40001' || code === '40P01' || code === '40000') return true;
  }
  const message = err instanceof Error ? err.message : String(err);
  return /could not serialize access|deadlock detected|restart transaction|SERIALIZATION_CONFLICT/i.test(message);
}

export interface TransactionalExecutorDeps {
  uow: UnitOfWork;
  lock?: DistributedLock;
  lockKey?: string;
  lockTtlMs?: number;
  maxRetries?: number;
  clock?: Clock;
  onRetry?: (attempt: number, err: unknown) => void;
}

export const DEFAULT_MAX_SERIALIZATION_RETRIES = 5;

export async function runTransactional<T>(deps: TransactionalExecutorDeps, fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
  const maxRetries = deps.maxRetries === undefined ? DEFAULT_MAX_SERIALIZATION_RETRIES : deps.maxRetries;
  const clock = deps.clock || new SystemClock();
  const attemptOnce = async function (): Promise<T> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await deps.uow.run(fn, { isolation: 'SERIALIZABLE' });
      } catch (err) {
        if (isRetryablePgError(err) && attempt < maxRetries) {
          if (deps.onRetry) deps.onRetry(attempt, err);
          const backoff = Math.min(200, 5 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 10);
          await clock.sleep(backoff);
          continue;
        }
        throw err;
      }
    }
    throw new Error('UNREACHABLE');
  };
  if (deps.lock && deps.lockKey) {
    return withLock(deps.lock, deps.lockKey, deps.lockTtlMs === undefined ? 10_000 : deps.lockTtlMs, attemptOnce);
  }
  return attemptOnce();
}

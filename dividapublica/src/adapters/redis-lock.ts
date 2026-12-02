import { DEFAULT_LOCK_TTL_MS, DistributedLock, LockAcquisitionTimeout } from '../platform/ports';
import { PgPoolLike } from './postgres-store';

export interface RedisLike {
  set(key: string, value: string, mode: 'PX', ttlMs: number): Promise<'OK' | null>;
  get(key: string): Promise<string | null>;
  eval(script: string, numKeys: number, ...args: readonly string[]): Promise<unknown>;
  pttl(key: string): Promise<number>;
}

const RELEASE_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';

const RENEW_SCRIPT =
  'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end';

export interface RedisLockOptions {
  acquireTimeoutMs?: number;
  retryDelayMs?: number;
  renewIntervalMs?: number;
}

interface HeldLock {
  key: string;
  token: string;
  renewTimer: ReturnType<typeof setInterval> | null;
}

export class RedisDistributedLock implements DistributedLock {
  private readonly opts: Required<RedisLockOptions>;
  private readonly held = new Set<HeldLock>();

  constructor(private readonly redis: RedisLike, opts?: RedisLockOptions) {
    this.opts = {
      acquireTimeoutMs: opts?.acquireTimeoutMs === undefined ? 5_000 : opts.acquireTimeoutMs,
      retryDelayMs: opts?.retryDelayMs === undefined ? 10 : opts.retryDelayMs,
      renewIntervalMs: opts?.renewIntervalMs === undefined ? Math.max(1, Math.floor(DEFAULT_LOCK_TTL_MS / 3)) : opts.renewIntervalMs
    };
  }

  async acquire(key: string, ttlMs: number): Promise<{ release(): Promise<void> }> {
    const self = this;
    const token = 'lock-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
    const lockKey = 'lock:' + key;
    const startedAt = Date.now();
    for (;;) {
      const acquired = await this.redis.set(lockKey, token, 'PX', ttlMs);
      if (acquired === 'OK') {
        const held: HeldLock = { key: lockKey, token: token, renewTimer: null };
        this.held.add(held);
        const renew = setInterval(function () {
          self.redis.eval(RENEW_SCRIPT, 1, lockKey, token, String(ttlMs)).catch(function () { void 0; });
        }, this.opts.renewIntervalMs);
        if (typeof renew.unref === 'function') renew.unref();
        held.renewTimer = renew;
        return {
          release: async function (): Promise<void> {
            if (held.renewTimer) clearInterval(held.renewTimer);
            self.held.delete(held);
            await self.redis.eval(RELEASE_SCRIPT, 1, lockKey, token);
          }
        };
      }
      if (Date.now() - startedAt >= this.opts.acquireTimeoutMs) {
        throw new LockAcquisitionTimeout(key, Date.now() - startedAt);
      }
      await new Promise<void>(function (r) { setTimeout(r, self.opts.retryDelayMs); });
    }
  }
}

export class PgAdvisoryLock implements DistributedLock {
  constructor(private readonly pool: PgPoolLike) {}

  async acquire(key: string, _ttlMs: number): Promise<{ release(): Promise<void> }> {
    const client = await this.pool.connect();
    const lockId = await this.lockIdFrom(key);
    await client.query('SELECT pg_advisory_lock($1)', [lockId]);
    return {
      release: async function (): Promise<void> {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [lockId]);
        } finally {
          client.release();
        }
      }
    };
  }

  private async lockIdFrom(key: string): Promise<number> {
    const res = await this.pool.query<{ id: string }>(
      "SELECT ('x' || substr(md5($1), 1, 16))::bit(64)::bigint AS id",
      [key]
    );
    return Number(res.rows[0].id);
  }
}

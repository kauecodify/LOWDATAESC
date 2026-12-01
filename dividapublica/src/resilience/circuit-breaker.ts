import { Clock, SystemClock } from '../platform/ports';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitOpenError extends Error {
  readonly remainingMs: number;
  constructor(circuitLabel: string, remainingMs: number) {
    super('CIRCUIT_OPEN: ' + circuitLabel + ' aberto por falhas consecutivas (reabre em ' + remainingMs + 'ms) - fail-closed');
    this.name = 'CircuitOpenError';
    this.remainingMs = remainingMs;
  }
}

export interface CircuitBreakerOptions {
  label: string;
  failureThreshold: number;
  resetTimeoutMs: number;
  halfOpenMaxCalls?: number;
  clock?: Clock;
  onStateChange?: (from: CircuitState, to: CircuitState) => void;
}

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private failures = 0;
  private successes = 0;
  private halfOpenInFlight = 0;
  private halfOpenMaxCalls: number;
  private openedAt = 0;
  private readonly opts: CircuitBreakerOptions;
  private readonly clock: Clock;

  constructor(opts: CircuitBreakerOptions) {
    this.opts = opts;
    this.clock = opts.clock || new SystemClock();
    this.halfOpenMaxCalls = opts.halfOpenMaxCalls === undefined ? 1 : opts.halfOpenMaxCalls;
  }

  currentState(): CircuitState {
    if (this.state === 'OPEN') {
      const elapsed = Date.now() - this.openedAt;
      if (elapsed >= this.opts.resetTimeoutMs) return 'HALF_OPEN';
    }
    return this.state;
  }

  private transition(to: CircuitState): void {
    if (this.state === to) return;
    const from = this.state;
    this.state = to;
    if (this.opts.onStateChange) this.opts.onStateChange(from, to);
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const now = Date.now();
    if (this.state === 'OPEN') {
      if (now - this.openedAt < this.opts.resetTimeoutMs) {
        throw new CircuitOpenError(this.opts.label, this.opts.resetTimeoutMs - (now - this.openedAt));
      }
      this.transition('HALF_OPEN');
      this.halfOpenInFlight = 0;
      this.successes = 0;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenInFlight >= this.halfOpenMaxCalls) {
        throw new CircuitOpenError(this.opts.label, 0);
      }
      this.halfOpenInFlight++;
      try {
        const result = await fn();
        this.successes++;
        this.halfOpenInFlight--;
        if (this.successes >= this.halfOpenMaxCalls) {
          this.failures = 0;
          this.transition('CLOSED');
        }
        return result;
      } catch (err) {
        this.halfOpenInFlight--;
        this.trip();
        throw err;
      }
    }
    try {
      const result = await fn();
      this.failures = 0;
      return result;
    } catch (err) {
      this.failures++;
      if (this.failures >= this.opts.failureThreshold) this.trip();
      throw err;
    }
  }

  private trip(): void {
    if (this.state === 'HALF_OPEN' || this.state === 'CLOSED') {
      this.openedAt = Date.now();
      this.transition('OPEN');
    }
  }
}

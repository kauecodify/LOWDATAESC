import { CircuitBreaker, CircuitOpenError } from './circuit-breaker';
import { TimeoutError, withTimeout } from './timeout';

export class FailClosedError extends Error {
  readonly port: string;
  readonly reason: string;
  constructor(port: string, reason: string, cause?: unknown) {
    super('FAIL_CLOSED [' + port + ']: ' + reason);
    this.name = 'FailClosedError';
    this.port = port;
    this.reason = reason;
  }
}

export interface ResilientPolicy {
  timeoutMs: number;
  failureThreshold: number;
  resetTimeoutMs: number;
  circuitLabel: string;
}

export interface ResilientPort<TIn, TOut> {
  call(input: TIn): Promise<TOut>;
  circuitState(): string;
}

export function resilientPort<TIn, TOut>(
  port: string,
  inner: (input: TIn, signal: AbortSignal) => Promise<TOut>,
  policy: ResilientPolicy
): ResilientPort<TIn, TOut> {
  const breaker = new CircuitBreaker({
    label: policy.circuitLabel,
    failureThreshold: policy.failureThreshold,
    resetTimeoutMs: policy.resetTimeoutMs
  });
  return {
    call: async function (input: TIn): Promise<TOut> {
      return breaker.execute(async function (): Promise<TOut> {
        try {
          return await withTimeout(function (signal) { return inner(input, signal); }, policy.timeoutMs, policy.circuitLabel);
        } catch (err) {
          if (err instanceof TimeoutError) throw new FailClosedError(port, 'timeout de ' + policy.timeoutMs + 'ms', err);
          throw err;
        }
      });
    },
    circuitState: function (): string { return breaker.currentState(); }
  };
}

export { CircuitOpenError };

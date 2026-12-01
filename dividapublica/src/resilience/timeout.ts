export class TimeoutError extends Error {
  readonly label: string;
  readonly budgetMs: number;
  constructor(label: string, budgetMs: number) {
    super('TIMEOUT: ' + label + ' excedeu orcamento de ' + budgetMs + 'ms - fail-closed');
    this.name = 'TimeoutError';
    this.label = label;
    this.budgetMs = budgetMs;
  }
}

export function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  budgetMs: number,
  label: string
): Promise<T> {
  return new Promise<T>(function (resolve, reject) {
    const controller = new AbortController();
    let settled = false;
    const timer = setTimeout(function onExpire() {
      if (settled) return;
      settled = true;
      controller.abort();
      reject(new TimeoutError(label, budgetMs));
    }, budgetMs);
    if (typeof timer.unref === 'function') timer.unref();
    fn(controller.signal).then(function onOk(value: T) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, function onErr(err: unknown) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

import { JournalEntry, SagaStep } from '../saga';
import { Clock, JournalStore, SagaPhase, SystemClock } from './ports';

export type DurableSagaOutcome<C> =
  | { ok: true; ctx: C }
  | { ok: false; failedAt: string; ctx: C; errors: Error[]; pending: readonly JournalEntry[]; recovered: boolean };

export class DurableSaga<C extends { txId: string }> {
  private readonly steps: readonly SagaStep<C>[];
  private readonly journal: JournalStore;
  private readonly clock: Clock;

  constructor(steps: readonly SagaStep<C>[], journal: JournalStore, clock?: Clock) {
    this.steps = steps;
    this.journal = journal;
    this.clock = clock || new SystemClock();
  }

  async run(initial: C): Promise<DurableSagaOutcome<C>> {
    const ctx: C = initial;
    const completed: SagaStep<C>[] = [];
    const errors: Error[] = [];
    await this.journal.beginSaga(ctx.txId, this.snapshot(ctx));
    for (const step of this.steps) {
      try {
        await this.journal.append(ctx.txId, [{ txId: ctx.txId, step: step.name, phase: 'DO', at: this.clock.nowIso() }]);
        await step.do(ctx);
        await this.journal.append(ctx.txId, [{ txId: ctx.txId, step: step.name, phase: 'OK', at: this.clock.nowIso() }]);
        await this.journal.updateCtx(ctx.txId, this.snapshot(ctx));
        completed.unshift(step);
      } catch (err) {
        const failure = err instanceof Error ? err : new Error(String(err));
        errors.push(failure);
        await this.journal.append(ctx.txId, [{ txId: ctx.txId, step: step.name, phase: 'FAIL', at: this.clock.nowIso() }]);
        await this.compensate(ctx, completed, errors);
        await this.journal.closeSaga(ctx.txId, 'COMPENSATED');
        return { ok: false, failedAt: step.name, ctx: ctx, errors: errors, pending: this.pendingOf(ctx.txId, errors), recovered: false };
      }
    }
    await this.journal.closeSaga(ctx.txId, 'COMMITTED');
    return { ok: true, ctx: ctx };
  }

  private async compensate(ctx: C, completed: SagaStep<C>[], errors: Error[]): Promise<void> {
    for (const done of completed) {
      try {
        await done.undo(ctx);
        await this.journal.append(ctx.txId, [{ txId: ctx.txId, step: done.name, phase: 'UNDO', at: this.clock.nowIso() }]);
        await this.journal.updateCtx(ctx.txId, this.snapshot(ctx));
      } catch (undoErr) {
        errors.push(undoErr instanceof Error ? undoErr : new Error(String(undoErr)));
      }
    }
  }

  private pendingOf(txId: string, _errors: Error[]): JournalEntry[] {
    void txId; void _errors;
    return [];
  }

  private snapshot(ctx: C): unknown {
    return JSON.parse(JSON.stringify(ctx));
  }

  async recover(txId: string): Promise<DurableSagaOutcome<C>> {
    const state = await this.journal.openSagaState(txId);
    if (!state) throw new Error('RECOVERY_ERROR: saga ' + txId + ' nao encontrada');
    const entries = await this.journal.entries(txId);
    const doneSteps = new Map<string, SagaPhase>();
    for (const e of entries) {
      if (e.phase === 'OK') doneSteps.set(e.step, 'OK');
      if (e.phase === 'UNDO') doneSteps.set(e.step, 'UNDO');
      if (e.phase === 'FAIL') doneSteps.set(e.step, 'FAIL');
    }
    const completed = this.steps.filter(function (s) { return doneSteps.get(s.name) === 'OK'; }).reverse();
    const errors: Error[] = [];
    const ctx = { txId: txId } as C;
    const restored = state.ctx as Record<string, unknown> | null;
    if (restored) Object.assign(ctx as unknown as Record<string, unknown>, restored);
    await this.journal.append(txId, [{ txId: txId, step: 'recovery', phase: 'DO', at: this.clock.nowIso() }]);
    await this.compensate(ctx, completed, errors);
    await this.journal.append(txId, [{ txId: txId, step: 'recovery', phase: 'COMPENSATED', at: this.clock.nowIso() }]);
    await this.journal.closeSaga(txId, 'COMPENSATED');
    const failedAt = entries.filter(function (e) { return e.phase === 'FAIL'; }).map(function (e) { return e.step; })[0] || 'interrupted';
    return { ok: false, failedAt: failedAt, ctx: ctx, errors: errors, pending: [], recovered: true };
  }

  async recoverAllInterrupted(limit?: number): Promise<Array<{ txId: string; outcome: DurableSagaOutcome<C> }>> {
    const rows = await this.journal.interruptedTxIds(limit === undefined ? 100 : limit);
    const results: Array<{ txId: string; outcome: DurableSagaOutcome<C> }> = [];
    for (const row of rows) {
      results.push({ txId: row.txId, outcome: await this.recover(row.txId) });
    }
    return results;
  }
}

import { Anchor, AnchorBackend } from './anchor';
import { AuditChain } from './audit-chain';
import { DustLedger, DustPolicy } from './dust';
import { InvariantId, InvariantContext, assertAll, checkAll, InvariantViolation } from './invariants';
import { buildKey, IdempotencyStore, withIdempotency } from './idempotency';
import { OutboxRecordInput, OutboxStore, IdempotencyStoreAsync, DistributedLock, UnitOfWork, SqlExecutor, LedgerEntryOp, LedgerStore, StockStore } from './platform/ports';
import { withDistributedIdempotency } from './platform/idempotency-distributed';
import { commitLedgerAndEvent } from './platform/outbox';
import { runTransactional } from './platform/transactional-executor';
import { withLock } from './platform/ports';
import {
  AmortizationDep, buildSplitAmortSaga, EscrowDep, InsufficientStock, SplitAmortCtx, SplitDep
} from './saga';
import { Cents, InvalidBpsSum, MicroFraction, NonIntegerCents, NonIntegerMicro, assertCents } from './money';

export enum EngineCode {
  OK = 'OK',
  BLOCKED_WHITELABEL = 'BLOCKED_WHITELABEL',
  ABORTED_ZERO_TRUST = 'ABORTED_ZERO_TRUST',
  ESCROW_PRECISION = 'ESCROW_PRECISION',
  INSUFFICIENT_STOCK = 'INSUFFICIENT_STOCK',
  AUDIT_CHAIN_BROKEN = 'AUDIT_CHAIN_BROKEN',
  DUST_INSUFFICIENT = 'DUST_INSUFFICIENT',
  INVARIANT_VIOLATION = 'INVARIANT_VIOLATION',
  IDEMPOTENT_REPLAY = 'IDEMPOTENT_REPLAY',
  UNANCHORED_CHAIN = 'UNANCHORED_CHAIN',
  NON_INTEGER_CENTS = 'NON_INTEGER_CENTS',
  NON_INTEGER_MICRO = 'NON_INTEGER_MICRO',
  NEGATIVE_BALANCE = 'NEGATIVE_BALANCE',
  INVALID_BPS_SUM = 'INVALID_BPS_SUM',
  SAGA_STEP_FAILED = 'SAGA_STEP_FAILED'
}

export class WhitelistRejected extends Error {
  constructor(message: string) {
    super('WHITELIST_DENIED: ' + message);
    this.name = 'WhitelistRejected';
  }
}

export interface OperationRequest {
  tenant: string;
  operation: string;
  isin: string;
  amountCents: Cents;
  txId: string;
  nonce: string;
  zeroTrust: { deviceSig: string; kycToken: string; antifraudScore: number };
}

export interface OperationResult {
  ok: boolean;
  code: EngineCode;
  txId: string;
  seal?: { recordHash: string; prevHash: string; sequence: number };
  buckets?: Cents[];
  fraction?: MicroFraction;
  dustApplied?: Cents;
  violations?: InvariantId[];
}

export interface WhitelabelDep {
  assertOperationAllowed(tenant: string, operation: string): void;
  assertBondAllowed(tenant: string, isin: string): void;
}

export interface ZeroTrustDep {
  verify(ctx: { deviceSig: string; kycToken: string; antifraudScore: number; tenant: string }): void;
}

export interface EngineDeps {
  whitelabel: WhitelabelDep;
  zeroTrust: ZeroTrustDep;
  split: SplitDep;
  escrow: EscrowDep;
  amort: AmortizationDep;
  dust: DustLedger;
  audit: AuditChain;
  idem: IdempotencyStore;
  anchor: AnchorBackend;
  policy: DustPolicy;
  clock: () => string;
  bps?: readonly number[];
  minAntifraudScore?: number;
  idemAsync?: IdempotencyStoreAsync;
  lock?: DistributedLock;
  outbox?: OutboxStore;
  uow?: UnitOfWork;
  ledgerWriteSql?: (tx: SqlExecutor) => Promise<void>;
  transactional?: TransactionalLedgerDeps;
}

export interface TransactionalLedgerDeps {
  uow: UnitOfWork;
  ledger: LedgerStore;
  stock?: StockStore;
  maxRetries?: number;
}

function escrowFullDebitOf(ctx: SplitAmortCtx): Cents {
  const belowMin = ctx.fractionMicro < ctx.policy.minFractionMicro;
  if (belowMin && ctx.policy.onBelowMinFraction === 'RETURN_TO_ORIGIN') {
    return ctx.consumedCents;
  }
  return ctx.amortBucket;
}

export function buildLedgerOps(ctx: SplitAmortCtx, escrowAccount: string): LedgerEntryOp[] {
  const ops: LedgerEntryOp[] = [];
  if (ctx.amortBucket > 0) {
    ops.push({ account: escrowAccount, isin: ctx.isin, credit: ctx.amortBucket, memo: 'saga escrow.credit' });
  }
  const debitAmount = escrowFullDebitOf(ctx);
  if (debitAmount > 0) {
    ops.push({ account: escrowAccount, isin: ctx.isin, debit: debitAmount, memo: 'saga escrow.debit' });
  }
  if (ctx.dustApplied > 0) {
    ops.push({ account: 'DUST:' + ctx.tenant + ':' + ctx.isin, isin: ctx.isin, credit: ctx.dustApplied, memo: 'saga dust.apply' });
  }
  return ops;
}

export const ESCROW_AMORT_ACCOUNT = 'FUNDO_AMORTIZACAO_DIVIDA';
export const DEFAULT_BPS: readonly number[] = [7500, 1700, 750, 50];

// INVARIANTE I4/I7: contexto montado a partir do estado pós-saga
function invariantContextOf(ctx: SplitAmortCtx, deps: EngineDeps): InvariantContext {
  return {
    bruto: ctx.grossCents,
    buckets: ctx.buckets,
    bucketAmort: ctx.amortBucket,
    puCents: deps.amort.pu(ctx.isin),
    policy: deps.policy,
    fracaoMicro: ctx.fractionMicro,
    estoqueMicro: ctx.stockMicroBefore,
    escrowAfter: ctx.escrowAfter,
    dustApplied: ctx.dustApplied,
    amortizadoCents: ctx.consumedCents,
    pagoAmortCents: ctx.amortBucket,
    auditChainVerifies: function () { return deps.audit.auditChainVerifies(); }
  };
}

export class DebtControlEngine {
  private readonly deps: EngineDeps;

  constructor(deps: EngineDeps) {
    this.deps = deps;
  }

  private codeFromError(err: Error): EngineCode {
    if (err instanceof WhitelistRejected) return EngineCode.BLOCKED_WHITELABEL;
    if (err.name === 'ZeroTrustError') return EngineCode.ABORTED_ZERO_TRUST;
    if (err instanceof InsufficientStock) return EngineCode.INSUFFICIENT_STOCK;
    if (err.name === 'InsufficientDust') return EngineCode.DUST_INSUFFICIENT;
    if (err instanceof InvariantViolation) return EngineCode.INVARIANT_VIOLATION;
    if (err instanceof NonIntegerCents) return EngineCode.NON_INTEGER_CENTS;
    if (err instanceof NonIntegerMicro) return EngineCode.NON_INTEGER_MICRO;
    if (err.name === 'NegativeBalance') return EngineCode.NEGATIVE_BALANCE;
    if (err instanceof InvalidBpsSum) return EngineCode.INVALID_BPS_SUM;
    return EngineCode.SAGA_STEP_FAILED;
  }

  private async pipeline(req: OperationRequest): Promise<OperationResult> {
    const deps = this.deps;
    const minScore = deps.minAntifraudScore === undefined ? 90 : deps.minAntifraudScore;
    void minScore;

    if (!Number.isInteger(req.amountCents) || req.amountCents < 0) {
      deps.audit.appendRejection({ txId: req.txId, code: EngineCode.NON_INTEGER_CENTS, reason: 'valor bruto invalido' });
      return { ok: false, code: EngineCode.NON_INTEGER_CENTS, txId: req.txId };
    }

    try {
      deps.whitelabel.assertOperationAllowed(req.tenant, req.operation);
      deps.whitelabel.assertBondAllowed(req.tenant, req.isin);
      deps.zeroTrust.verify({
        deviceSig: req.zeroTrust.deviceSig,
        kycToken: req.zeroTrust.kycToken,
        antifraudScore: req.zeroTrust.antifraudScore,
        tenant: req.tenant
      });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      deps.audit.appendRejection({ txId: req.txId, code: this.codeFromError(error), reason: error.message });
      return { ok: false, code: this.codeFromError(error), txId: req.txId };
    }

    const initialCtx: SplitAmortCtx = {
      txId: req.txId,
      tenant: req.tenant,
      isin: req.isin,
      operation: req.operation,
      grossCents: assertCents(req.amountCents),
      bps: deps.bps || DEFAULT_BPS,
      escrowAccount: ESCROW_AMORT_ACCOUNT,
      policy: deps.policy,
      puCents: deps.amort.pu(req.isin),
      buckets: [],
      amortBucket: 0 as Cents,
      escrowAfter: 0 as Cents,
      fractionMicro: 0 as MicroFraction,
      stockMicroBefore: 0,
      stockMicroAfter: 0,
      consumedCents: 0 as Cents,
      residualCents: 0 as Cents,
      dustApplied: 0 as Cents,
      seal: null
    };

    const saga = buildSplitAmortSaga({
      split: deps.split,
      escrow: deps.escrow,
      amort: deps.amort,
      audit: deps.audit,
      dust: deps.dust
    });

    const outcome = await saga.run(initialCtx);
    if (!outcome.ok) {
      const failure = outcome.errors[0];
      deps.audit.appendRejection({
        txId: req.txId,
        code: this.codeFromError(failure),
        reason: 'saga.falha_em=' + outcome.failedAt + ';compensacoes=' + String(outcome.pending.length),
        payload: { failedAt: outcome.failedAt }
      });
      return { ok: false, code: this.codeFromError(failure), txId: req.txId };
    }

    const ctx = outcome.ctx;
    try {
      assertAll(invariantContextOf(ctx, deps));
    } catch (err) {
      if (err instanceof InvariantViolation) {
        deps.audit.appendRejection({ txId: req.txId, code: EngineCode.INVARIANT_VIOLATION, reason: err.id });
        return {
          ok: false,
          code: EngineCode.INVARIANT_VIOLATION,
          txId: req.txId,
          violations: checkAll(invariantContextOf(ctx, deps)).filter(function (r) { return !r.ok; }).map(function (r) { return r.id; })
        };
      }
      throw err;
    }

    const seal = ctx.seal || { prevHash: '', recordHash: '', sequence: 0 };
    const record: OutboxRecordInput | null = deps.outbox ? {
      eventId: 'EVT-' + req.txId,
      tenant: req.tenant,
      txId: req.txId,
      eventType: 'AMORTIZACAO_PARCIAL_EXECUTADA',
      payload: {
        isin: req.isin,
        grossCents: ctx.grossCents,
        buckets: ctx.buckets,
        fractionMicro: ctx.fractionMicro,
        dustAppliedCents: ctx.dustApplied,
        seal: seal
      }
    } : null;
    if (deps.transactional) {
      const t = deps.transactional;
      const ledgerOps = buildLedgerOps(ctx, ESCROW_AMORT_ACCOUNT);
      const outbox = deps.outbox;
      const clock = deps.clock;
      await runTransactional({ uow: t.uow, maxRetries: t.maxRetries }, async function (tx) {
        if (ledgerOps.length > 0) await t.ledger.apply(tx, req.txId, req.tenant, ledgerOps);
        if (t.stock && ctx.fractionMicro > 0) await t.stock.debit(tx, req.isin, ctx.fractionMicro);
        if (outbox && record) await outbox.enqueue(tx, record, clock());
      });
    } else if (deps.uow) {
      await commitLedgerAndEvent({ uow: deps.uow, ledgerWrite: deps.ledgerWriteSql || (async function () { void 0; }), outbox: deps.outbox!, record: record! });
    } else if (deps.outbox && record) {
      await deps.outbox.enqueue(null, record, deps.clock());
    }
    return {
      ok: true,
      code: EngineCode.OK,
      txId: req.txId,
      seal: { recordHash: seal.recordHash, prevHash: seal.prevHash, sequence: seal.sequence },
      buckets: ctx.buckets,
      fraction: ctx.fractionMicro,
      dustApplied: ctx.dustApplied
    };
  }

  async anchorChainHead(): Promise<Anchor> {
    const head = this.deps.audit.head();
    return this.deps.anchor.publish({ hash: head.hash, index: head.index });
  }

  // GARANTIA: execução com mesma (tenant,txId,nonce) retorna o MESMO resultado,
  // sem efeitos novos. Replay explícito devolve IDEMPOTENT_REPLAY.
  async execute(req: OperationRequest): Promise<OperationResult> {
    const deps = this.deps;
    const engine = this;
    const key = buildKey({
      tenant: req.tenant,
      txId: req.txId,
      nonce: req.nonce,
      payload: { operation: req.operation, isin: req.isin, amountCents: req.amountCents },
      canonical: function (v) { return JSON.stringify(v); }
    });
    if (deps.idemAsync && deps.lock) {
      const runIdempotent = function (): Promise<OperationResult> {
        return withDistributedIdempotency<OperationResult>(
          { lock: deps.lock!, store: deps.idemAsync!, key: key, clock: { nowIso: deps.clock, sleep: function (ms) { return new Promise<void>(function (r) { setTimeout(r, ms); }); } } },
          function () { return engine.pipeline(req); }
        ).then(function (outcome) {
          if (outcome.replayed) {
            return { ...outcome.result, code: EngineCode.IDEMPOTENT_REPLAY };
          }
          return outcome.result;
        });
      };
      if (deps.transactional) {
        return withLock(deps.lock, 'ledger:' + req.tenant + ':' + req.isin, 10_000, runIdempotent);
      }
      return runIdempotent();
    }
    const existing = deps.idem.get(key, deps.clock());
    if (existing) {
      const cached = existing.result as OperationResult;
      const replayResult: OperationResult = { ...cached, code: EngineCode.IDEMPOTENT_REPLAY };
      return replayResult;
    }
    return withIdempotency(deps.idem, key, function () {
      return engine.pipeline(req);
    });
  }
}

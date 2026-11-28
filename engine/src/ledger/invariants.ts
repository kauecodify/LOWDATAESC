/**
 * Invariantes formais (I1-I8) do Engine BRLIA + Circuit Breaker.
 *
 * Verificadas ANTES e DEPOIS de cada lote/evento de alocacao e waterfall.
 * Qualquer violacao dispara Circuit Breaker imediato e registra evento
 * critico encadeado (prev_hash + SHA-256) na trilha WORM.
 *
 * I1: Soma(Aportes Alocados) + Dust == Valor Total Recebido (conservacao)
 * I2: Saldo Cota Senior + Saldo Cota Subordinada + Caixa Escrow == Patrimonio Liquido do Pool.
 *     (A Reserva de Liquidez e SUB-CONTA do Caixa Escrow: o PL do pool cobre
 *      senior + subordinada + escrow + reserva.)
 * I3: Nenhum saldo negativo permitido (cotas, escrow, reserva, dust).
 * I4: Nenhum limite setorial/originador/sacado violado (tetos de concentracao).
 * I5: Conservacao no waterfall: Σ pagamentos/remuneracoes == arrecadacao bruta do pool.
 * I6: Zero float: nenhum valor monetario/fator nao-inteiro (bigint estrito, sem NaN).
 * I7: Dust estritamente sub-centavista: saldo dust em micros < 10^8 (nunca disfarcado de saldo real).
 * I8: Trilha WORM integra: prevHash + recordHash de todos os registros verificam.
 */

import { MICRO_SCALE, Micros, dustRemainderMicros } from './money';
import { WormAuditTrail } from './worm-audit-trail';

export type InvariantId = 'I1' | 'I2' | 'I3' | 'I4' | 'I5' | 'I6' | 'I7' | 'I8';

export class InvariantViolation extends Error {
  readonly id: InvariantId;
  readonly detail: string;
  constructor(id: InvariantId, detail: string) {
    super('INVARIANT_VIOLATION[' + id + ']: ' + detail);
    this.name = 'InvariantViolation';
    this.id = id;
    this.detail = detail;
  }
}

export interface ConcentrationLimit {
  key: string;
  kind: 'SECTOR' | 'ORIGINATOR' | 'SACADO';
  exposureCents: bigint;
  capBps: bigint;
  poolTotalCents: bigint;
}

export interface EngineInvariantContext {
  totalReceivedCents: bigint;
  allocatedCents: readonly bigint[];
  dustMicros: Micros;

  cotaSeniorCents: bigint;
  cotaSubordinadaCents: bigint;
  escrowCents: bigint;
  reservaLiquidezCents: bigint;
  patrimonioLiquidoCents: bigint;

  waterfallPaidCents: readonly bigint[];
  waterfallGrossCents: bigint;

  concentrations: readonly ConcentrationLimit[];

  auditTrail: WormAuditTrail;
}

export const I1 = (ctx: EngineInvariantContext): boolean => {
  let sum = 0n;
  for (const a of ctx.allocatedCents) sum += a;
  return sum + ctx.dustMicros / MICRO_SCALE === ctx.totalReceivedCents;
};

export const I2 = (ctx: EngineInvariantContext): boolean => {
  return (
    ctx.cotaSeniorCents + ctx.cotaSubordinadaCents + ctx.escrowCents + ctx.reservaLiquidezCents ===
    ctx.patrimonioLiquidoCents
  );
};

export const I3 = (ctx: EngineInvariantContext): boolean => {
  return (
    ctx.cotaSeniorCents >= 0n &&
    ctx.cotaSubordinadaCents >= 0n &&
    ctx.escrowCents >= 0n &&
    ctx.reservaLiquidezCents >= 0n &&
    ctx.dustMicros >= 0n &&
    ctx.allocatedCents.every((a) => a >= 0n)
  );
};

export const I4 = (ctx: EngineInvariantContext): boolean => {
  for (const c of ctx.concentrations) {
    if (c.poolTotalCents === 0n) continue;
    if (c.exposureCents * 10_000n > c.capBps * c.poolTotalCents) return false;
  }
  return true;
};

export const I5 = (ctx: EngineInvariantContext): boolean => {
  let paid = 0n;
  for (const p of ctx.waterfallPaidCents) paid += p;
  return paid === ctx.waterfallGrossCents;
};

export const I6 = (ctx: EngineInvariantContext): boolean => {
  const values = [
    ctx.totalReceivedCents,
    ...ctx.allocatedCents,
    ctx.cotaSeniorCents,
    ctx.cotaSubordinadaCents,
    ctx.escrowCents,
    ctx.reservaLiquidezCents,
    ctx.patrimonioLiquidoCents,
    ...ctx.waterfallPaidCents,
    ctx.waterfallGrossCents,
  ];
  for (const v of values) {
    if (typeof v !== 'bigint') return false;
    if (v !== (v as bigint)) return false;
  }
  return true;
};

export const I7 = (ctx: EngineInvariantContext): boolean => {
  if (ctx.dustMicros >= MICRO_SCALE) return false;
  return dustRemainderMicros(ctx.dustMicros) === ctx.dustMicros;
};

export const I8 = (ctx: EngineInvariantContext): boolean => {
  return ctx.auditTrail.verify();
};

export const ENGINE_INVARIANTS: ReadonlyArray<{
  id: InvariantId;
  check: (ctx: EngineInvariantContext) => boolean;
  describe: (ctx: EngineInvariantContext) => string;
}> = [
  {
    id: 'I1',
    check: I1,
    describe: (c) => 'Σ alocados + dust deve igualar total recebido',
  },
  {
    id: 'I2',
    check: I2,
    describe: (c) => 'Senior + Subordinada + Escrow deve igualar PL do pool',
  },
  {
    id: 'I3',
    check: I3,
    describe: () => 'nenhum saldo negativo',
  },
  {
    id: 'I4',
    check: I4,
    describe: () => 'tetos de concentracao setorial/originador/sacado',
  },
  {
    id: 'I5',
    check: I5,
    describe: () => 'conservacao no waterfall do FIDC',
  },
  {
    id: 'I6',
    check: I6,
    describe: () => 'zero float: valores inteiros bigint',
  },
  {
    id: 'I7',
    check: I7,
    describe: () => 'dust estritamente sub-centavista',
  },
  {
    id: 'I8',
    check: I8,
    describe: () => 'cadeia WORM integra',
  },
];

export type CircuitState = 'CLOSED' | 'OPEN';

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private readonly trail: WormAuditTrail;
  private openedAt: string | null = null;
  private openedReason: string | null = null;

  constructor(trail: WormAuditTrail) {
    this.trail = trail;
  }

  get currentState(): CircuitState {
    return this.state;
  }

  get reason(): string | null {
    return this.openedReason;
  }

  assertAllowed(): void {
    if (this.state === 'OPEN') {
      throw new Error('CIRCUIT_BREAKER_OPEN: ' + (this.openedReason || 'motivo nao informado'));
    }
  }

  /** Verifica todas as invariantes; em violacao: abre breaker + evento critico WORM encadeado. */
  checkAll(ctx: EngineInvariantContext): void {
    if (this.state === 'OPEN') this.assertAllowed();
    for (const inv of ENGINE_INVARIANTS) {
      let ok: boolean;
      try {
        ok = inv.check(ctx);
      } catch (err) {
        ok = false;
      }
      if (!ok) {
        const detail = inv.describe(ctx);
        this.trip(inv.id, detail, ctx);
        throw new InvariantViolation(inv.id, detail);
      }
    }
  }

  /** Registra evento critico encadeado (prev_hash + SHA-256) e abre o breaker. */
  trip(id: InvariantId, detail: string, ctx: EngineInvariantContext): void {
    this.state = 'OPEN';
    this.openedAt = new Date().toISOString();
    this.openedReason = id + ': ' + detail;
    this.trail.append('CIRCUIT_BREAKER_TRIPPED', {
      invariant: id,
      detail,
      auditHeadHash: ctx.auditTrail.headHash,
      cotaSeniorCents: ctx.cotaSeniorCents.toString(),
      cotaSubordinadaCents: ctx.cotaSubordinadaCents.toString(),
      escrowCents: ctx.escrowCents.toString(),
    });
  }

  /** Reset explicito (somente operacao humana autorizada pos-remediacao). */
  reset(operator: string): void {
    this.trail.append('CIRCUIT_BREAKER_RESET', {
      operator,
      previousReason: this.openedReason,
      previousOpenedAt: this.openedAt,
    });
    this.state = 'CLOSED';
    this.openedAt = null;
    this.openedReason = null;
  }
}

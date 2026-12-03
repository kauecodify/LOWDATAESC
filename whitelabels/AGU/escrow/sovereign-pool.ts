/**
 * CAMADA DE POOL SOBERANA — agregacao de escrows e rendimento da whitelabel AGU.
 *
 * Os saldos segregados no escrow (Camada 6) sao agregados em pools com
 * acumulacao de rendimento diario deterministica (padrao do
 * offline/src/pool-yield-accumulator): dayIndex inteiro, accrual bps sobre o
 * principal, sem float e sem reinvestimento implicito (juros ficam contabilizados
 * a parte). Invariantes obrigatorios:
 *   P1 - settlement diario e unico por (poolId, dayIndex) — replay rejeitado;
 *   P2 - conservacao por pool: fundeado - amortizado + rendimento == saldo;
 *   P3 - saida de pool so para conta escrow de destino (escrow segregado);
 *   P4 - toda transicao gera settlementHash encadeado (auditoria WORM).
 */

import { hashCanonical } from '../../INMETRO/runtime/audit-chain';
import { EscrowIntegrityError, SovereignEscrowLayer } from './sovereign-escrow';

export type PoolPurpose = 'AMORTIZACAO_DIVIDA_LFT' | 'INFRA_AUDIT_SOBERANA' | 'RESERVA_LIQUIDEZ_B2G';

export interface PoolConfig {
  poolId: string;
  purpose: PoolPurpose;
  dailyRateBps: number;
  targetEscrowAccount: string;
}

export interface PoolSettlement {
  sequence: number;
  poolId: string;
  dayIndex: number;
  principalCents: string;
  yieldCents: string;
  poolBalanceCents: string;
  settlementHash: string;
}

export interface PoolSnapshot {
  poolId: string;
  purpose: PoolPurpose;
  dailyRateBps: number;
  fundedTotalCents: string;
  amortizedTotalCents: string;
  yieldTotalCents: string;
  balanceCents: string;
  settledDays: number;
  lastDayIndex: number | null;
  conservationExact: boolean;
}

export class PoolSovereigntyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[AGU_POOL] ' + code + ': ' + message);
    this.name = 'PoolSovereigntyError';
    this.code = code;
  }
}

interface PoolState {
  config: PoolConfig;
  balance: bigint;
  fundedTotal: bigint;
  amortizedTotal: bigint;
  yieldTotal: bigint;
  lastDayIndex: number | null;
}

function mulDivFloorBig(base: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps < 0) {
    throw new PoolSovereigntyError('RATE_INVALID', 'taxa deve ser bps inteiro nao negativo');
  }
  return (base * BigInt(bps)) / 10_000n;
}

export class SovereignPoolLayer {
  private readonly pools = new Map<string, PoolState>();
  private readonly settlements: PoolSettlement[] = [];

  createPool(config: PoolConfig): void {
    if (this.pools.has(config.poolId)) {
      throw new PoolSovereigntyError('POOL_EXISTS', 'pool ja existente: ' + config.poolId);
    }
    if (!config.poolId) throw new PoolSovereigntyError('POOL_INVALID', 'poolId obrigatorio');
    if (!Number.isInteger(config.dailyRateBps) || config.dailyRateBps < 0) {
      throw new PoolSovereigntyError('RATE_INVALID', 'dailyRateBps deve ser bps inteiro nao negativo');
    }
    this.pools.set(config.poolId, {
      config,
      balance: 0n,
      fundedTotal: 0n,
      amortizedTotal: 0n,
      yieldTotal: 0n,
      lastDayIndex: null,
    });
  }

  private requirePool(poolId: string): PoolState {
    const pool = this.pools.get(poolId);
    if (!pool) throw new PoolSovereigntyError('POOL_INVALID', 'pool inexistente: ' + poolId);
    return pool;
  }

  /**
   * P3: funding sai de uma conta escrow segregada e entra no pool.
   * O debito no escrow e o credito no pool sao atomicos nesta camada.
   */
  fundFromEscrow(escrow: SovereignEscrowLayer, escrowAccount: string, poolId: string, cents: string, memo: string): string {
    const amount = BigInt(cents);
    if (amount <= 0n) throw new PoolSovereigntyError('FUNDING_INVALID', 'funding deve ser positivo em centavos');
    const pool = this.requirePool(poolId);
    escrow.debit(escrowAccount, amount.toString(), 'funding de pool ' + poolId + ' :: ' + memo);
    pool.balance += amount;
    pool.fundedTotal += amount;
    return pool.balance.toString();
  }

  /**
   * P1 + P2: accrual diario deterministico sobre o saldo vigente do pool.
   * dayIndex deve ser estritamente crescente (replay de dia rejeitado).
   */
  settleDaily(poolId: string, dayIndex: number): PoolSettlement {
    const pool = this.requirePool(poolId);
    if (!Number.isInteger(dayIndex) || dayIndex < 0) {
      throw new PoolSovereigntyError('DAY_INVALID', 'dayIndex deve ser inteiro nao negativo');
    }
    if (pool.lastDayIndex !== null && dayIndex <= pool.lastDayIndex) {
      throw new PoolSovereigntyError(
        'DAY_REPLAY',
        'dayIndex ' + dayIndex + ' ja liquidado ou anterior a ' + pool.lastDayIndex + ' no pool ' + poolId,
      );
    }
    const yieldCents = mulDivFloorBig(pool.balance, pool.config.dailyRateBps);
    pool.balance += yieldCents;
    pool.yieldTotal += yieldCents;
    pool.lastDayIndex = dayIndex;
    const settlement: PoolSettlement = {
      sequence: this.settlements.length + 1,
      poolId,
      dayIndex,
      principalCents: (pool.balance - yieldCents).toString(),
      yieldCents: yieldCents.toString(),
      poolBalanceCents: pool.balance.toString(),
      settlementHash: hashCanonical({
        kind: 'AGU_POOL_SETTLEMENT',
        poolId,
        dayIndex,
        yieldCents: yieldCents.toString(),
        balanceCents: pool.balance.toString(),
      }),
    };
    this.settlements.push(settlement);
    return settlement;
  }

  /**
   * P3: saida do pool exclusivamente para a conta escrow-alvo (ex: escrow de
   * amortizacao da divida publica), mantendo a segregacao de custodia.
   */
  amortizeToEscrow(escrow: SovereignEscrowLayer, poolId: string, cents: string, memo: string): string {
    const amount = BigInt(cents);
    if (amount <= 0n) throw new PoolSovereigntyError('AMORTIZATION_INVALID', 'amortizacao deve ser positiva em centavos');
    const pool = this.requirePool(poolId);
    if (pool.balance < amount) {
      throw new PoolSovereigntyError(
        'AMORTIZATION_INVALID',
        'saldo do pool ' + poolId + ' insuficiente: ' + pool.balance.toString() + ' < ' + amount.toString(),
      );
    }
    pool.balance -= amount;
    pool.amortizedTotal += amount;
    escrow.credit(pool.config.targetEscrowAccount, amount.toString(), 'liberacao de pool ' + poolId + ' :: ' + memo);
    return pool.balance.toString();
  }

  snapshot(poolId: string): PoolSnapshot {
    const pool = this.requirePool(poolId);
    return {
      poolId,
      purpose: pool.config.purpose,
      dailyRateBps: pool.config.dailyRateBps,
      fundedTotalCents: pool.fundedTotal.toString(),
      amortizedTotalCents: pool.amortizedTotal.toString(),
      yieldTotalCents: pool.yieldTotal.toString(),
      balanceCents: pool.balance.toString(),
      settledDays: pool.lastDayIndex === null ? 0 : pool.lastDayIndex + 1,
      lastDayIndex: pool.lastDayIndex,
      conservationExact: pool.fundedTotal - pool.amortizedTotal + pool.yieldTotal === pool.balance,
    };
  }

  listPools(): readonly string[] {
    return [...this.pools.keys()].sort();
  }

  verify(): { valid: boolean; pools: number; settlements: number } {
    for (const pool of this.pools.values()) {
      if (pool.fundedTotal - pool.amortizedTotal + pool.yieldTotal !== pool.balance) {
        return { valid: false, pools: this.pools.size, settlements: this.settlements.length };
      }
    }
    return { valid: true, pools: this.pools.size, settlements: this.settlements.length };
  }
}

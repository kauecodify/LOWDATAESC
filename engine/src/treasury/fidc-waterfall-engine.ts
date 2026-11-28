/**
 * Waterfall de FIDC do Engine BRLIA.
 *
 * Roteia aportes e remuneracoes entre Cotas Senior, Cota Subordinada, Escrow
 * e Reserva de Liquidez, em aritmetica inteira (bigint centavos/micros).
 *
 * Ordem do waterfall (por lote/evento):
 *   1. Remuneracao de infraestrutura (custodia/escrow, em bps sobre o rendimento bruto)
 *   2. Remuneracao de growth (revenue share de whitelabel, em bps sobre o rendimento bruto)
 *   3. Cota Senior: 100% CDI + spread fixo (pro-rata die, base 252)
 *   4. Cota Subordinada: excedente residual; em deficit, ABSORVE perdas (primeira perda)
 *   5. Escrow / Reserva de Liquidez: caixa operacional e colchao de saques
 *
 * Conservacao garantida por I5 (Invariante do waterfall) e verificada pelo
 * orquestrador antes/depois de cada lote via Circuit Breaker.
 */

import {
  Cents,
  MICRO_SCALE,
  Micros,
  addC,
  addM,
  cents,
  micros,
  subC,
} from '../ledger/money';
import { IndexRates, AccruedAmount, compoundDays, seniorFactorMicros, bpsFee, dailyFactor } from './selic-cdi-accrual';

export type FidcVehicle = 'COTA_SENIOR' | 'COTA_SUBORDINADA' | 'ESCROW' | 'RESERVA_LIQUIDEZ';

export interface WaterfallConfig {
  rates: IndexRates;
  seniorSpreadBps: bigint;
  infraFeeBps: bigint;
  growthFeeBps: bigint;
  businessDays: number;
}

export interface WaterfallState {
  cotaSeniorCents: Cents;
  cotaSubordinadaCents: Cents;
  escrowCents: Cents;
  reservaLiquidezCents: Cents;
  dustMicros: Micros;
}

export interface WaterfallInflow {
  inflowCents: Cents;
  vehicle: FidcVehicle;
  sourcePartner: string;
  batchId: string;
}

export interface WaterfallEvent {
  batchId: string;
  kind: 'INFLOW' | 'INFRA_FEE' | 'GROWTH_FEE' | 'SENIOR_YIELD' | 'SUBORDINATED_YIELD' | 'RISK_ABSORPTION';
  amountCents: Cents;
  detail: string;
}

export interface WaterfallResult {
  events: WaterfallEvent[];
  stateAfter: WaterfallState;
  infraFeeCents: Cents;
  growthFeeCents: Cents;
  seniorYieldCents: Cents;
  subordinatedYieldCents: Cents;
  riskAbsorptionCents: Cents;
  poolYieldCents: Cents;
  dustMicros: Micros;
  dustSweptCents: Cents;
}

export class WaterfallError extends Error {
  constructor(message: string) {
    super('WATERFALL_ERROR: ' + message);
    this.name = 'WaterfallError';
  }
}

export class FidcWaterfallEngine {
  private readonly config: WaterfallConfig;

  constructor(config: WaterfallConfig) {
    if (config.businessDays < 0) throw new WaterfallError('businessDays negativo');
    this.config = config;
  }

  get businessDays(): number {
    return this.config.businessDays;
  }

  /** Aplica aporte direto em um veiculo (apos roteamento do sector-allocator). */
  applyInflow(state: WaterfallState, inflow: WaterfallInflow): { state: WaterfallState; event: WaterfallEvent } {
    const stateAfter: WaterfallState = { ...state };
    switch (inflow.vehicle) {
      case 'COTA_SENIOR':
        stateAfter.cotaSeniorCents = addC(state.cotaSeniorCents, inflow.inflowCents);
        break;
      case 'COTA_SUBORDINADA':
        stateAfter.cotaSubordinadaCents = addC(state.cotaSubordinadaCents, inflow.inflowCents);
        break;
      case 'ESCROW':
        stateAfter.escrowCents = addC(state.escrowCents, inflow.inflowCents);
        break;
      case 'RESERVA_LIQUIDEZ':
        stateAfter.reservaLiquidezCents = addC(state.reservaLiquidezCents, inflow.inflowCents);
        break;
      default:
        throw new WaterfallError('veiculo desconhecido: ' + String(inflow.vehicle));
    }
    return {
      state: stateAfter,
      event: {
        batchId: inflow.batchId,
        kind: 'INFLOW',
        amountCents: inflow.inflowCents,
        detail: inflow.sourcePartner + ' -> ' + inflow.vehicle,
      },
    };
  }

  /**
   * Executa o waterfall de rendimento sobre o patrimonia atual do pool.
   * Retorna novo estado e lista de eventos encadeaveis na trilha WORM.
   */
  runWaterfall(state: WaterfallState, batchId: string): WaterfallResult {
    const days = this.config.businessDays;
    const quotaTotal = addC(state.cotaSeniorCents, state.cotaSubordinadaCents);

    if (quotaTotal === 0n) {
      return {
        events: [],
        stateAfter: { ...state },
        infraFeeCents: cents(0n),
        growthFeeCents: cents(0n),
        seniorYieldCents: cents(0n),
        subordinatedYieldCents: cents(0n),
        riskAbsorptionCents: cents(0n),
        poolYieldCents: cents(0n),
        dustMicros: state.dustMicros,
        dustSweptCents: cents(0n),
      };
    }

    // Rendimento bruto do pool: 100% CDI sobre cotas (senior + subordinada).
    const poolAccrual: AccruedAmount = compoundDays(quotaTotal, dailyFactor(this.config.rates.cdiAnnualMicros), days);
    const poolYield = poolAccrual.yieldCents;

    // 1) Infraestrutura  2) Growth (revenue share whitelabel).
    const infraFee = bpsFee(poolYield, this.config.infraFeeBps);
    const growthFee = bpsFee(poolYield, this.config.growthFeeBps);
    const residualAfterFees = subC(poolYield, addC(infraFee, growthFee));

    // 3) Cota Senior: 100% CDI + spread fixo.
    const seniorAccrual = compoundDays(state.cotaSeniorCents, seniorFactorMicros(this.config.rates, this.config.seniorSpreadBps), days);
    let seniorYield = seniorAccrual.yieldCents;
    let subordinatedYield = cents(0n);
    let riskAbsorption = cents(0n);
    const events: WaterfallEvent[] = [];

    // 4) Cota Subordinada: recebe excedente; se senior > residual, subordinada
    // ABSORVE ate o saldo disponivel (primeira perda); o excedente do deficit
    // nao coberto reduz o rendimento da propria senior (nunca saldo negativo, I3).
    if (seniorYield <= residualAfterFees) {
      subordinatedYield = subC(residualAfterFees, seniorYield);
      events.push({ batchId, kind: 'SUBORDINATED_YIELD', amountCents: subordinatedYield, detail: 'excedente residual 100% CDI' });
    } else {
      const deficit = subC(seniorYield, residualAfterFees);
      const subAvailable = addC(state.cotaSubordinadaCents, subordinatedYield);
      riskAbsorption = deficit < subAvailable ? cents(deficit) : cents(subAvailable);
      seniorYield = subC(seniorYield, cents(deficit - riskAbsorption));
      events.push({ batchId, kind: 'RISK_ABSORPTION', amountCents: riskAbsorption, detail: 'subordinada absorve deficit da senior (ate o saldo)' });
    }

    events.push({ batchId, kind: 'INFRA_FEE', amountCents: infraFee, detail: 'remuneracao de infraestrutura (bps)' });
    events.push({ batchId, kind: 'GROWTH_FEE', amountCents: growthFee, detail: 'revenue share whitelabel (bps)' });
    events.push({ batchId, kind: 'SENIOR_YIELD', amountCents: seniorYield, detail: '100% CDI + spread fixo' });

    // Consolidacao do estado: rendimentos capitalizam nas cotas; taxas saem do
    // escrow (receita de infra/growth creditada em escrow operacional). Dust de
    // rendimento (fracoes < 1 centavo) acumula no dust ledger e e CONVERTIDO
    // (sweep) para o escrow assim que atinge 1 centavo inteiro (I7).
    const dustTotalMicros = addM(addM(state.dustMicros, poolAccrual.dustMicros), seniorAccrual.dustMicros);
    const sweepCents = cents(dustTotalMicros / MICRO_SCALE);
    const stateAfter: WaterfallState = {
      cotaSeniorCents: addC(state.cotaSeniorCents, seniorYield),
      cotaSubordinadaCents: subC(addC(state.cotaSubordinadaCents, subordinatedYield), riskAbsorption),
      escrowCents: addC(addC(addC(state.escrowCents, infraFee), growthFee), sweepCents),
      reservaLiquidezCents: state.reservaLiquidezCents,
      dustMicros: micros(dustTotalMicros % MICRO_SCALE),
    };

    return {
      events,
      stateAfter,
      infraFeeCents: infraFee,
      growthFeeCents: growthFee,
      seniorYieldCents: seniorYield,
      subordinatedYieldCents: subordinatedYield,
      riskAbsorptionCents: riskAbsorption,
      poolYieldCents: poolYield,
      dustMicros: stateAfter.dustMicros,
      dustSweptCents: sweepCents,
    };
  }

  /** Patrimonio liquido do pool (I2: senior + subordinada + escrow == PL). */
  static patrimonioLiquido(state: WaterfallState): Cents {
    return addC(addC(state.cotaSeniorCents, state.cotaSubordinadaCents), state.escrowCents);
  }

  /** Exposicao por veiculo para o sector-allocator (tetos sobre PL). */
  static exposure(state: WaterfallState, vehicle: FidcVehicle): Cents {
    switch (vehicle) {
      case 'COTA_SENIOR':
        return state.cotaSeniorCents;
      case 'COTA_SUBORDINADA':
        return state.cotaSubordinadaCents;
      case 'ESCROW':
        return state.escrowCents;
      case 'RESERVA_LIQUIDEZ':
        return state.reservaLiquidezCents;
      default:
        throw new WaterfallError('veiculo desconhecido: ' + String(vehicle));
    }
  }

  /** Serie de rendimento projetada (para /simulate e telemetria). */
  projectYield(state: WaterfallState, batches: number): WaterfallResult[] {
    const results: WaterfallResult[] = [];
    let current = state;
    for (let i = 0; i < batches; i++) {
      const r = this.runWaterfall(current, 'PROJECT-' + String(i));
      results.push(r);
      current = r.stateAfter;
    }
    return results;
  }
}

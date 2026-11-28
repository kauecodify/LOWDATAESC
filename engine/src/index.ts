/**
 * Orquestrador principal do Engine BRLIA em tempo real (event-driven).
 *
 * Fluxo wholesale end-to-end (npm run demo:wholesale-flow):
 *   1. Adapter whitelabel captura carteira em atacado (ingestReceivablesBatch)
 *   2. PortfolioAnalyzer classifica por setor/prazo/sacado/risco (LGPD: pseudonimizacao)
 *   3. SovereignTunnel envia payload pseudonimizado ao enclave (HMAC/mTLS),
 *      recebe decisao Zero Trust assinada
 *   4. SectorAllocator roteia o aporte (tetos 20% originador/sacado, 30% setor)
 *      com redirecionamento automatico de veiculo
 *   5. FidcWaterfallEngine capitaliza cotas (100% CDI + spread senior,
 *      subordinada absorve risco) e remunera infra/growth
 *   6. Invariantes I1-I8 verificadas ANTES e DEPOIS do lote (Circuit Breaker)
 *   7. Cada etapa gravada na trilha WORM encadeada SHA-256 + telemetria
 */

import { Cents, MICRO_SCALE, addC, addM, cents, micros } from './ledger/money';
import { CircuitBreaker, EngineInvariantContext } from './ledger/invariants';
import { WormAuditTrail, WormRecord } from './ledger/worm-audit-trail';
import { PortfolioAnalyzer, PortfolioAnalysis, WholesaleReceivable } from './wholesale/portfolio-analyzer';
import { SectorAllocator, AllocationResult, DEFAULT_CAPS } from './wholesale/sector-allocator';
import {
  FidcWaterfallEngine,
  WaterfallConfig,
  WaterfallState,
} from './treasury/fidc-waterfall-engine';
import { IndexRates, defaultSandboxRates } from './treasury/selic-cdi-accrual';
import { SovereignTunnel, newMsgId } from './bridge/sovereign-tunnel';
import { TelemetryEmitter } from './bridge/telemetry-emitter';

export interface EngineEnvOptions {
  mode?: 'SANDBOX_SYNTHETIC' | 'PRODUCTION';
  rates?: IndexRates;
  seniorSpreadBps?: bigint;
  infraFeeBps?: bigint;
  growthFeeBps?: bigint;
  businessDays?: number;
  caps?: { originatorBps: bigint; sacadoBps: bigint; sectorBps: bigint };
  hmacKey?: string;
  wormPath?: string;
}

export interface WholesaleFlowInput {
  partnerSlug: string;
  batchId: string;
  portfolio: readonly WholesaleReceivable[];
  inflowCents: Cents;
}

export interface WholesaleFlowOutput {
  batchId: string;
  analysis: PortfolioAnalysis;
  allocation: AllocationResult;
  stateAfter: WaterfallState;
  waterfallEvents: ReadonlyArray<{ kind: string; amountCents: Cents; detail: string }>;
  sovereignDecision: { approved: boolean; policyId: string; enclaveId: string; reasons: readonly string[] };
  envelopeHash: string;
  auditHeadHash: string;
  auditTrail: readonly WormRecord[];
  poolYieldCents: Cents;
  dustMicros: bigint;
  dustSweptCents: Cents;
  patrimonioLiquidoCents: bigint;
}

export class EngineError extends Error {
  constructor(message: string) {
    super('ENGINE_ERROR: ' + message);
    this.name = 'EngineError';
  }
}

export class BrliaWholesaleEngine {
  readonly analyzer: PortfolioAnalyzer;
  readonly allocator: SectorAllocator;
  readonly waterfall: FidcWaterfallEngine;
  readonly tunnel: SovereignTunnel;
  readonly telemetry: TelemetryEmitter;
  readonly trail: WormAuditTrail;
  readonly breaker: CircuitBreaker;

  constructor(options: EngineEnvOptions = {}) {
    const rates = options.rates || defaultSandboxRates();
    this.trail = new WormAuditTrail({ wormPath: options.wormPath });
    if (options.wormPath) this.trail.setWormPath(options.wormPath);
    this.breaker = new CircuitBreaker(this.trail);
    this.analyzer = new PortfolioAnalyzer();
    this.allocator = new SectorAllocator(options.caps || DEFAULT_CAPS);
    const waterfallConfig: WaterfallConfig = {
      rates,
      seniorSpreadBps: options.seniorSpreadBps ?? 50n,
      infraFeeBps: options.infraFeeBps ?? 20n,
      growthFeeBps: options.growthFeeBps ?? 30n,
      businessDays: options.businessDays ?? 21,
    };
    this.waterfall = new FidcWaterfallEngine(waterfallConfig);
    this.tunnel = SovereignTunnel.fromEnv(options.hmacKey ? { hmacKey: options.hmacKey, mode: options.mode || 'SANDBOX_SYNTHETIC' } : {});
    this.telemetry = new TelemetryEmitter(this.tunnel);
    this.trail.append('ENGINE_STARTED', { mode: this.tunnel.mode });
  }

  estadoInicial(): WaterfallState {
    return {
      cotaSeniorCents: cents(0n),
      cotaSubordinadaCents: cents(0n),
      escrowCents: cents(0n),
      reservaLiquidezCents: cents(0n),
      dustMicros: micros(0n),
    };
  }

  private invariantContext(
    state: WaterfallState,
    analysis: PortfolioAnalysis | null,
    stateForConcentration: WaterfallState | null,
    input: WholesaleFlowInput | null,
    allocation: AllocationResult | null,
    waterfallPaidCents: readonly Cents[],
    waterfallGrossCents: Cents,
  ): EngineInvariantContext {
    const concentrations: EngineInvariantContext['concentrations'] = [];
    return {
      totalReceivedCents: input ? BigInt(input.inflowCents) : 0n,
      allocatedCents: allocation ? allocation.allocatedCents.map((c) => BigInt(c)) : [],
      dustMicros: state.dustMicros,
      cotaSeniorCents: BigInt(state.cotaSeniorCents),
      cotaSubordinadaCents: BigInt(state.cotaSubordinadaCents),
      escrowCents: BigInt(state.escrowCents),
      reservaLiquidezCents: BigInt(state.reservaLiquidezCents),
      patrimonioLiquidoCents: 0n,
      waterfallPaidCents: waterfallPaidCents.map((c) => BigInt(c)),
      waterfallGrossCents: BigInt(waterfallGrossCents),
      concentrations,
      auditTrail: this.trail,
    };
  }

  /**
   * Executa o fluxo wholesale completo para um lote. Lanca (via Circuit
   * Breaker) em qualquer violacao de invariante I1-I8.
   */
  async runWholesaleFlow(input: WholesaleFlowInput, state: WaterfallState): Promise<WholesaleFlowOutput> {
    this.breaker.assertAllowed();
    const { partnerSlug, batchId } = input;

    this.trail.append('BATCH_RECEIVED', { partner: partnerSlug, inflowCents: input.inflowCents.toString(), receivables: input.portfolio.length }, batchId);

    // (2) Analise de carteira.
    const analysis = this.analyzer.analyze(input.portfolio);
    this.trail.append('PORTFOLIO_ANALYZED', {
      portfolioHash: analysis.portfolioHash,
      totalFaceCents: analysis.totalFaceCents.toString(),
      sectors: analysis.bySector.map((s) => ({ sector: s.sector, shareBps: s.shareBps.toString() })),
      ineligible: analysis.ineligible.map((i) => ({ id: i.receivable.id, reason: i.reason })),
    }, batchId);
    this.telemetry.trackHashes({ portfolioHash: analysis.portfolioHash });

    // (3) Validacao Zero Trust no enclave soberano (payload pseudonimizado).
    const pseudonymized = this.tunnel.pseudonymize(input.portfolio, (sacadoId) => this.analyzer.pseudonymizeSacado(sacadoId));
    const { decision, envelope, latencyMs } = await this.tunnel.validatePolicy({
      msgId: newMsgId(),
      portfolioHash: analysis.portfolioHash,
      pseudonymizedPortfolio: pseudonymized,
      inflowCents: input.inflowCents,
      requestedVehicles: ['COTA_SENIOR', 'COTA_SUBORDINADA', 'ESCROW', 'RESERVA_LIQUIDEZ'],
      partnerSlug,
    });
    this.trail.append('SOVEREIGN_POLICY_DECISION', {
      approved: decision.approved,
      policyId: decision.policyId,
      enclaveId: decision.enclaveId,
      reasons: decision.reasons,
      envelopeHash: envelope.payloadHash,
      envelopeHmacPrefix: envelope.hmac.slice(0, 16),
      latencyMs,
    }, batchId);

    if (!decision.approved) {
      this.trail.append('BATCH_REJECTED_BY_SOVEREIGN_POLICY', { reasons: decision.reasons }, batchId);
      throw new EngineError('lote ' + batchId + ' rejeitado pela politica Zero Trust: ' + decision.reasons.join('; '));
    }

    // Invariantes PRE-lote (I3/I6/I8 basicos sobre estado corrente).
    this.breaker.checkAll(
      this.invariantContext(state, null, null, null, null, [], cents(0n)),
    );

    // (4) Alocacao setorial com redirecionamento automatico.
    const allocation = this.allocator.allocate(input.inflowCents, analysis, state, batchId);
    let stateAfter = state;
    for (const order of allocation.orders) {
      const applied = this.waterfall.applyInflow(stateAfter, {
        inflowCents: order.amountCents,
        vehicle: order.vehicle,
        sourcePartner: partnerSlug,
        batchId,
      });
      stateAfter = applied.state;
      this.trail.append('ALLOCATION_ORDER', {
        vehicle: order.vehicle,
        sector: order.sector,
        amountCents: order.amountCents.toString(),
        redirectedFrom: order.redirectedFrom || null,
        reason: order.reason,
      }, batchId);
    }
    const allocatedTotal = allocation.allocatedCents.reduce<Cents>((a, c) => addC(a, c), cents(0n));
    this.telemetry.trackHashes({ allocationHash: allocatedTotal.toString() });

    // (5) Waterfall de rendimento do FIDC.
    const waterfall = this.waterfall.runWaterfall(stateAfter, batchId);
    stateAfter = waterfall.stateAfter;

    this.trail.append('WATERFALL_EXECUTED', {
      poolYieldCents: waterfall.poolYieldCents.toString(),
      infraFeeCents: waterfall.infraFeeCents.toString(),
      growthFeeCents: waterfall.growthFeeCents.toString(),
      seniorYieldCents: waterfall.seniorYieldCents.toString(),
      subordinatedYieldCents: waterfall.subordinatedYieldCents.toString(),
      riskAbsorptionCents: waterfall.riskAbsorptionCents.toString(),
      dustMicros: waterfall.dustMicros.toString(),
    }, batchId);

    // (6) Invariantes POST-lote: I1-I8 completos (Circuit Breaker em violacao).
    // PL esperado = PL anterior + aporte + rendimento do pool - absorcao de
    // risco (perda) + dust convertido (sweep) — conta INDEPENDENTE do estado.
    const plBefore = BigInt(addC(addC(state.cotaSeniorCents, state.cotaSubordinadaCents), addC(state.escrowCents, state.reservaLiquidezCents)));
    const poolTotalAfter = BigInt(addC(addC(stateAfter.cotaSeniorCents, stateAfter.cotaSubordinadaCents), addC(stateAfter.escrowCents, stateAfter.reservaLiquidezCents)));
    const plExpected = plBefore
      + BigInt(input.inflowCents)
      + BigInt(waterfall.poolYieldCents)
      - BigInt(waterfall.riskAbsorptionCents)
      + BigInt(waterfall.dustSweptCents);
    const ctx = this.invariantContext(stateAfter, analysis, null, input, allocation, [
      waterfall.infraFeeCents,
      waterfall.growthFeeCents,
      waterfall.seniorYieldCents,
      waterfall.subordinatedYieldCents,
    ], waterfall.poolYieldCents);
    (ctx as { patrimonioLiquidoCents: bigint }).patrimonioLiquidoCents = plExpected;
    ctx.concentrations = this.allocator.concentrationsFor(allocation.orders, allocation.countsTowardConcentration, stateAfter, analysis);
    this.breaker.checkAll(ctx);

    this.telemetry.trackWholesaleFlow({
      partnerSlug,
      batchId,
      inflowCents: input.inflowCents,
      latencyMs,
      approved: true,
      redirectCount: allocation.redirectCount,
    });
    const telemetryBatch = this.telemetry.flush('t-' + batchId);
    this.trail.append('TELEMETRY_BATCH_SEALED', { batchHash: telemetryBatch.batchHash }, batchId);

    return {
      batchId,
      analysis,
      allocation,
      stateAfter,
      waterfallEvents: waterfall.events,
      sovereignDecision: {
        approved: decision.approved,
        policyId: decision.policyId,
        enclaveId: decision.enclaveId,
        reasons: decision.reasons,
      },
      envelopeHash: envelope.payloadHash,
      auditHeadHash: this.trail.headHash,
      auditTrail: this.trail.recordsView,
      poolYieldCents: waterfall.poolYieldCents,
      dustMicros: waterfall.dustMicros,
      dustSweptCents: waterfall.dustSweptCents,
      patrimonioLiquidoCents: plExpected,
    };
  }
}

export * from './ledger/money';
export * from './ledger/canonical';
export * from './ledger/invariants';
export * from './ledger/worm-audit-trail';
export * from './treasury/selic-cdi-accrual';
export * from './treasury/fidc-waterfall-engine';
export * from './wholesale/portfolio-analyzer';
export * from './wholesale/sector-allocator';
export * from './bridge/sovereign-tunnel';
export * from './bridge/telemetry-emitter';

/**
 * Motor de Growth Marketing B2B do ecossistema BRLIA whitelabel.
 *
 * Mecanismos programaveis para alavancar o fundo alem do rendimento base
 * (SELIC + CDI):
 *
 * 1. Partner-Led Growth (PLG/B2B): links/chaves de origination whitelabel
 *    com atribuicao automatica de volume (partner_id, campaign_id, cohort_id).
 * 2. Rebate & Spread Dinamico: reducao automatica do spread / aumento do
 *    revenue share (bps) conforme metas de volume mensal e baixa inadimplencia.
 * 3. Co-branded Sandbox & Instant Onboarding: `simulateWhitelabelYield`
 *    (endpoint /whitelabel/:partnerSlug/simulate) projeta em tempo real quanto
 *    a carteira em atacado do parceiro renderia (SELIC + CDI + giro de
 *    antecipacao) dentro do ecossistema BRLIA + Sovereign Cloud.
 *
 * Todo calculo monetario em bigint centavos; bps base 10000.
 */

import { createHmac, randomUUID } from 'node:crypto';
import { Cents, addC, bpsOf, cents } from '../../../engine/src/ledger/money';
import { canonicalJson } from '../../../engine/src/ledger/canonical';
import {
  GrowthEvent,
  GrowthReceipt,
  PartnerConfig,
} from './adapter-interface';
import { PartnerRegistry } from './partner-registry';
import { IndexRates, defaultSandboxRates, simulateTurnoverYield, compoundDays, seniorFactorMicros, bpsFee } from '../../../engine/src/treasury/selic-cdi-accrual';

export interface AttributionRecord {
  partnerSlug: string;
  campaignId: string;
  cohortId: string;
  volumeCents: bigint;
  occurredAt: string;
  attributionHash: string;
}

export interface RebateEvaluation {
  tierReachedBps: number;
  rebateCents: Cents;
  revShareCents: Cents;
  reason: string;
}

export interface SimulateRequest {
  portfolioFaceCents: Cents;
  anticipationTurns: number; // giro de antecipacao (ciclos de 30-180 dias)
  businessDays: number;
  seniorSpreadBps?: bigint;
}

export interface SimulateResult {
  partnerSlug: string;
  principalCents: Cents;
  projectedGrossCents: Cents;
  projectedNetCents: Cents;
  revenueShareCents: Cents;
  rebateCents: Cents;
  dustMicros: bigint;
  indexes: { cdiAnnualMicros: string; selicAnnualMicros: string };
  simulationId: string;
  mode: 'SANDBOX_SYNTHETIC';
}

export class GrowthEngineError extends Error {
  constructor(message: string) {
    super('GROWTH_ENGINE_ERROR: ' + message);
    this.name = 'GrowthEngineError';
  }
}

export class GrowthEngine {
  private readonly registry: PartnerRegistry;
  private readonly rates: IndexRates;
  private readonly webhookSecret: string;
  private readonly attributionLedger: AttributionRecord[] = [];
  private readonly webhookLog: { eventId: string; url: string; payload: string; dispatched: boolean }[] = [];

  constructor(registry: PartnerRegistry, rates: IndexRates = defaultSandboxRates(), webhookSecret = process.env.BRLIA_WEBHOOK_SECRET || 'growth-sandbox-secret') {
    this.registry = registry;
    this.rates = rates;
    this.webhookSecret = webhookSecret;
  }

  get attributions(): readonly AttributionRecord[] {
    return this.attributionLedger;
  }

  get webhookAudit(): readonly { eventId: string; url: string; payload: string; dispatched: boolean }[] {
    return this.webhookLog;
  }

  /** Chave de origination whitelabel com atribuicao automatica (PLG/B2B). */
  mintOriginationToken(partnerSlug: string, campaignId: string, cohortId: string): string {
    this.registry.assertUsable(partnerSlug);
    const payload = canonicalJson({ c: campaignId, k: cohortId, p: partnerSlug });
    const sig = createHmac('sha256', this.webhookSecret).update(payload, 'utf8').digest('hex').slice(0, 32);
    return 'brlia-' + partnerSlug + '-' + campaignId + '-' + cohortId + '-' + sig;
  }

  /** Registra volume originado com atribuicao (parceiro, campanha, cohort). */
  attribute(partnerSlug: string, campaignId: string, cohortId: string, volumeCents: bigint): AttributionRecord {
    this.registry.assertUsable(partnerSlug);
    const record: AttributionRecord = {
      partnerSlug,
      campaignId,
      cohortId,
      volumeCents,
      occurredAt: new Date().toISOString(),
      attributionHash: createHmac('sha256', this.webhookSecret)
        .update(canonicalJson({ c: campaignId, k: cohortId, p: partnerSlug, v: volumeCents.toString() }), 'utf8')
        .digest('hex'),
    };
    this.attributionLedger.push(record);
    return record;
  }

  /** Rebate & Spread Dinamico: tier por volume mensal + disciplina de inadimplencia. */
  evaluateRebate(partner: PartnerConfig, monthlyVolumeCents: bigint, delinquencyBps: number): RebateEvaluation {
    if (delinquencyBps > 500) {
      return { tierReachedBps: 0, rebateCents: cents(0n), revShareCents: cents(0n), reason: 'INADIMPLENCIA_ACIMA_DE_5pct: rebate suspenso' };
    }
    const tiers = [...partner.growth.rebateTiers].sort((a, b) => (BigInt(a.minMonthlyVolumeCents) < BigInt(b.minMonthlyVolumeCents) ? -1 : 1));
    let tier = tiers[0];
    for (const t of tiers) {
      if (monthlyVolumeCents >= BigInt(t.minMonthlyVolumeCents)) tier = t;
    }
    if (!tier || monthlyVolumeCents < BigInt(tier.minMonthlyVolumeCents)) {
      return { tierReachedBps: partner.growth.cashbackBps, rebateCents: cents(0n), revShareCents: cents(0n), reason: 'ABAIXO_DO_PRIMEIRO_TIER: cashback base aplicado' };
    }
    // Rebate acumulado: cashback base + tier alcancado (incentivo progressivo).
    const tierReachedBps = partner.growth.cashbackBps + tier.rebateBps;
    const rebateCents = bpsOf(cents(monthlyVolumeCents), BigInt(tierReachedBps));
    const revShareCents = bpsOf(cents(monthlyVolumeCents), BigInt(partner.growth.revShareBps));
    return {
      tierReachedBps,
      rebateCents,
      revShareCents,
      reason: 'TIER_ALCANCADO: volume=' + monthlyVolumeCents.toString() + ' rebate=' + String(tierReachedBps) + 'bps',
    };
  }

  /** Processa um GrowthEvent completo: atribuicao + revshare + rebate + webhook. */
  async trackGrowthEvent(event: GrowthEvent): Promise<GrowthReceipt> {
    const partner = this.registry.assertUsable(event.partnerSlug);
    const attribution = this.attribute(event.partnerSlug, event.campaignId, event.cohortId, event.originatedVolumeCents);
    const revShareCents = bpsOf(cents(event.originatedVolumeCents), BigInt(partner.growth.revShareBps));
    const delinquency = event.delinquencyBps ?? 0;
    const rebate = this.evaluateRebate(partner, event.originatedVolumeCents, delinquency);
    const rebateCents = rebate.rebateCents > 0n ? rebate.rebateCents : bpsOf(cents(event.originatedVolumeCents), BigInt(partner.growth.cashbackBps));
    const netPayableCents = addC(revShareCents, rebateCents);
    const eventId = randomUUID();
    const webhookDispatched = await this.dispatchConversionWebhook(eventId, partner, event, netPayableCents);
    return {
      eventId,
      attribution: {
        partnerSlug: attribution.partnerSlug,
        campaignId: attribution.campaignId,
        cohortId: attribution.cohortId,
      },
      revenueShareCents: revShareCents,
      rebateCents,
      netPayableCents,
      webhookDispatched,
      trackedAt: new Date().toISOString(),
    };
  }

  /**
   * Webhook de conversao assinado (HMAC). Em SANDBOX o despacho e simulado
   * (registrado para auditoria); em PRODUCTION e um POST real para
   * partner.growth.webhookUrl com header X-BRLIA-Signature.
   */
  async dispatchConversionWebhook(eventId: string, partner: PartnerConfig, event: GrowthEvent, payableCents: bigint): Promise<boolean> {
    const payloadObj = {
      eventId,
      eventType: event.eventType,
      partner: partner.slug,
      campaign: event.campaignId,
      cohort: event.cohortId,
      payableCents: payableCents.toString(),
      occurredAt: event.occurredAt,
    };
    const payload = canonicalJson(payloadObj);
    const signature = createHmac('sha256', process.env[partner.growth.webhookSecretEnv] || this.webhookSecret).update(payload, 'utf8').digest('hex');
    if (partner.status !== 'homologated') {
      this.webhookLog.push({ eventId, url: partner.growth.webhookUrl, payload, dispatched: false });
      return false;
    }
    try {
      const res = await fetch(partner.growth.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-brlia-signature': signature },
        body: payload,
        signal: AbortSignal.timeout(5000),
      });
      const dispatched = res.ok;
      this.webhookLog.push({ eventId, url: partner.growth.webhookUrl, payload, dispatched });
      return dispatched;
    } catch {
      this.webhookLog.push({ eventId, url: partner.growth.webhookUrl, payload, dispatched: false });
      return false;
    }
  }

  /**
   * Co-branded Sandbox & Instant Onboarding:
   * nucleo do endpoint /whitelabel/:partnerSlug/simulate — projeta em tempo
   * real o rendimento da carteira em atacado do parceiro (SELIC + CDI +
   * giro de antecipacao) e a remuneracao do parceiro (revshare + rebate).
   */
  simulateWhitelabelYield(partnerSlug: string, request: SimulateRequest): SimulateResult {
    const partner = this.registry.assertUsable(partnerSlug);
    const seniorFactor = seniorFactorMicros(this.rates, request.seniorSpreadBps ?? 50n);
    const accrual = compoundDays(request.portfolioFaceCents, seniorFactor, request.businessDays);

    const turnover = simulateTurnoverYield(request.portfolioFaceCents, this.rates, request.businessDays, Math.max(0, request.anticipationTurns));
    const projectedGross = turnover.grossCents;
    const revShareCents = bpsFee(turnover.yieldCents, BigInt(partner.growth.revShareBps));
    const rebate = this.evaluateRebate(partner, BigInt(request.portfolioFaceCents), 0);
    const rebateCents = rebate.rebateCents > 0n ? rebate.rebateCents : bpsFee(turnover.yieldCents, BigInt(partner.growth.cashbackBps));
    const infraBps = 20n;
    const infraFee = bpsFee(turnover.yieldCents, infraBps);
    const projectedNet = BigInt(projectedGross) - BigInt(infraFee) - BigInt(revShareCents) - BigInt(rebateCents);

    return {
      partnerSlug: partner.slug,
      principalCents: request.portfolioFaceCents,
      projectedGrossCents: projectedGross,
      projectedNetCents: cents(projectedNet),
      revenueShareCents: revShareCents,
      rebateCents,
      dustMicros: turnover.dustMicros,
      indexes: { cdiAnnualMicros: this.rates.cdiAnnualMicros.toString(), selicAnnualMicros: this.rates.selicAnnualMicros.toString() },
      simulationId: 'sim-' + Date.now().toString(36) + '-' + accrual.yieldCents.toString(36),
      mode: 'SANDBOX_SYNTHETIC',
    };
  }

  /** Volume mensal atribuido a um parceiro (para metas de rebate). */
  monthlyVolumeCents(partnerSlug: string): bigint {
    return this.attributionLedger
      .filter((a) => a.partnerSlug === partnerSlug)
      .reduce((acc, a) => acc + a.volumeCents, 0n);
  }
}

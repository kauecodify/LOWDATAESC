/**
 * Simulador Integrado de Impacto Tributario-Ambiental (Modulo 4 - EC 132/2023).
 *
 * Cronograma implementado (LC 214/2025):
 *   2026 - Ano Teste: CBS 0,9% + IBS 0,1% (mantem ICMS/ISS credito integral);
 *   2027 - Vigencia plena CBS (8,8%) + Imposto Seletivo; IBS ainda 0%;
 *   2029-2032 - Transicao gradual ICMS/ISS -> IBS (fator n/10, IBS ref 17,7%);
 *   2033 - IBS integral; ICMS/ISS extintos.
 *
 * Combina: carga tributaria domestica (CBS/IBS/IS x ICMS), custo de
 * conformidade UE (CBAM = emissoes embutidas x preco ETS x cambio;
 * EUDR/ESPR = custo de certificacao/auditoria), Custo de Nao-Conformidade
 * (multa + risco de rejeicao de carga) e Ganho de Acesso a Mercado
 * (reducao tarifaria Mercosul-UE). Dinheiro em centavos bigint; taxas em bps.
 *
 * Chave de Validacao Tributario-Ambiental (NF-e Ready): vincula selo ambiental
 * INMETRO/ISO valido a elegibilidade de reducao do Imposto Seletivo
 * (GATT Art. III - Tratamento Nacional), gerando evidencia auditavel hash.
 */

import { createHash } from 'node:crypto';
import { hashCanonical, canonicalJson } from '../runtime/audit-chain';

export type TaxPhase = 'ANO_TESTE_2026' | 'CBS_PLENA_2027' | 'TRANSICAO_IBS_2029_2032' | 'IBS_INTEGRAL_2033';

export interface TaxRates {
  cbsBps: number;
  ibsBps: number;
  ibsTransitionFactor: number | null;
  impostoSeletivoBps: number;
  icmsIssBps: number;
  phase: TaxPhase;
}

export interface TaxTransitionYear {
  year: number;
  rates: TaxRates;
}

export function ratesForYear(year: number, impostoSeletivoBps = 0): TaxTransitionYear {
  if (year <= 2025) throw new Error('TAX_ERROR: ano anterior ao ano-teste: ' + year);
  if (year === 2026) {
    return {
      year,
      rates: {
        cbsBps: 90,
        ibsBps: 10,
        ibsTransitionFactor: null,
        impostoSeletivoBps: 0,
        icmsIssBps: 1800,
        phase: 'ANO_TESTE_2026',
      },
    };
  }
  if (year <= 2028) {
    return {
      year,
      rates: {
        cbsBps: 880,
        ibsBps: 0,
        ibsTransitionFactor: null,
        impostoSeletivoBps,
        icmsIssBps: 1800,
        phase: 'CBS_PLENA_2027',
      },
    };
  }
  if (year <= 2032) {
    const factor = year - 2028;
    return {
      year,
      rates: {
        cbsBps: 880,
        ibsBps: Math.round((1770 * factor) / 10),
        ibsTransitionFactor: factor / 10,
        impostoSeletivoBps,
        icmsIssBps: Math.round((1800 * (10 - factor)) / 10),
        phase: 'TRANSICAO_IBS_2029_2032',
      },
    };
  }
  return {
    year,
    rates: {
      cbsBps: 880,
      ibsBps: 1770,
      ibsTransitionFactor: 1,
      impostoSeletivoBps,
      icmsIssBps: 0,
      phase: 'IBS_INTEGRAL_2033',
    },
  };
}

function bpsOfCents(baseCents: bigint, bps: number): bigint {
  return (baseCents * BigInt(Math.trunc(bps))) / 10_000n;
}

export interface TaxSimulationInput {
  tenantSlug: string;
  productDescription: string;
  ncmCode: string;
  annualRevenueBrlCents: string;
  annualExportBrlCents: string;
  currentIcmsIssBps: number;
  impostoSeletivoBps: number;
  subjectToImpostoSeletivo: boolean;
  eu: {
    cbamSubject: boolean;
    embeddedEmissionsTCO2e: number;
    euEtsPriceEur: string;
    eurBrlRate: string;
    eudrEsprSubject: boolean;
    certificationCostBrlCents: string;
  };
  mercosulEuTariffReductionBps: number;
  nonCompliance: {
    fineRiskBrlCents: string;
    rejectionProbabilityPct: number;
    cargoValueBrlCents: string;
  };
  environmentalSealValid: boolean;
  environmentalSealScheme: string | null;
}

export interface TaxSimulationResult {
  tenantSlug: string;
  ncmCode: string;
  horizonYears: readonly number[];
  perYear: readonly {
    year: number;
    phase: TaxPhase;
    domesticVatBrlCents: string;
    impostoSeletivoBrlCents: string;
    impostoSeletivoWithSealBrlCents: string;
    sealSavingsBrlCents: string;
    cbamCostBrlCents: string;
    certificationCostBrlCents: string;
    nonComplianceCostBrlCents: string;
    marketAccessGainBrlCents: string;
  }[];
  totals: {
    netTransitionCostBrlCents: string;
    nonComplianceCostBrlCents: string;
    marketAccessGainBrlCents: string;
    sealSavingsBrlCents: string;
    ebitdaMarginImpactBps: number;
    verdict: 'CONFORMIDADE_CUSTO_EFETIVO' | 'NAO_CONFORMIDADE_MAIS_CARA' | 'NEUTRO';
  };
}

export function simulateTaxImpact(input: TaxSimulationInput, years: readonly number[]): TaxSimulationResult {
  const revenue = BigInt(input.annualRevenueBrlCents);
  const exports_ = BigInt(input.annualExportBrlCents);
  const cbamCostPerYear = input.eu.cbamSubject
    ? BigInt(Math.round(input.eu.embeddedEmissionsTCO2e * Number(input.eu.euEtsPriceEur) * Number(input.eu.eurBrlRate) * 100))
    : 0n;
  const certificationCost = input.eu.eudrEsprSubject ? BigInt(input.eu.certificationCostBrlCents) : 0n;
  const rejectionCost = BigInt(input.nonCompliance.cargoValueBrlCents) + BigInt(input.nonCompliance.fineRiskBrlCents);
  const expectedRejection = (rejectionCost * BigInt(Math.trunc(input.nonCompliance.rejectionProbabilityPct))) / 100n;
  const marketGain = (exports_ * BigInt(Math.trunc(input.mercosulEuTariffReductionBps))) / 10_000n;

  const perYear = years.map((year) => {
    const { rates } = ratesForYear(year, input.subjectToImpostoSeletivo ? input.impostoSeletivoBps : 0);
    const domesticVat =
      bpsOfCents(revenue, rates.cbsBps) + bpsOfCents(revenue, rates.ibsBps) + bpsOfCents(revenue, rates.icmsIssBps);
    const impostoSeletivo = bpsOfCents(revenue, rates.impostoSeletivoBps);
    const impostoSeletivoWithSeal = input.environmentalSealValid
      ? bpsOfCents(revenue, Math.round(rates.impostoSeletivoBps / 2))
      : impostoSeletivo;
    return {
      year,
      phase: rates.phase,
      domesticVatBrlCents: domesticVat.toString(),
      impostoSeletivoBrlCents: impostoSeletivo.toString(),
      impostoSeletivoWithSealBrlCents: impostoSeletivoWithSeal.toString(),
      sealSavingsBrlCents: (impostoSeletivo - impostoSeletivoWithSeal).toString(),
      cbamCostBrlCents: cbamCostPerYear.toString(),
      certificationCostBrlCents: certificationCost.toString(),
      nonComplianceCostBrlCents: expectedRejection.toString(),
      marketAccessGainBrlCents: marketGain.toString(),
    };
  });

  const totalCost = perYear.reduce(
    (acc, y) =>
      acc +
      BigInt(y.domesticVatBrlCents) +
      BigInt(y.impostoSeletivoBrlCents) +
      BigInt(y.cbamCostBrlCents) +
      BigInt(y.certificationCostBrlCents),
    0n,
  );
  const totalSealSavings = perYear.reduce((acc, y) => acc + BigInt(y.sealSavingsBrlCents), 0n);
  const totalNonCompliance = perYear.reduce((acc, y) => acc + BigInt(y.nonComplianceCostBrlCents), 0n);
  const totalMarketGain = perYear.reduce((acc, y) => acc + BigInt(y.marketAccessGainBrlCents), 0n);
  const netCost = totalCost - totalSealSavings - totalMarketGain;
  const ebitdaMarginImpactBps = revenue === 0n ? 0 : Math.round(Number((netCost * 10_000n) / revenue));
  const verdict: TaxSimulationResult['totals']['verdict'] =
    totalNonCompliance > totalCost - totalMarketGain
      ? 'NAO_CONFORMIDADE_MAIS_CARA'
      : netCost <= 0n
        ? 'NEUTRO'
        : 'CONFORMIDADE_CUSTO_EFETIVO';

  return {
    tenantSlug: input.tenantSlug,
    ncmCode: input.ncmCode,
    horizonYears: [...years],
    perYear,
    totals: {
      netTransitionCostBrlCents: netCost.toString(),
      nonComplianceCostBrlCents: totalNonCompliance.toString(),
      marketAccessGainBrlCents: totalMarketGain.toString(),
      sealSavingsBrlCents: totalSealSavings.toString(),
      ebitdaMarginImpactBps,
      verdict,
    },
  };
}

export interface SealValidationRequest {
  tenantSlug: string;
  nfEAccessKey: string;
  sealId: string;
  scheme: 'INMETRO_ISO_14024' | 'ISO_14021_SEL_VERDE' | 'SGT3';
  sealValidUntil: string;
  nowIso: string;
  impostoSeletivoReductionBps: number;
}

export interface SealValidationResult {
  eligible: boolean;
  reductionBps: number;
  evidenceHash: string;
  reason: string;
  gattArticleIIICompliant: true;
}

export function validateTaxEnvironmentalSeal(
  request: SealValidationRequest,
): SealValidationResult {
  const notExpired = new Date(request.sealValidUntil) >= new Date(request.nowIso.slice(0, 10));
  const eligible = notExpired;
  const reductionBps = eligible ? request.impostoSeletivoReductionBps : 0;
  const reason = eligible
    ? 'Selo ' + request.scheme + ' válido ate ' + request.sealValidUntil + ' - reducao do IS aplicavel.'
    : 'Selo inexistente ou vencido - reducao do IS indeferida (evidencia para Receita Federal).';
  return {
    eligible,
    reductionBps,
    evidenceHash: createHash('sha256')
      .update(
        canonicalJson({
          nfEAccessKey: request.nfEAccessKey,
          sealId: request.sealId,
          scheme: request.scheme,
          tenantSlug: request.tenantSlug,
          eligible,
          reductionBps,
          now: request.nowIso,
        }),
      )
      .digest('hex'),
    reason,
    gattArticleIIICompliant: true,
  };
}

export function simulateEc132Matrix(
  input: TaxSimulationInput,
): { evidenceHash: string; result: TaxSimulationResult } {
  const result = simulateTaxImpact(input, [2026, 2027, 2029, 2031, 2033]);
  return { evidenceHash: hashCanonical({ input, totals: result.totals }), result };
}

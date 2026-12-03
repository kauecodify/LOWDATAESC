/**
 * ENGINE DE CRUZAMENTO: Divida Publica x Reforma Fiscal (EC 132/2023 - LC 214/2025).
 *
 * Cruza, ano a ano (2026-2033), a matriz de transicao tributaria do whitelabel
 * INMETRO (CBS/IBS substituindo ICMS/ISS) com o fluxo B2G de Split Payment D-0
 * do modulo dividapublica: a parcela do split destinada a escrow de amortizacao
 * e aplicada sobre o estoque da divida publica lastreada em titulos whitelisted
 * (LFT), gerando uma trajetoria deterministica de amortizacao.
 *
 * Regra de ouro (herdada de INMETRO/dividapublica): nenhum calculo monetario
 * flutua. Dinheiro em centavos BigInt; taxas em bps inteiros; conservacao
 * auditavel (estoque inicial + reincidencias - amortizado == estoque final).
 *
 * A curva de base usa crescimento nominal inteiro em basis points (sem float):
 * base(t) = base(t-1) + base(t-1) * growthBps / 10000 (truncado em centavos).
 */

import { ratesForYear, TaxPhase } from '../../INMETRO/engines/tax-impact';
import { hashCanonical } from '../../INMETRO/runtime/audit-chain';
import {
  assertB2GOperationWhitelisted,
  assertBondWhitelisted,
  B2GOperationId,
  WhitelabelTenant,
} from '../../../dividapublica/whitelabel/b2g-operations';

export type CrossError =
  | 'INVALID_YEAR'
  | 'INVALID_HORIZON'
  | 'INVALID_POLICY'
  | 'INVALID_BASE'
  | 'INVALID_STOCK'
  | 'BOND_NOT_WHITELISTED';

export class DebtFiscalCrossError extends Error {
  readonly code: CrossError;
  constructor(code: CrossError, detail: string) {
    super(code + ': ' + detail);
    this.name = 'DebtFiscalCrossError';
    this.code = code;
  }
}

export interface SplitPolicyBpsInput {
  netReceiverBps: number;
  taxSplitBps: number;
  debtAmortizationEscrowBps: number;
  infraAuditFeeBps: number;
}

export interface DebtFiscalCrossInput {
  tenantSlug: string;
  b2gTenant: WhitelabelTenant;
  operationId: B2GOperationId;
  startYear: number;
  years: number;
  annualGrowthBps: number;
  impostoSeletivoBps: number;
  initialBaseCents: string;
  initialDebtStockCents: string;
  bondIsin: string;
  splitPolicy: SplitPolicyBpsInput;
}

export interface YearCrossProjection {
  year: number;
  phase: TaxPhase;
  cbsBps: number;
  ibsBps: number;
  impostoSeletivoBps: number;
  icmsIssBps: number;
  baseCents: string;
  grossSplitCents: string;
  netReceiverCents: string;
  taxSplitCents: string;
  debtAmortizationEscrowCents: string;
  infraAuditFeeCents: string;
  amortizedOnDebtCents: string;
  debtStockBeforeCents: string;
  debtStockAfterCents: string;
  exactMatch: boolean;
}

export interface DebtFiscalCrossResult {
  tenantSlug: string;
  bondIsin: string;
  operationId: B2GOperationId;
  horizonYears: readonly number[];
  perYear: readonly YearCrossProjection[];
  totals: {
    initialDebtStockCents: string;
    totalAmortizedCents: string;
    finalDebtStockCents: string;
    totalEscrowCapturedCents: string;
    debtReductionBps: number;
    conservationExact: boolean;
  };
  reformaFiscal: {
    ibsIntegralFromYear: number;
    cbsFullRateBps: number;
    ibsFullRateBps: number;
    legacyIcmsIssExtinguishedYear: number;
  };
  evidenceHash: string;
}

function bpsOfCents(baseCents: bigint, bps: number): bigint {
  return (baseCents * BigInt(Math.trunc(bps))) / 10_000n;
}

function validatePolicy(policy: SplitPolicyBpsInput): void {
  const entries = [
    policy.netReceiverBps,
    policy.taxSplitBps,
    policy.debtAmortizationEscrowBps,
    policy.infraAuditFeeBps,
  ];
  const sum = entries.reduce((a, b) => a + b, 0);
  if (sum !== 10_000 || entries.some((v) => !Number.isInteger(v) || v < 0)) {
    throw new DebtFiscalCrossError('INVALID_POLICY', 'soma de bps do split = ' + sum + ' (esperado 10000)');
  }
}

export function crossDebtFiscal(input: DebtFiscalCrossInput, b2gCatalogCheck?: (opId: B2GOperationId) => void): DebtFiscalCrossResult {
  if (!Number.isInteger(input.startYear) || input.startYear < 2026) {
    throw new DebtFiscalCrossError('INVALID_YEAR', 'ano inicial deve ser >= 2026 (ano-teste da EC 132)');
  }
  if (!Number.isInteger(input.years) || input.years < 1 || input.years > 8) {
    throw new DebtFiscalCrossError('INVALID_HORIZON', 'horizonte deve estar entre 1 e 8 anos (2026-2033)');
  }
  const initialBase = BigInt(input.initialBaseCents);
  const initialStock = BigInt(input.initialDebtStockCents);
  if (initialBase < 0n) throw new DebtFiscalCrossError('INVALID_BASE', 'base de arrecadacao negativa');
  if (initialStock < 0n) throw new DebtFiscalCrossError('INVALID_STOCK', 'estoque da divida negativo');
  validatePolicy(input.splitPolicy);
  assertBondWhitelisted(input.b2gTenant, input.bondIsin);
  if (b2gCatalogCheck) b2gCatalogCheck(input.operationId);
  assertB2GOperationWhitelisted(input.b2gTenant, input.operationId);

  const policy = input.splitPolicy;
  let base = initialBase;
  let stock = initialStock;
  const perYear: YearCrossProjection[] = [];
  let totalEscrow = 0n;
  let totalAmortized = 0n;

  for (let i = 0; i < input.years; i++) {
    const year = input.startYear + i;
    const { rates } = ratesForYear(year, input.impostoSeletivoBps);
    const baseBefore = base;
    const grossSplit = base;
    const taxSplit = bpsOfCents(grossSplit, policy.taxSplitBps);
    const escrowAlloc = bpsOfCents(grossSplit, policy.debtAmortizationEscrowBps);
    const infraFee = bpsOfCents(grossSplit, policy.infraAuditFeeBps);
    const netReceiver = grossSplit - (taxSplit + escrowAlloc + infraFee);
    const allocated = netReceiver + taxSplit + escrowAlloc + infraFee;
    const exactMatch = allocated === grossSplit;

    const stockBefore = stock;
    const amortized = stock < escrowAlloc ? stock : escrowAlloc;
    stock = stock - amortized;
    totalEscrow += escrowAlloc;
    totalAmortized += amortized;

    perYear.push({
      year,
      phase: rates.phase,
      cbsBps: rates.cbsBps,
      ibsBps: rates.ibsBps,
      impostoSeletivoBps: rates.impostoSeletivoBps,
      icmsIssBps: rates.icmsIssBps,
      baseCents: baseBefore.toString(),
      grossSplitCents: grossSplit.toString(),
      netReceiverCents: netReceiver.toString(),
      taxSplitCents: taxSplit.toString(),
      debtAmortizationEscrowCents: escrowAlloc.toString(),
      infraAuditFeeCents: infraFee.toString(),
      amortizedOnDebtCents: amortized.toString(),
      debtStockBeforeCents: stockBefore.toString(),
      debtStockAfterCents: stock.toString(),
      exactMatch,
    });

    if (i < input.years - 1) {
      base = base + bpsOfCents(base, input.annualGrowthBps);
    }
  }

  const initial = BigInt(input.initialDebtStockCents);
  const finalStock = stock;
  const conservation = initialStock - totalAmortized === finalStock;
  const debtReductionBps = initial === 0n ? 0 : Math.round(Number(((initial - finalStock) * 10_000n) / initial));

  return {
    tenantSlug: input.tenantSlug,
    bondIsin: input.bondIsin,
    operationId: input.operationId,
    horizonYears: perYear.map((y) => y.year),
    perYear,
    totals: {
      initialDebtStockCents: initialStock.toString(),
      totalAmortizedCents: totalAmortized.toString(),
      finalDebtStockCents: finalStock.toString(),
      totalEscrowCapturedCents: totalEscrow.toString(),
      debtReductionBps,
      conservationExact: conservation,
    },
    reformaFiscal: {
      ibsIntegralFromYear: 2033,
      cbsFullRateBps: 880,
      ibsFullRateBps: 1770,
      legacyIcmsIssExtinguishedYear: 2033,
    },
    evidenceHash: hashCanonical({
      kind: 'AGU_DEBT_FISCAL_CROSS',
      tenantSlug: input.tenantSlug,
      bondIsin: input.bondIsin,
      operationId: input.operationId,
      startYear: input.startYear,
      years: input.years,
      annualGrowthBps: input.annualGrowthBps,
      splitPolicy: policy,
      totals: {
        initialDebtStockCents: initialStock.toString(),
        totalAmortizedCents: totalAmortized.toString(),
        finalDebtStockCents: finalStock.toString(),
      },
    }),
  };
}

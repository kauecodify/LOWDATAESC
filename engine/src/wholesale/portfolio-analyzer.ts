/**
 * Analise em tempo real de carteiras de credito em atacado.
 *
 * Classifica recebiveis por:
 * - Setor economico (Agro, Autopecas/Industria, Varejo, Saude, Logistica, Tecnologia B2B)
 * - Prazo (janela operacional 30-180 dias corridos)
 * - Sacado e originador (concentracao)
 * - Score de risco (0-1000, ponderado por valor de face)
 *
 * LGPD-by-design: o identificador do sacado e PSEUDONIMIZADO com HMAC-SHA256
 * (salt por ambiente) antes de qualquer envio ao enclave do BRLIA-Sovereign-Cloud.
 * O nome/razao social do sacado NUNCA sai do servidor core BRLIA.
 */

import { createHmac } from 'node:crypto';
import { Cents, addC, cents } from '../ledger/money';
import { canonicalJson } from '../ledger/canonical';

export type EconomicSector =
  | 'AGRO'
  | 'AUTOPECAS'
  | 'VAREJO'
  | 'SAUDE'
  | 'LOGISTICA'
  | 'TECNOLOGIA_B2B';

export const ALL_SECTORS: readonly EconomicSector[] = [
  'AGRO',
  'AUTOPECAS',
  'VAREJO',
  'SAUDE',
  'LOGISTICA',
  'TECNOLOGIA_B2B',
];

export interface WholesaleReceivable {
  id: string;
  originatorId: string;
  sacadoId: string;
  sector: EconomicSector;
  faceValueCents: Cents;
  issueDate: string; // ISO-8601 (YYYY-MM-DD)
  dueDate: string; // ISO-8601 (YYYY-MM-DD)
  riskScore: number; // 0-1000 (maior = melhor crediticio)
  documentType: 'NF' | 'CETE' | 'BOLETO' | 'CREDOURO' | 'CONTRATO';
}

export interface SectorExposure {
  sector: EconomicSector;
  faceValueCents: Cents;
  shareBps: bigint; // participacao na carteira, base 10000
  weightedRiskScore: number;
  weightedTermDays: number;
}

export interface PortfolioAnalysis {
  totalFaceCents: Cents;
  receivableCount: number;
  bySector: readonly SectorExposure[];
  weightedAvgTermDays: number;
  weightedRiskScore: number;
  eligible: readonly WholesaleReceivable[];
  ineligible: readonly { receivable: WholesaleReceivable; reason: string }[];
  portfolioHash: string; // hash canonico SHA-256 da carteira pseudonimizada
}

export interface PortfolioAnalyzerOptions {
  minTermDays?: number; // default 30
  maxTermDays?: number; // default 180
  pseudonymizationSalt?: string;
  riskFloor?: number; // score minimo aceitavel (default 500)
  now?: () => Date;
}

export class PortfolioAnalyzerError extends Error {
  constructor(message: string) {
    super('PORTFOLIO_ANALYZER_ERROR: ' + message);
    this.name = 'PortfolioAnalyzerError';
  }
}

const DAY_MS = 86_400_000;

export class PortfolioAnalyzer {
  private readonly minTermDays: number;
  private readonly maxTermDays: number;
  private readonly riskFloor: number;
  private readonly salt: string;
  private readonly now: () => Date;

  constructor(options: PortfolioAnalyzerOptions = {}) {
    this.minTermDays = options.minTermDays ?? 30;
    this.maxTermDays = options.maxTermDays ?? 180;
    this.riskFloor = options.riskFloor ?? 500;
    this.salt = options.pseudonymizationSalt || process.env.BRLIA_PSEUDO_SALT || 'brlia-sandbox-salt';
    this.now = options.now || (() => new Date());
  }

  /**
   * Pseudonimizacao LGPD: HMAC-SHA256(salt, sacadoId) truncado. Irreversivel
   * fora do enclave; deterministico dentro do ambiente para permitir deduplica.
   */
  pseudonymizeSacado(sacadoId: string): string {
    return createHmac('sha256', this.salt).update(sacadoId, 'utf8').digest('hex').slice(0, 24);
  }

  validate(receivable: WholesaleReceivable): string | null {
    if (receivable.faceValueCents <= 0n) return 'VALOR_NAO_POSITIVO';
    if (receivable.riskScore < 0 || receivable.riskScore > 1000) return 'SCORE_FORA_DA_FAIXA';
    if (!ALL_SECTORS.includes(receivable.sector)) return 'SETOR_DESCONHECIDO';
    const term = this.termDays(receivable);
    if (term === null) return 'Datas invalidas';
    if (term < this.minTermDays) return 'PRAZO_CURTO(<30d)';
    if (term > this.maxTermDays) return 'PRAZO_LONGO(>180d)';
    if (receivable.riskScore < this.riskFloor) return 'RISCO_ABAIXO_DO_PISO';
    return null;
  }

  termDays(receivable: WholesaleReceivable): number | null {
    const due = Date.parse(receivable.dueDate + 'T00:00:00Z');
    const issue = Date.parse(receivable.issueDate + 'T00:00:00Z');
    if (Number.isNaN(due) || Number.isNaN(issue)) return null;
    return Math.round((due - issue) / DAY_MS);
  }

  termToSettlementDays(receivable: WholesaleReceivable): number {
    const due = Date.parse(receivable.dueDate + 'T00:00:00Z');
    const today = Date.parse(this.now().toISOString().slice(0, 10) + 'T00:00:00Z');
    const d = Math.round((due - today) / DAY_MS);
    return d < 1 ? 1 : d;
  }

  /** Analise completa da carteira em atacado (tempo real, sem IO bloqueante). */
  analyze(portfolio: readonly WholesaleReceivable[]): PortfolioAnalysis {
    if (portfolio.length === 0) throw new PortfolioAnalyzerError('carteira vazia');

    const eligible: WholesaleReceivable[] = [];
    const ineligible: { receivable: WholesaleReceivable; reason: string }[] = [];
    for (const r of portfolio) {
      const reason = this.validate(r);
      if (reason === null) eligible.push(r);
      else ineligible.push({ receivable: r, reason });
    }

    const totalFace = eligible.reduce<Cents>((acc, r) => addC(acc, r.faceValueCents), cents(0n));
    const bySector: SectorExposure[] = [];
    let weightedTerm = 0;
    let weightedRisk = 0;

    for (const sector of ALL_SECTORS) {
      const slice = eligible.filter((r) => r.sector === sector);
      if (slice.length === 0) continue;
      const sectorTotal = slice.reduce<Cents>((acc, r) => addC(acc, r.faceValueCents), cents(0n));
      let riskNum = 0n;
      let termNum = 0n;
      for (const r of slice) {
        riskNum += BigInt(r.faceValueCents) * BigInt(r.riskScore);
        termNum += BigInt(r.faceValueCents) * BigInt(this.termToSettlementDays(r));
      }
      const wRisk = Number((riskNum * 1000n) / (BigInt(sectorTotal) * 1000n));
      const wTerm = Number(termNum / BigInt(sectorTotal));
      bySector.push({
        sector,
        faceValueCents: sectorTotal,
        shareBps: (BigInt(sectorTotal) * 10_000n) / BigInt(totalFace),
        weightedRiskScore: wRisk,
        weightedTermDays: wTerm,
      });
      weightedRisk += Number((BigInt(sectorTotal) * BigInt(wRisk)) / BigInt(totalFace));
      weightedTerm += Number((BigInt(sectorTotal) * BigInt(wTerm)) / BigInt(totalFace));
    }

    bySector.sort((a, b) => (a.faceValueCents > b.faceValueCents ? -1 : 1));

    return {
      totalFaceCents: totalFace,
      receivableCount: portfolio.length,
      bySector,
      weightedAvgTermDays: weightedTerm,
      weightedRiskScore: weightedRisk,
      eligible,
      ineligible,
      portfolioHash: this.portfolioHash(portfolio),
    };
  }

  /** Hash canonico da carteira ja PSEUDONIMIZADA (usado no envelope soberano). */
  portfolioHash(portfolio: readonly WholesaleReceivable[]): string {
    const pseudonymized = portfolio.map((r) => ({
      doc: r.documentType,
      face: r.faceValueCents.toString(),
      due: r.dueDate,
      issue: r.issueDate,
      originator: r.originatorId,
      sacado: this.pseudonymizeSacado(r.sacadoId),
      sector: r.sector,
    }));
    return createHmac('sha256', this.salt).update(canonicalJson(pseudonymized), 'utf8').digest('hex');
  }
}

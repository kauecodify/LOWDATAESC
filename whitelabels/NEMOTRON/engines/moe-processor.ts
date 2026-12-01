/**
 * Engine moe-processor — analise ESG em escala (Ibovespa) com MoE.
 *
 * A arquitetura Nemotron (30B totais / ~3B ativos por token) permite processar
 * centenas de relatorios ESG em lotes paralelos com custo computacional
 * minimo. Scores sao validados (0-100) e agregados deterministicamente.
 */

import { NemotronLLMCall, NemotronMessage } from '../adapters/nemotron-api';

export interface ESGReport {
  ticker: string;
  companyName: string;
  sector: string;
  reportingYear: number;
  rawText: string;
  metrics: Record<string, number>;
}

export interface ESGAnalysis {
  ticker: string;
  sector: string;
  esgScore: number;
  environmentalScore: number;
  socialScore: number;
  governanceScore: number;
  keyRisks: string[];
  keyStrengths: string[];
  b3ISEEligible: boolean;
  cvm193Compliant: boolean;
  sovereignFundReady: boolean;
  summary: string;
}

export interface PortfolioESGReport {
  analyzedCount: number;
  averageESGScore: number;
  sectorBreakdown: Record<string, { count: number; avgScore: number }>;
  topPerformers: ESGAnalysis[];
  underperformers: ESGAnalysis[];
  sovereignFundEligible: string[];
  totalProcessingTokens: number;
}

export const MOE_SYSTEM_PROMPT = `Você é o processador MoE (Mixture of Experts) do LOWDATAESC para análise ESG em escala.
Sua arquitetura Nemotron ativa apenas 3B parâmetros por token, permitindo processar centenas de relatórios ESG simultaneamente com custo computacional mínimo.

TAREFA: Analisar relatórios ESG de empresas listadas na B3 e produzir:
1. Score ESG consolidado (0-100) e por pilar (E, S, G)
2. Riscos e pontos fortes
3. Elegibilidade para B3 ISE
4. Compliance CVM Resolução 193
5. "Sovereign Fund Ready" — aptidão para fundos soberanos (Norway GPFG, ADIA)

CRITÉRIOS Sovereign Fund Ready:
- ESG Score >= 70
- CVM 193 compliant
- Sem riscos críticos de greenwashing
- Governança com diversidade >= 30%
- Emissões Scope 1+2 em trajetória de redução

Responda em JSON válido.`;

function clampScore(value: unknown): number {
  const n = typeof value === 'number' ? value : 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function isEligible(a: ESGAnalysis): boolean {
  return (
    a.esgScore >= 70 &&
    a.cvm193Compliant &&
    a.keyRisks.every((r) => !r.toLowerCase().includes('greenwashing crítico'))
  );
}

export class MoEProcessorEngine {
  private readonly callLLM: NemotronLLMCall;

  constructor(callLLM: NemotronLLMCall) {
    this.callLLM = callLLM;
  }

  async analyzeReport(report: ESGReport): Promise<ESGAnalysis> {
    const prompt =
      'Analise o relatório ESG da empresa abaixo:\n\n' +
      'TICKER: ' + report.ticker + '\nEMPRESA: ' + report.companyName +
      '\nSETOR: ' + report.sector + '\nANO: ' + report.reportingYear +
      '\n\nMÉTRICAS DECLARADAS:\n' + JSON.stringify(report.metrics, null, 2) +
      '\n\nEXCERTO DO RELATÓRIO:\n' + report.rawText.slice(0, 30_000) +
      '\n\nRETORNE JSON com: ticker, sector, esgScore, environmentalScore, socialScore, ' +
      'governanceScore, keyRisks, keyStrengths, b3ISEEligible, cvm193Compliant, ' +
      'sovereignFundReady, summary.';
    const messages: NemotronMessage[] = [
      { role: 'system', content: MOE_SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ];
    const response = await this.callLLM(messages);
    try {
      const parsed = JSON.parse(response) as Partial<ESGAnalysis>;
      const analysis: ESGAnalysis = {
        ticker: parsed.ticker ?? report.ticker,
        sector: parsed.sector ?? report.sector,
        esgScore: clampScore(parsed.esgScore),
        environmentalScore: clampScore(parsed.environmentalScore),
        socialScore: clampScore(parsed.socialScore),
        governanceScore: clampScore(parsed.governanceScore),
        keyRisks: parsed.keyRisks ?? [],
        keyStrengths: parsed.keyStrengths ?? [],
        b3ISEEligible: Boolean(parsed.b3ISEEligible),
        cvm193Compliant: Boolean(parsed.cvm193Compliant),
        sovereignFundReady: Boolean(parsed.sovereignFundReady),
        summary: parsed.summary ?? '',
      };
      if (analysis.sovereignFundReady && !isEligible(analysis)) {
        analysis.sovereignFundReady = false;
        analysis.keyRisks.push('Elegibilidade sovereign fund rejeitada na validação determinística');
      }
      return analysis;
    } catch {
      return {
        ticker: report.ticker,
        sector: report.sector,
        esgScore: 0,
        environmentalScore: 0,
        socialScore: 0,
        governanceScore: 0,
        keyRisks: ['Falha ao processar relatório — análise manual necessária'],
        keyStrengths: [],
        b3ISEEligible: false,
        cvm193Compliant: false,
        sovereignFundReady: false,
        summary: response,
      };
    }
  }

  async analyzePortfolio(reports: readonly ESGReport[]): Promise<PortfolioESGReport> {
    const analyses: ESGAnalysis[] = [];
    let totalTokens = 0;
    const batchSize = 10;
    for (let i = 0; i < reports.length; i += batchSize) {
      const batch = reports.slice(i, i + batchSize);
      const batchResults = await Promise.all(batch.map((r) => this.analyzeReport(r)));
      analyses.push(...batchResults);
      totalTokens += batch.reduce((sum, r) => sum + Math.ceil(r.rawText.length / 4), 0);
    }
    const avgScore = analyses.length
      ? analyses.reduce((sum, a) => sum + a.esgScore, 0) / analyses.length
      : 0;
    const sectorBreakdown: Record<string, { count: number; avgScore: number }> = {};
    for (const a of analyses) {
      if (!sectorBreakdown[a.sector]) sectorBreakdown[a.sector] = { count: 0, avgScore: 0 };
      sectorBreakdown[a.sector].count++;
      sectorBreakdown[a.sector].avgScore += a.esgScore;
    }
    for (const key of Object.keys(sectorBreakdown)) {
      sectorBreakdown[key].avgScore = Math.round(
        (sectorBreakdown[key].avgScore / sectorBreakdown[key].count) * 10,
      ) / 10;
    }
    const sorted = [...analyses].sort((a, b) => b.esgScore - a.esgScore);
    return {
      analyzedCount: analyses.length,
      averageESGScore: Math.round(avgScore * 10) / 10,
      sectorBreakdown,
      topPerformers: sorted.slice(0, 10),
      underperformers: sorted.slice(-10).reverse(),
      sovereignFundEligible: analyses.filter((a) => a.sovereignFundReady).map((a) => a.ticker),
      totalProcessingTokens: totalTokens,
    };
  }
}

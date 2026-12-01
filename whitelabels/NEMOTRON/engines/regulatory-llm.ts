/**
 * Engine regulatory-llm — ingestão regulatória com janela de 1M tokens.
 *
 * Lê regulamentos OMC/UE/SGT-3/EC 132 completos e extrai insights acionáveis
 * (NCMs, setores, risco, ações) para os 4 tenants. O LLM é injetado (DI):
 * os testes rodam com resposta determinística, sem rede. Fallback
 * determinístico em falha de parse (política NEMOTRON-GOV-001).
 */

import { NemotronLLMCall, NemotronMessage } from '../adapters/nemotron-api';

export type RegulatorySourceNemotron = 'OMC_TBT' | 'SGT3' | 'CBAM' | 'EUDR' | 'ESPR' | 'EC132';

export interface RegulatoryDocument {
  id: string;
  source: RegulatorySourceNemotron;
  title: string;
  fullText: string;
  publishedAt: string;
  deadline: string;
  language: 'pt-BR' | 'en-US' | 'es-ES';
}

export type RegulatoryRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface RegulatoryInsight {
  documentId: string;
  summary: string;
  keyChanges: string[];
  affectedNCMs: string[];
  affectedSectors: string[];
  riskLevel: RegulatoryRiskLevel;
  recommendedActions: string[];
  deadlineUrgency: string;
  crossReferences: string[];
}

export const REGULATORY_SYSTEM_PROMPT = `Você é o motor de inteligência regulatória do LOWDATAESC.
Sua função é analisar documentos regulatórios internacionais (OMC TBT, CBAM, EUDR, ESPR, SGT-3/Mercosul, EC 132/2023) e extrair insights acionáveis para:
- INMETRO (SGT-3 / Ponto Focal TBT-OMC)
- FIESP/DEREX (Defesa Comercial)
- IPEM-SP (Vigilância de Mercado)
- B3 (ESG / CVM Res. 193)

REGRAS:
1. Identifique TODOS os códigos NCM afetados
2. Classifique o risco (LOW/MEDIUM/HIGH/CRITICAL) baseado no prazo e impacto
3. Liste mudanças concretas, não interpretações
4. Cite cross-references com regulamentos existentes
5. Responda SEMPRE em português brasileiro
6. NUNCA invente dados — se não souber, diga "necessária análise complementar"
7. Use aritmética e dados precisos, nunca aproximações`;

const FALLBACK_INSIGHT: Omit<RegulatoryInsight, 'documentId' | 'summary'> = {
  keyChanges: [],
  affectedNCMs: [],
  affectedSectors: [],
  riskLevel: 'MEDIUM',
  recommendedActions: ['Análise manual necessária — resposta não estruturada'],
  deadlineUrgency: '',
  crossReferences: [],
};

export class RegulatoryLLMEngine {
  private readonly callLLM: NemotronLLMCall;

  constructor(callLLM: NemotronLLMCall) {
    this.callLLM = callLLM;
  }

  async analyzeDocument(doc: RegulatoryDocument): Promise<RegulatoryInsight> {
    const userPrompt =
      'Analise o seguinte documento regulatório:\n\n' +
      'ID: ' + doc.id + '\nFonte: ' + doc.source + '\nTítulo: ' + doc.title +
      '\nPublicado: ' + doc.publishedAt + '\nPrazo: ' + doc.deadline +
      '\n\nTEXTO COMPLETO:\n' + doc.fullText +
      '\n\nEXTRAIA (FORMATO: JSON válido): summary, keyChanges, affectedNCMs, affectedSectors, riskLevel (LOW|MEDIUM|HIGH|CRITICAL), recommendedActions, deadlineUrgency, crossReferences';
    const messages: NemotronMessage[] = [
      { role: 'system', content: REGULATORY_SYSTEM_PROMPT },
      { role: 'user', content: userPrompt },
    ];
    const response = await this.callLLM(messages);
    try {
      const parsed = JSON.parse(response) as Partial<RegulatoryInsight> & { riskLevel?: string };
      const riskLevel: RegulatoryRiskLevel = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(
        parsed.riskLevel ?? '',
      )
        ? (parsed.riskLevel as RegulatoryRiskLevel)
        : 'MEDIUM';
      return {
        documentId: doc.id,
        summary: parsed.summary ?? '',
        keyChanges: parsed.keyChanges ?? [],
        affectedNCMs: parsed.affectedNCMs ?? [],
        affectedSectors: parsed.affectedSectors ?? [],
        riskLevel,
        recommendedActions: parsed.recommendedActions ?? [],
        deadlineUrgency: parsed.deadlineUrgency ?? '',
        crossReferences: parsed.crossReferences ?? [],
      };
    } catch {
      return { documentId: doc.id, summary: response, ...FALLBACK_INSIGHT };
    }
  }

  async batchAnalyze(docs: readonly RegulatoryDocument[]): Promise<RegulatoryInsight[]> {
    const results: RegulatoryInsight[] = [];
    for (const doc of docs) {
      results.push(await this.analyzeDocument(doc));
    }
    return results;
  }

  async compareRegulations(
    docA: RegulatoryDocument,
    docB: RegulatoryDocument,
  ): Promise<{ similarities: string[]; differences: string[]; conflicts: string[]; recommendation: string }> {
    const prompt =
      'Compare os dois regulamentos abaixo e identifique similaridades, diferenças e conflitos:\n\n' +
      'REGULAMENTO A:\n' + docA.title + '\n' + docA.fullText.slice(0, 50_000) +
      '\n\nREGULAMENTO B:\n' + docB.title + '\n' + docB.fullText.slice(0, 50_000) +
      '\n\nFORMATO: JSON com chaves "similarities", "differences", "conflicts", "recommendation"';
    const messages: NemotronMessage[] = [
      { role: 'system', content: REGULATORY_SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ];
    const response = await this.callLLM(messages);
    try {
      const parsed = JSON.parse(response) as {
        similarities?: string[];
        differences?: string[];
        conflicts?: string[];
        recommendation?: string;
      };
      return {
        similarities: parsed.similarities ?? [],
        differences: parsed.differences ?? [],
        conflicts: parsed.conflicts ?? [],
        recommendation: parsed.recommendation ?? '',
      };
    } catch {
      return { similarities: [], differences: [], conflicts: [], recommendation: response };
    }
  }
}

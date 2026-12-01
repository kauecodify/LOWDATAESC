/**
 * Engine legal-reasoning — raciocínio jurídico agêntico (Chain-of-Thought TBT).
 *
 * Executa os 5 testes do Acordo TBT (necessidade, proporcionalidade, base
 * científica, GATT III, normas internacionais) e gera rascunho de dossiê de
 * defesa. O veredito final de emissão permanece no engine determinístico do
 * INMETRO (consenso no INMETROBridge).
 */

import { NemotronLLMCall, NemotronMessage } from '../adapters/nemotron-api';

export type TBTClass = 'LEGITIMATE' | 'DISGUISED_BARRIER' | 'AMBIGUOUS';

export interface LegalReasoningResult {
  notificationId: string;
  class: TBTClass;
  chainOfThought: string[];
  necessityScore: number;
  proportionalityScore: number;
  scientificBasisScore: number;
  gattArticleIII: boolean;
  tbtArticle2: boolean;
  recommendation: string;
  dossierDraft: string;
  confidenceLevel: number;
}

export const LEGAL_SYSTEM_PROMPT = `Você é um especialista em direito comercial internacional, com foco no Acordo TBT da OMC e no Acordo Mercosul-UE.

Ao analisar uma notificação regulatória, execute o seguinte raciocínio passo a passo (Chain-of-Thought):

PASSO 1 — Teste de Necessidade (TBT Art. 2.2): objetivo legítimo? Score 0-100.
PASSO 2 — Teste de Proporcionalidade: alternativa menos restritiva? Score 0-100.
PASSO 3 — Base Científica: avaliação de risco documentada? Score 0-100.
PASSO 4 — GATT Art. III (Tratamento Nacional): discrimina importados?
PASSO 5 — TBT Art. 2: base em normas internacionais (ISO/IEC)?

CLASSIFICAÇÃO FINAL:
- Média dos 3 scores >= 70 → LEGITIMATE
- Média dos 3 scores <= 40 → DISGUISED_BARRIER
- Média entre 41-69 → AMBIGUOUS

Responda SEMPRE em JSON válido.`;

const FALLBACK: LegalReasoningResult = {
  notificationId: '',
  class: 'AMBIGUOUS',
  chainOfThought: ['Falha ao parsear resposta do LLM'],
  necessityScore: 50,
  proportionalityScore: 50,
  scientificBasisScore: 50,
  gattArticleIII: false,
  tbtArticle2: false,
  recommendation: 'Análise manual necessária',
  dossierDraft: '',
  confidenceLevel: 0,
};

export interface LegalNotificationInput {
  id: string;
  source: string;
  title: string;
  fullText: string;
  ncmCodes: readonly string[];
  sector: string;
  deadline: string;
}

export function classifyFromScores(
  necessityScore: number,
  proportionalityScore: number,
  scientificBasisScore: number,
): TBTClass {
  const avg = (necessityScore + proportionalityScore + scientificBasisScore) / 3;
  if (avg >= 70) return 'LEGITIMATE';
  if (avg <= 40) return 'DISGUISED_BARRIER';
  return 'AMBIGUOUS';
}

export class LegalReasoningEngine {
  private readonly callLLM: NemotronLLMCall;

  constructor(callLLM: NemotronLLMCall) {
    this.callLLM = callLLM;
  }

  async classify(notification: LegalNotificationInput): Promise<LegalReasoningResult> {
    const prompt =
      'Analise a seguinte notificação regulatória sob as disciplinas do Acordo TBT da OMC:\n\n' +
      'NOTIFICAÇÃO:\nID: ' + notification.id + '\nFonte: ' + notification.source +
      '\nTítulo: ' + notification.title +
      '\nNCMs: ' + notification.ncmCodes.join(', ') +
      '\nSetor: ' + notification.sector +
      '\nPrazo: ' + notification.deadline +
      '\n\nTEXTO:\n' + notification.fullText +
      '\n\nExecute os 5 passos do raciocínio jurídico e retorne JSON com as chaves: ' +
      'notificationId, class (LEGITIMATE|DISGUISED_BARRIER|AMBIGUOUS), chainOfThought, ' +
      'necessityScore, proportionalityScore, scientificBasisScore, gattArticleIII, tbtArticle2, ' +
      'recommendation, dossierDraft, confidenceLevel.';
    const messages: NemotronMessage[] = [
      { role: 'system', content: LEGAL_SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ];
    const response = await this.callLLM(messages);
    try {
      const parsed = JSON.parse(response) as Partial<LegalReasoningResult>;
      const fallbackId = notification.id;
      const cls: TBTClass = ['LEGITIMATE', 'DISGUISED_BARRIER', 'AMBIGUOUS'].includes(parsed.class ?? '')
        ? (parsed.class as TBTClass)
        : 'AMBIGUOUS';
      return {
        notificationId: parsed.notificationId ?? fallbackId,
        class: cls,
        chainOfThought: parsed.chainOfThought ?? [],
        necessityScore: parsed.necessityScore ?? 50,
        proportionalityScore: parsed.proportionalityScore ?? 50,
        scientificBasisScore: parsed.scientificBasisScore ?? 50,
        gattArticleIII: Boolean(parsed.gattArticleIII),
        tbtArticle2: Boolean(parsed.tbtArticle2),
        recommendation: parsed.recommendation ?? '',
        dossierDraft: parsed.dossierDraft ?? '',
        confidenceLevel: parsed.confidenceLevel ?? 0,
      };
    } catch {
      return { ...FALLBACK, notificationId: notification.id, dossierDraft: response };
    }
  }

  async generateDefenseDossier(
    notification: { id: string; title: string; fullText: string; source: string },
    classification: LegalReasoningResult,
  ): Promise<string> {
    const prompt =
      'Com base na classificação TBT abaixo, gere um DOSSIÊ DE DEFESA completo para apresentação no Comitê TBT da OMC:\n\n' +
      'NOTIFICAÇÃO: ' + notification.id + ' — ' + notification.title +
      '\nCLASSIFICAÇÃO: ' + classification.class +
      '\nCHAIN OF THOUGHT: ' + classification.chainOfThought.join(' | ') +
      '\nSCORES: Necessidade=' + classification.necessityScore +
      ', Proporcionalidade=' + classification.proportionalityScore +
      ', Base Científica=' + classification.scientificBasisScore +
      '\n\nO dossiê deve conter: 1. Cabeçalho formal (referência OMC); 2. Fatos; ' +
      '3. Fundamentação jurídica (TBT Art. 2, GATT Art. III); 4. Evidências técnicas; ' +
      '5. Pedido formal; 6. Anexos sugeridos.\nFORMATO: Texto estruturado em português brasileiro';
    const messages: NemotronMessage[] = [
      { role: 'system', content: LEGAL_SYSTEM_PROMPT },
      { role: 'user', content: prompt },
    ];
    return this.callLLM(messages);
  }
}

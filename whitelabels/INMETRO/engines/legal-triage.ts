/**
 * Classificador de Juridicidade TBT/OMC + Gerador de Dossies de Defesa
 * (Modulo 2 - Canal Rapido de Denuncias & Triagem Juridica).
 *
 * A analise aplica as disciplinas do Acordo TBT da OMC:
 *   Art. 2.2 - necessidade e proporcionalidade (nao mais restritivo que o
 *              necessario para objetivo legitimo);
 *   Art. 2.4 - base em normas internacionais (ISO/IEC) quando existentes;
 *   Art. 2.5 - presuncao de conformidade quando a norma internacional e
 *              adotada (base cientifica).
 *
 * Saida: 1) REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL;
 *        2) ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA;
 *        3) BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE.
 */

import { hashCanonical } from '../runtime/audit-chain';

export type TbtMeasureClass =
  | 'REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL'
  | 'ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA'
  | 'BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE';

export interface TbtMeasureInput {
  measureId: string;
  importingMember: string;
  measureDescription: string;
  ncmCodes: readonly string[];
  hasInternationalStandard: boolean;
  internationalStandardRef?: string;
  scientificBasisPresent: boolean;
  objectiveJustified: boolean;
  proportionalToObjective: boolean;
  discriminatesAgainstImports: boolean;
  acceptanceOfForeignEquivalent: boolean;
  consultationDeadline: string;
}

export interface TriageFactors {
  internationalAlignment: number;
  scientificSoundness: number;
  proportionality: number;
  nondiscrimination: number;
  equivalenceOpenness: number;
}

export interface TriageResult {
  measureId: string;
  classification: TbtMeasureClass;
  score0to100: number;
  factors: TriageFactors;
  legalBasis: readonly string[];
  recommendedAction: string;
  withinOmcCommentWindow: boolean;
  daysToDeadline: number;
  dossierHash?: string;
}

export interface DossierSection {
  heading: string;
  body: string;
}

export interface LegalDossier {
  dossierId: string;
  measureId: string;
  tenantSlug: string;
  classification: TbtMeasureClass;
  sections: readonly DossierSection[];
  generatedAt: string;
  dossierHash: string;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

export function classifyMeasure(input: TbtMeasureInput, nowIso: string): TriageResult {
  const factors: TriageFactors = {
    internationalAlignment: clamp01(
      (input.hasInternationalStandard ? 0.7 : 0) + (input.acceptanceOfForeignEquivalent ? 0.3 : 0),
    ),
    scientificSoundness: clamp01((input.scientificBasisPresent ? 1 : 0.2)),
    proportionality: clamp01((input.objectiveJustified ? 0.5 : 0) + (input.proportionalToObjective ? 0.5 : 0)),
    nondiscrimination: clamp01(input.discriminatesAgainstImports ? 0 : 1),
    equivalenceOpenness: clamp01(input.acceptanceOfForeignEquivalent ? 1 : 0.3),
  };
  const score = Math.round(
    100 *
      (0.25 * factors.internationalAlignment +
        0.2 * factors.scientificSoundness +
        0.2 * factors.proportionality +
        0.2 * factors.nondiscrimination +
        0.15 * factors.equivalenceOpenness),
  );

  let classification: TbtMeasureClass;
  let legalBasis: string[];
  let recommendedAction: string;

  if (input.discriminatesAgainstImports && (!input.hasInternationalStandard || !input.proportionalToObjective)) {
    classification = 'BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE';
    legalBasis = ['TBT Art. 2.1 (tratamento nacional)', 'TBT Art. 2.2 (nao mais restritivo que o necessario)', 'GATT Art. III:4'];
    recommendedAction =
      'Registrar impugnacao formal via Ponto Focal TBT (INMETRO) ate ' +
      input.consultationDeadline +
      ' e solicitar revisao da medida; preparar request de consultas na OMC.';
  } else if (!input.hasInternationalStandard || !input.acceptanceOfForeignEquivalent) {
    classification = 'ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA';
    legalBasis = ['TBT Art. 2.4 (normas internacionais)', 'TBT Art. 2.7 (reconhecimento de equivalencia)', 'SGT-3 / Protocolo de Ushuaia'];
    recommendedAction =
      'Apresentar evidencia de equivalencia tecnica (OAC acreditado Cgcre + motor de equivalencia normativa) e negociar MR (Mutual Recognition) bilateral.';
  } else {
    classification = 'REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL';
    legalBasis = ['TBT Art. 2.4 (presuncao de conformidade)', 'TBT Art. 2.5'];
    recommendedAction =
      'Aderir a norma internacional de referencia e documentar conformidade no DPP; monitorar revisoes da norma.';
  }

  const daysToDeadline = Math.ceil(
    (new Date(input.consultationDeadline).getTime() - new Date(nowIso).getTime()) / 86_400_000,
  );

  return {
    measureId: input.measureId,
    classification,
    score0to100: score,
    factors,
    legalBasis,
    recommendedAction,
    withinOmcCommentWindow: daysToDeadline >= 0 && daysToDeadline <= 60,
    daysToDeadline,
  };
}

export class DossierGenerator {
  build(
    tenantSlug: string,
    input: TbtMeasureInput,
    triage: TriageResult,
    nowIso: string,
    reporterCompany?: string,
  ): LegalDossier {
    const dossierId = 'DOSSIER-' + input.measureId;
    const sections: DossierSection[] = [
      {
        heading: '1. IDENTIFICACAO DA MEDIDA',
        body:
          'Membro importador: ' + input.importingMember +
          '. Descricao: ' + input.measureDescription +
          '. NCMs afetados: ' + input.ncmCodes.join(', ') +
          (reporterCompany ? '. Denunciante (empresa associada): ' + reporterCompany : '') + '.',
      },
      {
        heading: '2. ANALISE DE JURIDICIDADE (ACORDO TBT)',
        body:
          'Classificacao: ' + triage.classification.replace(/_/g, ' ') +
          ' (score ' + triage.score0to100 + '/100). Alinhamento internacional: ' +
          (triage.factors.internationalAlignment * 100).toFixed(0) +
          '%; proporcionalidade: ' + (triage.factors.proportionality * 100).toFixed(0) +
          '%; nao-discriminacao: ' + (triage.factors.nondiscrimination * 100).toFixed(0) + '%.',
      },
      {
        heading: '3. FUNDAMENTACAO JURIDICA',
        body: triage.legalBasis.join('; ') + '.',
      },
      {
        heading: '4. RECOMENDACAO E PRAZO',
        body:
          triage.recommendedAction +
          (triage.withinOmcCommentWindow
            ? ' ATENCAO: dentro da janela de 60 dias da OMC (' + triage.daysToDeadline + ' dias restantes).'
            : ' Fora da janela de comentario formal; mitigacao via consultas diplomáticas.'),
      },
      {
        heading: '5. POSICIONAMENTO SUGERIDO (PONTO FOCAL TBT / MERCOSUL-UE)',
        body:
          'Subsidiar nota de posicionamento do Governo Brasileiro na OMC e/ou mecanismo de solucao de controversias do Acordo Mercosul-UE, com evidencias de equivalencia tecnica emitidas por OAC acreditado Cgcre/INMETRO.',
      },
    ];
    const dossierHash = hashCanonical({ dossierId, input, triage, sections, generatedAt: nowIso });
    return {
      dossierId,
      measureId: input.measureId,
      tenantSlug,
      classification: triage.classification,
      sections,
      generatedAt: nowIso,
      dossierHash,
    };
  }

  toMarkdown(dossier: LegalDossier): string {
    return (
      '# Dossiê de Defesa Comercial — ' + dossier.dossierId + '\n\n' +
      'Gerado em ' + dossier.generatedAt + ' · Tenant: ' + dossier.tenantSlug + '\n' +
      'Hash SHA-256: ' + dossier.dossierHash + '\n\n' +
      dossier.sections.map((s) => '## ' + s.heading + '\n\n' + s.body).join('\n\n') + '\n'
    );
  }
}

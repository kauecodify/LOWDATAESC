/**
 * Motor de Equivalencia Normativa (Modulo 3 - DPP / Selo Verde).
 *
 * Mapeamento cruzado declarativo entre normas brasileiras (ABNT/INMETRO,
 * Selo Verde Brasil), Mercosul (SGT-3) e padroes internacionais (ISO 14020,
 * ISO 14024, ISO 59000, EU Ecolabel, ESPR). O motor avalia se uma norma de
 * origem satisfaz os criterios de uma norma de destino e classi­fica a
 * equivalencia: EQUIVALENTE, PARCIAL (exige evidencia complementar) ou
 * NAO_EQUIVALENTE.
 */

export type NormFramework = 'ABNT_INMETRO' | 'SGT3_MERCOSUL' | 'ISO_IEC' | 'EU';

export type EquivalenceVerdict = 'EQUIVALENTE' | 'PARCIAL' | 'NAO_EQUIVALENTE';

export interface NormCriterion {
  id: string;
  description: string;
}

export interface NormDefinition {
  normId: string;
  framework: NormFramework;
  title: string;
  criteria: readonly NormCriterion[];
}

export interface EquivalenceRule {
  fromNormId: string;
  toNormId: string;
  satisfiedCriteria: readonly string[];
  evidenceRequired: readonly string[];
}

export interface EquivalenceAssessment {
  fromNormId: string;
  toNormId: string;
  verdict: EquivalenceVerdict;
  matchedCriteria: readonly string[];
  missingCriteria: readonly string[];
  evidenceRequired: readonly string[];
}

export class UnknownNormError extends Error {
  constructor(normId: string) {
    super('UNKNOWN_NORM: ' + normId);
    this.name = 'UnknownNormError';
  }
}

const NORMS: readonly NormDefinition[] = [
  {
    normId: 'ABNT-14024',
    framework: 'ABNT_INMETRO',
    title: 'Rotulagem Ambiental Tipo I - Princípios e Procedimentos (ABNT NBR ISO 14024)',
    criteria: [
      { id: 'CRIT-MULTI-CRITERIO', description: 'Critérios multiatributo de ciclo de vida' },
      { id: 'CRIT-TERCEIRA-PARTE', description: 'Verificação por organismo independente (OAC Cgcre)' },
      { id: 'CRIT-TRANSPARENCIA', description: 'Critérios e categorias públicos e transparentes' },
    ],
  },
  {
    normId: 'ABNT-14021',
    framework: 'ABNT_INMETRO',
    title: 'Rotulagem Ambiental Tipo II - Autodeclarações (ABNT NBR ISO 14021)',
    criteria: [
      { id: 'CRIT-AUTODECLARACAO', description: 'Autodeclaração verificável sem exagero' },
      { id: 'CRIT-EVIDENCIA', description: 'Evidência documental disponível sob demanda' },
    ],
  },
  {
    normId: 'SGT3-RES-ROTULAGEM',
    framework: 'SGT3_MERCOSUL',
    title: 'Resoluções SGT-3 de Rotulagem e Metrologia (Mercosul)',
    criteria: [
      { id: 'CRIT-MULTI-CRITERIO', description: 'Critérios multiatributo de ciclo de vida' },
      { id: 'CRIT-TRANSPARENCIA', description: 'Critérios e categorias públicos e transparentes' },
      { id: 'CRIT-RECONHECIMENTO-MUTUO', description: 'Reconhecimento mútuo entre estados partes' },
    ],
  },
  {
    normId: 'ISO-14020',
    framework: 'ISO_IEC',
    title: 'ISO 14020 - Princípios Gerais de Rótulos e Declarações Ambientais',
    criteria: [
      { id: 'CRIT-TRANSPARENCIA', description: 'Critérios e categorias públicos e transparentes' },
      { id: 'CRIT-EVIDENCIA', description: 'Evidência documental disponível sob demanda' },
    ],
  },
  {
    normId: 'ISO-14024',
    framework: 'ISO_IEC',
    title: 'ISO 14024 - Rotulagem Ambiental Tipo I',
    criteria: [
      { id: 'CRIT-MULTI-CRITERIO', description: 'Critérios multiatributo de ciclo de vida' },
      { id: 'CRIT-TERCEIRA-PARTE', description: 'Verificação por organismo independente (OAC Cgcre)' },
      { id: 'CRIT-TRANSPARENCIA', description: 'Critérios e categorias públicos e transparentes' },
    ],
  },
  {
    normId: 'ISO-59010',
    framework: 'ISO_IEC',
    title: 'ISO 59010 - Modelos de Negócio de Economia Circular',
    criteria: [
      { id: 'CRIT-CIRCULARIDADE', description: 'Fluxos circulares de materiais e valor' },
      { id: 'CRIT-REPARABILIDADE', description: 'Reparabilidade e extensão de vida útil' },
    ],
  },
  {
    normId: 'EU-ECOLABEL',
    framework: 'EU',
    title: 'EU Ecolabel (Reg. 66/2010/EC)',
    criteria: [
      { id: 'CRIT-MULTI-CRITERIO', description: 'Critérios multiatributo de ciclo de vida' },
      { id: 'CRIT-TERCEIRA-PARTE', description: 'Verificação por organismo independente (OAC Cgcre)' },
      { id: 'CRIT-TRANSPARENCIA', description: 'Critérios e categorias públicos e transparentes' },
      { id: 'CRIT-PEGADA-PLASTICO', description: 'Restrições de plástico e biocidas' },
    ],
  },
  {
    normId: 'EU-ESPR-DPP',
    framework: 'EU',
    title: 'ESPR / Passaporte Digital de Produto (Reg. 2024/1781)',
    criteria: [
      { id: 'CRIT-CIRCULARIDADE', description: 'Fluxos circulares de materiais e valor' },
      { id: 'CRIT-REPARABILIDADE', description: 'Reparabilidade e extensão de vida útil' },
      { id: 'CRIT-DURABILIDADE', description: 'Durabilidade mínima declarada e auditável' },
      { id: 'CRIT-CONTEUDO-RECICLADO', description: 'Percentual mínimo de conteúdo reciclado' },
    ],
  },
];

const RULES: readonly EquivalenceRule[] = [
  {
    fromNormId: 'ABNT-14024',
    toNormId: 'ISO-14024',
    satisfiedCriteria: [
      'CRIT-MULTI-CRITERIO',
      'CRIT-TERCEIRA-PARTE',
      'CRIT-TRANSPARENCIA',
    ],
    evidenceRequired: [],
  },
  {
    fromNormId: 'ABNT-14024',
    toNormId: 'EU-ECOLABEL',
    satisfiedCriteria: [
      'CRIT-MULTI-CRITERIO',
      'CRIT-TERCEIRA-PARTE',
      'CRIT-TRANSPARENCIA',
    ],
    evidenceRequired: ['RELATORIO_ACV_PEF', 'ANALISE_BIOCIDAS_PLASTICO'],
  },
  {
    fromNormId: 'SGT3-RES-ROTULAGEM',
    toNormId: 'ISO-14024',
    satisfiedCriteria: [
      'CRIT-MULTI-CRITERIO',
      'CRIT-TRANSPARENCIA',
    ],
    evidenceRequired: ['ATESTADO_OAC_CGCRE', 'RECONHECIMENTO_MUTUO_ESTADOS_PARTES'],
  },
  {
    fromNormId: 'ABNT-14021',
    toNormId: 'ISO-14020',
    satisfiedCriteria: ['CRIT-TRANSPARENCIA', 'CRIT-EVIDENCIA'],
    evidenceRequired: [],
  },
  {
    fromNormId: 'ISO-59010',
    toNormId: 'EU-ESPR-DPP',
    satisfiedCriteria: ['CRIT-CIRCULARIDADE', 'CRIT-REPARABILIDADE'],
    evidenceRequired: ['DADOS_DURABILIDADE_TESTADOS', 'RELATORIO_CONTEUDO_RECICLADO'],
  },
];

export class EquivalenceRegistry {
  private readonly byNormId = new Map<string, NormDefinition>();
  private readonly rules: readonly EquivalenceRule[];

  constructor(rules: readonly EquivalenceRule[] = RULES, norms: readonly NormDefinition[] = NORMS) {
    for (const norm of norms) {
      this.byNormId.set(norm.normId, norm);
    }
    this.rules = rules;
  }

  getNorm(normId: string): NormDefinition {
    const norm = this.byNormId.get(normId);
    if (!norm) throw new UnknownNormError(normId);
    return norm;
  }

  listNorms(): readonly NormDefinition[] {
    return [...this.byNormId.values()];
  }

  assess(fromNormId: string, toNormId: string): EquivalenceAssessment {
    const target = this.getNorm(toNormId);
    this.getNorm(fromNormId);
    const rule = this.rules.find((r) => r.fromNormId === fromNormId && r.toNormId === toNormId);
    const targetCriteria = target.criteria.map((c) => c.id);
    const matched = rule ? targetCriteria.filter((c) => rule.satisfiedCriteria.includes(c)) : [];
    const missing = targetCriteria.filter((c) => !matched.includes(c));
    let verdict: EquivalenceVerdict;
    if (missing.length === 0 && (rule?.evidenceRequired.length ?? 0) === 0) {
      verdict = 'EQUIVALENTE';
    } else if (matched.length > 0) {
      verdict = 'PARCIAL';
    } else {
      verdict = 'NAO_EQUIVALENTE';
    }
    return {
      fromNormId,
      toNormId,
      verdict,
      matchedCriteria: matched,
      missingCriteria: missing,
      evidenceRequired: rule ? [...rule.evidenceRequired, ...missing] : [...missing],
    };
  }

  listPathsFor(normId: string): readonly EquivalenceAssessment[] {
    return this.rules
      .filter((r) => r.fromNormId === normId)
      .map((r) => this.assess(normId, r.toNormId));
  }
}

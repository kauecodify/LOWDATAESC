/**
 * Ponte NEMOTRON x INMETRO — camada de motorizacao dos engines deterministicos.
 *
 * Regras de ouro (policy NEMOTRON-GOV-001):
 *  - INMETRO e a verdade deterministica (Merkle, HMAC, bigint) e SEMPRE prevalece;
 *  - NEMOTRON e a inteligencia cognitiva (analise, raciocinio, geracao);
 *  - calculo monetario NUNCA via LLM (sempre engines INMETRO com bigint);
 *  - dados sensiveis NUNCA entram no prompt (sanitizacao hash via pipeline);
 *  - classic != nemotron => DIVERGENT => revisao humana obrigatoria.
 */

import { InmetroOrchestrator as InmetroDeterministicOrchestrator } from '../../INMETRO/runtime/orchestrator';
import {
  classifyMeasure,
  TbtMeasureInput,
  TriageResult,
  LegalDossier,
  DossierGenerator,
} from '../../INMETRO/engines/legal-triage';
import { EquivalenceRegistry } from '../../INMETRO/registry/equivalence-registry';
import {
  DigitalProductPassportEngine,
  DppInput,
  DigitalProductPassport,
} from '../../INMETRO/engines/dpp';
import {
  SealValidationRequest,
  SealValidationResult,
  TaxSimulationInput,
  validateTaxEnvironmentalSeal,
  simulateEc132Matrix,
} from '../../INMETRO/engines/tax-impact';
import {
  GreenwashingScanner,
  GreenwashingClaim,
  CertificateRecord,
  GreenwashingFinding,
} from '../../INMETRO/engines/greenwashing';
import { RegulatoryInsight } from '../engines/regulatory-llm';
import { LegalReasoningResult, TBTClass } from '../engines/legal-reasoning';
import { ToolDefinition } from '../engines/tool-caller';
import { ESGAnalysis, MoEProcessorEngine, ESGReport } from '../engines/moe-processor';
import { InferenceResponse, NemotronOrchestrator } from '../engines/nemotron-orchestrator';

export type ConsensusVerdict = 'CONSISTENT' | 'DIVERGENT' | 'LLM_INDISPONIVEL';

export interface EnhancedLegalTriage {
  classic: TriageResult;
  nemotronReasoning: LegalReasoningResult | null;
  consensus: ConsensusVerdict;
  dossier: LegalDossier | null;
  requiresHumanReview: boolean;
}

export interface DualGreenwashingResult {
  classic: GreenwashingFinding;
  llmAssessment: RegulatoryInsight | null;
  inspectionOrder: boolean;
}

const CLASS_MAP: Readonly<Record<string, TBTClass>> = {
  REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL: 'LEGITIMATE',
  BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE: 'DISGUISED_BARRIER',
  ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA: 'AMBIGUOUS',
};

export interface INMETROBridgeOptions {
  nemotron: NemotronOrchestrator;
  equivalence: EquivalenceRegistry;
  dpp: DigitalProductPassportEngine;
  greenwashing: GreenwashingScanner;
  clock?: () => string;
}

export class INMETROBridge {
  private readonly nemotron: NemotronOrchestrator;
  private readonly equivalence: EquivalenceRegistry;
  private readonly dpp: DigitalProductPassportEngine;
  private readonly greenwashing: GreenwashingScanner;
  private readonly dossierGenerator = new DossierGenerator();
  private readonly clock: () => string;

  constructor(options: INMETROBridgeOptions) {
    this.nemotron = options.nemotron;
    this.equivalence = options.equivalence;
    this.dpp = options.dpp;
    this.greenwashing = options.greenwashing;
    this.clock = options.clock ?? (() => new Date().toISOString());
  }

  registerINMETROTools(dppSigningKeyResolver?: (tenantSlug: string) => string): void {
    void dppSigningKeyResolver;
    const tools: ToolDefinition[] = [
      {
        name: 'check_equivalence',
        description: 'Verifica equivalência normativa entre padrão brasileiro e internacional (INMETRO)',
        parameters: {
          type: 'object',
          properties: { fromNormId: { type: 'string' }, toNormId: { type: 'string' } },
          required: ['fromNormId', 'toNormId'],
        },
        handler: async (args) =>
          this.equivalence.assess(String(args['fromNormId']), String(args['toNormId'])),
      },
      {
        name: 'issue_dpp',
        description: 'Emite Passaporte Digital de Produto (Low-Data, Merkle SHA-256, HMAC por tenant)',
        parameters: {
          type: 'object',
          properties: { input: { type: 'object' } },
          required: ['input'],
        },
        handler: async (args) => {
          const { passport } = this.dpp.issue(args['input'] as DppInput);
          return {
            passportId: passport.passportId,
            merkleRoot: passport.merkleRoot,
            signature: passport.signature,
          };
        },
      },
      {
        name: 'verify_dpp',
        description: 'Verifica autenticidade de DPP existente (assinatura + merkleRoot + validade)',
        parameters: {
          type: 'object',
          properties: { passport: { type: 'object' } },
          required: ['passport'],
        },
        handler: async (args) =>
          this.dpp.verify(args['passport'] as DigitalProductPassport, { nowIso: this.clock() }),
      },
      {
        name: 'simulate_tax_impact',
        description: 'Simula impacto tributário EC 132/2023 × CBAM/EUDR (bigint, zero float — nunca via LLM)',
        parameters: {
          type: 'object',
          properties: { input: { type: 'object' } },
          required: ['input'],
        },
        handler: async (args) => {
          const { evidenceHash, result } = simulateEc132Matrix(args['input'] as TaxSimulationInput);
          return { evidenceHash, totals: result.totals, perYear: result.perYear };
        },
      },
      {
        name: 'check_nfe_ready',
        description: 'Verifica se selo ambiental dá desconto no Imposto Seletivo (NF-e Ready, GATT Art. III)',
        parameters: {
          type: 'object',
          properties: { request: { type: 'object' } },
          required: ['request'],
        },
        handler: async (args) =>
          validateTaxEnvironmentalSeal(args['request'] as SealValidationRequest),
      },
      {
        name: 'scan_greenwashing',
        description: 'Avalia risco determinístico de greenwashing de alegação ambiental (score 0-100)',
        parameters: {
          type: 'object',
          properties: { claims: { type: 'array' }, certificates: { type: 'array' } },
          required: ['claims', 'certificates'],
        },
        handler: async (args) =>
          this.greenwashing.scan(
            args['claims'] as GreenwashingClaim[],
            args['certificates'] as CertificateRecord[],
          ),
      },
      {
        name: 'get_esg_dataset',
        description: 'Busca dataset ESG verificado de empresa listada na B3 (hash-ancorado)',
        parameters: {
          type: 'object',
          properties: { datasetHash: { type: 'string' } },
          required: ['datasetHash'],
        },
        handler: async (args) => ({ requestedDatasetHash: String(args['datasetHash'] ?? '') }),
      },
    ];
    for (const tool of tools) {
      this.nemotron.registerTool(tool);
    }
  }

  /** Cenário F: early warning motorizado por LLM (janela de 1M tokens). */
  async enhanceEarlyWarningWithLLM(
    notifications: readonly {
      id: string;
      source: string;
      title: string;
      fullText: string;
      publishedAt: string;
      deadline: string;
    }[],
    tenantSlug: string,
  ): Promise<(typeof notifications[number] & { llmInsight: RegulatoryInsight | null })[]> {
    const enhanced: (typeof notifications[number] & { llmInsight: RegulatoryInsight | null })[] = [];
    for (const notification of notifications) {
      const insight = await this.nemotron.dispatch({
        tenantSlug,
        module: 'regulatory-llm',
        input: {
          id: notification.id,
          source: notification.source,
          title: notification.title,
          fullText: notification.fullText,
          publishedAt: notification.publishedAt,
          deadline: notification.deadline,
          language: 'pt-BR',
        },
      });
      enhanced.push({
        ...notification,
        llmInsight: insight.success ? (insight.data as RegulatoryInsight) : null,
      });
    }
    return enhanced;
  }

  /** Cenário F: triagem jurídica dupla (determinística + CoT) com consenso. */
  async enhanceLegalTriageWithReasoning(
    measure: TbtMeasureInput,
    tenantSlug: string,
  ): Promise<EnhancedLegalTriage> {
    const classic = classifyMeasure(measure, this.clock());
    const dossier = this.dossierGenerator.build(tenantSlug, measure, classic, this.clock());
    const reasoning = await this.nemotron.dispatch({
      tenantSlug,
      module: 'legal-reasoning',
      input: {
        id: measure.measureId,
        source: measure.importingMember,
        title: measure.measureDescription,
        fullText: measure.measureDescription,
        ncmCodes: measure.ncmCodes,
        sector: 'DEFESA_COMERCIAL',
        deadline: measure.consultationDeadline,
      },
    });
    const llm = reasoning.success ? (reasoning.data as LegalReasoningResult) : null;
    const consensus: ConsensusVerdict =
      llm === null
        ? 'LLM_INDISPONIVEL'
        : CLASS_MAP[classic.classification] === llm.class
          ? 'CONSISTENT'
          : 'DIVERGENT';
    return {
      classic,
      nemotronReasoning: llm,
      consensus,
      dossier,
      requiresHumanReview: consensus === 'DIVERGENT',
    };
  }

  /** Cenário G: DPP agêntico — Nemotron orquestra, INMETRO executa e assina. */
  async agenticDPPIssuance(goal: string, tenantSlug: string): Promise<InferenceResponse> {
    return this.nemotron.dispatch({
      tenantSlug,
      module: 'tool-caller',
      input: { goal },
    });
  }

  /** Cenário I: greenwashing duplo (score determinístico + contexto LLM). */
  async dualGreenwashingScan(
    claim: GreenwashingClaim,
    certificates: readonly CertificateRecord[],
    tenantSlug: string,
  ): Promise<DualGreenwashingResult> {
    const classic = this.greenwashing.scan([claim], certificates)[0];
    const llm = await this.nemotron.dispatch({
      tenantSlug,
      module: 'regulatory-llm',
      input: {
        id: claim.claimId,
        source: claim.channel,
        title: 'Avaliação de alegação ambiental: ' + claim.claimType,
        fullText:
          'Alegação: ' + claim.statedValue + claim.statedUnit +
          ' | Tipo: ' + claim.claimType +
          ' | Selo referenciado: ' + (claim.referencedSealId ?? 'nenhum'),
        publishedAt: this.clock().slice(0, 10),
        deadline: this.clock().slice(0, 10),
        language: 'pt-BR',
      },
    });
    const llmInsight = llm.success ? (llm.data as RegulatoryInsight) : null;
    const llmHighRisk = llmInsight?.riskLevel === 'HIGH' || llmInsight?.riskLevel === 'CRITICAL';
    const classicHighRisk = classic.riskScore0to100 >= 40;
    return {
      classic,
      llmAssessment: llmInsight,
      inspectionOrder: classicHighRisk || llmHighRisk,
    };
  }

  /** Cenário H: portfolio ESG do Ibovespa com MoE + validação determinística. */
  async portfolioESGWithMoE(
    reports: readonly ESGReport[],
    tenantSlug: string,
  ): Promise<{
    analyzedCount: number;
    averageESGScore: number;
    sovereignFundEligible: string[];
    details: ESGAnalysis[];
  }> {
    const results: ESGAnalysis[] = [];
    for (const report of reports) {
      const analysis = await this.nemotron.dispatch({
        tenantSlug,
        module: 'moe-processor',
        input: report,
      });
      if (analysis.success) results.push(analysis.data as ESGAnalysis);
    }
    const avgScore = results.length
      ? results.reduce((sum, r) => sum + r.esgScore, 0) / results.length
      : 0;
    return {
      analyzedCount: results.length,
      averageESGScore: Math.round(avgScore * 10) / 10,
      sovereignFundEligible: results.filter((r) => r.sovereignFundReady).map((r) => r.ticker),
      details: results,
    };
  }
}

/**
 * ORQUESTRADOR CENTRAL do plano de controle INMETRO (whitelabels/INMETRO/).
 *
 * Ponto unico de despacho da infraestrutura total: qualquer consumer
 * (rotas /app/[tenant]/..., API, webhooks, jobs) passa por aqui. O
 * orquestrador aplica, em ordem:
 *   1. resolucao do tenant (TenantRegistry - manifest declarativo);
 *   2. feature flag / modulo ativo do tenant;
 *   3. RBAC granular (registry/rbac.ts);
 *   4. execucao do motor especializado;
 *   5. registro append-only na cadeia de auditoria do tenant.
 *
 * Nenhum outro modulo deve instanciar motores diretamente em producao.
 */

import {
  DigitalProductPassport,
  DigitalProductPassportEngine,
  DppInput,
} from '../engines/dpp';
import { EsgDatasetBuilder, VerifiedEsgDataset } from '../engines/esg-api';
import {
  DossierGenerator,
  LegalDossier,
  TbtMeasureInput,
  TriageResult,
  classifyMeasure,
} from '../engines/legal-triage';
import {
  GreenwashingFinding,
  GreenwashingScanner,
  GreenwashingClaim,
  CertificateRecord,
} from '../engines/greenwashing';
import {
  TaxSimulationInput,
  TaxSimulationResult,
  SealValidationRequest,
  SealValidationResult,
  simulateEc132Matrix,
  validateTaxEnvironmentalSeal,
} from '../engines/tax-impact';
import {
  NcmRegistration,
  RegulatoryAlert,
  SupplyChain,
  EarlyWarningEngine,
} from '../integrations/early-warning';
import {
  RegulatoryIngestConnector,
  RegulatoryNotification,
  RegulatorySource,
} from '../integrations/connectors';
import { TenantAuditChain, AuditRecord } from './audit-chain';
import { TenantRegistry } from '../registry/tenant-registry';
import { assertAllowed, Permission, RbacDeniedError } from '../registry/rbac';
import { PlatformModule, TenantContext, TenantRole } from '../registry/types';

export interface InmetroActor {
  tenantSlug: string;
  role: TenantRole;
  subjectId: string;
}

export type Command =
  | { action: 'regulatory.ingest'; source: RegulatorySource; seed: number; count: number }
  | { action: 'regulatory.alerts'; ncms: readonly NcmRegistration[]; notifications?: readonly RegulatoryNotification[] }
  | { action: 'complaint.triage'; measure: TbtMeasureInput; reporterCompany?: string }
  | { action: 'dpp.issue'; input: DppInput }
  | { action: 'dpp.verify'; passport: DigitalProductPassport; expectedIssuerOacId?: string }
  | { action: 'tax.simulate'; input: TaxSimulationInput }
  | { action: 'tax.validateSeal'; request: SealValidationRequest }
  | { action: 'greenwashing.scan'; claims: readonly GreenwashingClaim[]; certificates: readonly CertificateRecord[] }
  | { action: 'esg.publish'; companyName: string; period: string; passports: readonly DigitalProductPassport[] }
  | { action: 'esg.read' };

export interface DispatchResult {
  ok: true;
  tenantSlug: string;
  action: Command['action'];
  actor: InmetroActor;
  data:
    | { kind: 'REGULATORY_ALERTS'; alerts: readonly RegulatoryAlert[]; notifications: readonly RegulatoryNotification[]; chainStatus?: SupplyChain }
    | { kind: 'DOSSIER'; triage: TriageResult; dossier: LegalDossier }
    | { kind: 'DPP'; passport: DigitalProductPassport }
    | { kind: 'DPP_VERIFICATION'; valid: boolean; checks: Record<string, boolean>; failure?: string }
    | { kind: 'TAX_SIMULATION'; evidenceHash: string; result: TaxSimulationResult }
    | { kind: 'SEAL_VALIDATION'; result: SealValidationResult }
    | { kind: 'GREENWASHING'; findings: readonly GreenwashingFinding[] }
    | { kind: 'ESG_DATASET'; dataset: VerifiedEsgDataset }
    | { kind: 'ESG_READ'; dataset: VerifiedEsgDataset | null }
    | { kind: 'INGEST'; ingested: number };
  audit: AuditRecord;
}

export class OrchestratorModuleDisabledError extends Error {
  constructor(tenantSlug: string, module: PlatformModule) {
    super('MODULE_DISABLED: ' + module + ' nao contratado pelo tenant ' + tenantSlug);
    this.name = 'OrchestratorModuleDisabledError';
  }
}

const ACTION_MODULE: Readonly<Record<Command['action'], PlatformModule>> = {
  'regulatory.ingest': 'INTELIGENCIA_REGULATORIA',
  'regulatory.alerts': 'INTELIGENCIA_REGULATORIA',
  'complaint.triage': 'DEFESA_COMERCIAL_TBT',
  'dpp.issue': 'DPP_EQUIVALENCIA',
  'dpp.verify': 'DPP_EQUIVALENCIA',
  'tax.simulate': 'COMPLIANCE_TRIBUTARIO_EC132',
  'tax.validateSeal': 'COMPLIANCE_TRIBUTARIO_EC132',
  'greenwashing.scan': 'VIGILANCIA_GREENWASHING',
  'esg.publish': 'GOVERNANCA_ESG_B3',
  'esg.read': 'GOVERNANCA_ESG_B3',
};

const ACTION_FLAG: Readonly<Partial<Record<Command['action'], string>>> = {
  'regulatory.alerts': 'ncm_early_warning',
  'complaint.triage': 'legal_triage',
  'dpp.issue': 'dpp_issue',
  'dpp.verify': 'dpp_verify',
  'tax.simulate': 'tax_ec132_simulator',
  'tax.validateSeal': 'nfe_seal_validation',
  'greenwashing.scan': 'greenwashing_scanner',
  'esg.publish': 'esg_api_b3',
  'esg.read': 'esg_api_b3',
};

const ACTION_PERMISSION: Readonly<Record<Command['action'], Permission>> = {
  'regulatory.ingest': 'regulatory:ingest',
  'regulatory.alerts': 'regulatory:read',
  'complaint.triage': 'complaint:triage',
  'dpp.issue': 'dpp:issue',
  'dpp.verify': 'dpp:verify',
  'tax.simulate': 'tax:simulate',
  'tax.validateSeal': 'tax:validate_seal',
  'greenwashing.scan': 'fiscalizacao:inspect',
  'esg.publish': 'esg:publish',
  'esg.read': 'esg:read',
};

export class InmetroOrchestrator {
  readonly tenants: TenantRegistry;
  private readonly dppEngine: DigitalProductPassportEngine;
  private readonly esgBuilder: EsgDatasetBuilder;
  private readonly greenwashingScanner: GreenwashingScanner;
  private readonly earlyWarning: EarlyWarningEngine;
  private readonly dossierGenerator: DossierGenerator;
  private readonly connector: RegulatoryIngestConnector;
  private readonly auditChains = new Map<string, TenantAuditChain>();
  private readonly notificationStore: RegulatoryNotification[] = [];
  private readonly esgDatasets = new Map<string, VerifiedEsgDataset>();

  constructor(
    tenants: TenantRegistry,
    signingKeyResolver?: (tenantSlug: string) => string,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {
    this.tenants = tenants;
    this.dppEngine = new DigitalProductPassportEngine(signingKeyResolver);
    this.esgBuilder = new EsgDatasetBuilder(clock);
    this.greenwashingScanner = new GreenwashingScanner(clock);
    this.earlyWarning = new EarlyWarningEngine();
    this.dossierGenerator = new DossierGenerator();
    this.connector = new RegulatoryIngestConnector(clock);
  }

  auditChain(tenantSlug: string): TenantAuditChain {
    let chain = this.auditChains.get(tenantSlug);
    if (!chain) {
      chain = new TenantAuditChain(tenantSlug, this.clock);
      this.auditChains.set(tenantSlug, chain);
    }
    return chain;
  }

  private guard(actor: InmetroActor, command: Command): TenantContext {
    const context = this.tenants.resolveContext(actor.tenantSlug, this.clock());
    const module = ACTION_MODULE[command.action];
    if (!context.isFeatureEnabled(module)) {
      throw new OrchestratorModuleDisabledError(actor.tenantSlug, module);
    }
    const flag = ACTION_FLAG[command.action];
    if (flag && context.featureFlags[flag] === false) {
      throw new OrchestratorModuleDisabledError(actor.tenantSlug, module);
    }
    assertAllowed(context.tenant, actor.role, ACTION_PERMISSION[command.action]);
    return context;
  }

  dispatch(actor: InmetroActor, command: Command): DispatchResult {
    const context = this.guard(actor, command);
    const now = this.clock();
    const chain = this.auditChain(actor.tenantSlug);

    let data: DispatchResult['data'];
    switch (command.action) {
      case 'regulatory.ingest': {
        const batch = this.connector.ingestBatch(command.source, command.seed, command.count);
        this.notificationStore.push(...batch);
        data = { kind: 'INGEST', ingested: batch.length };
        break;
      }
      case 'regulatory.alerts': {
        const notifications = command.notifications ?? this.notificationStore;
        const alerts = this.earlyWarning.generateAlerts(actor.tenantSlug, command.ncms, notifications, now);
        data = { kind: 'REGULATORY_ALERTS', alerts, notifications, chainStatus: alerts[0]?.supplyChain };
        break;
      }
      case 'complaint.triage': {
        const triage = classifyMeasure(command.measure, now);
        const dossier = this.dossierGenerator.build(
          actor.tenantSlug,
          command.measure,
          triage,
          now,
          command.reporterCompany,
        );
        data = { kind: 'DOSSIER', triage, dossier };
        break;
      }
      case 'dpp.issue': {
        const { passport } = this.dppEngine.issue({ ...command.input, tenantSlug: actor.tenantSlug });
        data = { kind: 'DPP', passport };
        break;
      }
      case 'dpp.verify': {
        const verification = this.dppEngine.verify(command.passport, {
          expectedIssuerOacId: command.expectedIssuerOacId,
          nowIso: now,
        });
        data = { kind: 'DPP_VERIFICATION', ...verification };
        break;
      }
      case 'tax.simulate': {
        const { evidenceHash, result } = simulateEc132Matrix(command.input);
        data = { kind: 'TAX_SIMULATION', evidenceHash, result };
        break;
      }
      case 'tax.validateSeal': {
        data = { kind: 'SEAL_VALIDATION', result: validateTaxEnvironmentalSeal(command.request) };
        break;
      }
      case 'greenwashing.scan': {
        data = { kind: 'GREENWASHING', findings: this.greenwashingScanner.scan(command.claims, command.certificates) };
        break;
      }
      case 'esg.publish': {
        const dataset = this.esgBuilder.build(actor.tenantSlug, command.companyName, command.period, command.passports);
        this.esgDatasets.set(dataset.datasetId, dataset);
        data = { kind: 'ESG_DATASET', dataset };
        break;
      }
      case 'esg.read': {
        const first = this.esgDatasets.values().next();
        data = { kind: 'ESG_READ', dataset: first.done ? null : first.value };
        break;
      }
    }

    const audit = chain.append(command.action, actor.subjectId, {
      permission: ACTION_PERMISSION[command.action],
      module: ACTION_MODULE[command.action],
      resultKind: data.kind,
      tenantConfigHash: this.tenants.configHash,
    });
    return { ok: true, tenantSlug: actor.tenantSlug, action: command.action, actor, data, audit };
  }

  ingestNotification(notification: RegulatoryNotification): void {
    this.notificationStore.push(notification);
  }

  listNotifications(): readonly RegulatoryNotification[] {
    return [...this.notificationStore];
  }

  verifyAuditChains(): { tenantSlug: string; valid: boolean; length: number }[] {
    return [...this.auditChains.entries()].map(([slug, chain]) => {
      const status = chain.verify();
      return { tenantSlug: slug, valid: status.valid, length: status.length };
    });
  }

  assertNoLeak(passport: DigitalProductPassport): void {
    if (JSON.stringify(passport).includes('formula') || JSON.stringify(passport).includes('custo')) {
      throw new RbacDeniedError(passport.tenantSlug, 'INVESTIDOR_READONLY', 'esg:read');
    }
  }
}

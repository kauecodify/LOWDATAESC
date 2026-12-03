/**
 * Tipos do plano de controle AGU (whitelabels/AGU) - Soberania Digital B2G.
 *
 * Fonte unica de verdade: config/agu.manifest.json (Data Center Soberano AGU,
 * inaugurado em 2026-12-01). Todo o controle de cenario - zonas de seguranca,
 * sites multi-site, capacidade Sapiens, travas de air-gap e imutabilidade -
 * resolve sua configuracao a partir do manifesto declarativo.
 */

export type AguZone = 'DMZ' | 'APLICACAO_CORE' | 'DADOS_SIGILOSOS' | 'IA_GPU';

export type AguModule = 'CRUZAMENTO_DIVIDA_REFORMA' | 'PLANEJAMENTO_CAPACIDADE' | 'MOTORIZACAO_CONTROLE';

export type AguRole =
  | 'PROCURADOR_GERAL_AGU'
  | 'PROCURADOR_FEDERAL'
  | 'ANALISTA_DADOS_SOBERANOS'
  | 'OPERADOR_TI_SOVERAO'
  | 'AUDITOR_SOBERANIA'
  | 'CONSULTOR_READONLY';

export type SiteRole = 'PRIMARY' | 'SECONDARY' | 'VAULT';

export type PoolPurpose = 'AMORTIZACAO_DIVIDA_LFT' | 'INFRA_AUDIT_SOBERANA' | 'RESERVA_LIQUIDEZ_B2G';

export interface PoolConfigRef {
  poolId: string;
  purpose: PoolPurpose;
  dailyRateBps: number;
  targetEscrowAccount: string;
}

export interface SovereigntyPolicy {
  airGapped: boolean;
  foreignCloudDependency: string;
  hsm: {
    enabled: boolean;
    fipsLevel: string;
    keyCustody: string;
    algorithms: readonly string[];
  };
  worm: {
    enabled: boolean;
    storageMode: string;
    retentionYears: number;
    legalHold: boolean;
  };
  audit: {
    hashAlgorithm: string;
    signedLogs: boolean;
    immutable: boolean;
    externalAnchor: boolean;
  };
  lgpd: {
    lawfulBasis: string;
    piiMasking: boolean;
    dataResidency: string;
    dsrApi: boolean;
  };
}

export interface SiteConfig {
  id: string;
  label: string;
  role: SiteRole;
  mode: string;
  rpoTargetSeconds: number;
  rtoTargetMinutes: number;
}

export interface ZoneConfig {
  id: AguZone;
  egressInternet: boolean;
  ingressFromInternet: boolean;
  mtls: boolean;
}

export interface AguTenantConfig {
  slug: string;
  name: string;
  status: 'sandbox' | 'homologated';
  zones: readonly AguZone[];
  primarySite: string;
  modules: readonly AguModule[];
}

export interface AguManifest {
  version: string;
  generatedAt: string;
  description: string;
  organization: {
    name: string;
    slug: string;
    operatorScope: 'B2G';
    tenantId: string;
    dataCenterInauguration: string;
    itInvestment2023_2025BrlCents: string;
    dataCenterInvestmentBrlCents: string;
  };
  sovereignty: SovereigntyPolicy;
  capacity: {
    documentsTotal: number;
    activeUsers: number;
    dailyIntimations: number;
    sapiensPlatform: {
      name: string;
      documentsTotal: number;
      dailyIntimations: number;
      availabilityTargetPct: number;
    };
    storage: {
      distributed: boolean;
      replicationFactor: number;
      avgDocumentKb: number;
      annualGrowthPct: number;
    };
    ai: {
      gpuClusterDedicated: boolean;
      inferenceMode: string;
      trainingMode: string;
      secretJusticeDataAllowed: boolean;
    };
  };
  sites: readonly SiteConfig[];
  zones: readonly ZoneConfig[];
  pools: readonly PoolConfigRef[];
  tenants: readonly AguTenantConfig[];
  featureFlags: Readonly<Record<string, boolean>>;
  platformDefaults: {
    hashAlgorithm: string;
    moneyUnit: string;
    ratesUnit: string;
    lowDataMode: true;
    tls: string;
    serviceMesh: string;
  };
}

export interface AguActor {
  tenantSlug: string;
  role: AguRole;
  subjectId: string;
}

export class SovereigntyViolationError extends Error {
  constructor(check: string, detail: string) {
    super('SOVEREIGNTY_VIOLATION: ' + check + ' - ' + detail);
    this.name = 'SovereigntyViolationError';
  }
}

export class TenantResolutionError extends Error {
  constructor(slug: string) {
    super('TENANT_RESOLUTION_ERROR: tenant AGU desconhecido "' + slug + '"');
    this.name = 'TenantResolutionError';
  }
}

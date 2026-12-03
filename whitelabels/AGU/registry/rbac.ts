/**
 * Manifest loader + RBAC da whitelabel AGU.
 *
 * O manifesto e lido do disco (config/agu.manifest.json) e sua integridade
 * e fixada em um configHash SHA-256: qualquer alteracao nao registrada na
 * cadeia de auditoria invalida o plano de controle (padrao WORM).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  AguManifest,
  AguTenantConfig,
  AguZone,
  SovereigntyViolationError,
  TenantResolutionError,
} from './types';

export function loadAguManifest(manifestPath?: string): { manifest: AguManifest; configHash: string } {
  const path = manifestPath ?? join(__dirname, '..', 'config', 'agu.manifest.json');
  const raw = readFileSync(path, 'utf-8');
  const manifest = JSON.parse(raw) as AguManifest;
  const configHash = createHash('sha256').update(raw, 'utf-8').digest('hex');
  return { manifest, configHash };
}

export class AguTenantRegistry {
  private readonly bySlug = new Map<string, AguTenantConfig>();

  constructor(readonly manifest: AguManifest, readonly configHash: string) {
    for (const tenant of manifest.tenants) {
      this.bySlug.set(tenant.slug, tenant);
    }
  }

  static fromDisk(manifestPath?: string): AguTenantRegistry {
    const { manifest, configHash } = loadAguManifest(manifestPath);
    return new AguTenantRegistry(manifest, configHash);
  }

  get size(): number {
    return this.bySlug.size;
  }

  list(): readonly AguTenantConfig[] {
    return [...this.bySlug.values()];
  }

  resolve(slug: string): AguTenantConfig {
    const tenant = this.bySlug.get(slug);
    if (!tenant) throw new TenantResolutionError(slug);
    return tenant;
  }

  siteOf(siteId: string) {
    const site = this.manifest.sites.find((s) => s.id === siteId);
    if (!site) throw new TenantResolutionError(siteId);
    return site;
  }

  zoneOf(zoneId: AguZone) {
    const zone = this.manifest.zones.find((z) => z.id === zoneId);
    if (!zone) throw new TenantResolutionError(zoneId);
    return zone;
  }
}

export type Permission =
  | 'cross:simulate'
  | 'capacity:plan'
  | 'escrow:route'
  | 'pool:settle'
  | 'site:failover'
  | 'policy:verify'
  | 'audit:read'
  | 'tenant:manage';

const ROLE_PERMISSIONS: Readonly<Record<string, readonly Permission[]>> = {
  PROCURADOR_GERAL_AGU: [
    'cross:simulate',
    'capacity:plan',
    'escrow:route',
    'pool:settle',
    'site:failover',
    'policy:verify',
    'audit:read',
    'tenant:manage',
  ],
  PROCURADOR_FEDERAL: ['cross:simulate', 'capacity:plan', 'escrow:route', 'audit:read'],
  ANALISTA_DADOS_SOBERANOS: ['cross:simulate', 'capacity:plan', 'escrow:route', 'pool:settle'],
  OPERADOR_TI_SOVERAO: ['capacity:plan', 'site:failover', 'policy:verify', 'pool:settle'],
  AUDITOR_SOBERANIA: ['policy:verify', 'audit:read'],
  CONSULTOR_READONLY: ['audit:read'],
};

export class RbacDeniedError extends Error {
  constructor(tenantSlug: string, role: string, permission: Permission) {
    super('RBAC_DENIED: papel ' + role + ' sem "' + permission + '" no tenant ' + tenantSlug);
    this.name = 'RbacDeniedError';
  }
}

export function permissionsOf(role: string): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function isAllowed(role: string, permission: Permission): boolean {
  return permissionsOf(role).includes(permission);
}

export function assertAllowed(tenantSlug: string, role: string, permission: Permission): void {
  if (!isAllowed(role, permission)) {
    throw new RbacDeniedError(tenantSlug, role, permission);
  }
}

const BASELINE_ALGORITHMS = ['AES-256-GCM', 'RSA-4096', 'ECDSA-P384', 'SHA-384'];

/**
 * Trava de soberania: o cenario AGU so opera em modo air-gapped/hibrido com
 * WORM compliance, HSM FIPS 140-3 e custodia exclusiva de chaves pelo orgao.
 * Qualquer desvio bloqueia o plano de controle inteiro (fail-closed).
 */
export function assertSovereignBaseline(manifest: AguManifest): void {
  const s = manifest.sovereignty;
  if (!s.airGapped || s.foreignCloudDependency !== 'NONE') {
    throw new SovereigntyViolationError('air-gap', 'dependencia de nuvem estrangeira ou air-gap desativado');
  }
  if (!s.worm.enabled || s.worm.storageMode !== 'OBJECT_LOCK_COMPLIANCE' || s.worm.retentionYears < 7) {
    throw new SovereigntyViolationError('worm', 'Object Lock Compliance com retencao < 7 anos');
  }
  if (!s.hsm.enabled || !s.hsm.fipsLevel.startsWith('FIPS 140-3') || s.hsm.keyCustody !== 'EXCLUSIVA_DO_ORGAO') {
    throw new SovereigntyViolationError('hsm', 'custodia de chaves fora do orgao ou FIPS 140-3 ausente');
  }
  for (const alg of BASELINE_ALGORITHMS) {
    if (!s.hsm.algorithms.includes(alg)) {
      throw new SovereigntyViolationError('hsm.algorithms', 'algoritmo obrigatorio ausente: ' + alg);
    }
  }
  if (!s.audit.immutable || !s.audit.signedLogs || s.audit.hashAlgorithm !== 'SHA-256') {
    throw new SovereigntyViolationError('audit', 'trilha de auditoria nao imutavel/assinada SHA-256');
  }
  if (!s.lgpd.piiMasking || s.lgpd.dataResidency !== 'BR' || !s.lgpd.dsrApi) {
    throw new SovereigntyViolationError('lgpd', 'residencia BR, mascaramento de PII e DSR obrigatorios');
  }
  const primary = manifest.sites.find((site) => site.role === 'PRIMARY');
  if (!primary || primary.rpoTargetSeconds !== 0) {
    throw new SovereigntyViolationError('dr', 'site primario exige RPO 0 (replicacao sincrona)');
  }
  const aiZone = manifest.zones.find((z) => z.id === 'IA_GPU');
  if (!aiZone || aiZone.egressInternet || !aiZone.mtls) {
    throw new SovereigntyViolationError('zona-ia', 'zona IA_GPU exige mTLS e egress de internet bloqueado');
  }
}

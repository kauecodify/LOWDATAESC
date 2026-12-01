/**
 * Registro central de tenants white-label (plano de controle INMETRO).
 *
 * Fonte unica de verdade: whitelabels/INMETRO/config/tenants.manifest.json.
 * A partir daqui o sistema resolve: tenant por dominio customizado, tema
 * dinamico (CSS variables), modulos ativos e feature flags. Nenhuma rota
 * /app/[tenant]/... deve duplicar essa logica.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  PlatformModule,
  TenantConfig,
  TenantContext,
  TenantRole,
  TenantsManifest,
} from './types';

export class TenantNotFoundError extends Error {
  constructor(reference: string) {
    super('TENANT_NOT_FOUND: ' + reference);
    this.name = 'TenantNotFoundError';
  }
}

export class TenantNotHomologatedError extends Error {
  constructor(slug: string) {
    super('TENANT_NOT_HOMOLOGATED: ' + slug + ' (trafego real bloqueado; status sandbox/reserved)');
    this.name = 'TenantNotHomologatedError';
  }
}

function cssVariables(tenant: TenantConfig): Record<string, string> {
  const t = tenant.theme;
  return {
    '--wl-primary': t.primary,
    '--wl-secondary': t.secondary,
    '--wl-accent': t.accent,
    '--wl-background': t.background,
    '--wl-surface': t.surface,
    '--wl-text-on-primary': t.textOnPrimary,
    '--wl-font-family': t.fontFamily,
    '--wl-seal-prefix': "'" + t.sealNaming.sealPrefix + "'",
    '--wl-dpp-label': "'" + t.sealNaming.dppLabel + "'",
    '--wl-authority': "'" + t.sealNaming.authorityName + "'",
  };
}

export class TenantRegistry {
  private readonly bySlug = new Map<string, TenantConfig>();
  private readonly byDomain = new Map<string, TenantConfig>();
  readonly manifest: TenantsManifest;
  readonly configHash: string;

  constructor(manifestPath?: string) {
    const resolved =
      manifestPath || join(__dirname, '..', 'config', 'tenants.manifest.json');
    const raw = readFileSync(resolved, 'utf8');
    this.manifest = JSON.parse(raw) as TenantsManifest;
    this.configHash = createHash('sha256').update(raw).digest('hex');
    for (const tenant of this.manifest.tenants) {
      if (this.bySlug.has(tenant.slug)) {
        throw new Error('TENANT_REGISTRY_ERROR: slug duplicado no manifest: ' + tenant.slug);
      }
      this.bySlug.set(tenant.slug, tenant);
      for (const domain of [tenant.primaryDomain, ...tenant.customDomains]) {
        const normalized = domain.toLowerCase();
        if (this.byDomain.has(normalized) && normalized !== domain.toLowerCase()) {
          throw new Error('TENANT_REGISTRY_ERROR: dominio duplicado: ' + normalized);
        }
        this.byDomain.set(normalized, tenant);
      }
    }
  }

  get size(): number {
    return this.bySlug.size;
  }

  get(slug: string): TenantConfig {
    const tenant = this.bySlug.get(slug);
    if (!tenant) throw new TenantNotFoundError(slug);
    return tenant;
  }

  tryGet(slug: string): TenantConfig | undefined {
    return this.bySlug.get(slug);
  }

  resolveByDomain(host: string): TenantConfig {
    const normalized = host.toLowerCase().replace(/:\d+$/, '');
    const tenant =
      this.byDomain.get(normalized) ??
      this.byDomain.get(normalized.split('.').slice(-4).join('.'));
    if (!tenant) throw new TenantNotFoundError(normalized);
    return tenant;
  }

  list(): readonly TenantConfig[] {
    return [...this.bySlug.values()];
  }

  listByModule(module: PlatformModule): readonly TenantConfig[] {
    return this.list().filter((t) => t.modules.includes(module));
  }

  assertUsable(slug: string): TenantConfig {
    const tenant = this.get(slug);
    if (tenant.status !== 'homologated') {
      throw new TenantNotHomologatedError(slug);
    }
    return tenant;
  }

  hasRole(tenant: TenantConfig, role: TenantRole): boolean {
    return tenant.allowedRoles.includes(role);
  }

  resolveContext(slug: string, now: string = new Date().toISOString()): TenantContext {
    const tenant = this.get(slug);
    return {
      tenant,
      resolvedAt: now,
      themeCssVariables: cssVariables(tenant),
      featureFlags: tenant.featureFlags,
      isFeatureEnabled(module: PlatformModule): boolean {
        return tenant.modules.includes(module);
      },
    };
  }
}

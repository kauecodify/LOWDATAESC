/**
 * Registro central dos 30 parceiros whitelabel do ecossistema BRLIA.
 *
 * Fonte unica de verdade: whitelabels/config/partners.manifest.json
 * (configuracao declarativa — endpoints sandbox, webhooks, taxas de
 * growth/revshare, limites de exposicao, feature flags e status).
 *
 * Status 'sandbox' = SIMULATION READY (mocks realistas); trafego real exige
 * status 'homologated' (homologacao bilateral) — enforce em `assertUsable`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PartnerConfig, PartnerGroup, PartnerStatus, PartnerNotHomologatedError } from './adapter-interface';

export interface PartnersManifest {
  version: string;
  generatedAt: string;
  partners: readonly PartnerConfig[];
  reservedExtensions: readonly { slug: string; name: string; integration: string }[];
}

export class PartnerNotFoundError extends Error {
  constructor(slug: string) {
    super('PARTNER_NOT_FOUND: ' + slug);
    this.name = 'PartnerNotFoundError';
  }
}

export class PartnerRegistry {
  private readonly bySlug = new Map<string, PartnerConfig>();
  readonly manifest: PartnersManifest;

  constructor(manifestPath?: string) {
    const resolved = manifestPath || join(__dirname, '..', '..', 'config', 'partners.manifest.json');
    this.manifest = JSON.parse(readFileSync(resolved, 'utf8')) as PartnersManifest;
    for (const p of this.manifest.partners) {
      if (this.bySlug.has(p.slug)) {
        throw new Error('PARTNER_REGISTRY_ERROR: slug duplicado no manifest: ' + p.slug);
      }
      this.bySlug.set(p.slug, p);
    }
  }

  get size(): number {
    return this.bySlug.size;
  }

  get(slug: string): PartnerConfig {
    const p = this.bySlug.get(slug);
    if (!p) throw new PartnerNotFoundError(slug);
    return p;
  }

  tryGet(slug: string): PartnerConfig | undefined {
    return this.bySlug.get(slug);
  }

  listByGroup(group: PartnerGroup): PartnerConfig[] {
    return [...this.bySlug.values()].filter((p) => p.group === group);
  }

  listByStatus(status: PartnerStatus): PartnerConfig[] {
    return [...this.bySlug.values()].filter((p) => p.status === status);
  }

  all(): PartnerConfig[] {
    return [...this.bySlug.values()];
  }

  isEnabled(slug: string, feature: string): boolean {
    return this.get(slug).featureFlags[feature] === true;
  }

  assertUsable(slug: string, requireProductionTraffic = false): PartnerConfig {
    const p = this.get(slug);
    if (requireProductionTraffic && p.status !== 'homologated') {
      throw new PartnerNotHomologatedError(slug);
    }
    if (p.status === 'reserved') {
      throw new PartnerNotHomologatedError(slug);
    }
    return p;
  }

  exposureLimitCents(slug: string): bigint {
    return BigInt(this.get(slug).exposureLimitCents);
  }
}

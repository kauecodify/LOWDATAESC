/**
 * Ledger de orçamento de tokens por tenant + rate limit horário.
 *
 * Fonte de limites: config/nemotron.manifest.json (tenants.*). Determinístico
 * e auditável: cada gasto é registrado com janela horária fixa (sem Math.random).
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface NemotronManifest {
  version: string;
  provider: string;
  modelFamily: string;
  architecture: {
    type: string;
    components: readonly string[];
    contextWindow: number;
    totalParameters: string;
    activeParametersPerToken: string;
  };
  deploymentModes: Record<string, { enabled: boolean } & Record<string, unknown>>;
  capabilities: Readonly<Record<string, unknown>>;
  tenants: Record<
    string,
    {
      deploymentMode: 'api' | 'docker' | 'local';
      maxTokensPerRequest: number;
      rateLimit: string;
      allowedModules: readonly string[];
    }
  >;
  governance: {
    dataRetention: string;
    promptInjectionDefense: boolean;
    outputValidation: boolean;
    hallucinationThreshold: number;
    auditAllInferences: boolean;
    sovereignDataOnly: boolean;
  };
}

export function loadNemotronManifest(manifestPath?: string): NemotronManifest {
  const resolved =
    manifestPath || join(__dirname, '..', 'config', 'nemotron.manifest.json');
  return JSON.parse(readFileSync(resolved, 'utf8')) as NemotronManifest;
}

export function parseRateLimitPerHour(rateLimit: string): number {
  const match = /^(\d+)\/hour$/.exec(rateLimit);
  if (!match) throw new Error('TOKEN_BUDGET_ERROR: rateLimit inválido: ' + rateLimit);
  return Number(match[1]);
}

export function hourWindowOf(nowIso: string): string {
  return nowIso.slice(0, 13);
}

export class TokenBudgetExhaustedError extends Error {
  constructor(tenantSlug: string) {
    super('TOKEN_BUDGET_EXHAUSTED: ' + tenantSlug);
    this.name = 'TokenBudgetExhaustedError';
  }
}

export class RateLimitExceededError extends Error {
  constructor(tenantSlug: string, limitPerHour: number) {
    super('RATE_LIMIT_EXCEEDED: ' + tenantSlug + ' (' + limitPerHour + '/hour)');
    this.name = 'RateLimitExceededError';
  }
}

interface TenantLedger {
  budgetRemaining: number;
  hourlyWindow: string;
  requestsThisHour: number;
}

export class TokenBudgetLedger {
  private readonly ledger = new Map<string, TenantLedger>();
  readonly manifest: NemotronManifest;

  constructor(manifest: NemotronManifest, initialBudgets?: Record<string, number>) {
    this.manifest = manifest;
    for (const [slug, config] of Object.entries(manifest.tenants)) {
      this.ledger.set(slug, {
        budgetRemaining: initialBudgets?.[slug] ?? config.maxTokensPerRequest * 100,
        hourlyWindow: '',
        requestsThisHour: 0,
      });
    }
  }

  tenantConfig(slug: string): NemotronManifest['tenants'][string] {
    const config = this.manifest.tenants[slug];
    if (!config) throw new Error('TOKEN_BUDGET_ERROR: tenant sem config Nemotron: ' + slug);
    return config;
  }

  remainingBudget(slug: string): number {
    return this.ledger.get(slug)?.budgetRemaining ?? 0;
  }

  assertCanSpend(slug: string, estimatedTokens: number, nowIso: string): void {
    const entry = this.ledger.get(slug);
    if (!entry) throw new TokenBudgetExhaustedError(slug);
    const window = hourWindowOf(nowIso);
    if (entry.hourlyWindow !== window) {
      entry.hourlyWindow = window;
      entry.requestsThisHour = 0;
    }
    const limitPerHour = parseRateLimitPerHour(this.tenantConfig(slug).rateLimit);
    if (entry.requestsThisHour >= limitPerHour) {
      throw new RateLimitExceededError(slug, limitPerHour);
    }
    if (estimatedTokens > entry.budgetRemaining) {
      throw new TokenBudgetExhaustedError(slug);
    }
  }

  recordSpend(slug: string, tokens: number, nowIso: string): void {
    const entry = this.ledger.get(slug);
    if (!entry) throw new TokenBudgetExhaustedError(slug);
    entry.budgetRemaining = Math.max(0, entry.budgetRemaining - tokens);
    const window = hourWindowOf(nowIso);
    if (entry.hourlyWindow !== window) {
      entry.hourlyWindow = window;
      entry.requestsThisHour = 0;
    }
    entry.requestsThisHour += 1;
  }
}

/**
 * Middleware de resolucao White-Label / Multi-Tenant.
 *
 * Resolve o tenant a partir do host (dominio customizado *.dominio-cliente.com.br
 * ou subdominio da plataforma), injeta o tema (CSS variables) e bloqueia
 * acesso nao homologado. Framework-agnostic: adaptador Next.js pronto para
 * uso em /app/[tenant]/layout.tsx e middleware.ts.
 */

import { TenantNotFoundError } from '../registry/tenant-registry';
import { TenantRegistry } from '../registry/tenant-registry';
import { TenantConfig, TenantContext } from '../registry/types';

export interface ResolvedTenantRequest {
  host: string | null;
  pathTenantSlug?: string;
}

export class TenantResolutionError extends Error {
  readonly host: string | null;
  constructor(host: string | null) {
    super('TENANT_RESOLUTION_ERROR: nenhum tenant resolve para host ' + (host ?? '(null)'));
    this.name = 'TenantResolutionError';
    this.host = host;
  }
}

export interface ResolvedRequest {
  tenant: TenantConfig;
  context: TenantContext;
  resolvedVia: 'PATH' | 'HOST';
}

export function resolveTenantRequest(
  registry: TenantRegistry,
  request: ResolvedTenantRequest,
  nowIso: string = new Date().toISOString(),
): ResolvedRequest {
  if (request.pathTenantSlug) {
    const tenant = registry.tryGet(request.pathTenantSlug);
    if (tenant) {
      return { tenant, context: registry.resolveContext(tenant.slug, nowIso), resolvedVia: 'PATH' };
    }
  }
  if (request.host) {
    try {
      const tenant = registry.resolveByDomain(request.host);
      return { tenant, context: registry.resolveContext(tenant.slug, nowIso), resolvedVia: 'HOST' };
    } catch (err) {
      if (!(err instanceof TenantNotFoundError)) throw err;
    }
  }
  throw new TenantResolutionError(request.host);
}

export function assertHomologated(request: ResolvedRequest): void {
  if (request.tenant.status !== 'homologated') {
    throw new Error(
      'TENANT_NOT_HOMOLOGATED: ' + request.tenant.slug + ' opera em modo sandbox (SIMULATION READY)',
    );
  }
}

/**
 * Adaptador Next.js (edge/middleware): retorna headers de resposta com o tema
 * white-label e o tenant resolvido. Exemplo de uso em middleware.ts:
 *
 *   const registry = new TenantRegistry();
 *   export function middleware(req: NextRequest) {
 *     return nextTenantMiddlewareResponse(registry, { host: req.headers.get('host'), pathTenantSlug: req.params?.tenant });
 *   }
 */
export function nextTenantMiddlewareResponse(
  registry: TenantRegistry,
  request: ResolvedTenantRequest,
  nowIso: string = new Date().toISOString(),
): {
  status: number;
  headers: Record<string, string>;
  body: { tenant: string; theme: Readonly<Record<string, string>> };
} {
  try {
    const resolved = resolveTenantRequest(registry, request, nowIso);
    const headers: Record<string, string> = {
      'x-lowdataesc-tenant': resolved.tenant.slug,
      'x-lowdataesc-resolved-via': resolved.resolvedVia,
      'x-lowdataesc-mode': resolved.tenant.status.toUpperCase(),
    };
    for (const [cssVar, value] of Object.entries(resolved.context.themeCssVariables)) {
      headers['x-wl-' + cssVar.slice(5)] = value;
    }
    return {
      status: 200,
      headers,
      body: { tenant: resolved.tenant.slug, theme: resolved.context.themeCssVariables },
    };
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return {
        status: 404,
        headers: {},
        body: { tenant: 'unknown', theme: {} },
      };
    }
    throw err;
  }
}

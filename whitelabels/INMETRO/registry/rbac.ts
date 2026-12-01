/**
 * RBAC granular do plano de controle INMETRO.
 *
 * 6 perfis obrigatórios com matriz de permissões transversal a todos os
 * módulos. A checagem é centralizada aqui: nenhum motor executa ação
 * protegida sem passar por `assertAllowed(tenant, role, permission)`.
 */

import { TenantConfig, TenantRole } from './types';

export type Permission =
  | 'regulatory:read'
  | 'regulatory:ingest'
  | 'complaint:create'
  | 'complaint:triage'
  | 'dossier:create'
  | 'dossier:export'
  | 'dpp:issue'
  | 'dpp:verify'
  | 'equivalence:assess'
  | 'tax:simulate'
  | 'tax:validate_seal'
  | 'fiscalizacao:inspect'
  | 'sandbox:prevalidate'
  | 'esg:publish'
  | 'esg:read'
  | 'tenant:admin';

export class RbacDeniedError extends Error {
  readonly tenantSlug: string;
  readonly role: TenantRole;
  readonly permission: Permission;
  constructor(tenantSlug: string, role: TenantRole, permission: Permission) {
    super('RBAC_DENIED: ' + role + ' nao possui ' + permission + ' no tenant ' + tenantSlug);
    this.name = 'RbacDeniedError';
    this.tenantSlug = tenantSlug;
    this.role = role;
    this.permission = permission;
  }
}

const ROLE_PERMISSIONS: Readonly<Record<TenantRole, readonly Permission[]>> = {
  ADMIN_TENANT: [
    'regulatory:read',
    'regulatory:ingest',
    'complaint:create',
    'complaint:triage',
    'dossier:create',
    'dossier:export',
    'dpp:issue',
    'dpp:verify',
    'equivalence:assess',
    'tax:simulate',
    'tax:validate_seal',
    'fiscalizacao:inspect',
    'sandbox:prevalidate',
    'esg:publish',
    'esg:read',
    'tenant:admin',
  ],
  REGULADOR_INMETRO_IPEM: [
    'regulatory:read',
    'regulatory:ingest',
    'complaint:triage',
    'dossier:create',
    'dossier:export',
    'dpp:verify',
    'equivalence:assess',
    'tax:validate_seal',
    'fiscalizacao:inspect',
    'sandbox:prevalidate',
    'esg:read',
  ],
  ANALISTA_DEFESA_COMERCIAL: [
    'regulatory:read',
    'regulatory:ingest',
    'complaint:create',
    'complaint:triage',
    'dossier:create',
    'dossier:export',
    'tax:simulate',
    'esg:read',
  ],
  EXPORTADOR_CORPORATIVO: [
    'regulatory:read',
    'complaint:create',
    'dpp:issue',
    'dpp:verify',
    'equivalence:assess',
    'tax:simulate',
    'tax:validate_seal',
    'sandbox:prevalidate',
    'esg:publish',
    'esg:read',
  ],
  AUDITOR_OAC: [
    'regulatory:read',
    'dpp:verify',
    'equivalence:assess',
    'esg:read',
  ],
  INVESTIDOR_READONLY: [
    'esg:read',
    'dpp:verify',
  ],
};

export function permissionsOf(role: TenantRole): readonly Permission[] {
  return ROLE_PERMISSIONS[role];
}

export function isAllowed(tenant: TenantConfig, role: TenantRole, permission: Permission): boolean {
  if (!tenant.allowedRoles.includes(role)) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function assertAllowed(
  tenant: TenantConfig,
  role: TenantRole,
  permission: Permission,
): void {
  if (!isAllowed(tenant, role, permission)) {
    throw new RbacDeniedError(tenant.slug, role, permission);
  }
}

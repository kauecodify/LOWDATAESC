/**
 * Tipos do Plano de Controle INMETRO (LOWDATAESC - TradeTech/RegTech/ESG).
 *
 * Fonte unica de verdade: whitelabels/INMETRO/config/tenants.manifest.json.
 * Todo o restante do sistema (rotas /app/[tenant]/..., RBAC, feature flags,
 * temas white-label, motores) resolve sua configuracao a partir daqui.
 */

export type PlatformModule =
  | 'INTELIGENCIA_REGULATORIA'
  | 'DEFESA_COMERCIAL_TBT'
  | 'DPP_EQUIVALENCIA'
  | 'COMPLIANCE_TRIBUTARIO_EC132'
  | 'VIGILANCIA_GREENWASHING'
  | 'GOVERNANCA_ESG_B3';

export type TenantRole =
  | 'ADMIN_TENANT'
  | 'REGULADOR_INMETRO_IPEM'
  | 'ANALISTA_DEFESA_COMERCIAL'
  | 'EXPORTADOR_CORPORATIVO'
  | 'AUDITOR_OAC'
  | 'INVESTIDOR_READONLY';

export type TenantStatus = 'sandbox' | 'homologated' | 'reserved';

export interface TenantTheme {
  primary: string;
  secondary: string;
  accent: string;
  background: string;
  surface: string;
  textOnPrimary: string;
  fontFamily: string;
  sealNaming: {
    sealPrefix: string;
    dppLabel: string;
    authorityName: string;
  };
  logoText: string;
}

export interface TenantConfig {
  slug: string;
  name: string;
  status: TenantStatus;
  actorProfile: 'REGULADOR' | 'ENTIDADE_CLASSE' | 'CORPORATIVO' | 'MERCADO_CAPITAIS';
  primaryDomain: string;
  customDomains: readonly string[];
  theme: TenantTheme;
  modules: readonly PlatformModule[];
  featureFlags: Readonly<Record<string, boolean>>;
  allowedRoles: readonly TenantRole[];
  dataResidency: 'BR' | 'BR_EU';
  webhookUrl: string;
  webhookSecretEnv: string;
}

export interface TenantsManifest {
  version: string;
  generatedAt: string;
  description: string;
  tenants: readonly TenantConfig[];
  platformDefaults: {
    hashAlgorithm: 'SHA-256';
    merkleAlgorithm: 'SHA-256';
    moneyUnit: 'CENTAVOS_BIGINT_STRING';
    ratesUnit: 'BPS_INTEGER';
    lowDataMode: true;
  };
}

export interface TenantContext {
  tenant: TenantConfig;
  resolvedAt: string;
  themeCssVariables: Readonly<Record<string, string>>;
  featureFlags: Readonly<Record<string, boolean>>;
  isFeatureEnabled(module: PlatformModule): boolean;
}

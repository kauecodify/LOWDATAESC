/**
 * Tematizacao white-label dinamica: converte o tema JSON do tenant
 * (config/tenants.manifest.json -> registry/tenant-registry.ts) em CSS
 * variables e tokens de UI. A alternancia de tema e instantanea: basta
 * trocar o TenantContext (ex.: preview comercial, seletor de perfil).
 */

import { TenantTheme } from '../registry/types';

export interface WlTokens {
  cssVariables: Readonly<Record<string, string>>;
  styleObject: Readonly<Record<string, string>>;
}

export function themeTokens(theme: TenantTheme): WlTokens {
  const cssVariables: Record<string, string> = {
    '--wl-primary': theme.primary,
    '--wl-secondary': theme.secondary,
    '--wl-accent': theme.accent,
    '--wl-background': theme.background,
    '--wl-surface': theme.surface,
    '--wl-text-on-primary': theme.textOnPrimary,
    '--wl-font-family': theme.fontFamily,
  };
  const styleObject: Record<string, string> = {
    background: theme.background,
    color: theme.primary,
    fontFamily: theme.fontFamily,
  };
  return { cssVariables, styleObject };
}

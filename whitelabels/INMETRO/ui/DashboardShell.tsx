'use client';

/**
 * Dashboard Unificado white-label (shell executivo).
 *
 * Renderiza os modulos do tenant (fonte: whitelabels/INMETRO/registry) com
 * tematizacao via CSS variables, seletor de perfil e preview dinamico
 * white-label (troca de tenant = troca de tema sem reload). Dados exibidos
 * sao apenas atestados/scores (Low-Data) - nunca payloads industriais.
 */

import { useMemo, useState } from 'react';
import { PlatformModule, TenantRole } from '../registry/types';
import { themeTokens } from './theme';
import { DashboardProfile, ProfileSelector } from './ProfileSelector';

export interface ModulePanelData {
  moduleId: PlatformModule;
  title: string;
  kpis: readonly { label: string; value: string; tone?: 'positive' | 'negative' | 'neutral' }[];
  detailHref: string;
}

export interface DashboardShellProps {
  tenantSlug: string;
  tenantName: string;
  role: TenantRole;
  sealLabel: string;
  modules: readonly PlatformModule[];
  panels: readonly ModulePanelData[];
  availableTenants: readonly { slug: string; name: string; themePreview: { primary: string; accent: string } }[];
  onTenantPreviewChange?: (slug: string) => void;
  activeProfileId?: DashboardProfile['profileId'];
  onProfileSelect?: (profile: DashboardProfile) => void;
}

const MODULE_ORDER: readonly PlatformModule[] = [
  'INTELIGENCIA_REGULATORIA',
  'DEFESA_COMERCIAL_TBT',
  'DPP_EQUIVALENCIA',
  'COMPLIANCE_TRIBUTARIO_EC132',
  'VIGILANCIA_GREENWASHING',
  'GOVERNANCA_ESG_B3',
];

export function DashboardShell(props: DashboardShellProps) {
  const [previewSlug, setPreviewSlug] = useState<string | null>(null);
  const tokens = useMemo(
    () =>
      themeTokens({
        primary: 'var(--wl-primary)',
        secondary: 'var(--wl-secondary)',
        accent: 'var(--wl-accent)',
        background: 'var(--wl-background)',
        surface: 'var(--wl-surface)',
        textOnPrimary: 'var(--wl-text-on-primary)',
        fontFamily: 'var(--wl-font-family)',
        sealNaming: { sealPrefix: props.sealLabel, dppLabel: props.sealLabel, authorityName: props.tenantName },
        logoText: props.tenantName,
      }),
    [props.sealLabel, props.tenantName],
  );
  const visibleModules = props.modules.filter((m) =>
    props.panels.some((p) => p.moduleId === m),
  );
  const ordered = MODULE_ORDER.filter((m) => visibleModules.includes(m));

  return (
    <div className="wl-dashboard" style={{ minHeight: '100vh' }}>
      <header className="wl-header" data-tenant={previewSlug ?? props.tenantSlug}>
        <div className="wl-brand">
          <span className="wl-logo">{props.tenantName}</span>
          <span className="wl-seal" title={props.sealLabel}>
            {props.sealLabel}
          </span>
        </div>
        <div className="wl-profile-slot">
          {props.onProfileSelect && props.activeProfileId && (
            <ProfileSelector activeProfileId={props.activeProfileId} onSelect={props.onProfileSelect} />
          )}
        </div>
        <div className="wl-role-badge" role="status">
          {props.role}
        </div>
      </header>

      <section className="wl-preview-bar" aria-label="Preview white-label">
        <span>Preview White-Label:</span>
        {props.availableTenants.map((t) => (
          <button
            key={t.slug}
            type="button"
            className={previewSlug === t.slug ? 'wl-preview-active' : 'wl-preview'}
            onClick={() => {
              setPreviewSlug(t.slug);
              props.onTenantPreviewChange?.(t.slug);
            }}
          >
            <span className="wl-dot" style={{ background: t.themePreview.primary }} />
            <span className="wl-dot" style={{ background: t.themePreview.accent }} />
            {t.name}
          </button>
        ))}
      </section>

      <main className="wl-grid">
        {ordered.map((moduleId) => {
          const panel = props.panels.find((p) => p.moduleId === moduleId);
          if (!panel) return null;
          return (
            <article key={moduleId} className="wl-panel" data-module={moduleId}>
              <h2>{panel.title}</h2>
              <dl className="wl-kpis">
                {panel.kpis.map((kpi) => (
                  <div
                    key={kpi.label}
                    className={kpi.tone ? 'wl-kpi wl-kpi-' + kpi.tone : 'wl-kpi'}
                  >
                    <dt>{kpi.label}</dt>
                    <dd>{kpi.value}</dd>
                  </div>
                ))}
              </dl>
              <a className="wl-panel-link" href={panel.detailHref}>
                Ver detalhes
              </a>
            </article>
          );
        })}
        {ordered.length === 0 && (
          <p className="wl-empty">Nenhum módulo contratado para este perfil/tenant.</p>
        )}
      </main>
    </div>
  );
}

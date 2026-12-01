'use client';

/**
 * Seletor de perfil do Dashboard Unificado (alternancia de visao):
 * Industria Exportadora / FIESP-DEREX / INMETRO-IPEM / B3-Investidor.
 * Muda o conjunto de modulos visiveis conforme o RBAC do perfil.
 */

import { PlatformModule } from '../registry/types';

export interface DashboardProfile {
  profileId: 'EXPORTADOR' | 'FIESP_DEREX' | 'REGULADOR' | 'INVESTIDOR';
  label: string;
  defaultTenantSlug: string;
  modules: readonly PlatformModule[];
}

export const DASHBOARD_PROFILES: readonly DashboardProfile[] = [
  {
    profileId: 'EXPORTADOR',
    label: 'Indústria Exportadora',
    defaultTenantSlug: 'corporate-b3',
    modules: [
      'INTELIGENCIA_REGULATORIA',
      'DPP_EQUIVALENCIA',
      'COMPLIANCE_TRIBUTARIO_EC132',
      'GOVERNANCA_ESG_B3',
    ],
  },
  {
    profileId: 'FIESP_DEREX',
    label: 'FIESP / DEREX',
    defaultTenantSlug: 'fiesp-derex',
    modules: ['INTELIGENCIA_REGULATORIA', 'DEFESA_COMERCIAL_TBT', 'DPP_EQUIVALENCIA', 'COMPLIANCE_TRIBUTARIO_EC132'],
  },
  {
    profileId: 'REGULADOR',
    label: 'INMETRO / IPEM-SP',
    defaultTenantSlug: 'inmetro-sgt3',
    modules: [
      'INTELIGENCIA_REGULATORIA',
      'DEFESA_COMERCIAL_TBT',
      'DPP_EQUIVALENCIA',
      'VIGILANCIA_GREENWASHING',
      'GOVERNANCA_ESG_B3',
    ],
  },
  {
    profileId: 'INVESTIDOR',
    label: 'B3 / Investidor',
    defaultTenantSlug: 'corporate-b3',
    modules: ['GOVERNANCA_ESG_B3'],
  },
];

export interface ProfileSelectorProps {
  activeProfileId: DashboardProfile['profileId'];
  onSelect: (profile: DashboardProfile) => void;
}

export function ProfileSelector({ activeProfileId, onSelect }: ProfileSelectorProps) {
  return (
    <div className="wl-profile-selector" role="tablist" aria-label="Perfil de acesso">
      {DASHBOARD_PROFILES.map((profile) => (
        <button
          key={profile.profileId}
          role="tab"
          aria-selected={profile.profileId === activeProfileId}
          className={profile.profileId === activeProfileId ? 'wl-tab wl-tab-active' : 'wl-tab'}
          onClick={() => onSelect(profile)}
          type="button"
        >
          {profile.label}
        </button>
      ))}
    </div>
  );
}

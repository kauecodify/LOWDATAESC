/**
 * Motor de Early Warning Regulatorio (Modulo 1).
 *
 * Cruza os codigos NCM/HS cadastrados pelo tenant com as notificacoes
 * ingeridas (OMC TBT / SGT-3 / UE) e prioriza alertas considerando:
 *  - overlap de tags de exigencia (rotulagem, pegada de carbono, etc.);
 *  - dias restantes ate o fim da consulta publica (janela OMC de 60 dias);
 *  - cadeia produtiva do NCM (dashboard executivo por setor).
 */

import { RegulatoryNotification, RequirementTag } from './connectors';

export type SupplyChain =
  | 'QUIMICA'
  | 'PLASTICOS'
  | 'PAPEL_CELULOSE'
  | 'METAIS_SIDERURGIA'
  | 'TEXTIL'
  | 'AGRONEGOCIO'
  | 'BIOCOMBUSTIVEIS'
  | 'OUTROS';

export interface NcmRegistration {
  tenantSlug: string;
  ncmCode: string;
  hsHeading: string;
  productDescription: string;
  supplyChain: SupplyChain;
  exportVolumeBrlCentsPerYear: string;
}

export type AlertSeverity = 'CRITICO' | 'ALTO' | 'MEDIO';

export interface RegulatoryAlert {
  alertId: string;
  tenantSlug: string;
  ncmCode: string;
  supplyChain: SupplyChain;
  notificationId: string;
  source: RegulatoryNotification['source'];
  officialRef: string;
  matchedTags: readonly RequirementTag[];
  daysToDeadline: number;
  severity: AlertSeverity;
  message: string;
}

export function hsHeadingOf(ncmCode: string): string {
  const digits = ncmCode.replace(/\D/g, '');
  return 'HS' + digits.slice(0, 4);
}

export function daysUntil(deadlineIso: string, nowIso: string): number {
  return Math.ceil((new Date(deadlineIso).getTime() - new Date(nowIso).getTime()) / 86_400_000);
}

function severityOf(daysToDeadline: number, matchedTags: number): AlertSeverity {
  if (daysToDeadline <= 15 || matchedTags >= 3) return 'CRITICO';
  if (daysToDeadline <= 30) return 'ALTO';
  return 'MEDIO';
}

export class EarlyWarningEngine {
  generateAlerts(
    tenantSlug: string,
    ncms: readonly NcmRegistration[],
    notifications: readonly RegulatoryNotification[],
    nowIso: string,
  ): readonly RegulatoryAlert[] {
    const alerts: RegulatoryAlert[] = [];
    for (const ncm of ncms) {
      const heading = hsHeadingOf(ncm.ncmCode);
      for (const notification of notifications) {
        if (!notification.hsHeadings.includes(heading)) continue;
        const matchedTags = notification.requirementTags;
        const days = daysUntil(notification.consultationDeadline, nowIso);
        if (days < 0) continue;
        alerts.push({
          alertId: 'ALERT-' + notification.notificationId + '-' + ncm.ncmCode,
          tenantSlug,
          ncmCode: ncm.ncmCode,
          supplyChain: ncm.supplyChain,
          notificationId: notification.notificationId,
          source: notification.source,
          officialRef: notification.officialRef,
          matchedTags,
          daysToDeadline: days,
          severity: severityOf(days, matchedTags.length),
          message:
            'NCM ' +
            ncm.ncmCode +
            ' (' +
            ncm.productDescription +
            ') afetado por ' +
            notification.officialRef +
            ' [' +
            matchedTags.join(', ') +
            '] - ' +
            days +
            ' dias para o fim da consulta publica (' +
            notification.source +
            ').',
        });
      }
    }
    const rank: Record<AlertSeverity, number> = { CRITICO: 0, ALTO: 1, MEDIO: 2 };
    return alerts.sort(
      (a, b) => rank[a.severity] - rank[b.severity] || a.daysToDeadline - b.daysToDeadline,
    );
  }

  /**
   * Visao executiva por cadeia produtiva (dashboard trimestral/tempo real).
   */
  supplyChainStatus(
    alerts: readonly RegulatoryAlert[],
    ncms: readonly NcmRegistration[],
  ): readonly {
    supplyChain: SupplyChain;
    ncmCount: number;
    alertCount: number;
    criticalCount: number;
    nearestDeadlineDays: number | null;
  }[] {
    const chains = [...new Set(ncms.map((n) => n.supplyChain))];
    return chains
      .map((chain) => {
        const chainAlerts = alerts.filter((a) => a.supplyChain === chain);
        const deadlines = chainAlerts.map((a) => a.daysToDeadline);
        return {
          supplyChain: chain,
          ncmCount: ncms.filter((n) => n.supplyChain === chain).length,
          alertCount: chainAlerts.length,
          criticalCount: chainAlerts.filter((a) => a.severity === 'CRITICO').length,
          nearestDeadlineDays: deadlines.length ? Math.min(...deadlines) : null,
        };
      })
      .sort((a, b) => b.criticalCount - a.criticalCount || b.alertCount - a.alertCount);
  }
}

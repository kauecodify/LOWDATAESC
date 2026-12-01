'use client';

/**
 * Matriz de risco regulatório (Módulo 1): alertas early-warning priorizados
 * com prazo de consulta pública da OMC. Exportável (CSV/JSON/PDF) via props.
 */

import { RegulatoryAlert } from '../integrations/early-warning';

export interface RegulatoryAlertsTableProps {
  alerts: readonly RegulatoryAlert[];
  onExport?: (format: 'CSV' | 'JSON' | 'PDF') => void;
  onSelectAlert?: (alertId: string) => void;
}

const SEVERITY_CLASS: Record<RegulatoryAlert['severity'], string> = {
  CRITICO: 'wl-sev-critical',
  ALTO: 'wl-sev-high',
  MEDIO: 'wl-sev-medium',
};

export function RegulatoryAlertsTable({ alerts, onExport, onSelectAlert }: RegulatoryAlertsTableProps) {
  return (
    <section className="wl-alerts" aria-label="Alertas regulatórios">
      <header className="wl-alerts-header">
        <h3>Matriz de Risco Regulatório</h3>
        {onExport && (
          <div className="wl-export">
            {(['CSV', 'JSON', 'PDF'] as const).map((fmt) => (
              <button key={fmt} type="button" onClick={() => onExport(fmt)}>
                {fmt}
              </button>
            ))}
          </div>
        )}
      </header>
      <table className="wl-table">
        <thead>
          <tr>
            <th>Severidade</th>
            <th>NCM</th>
            <th>Fonte</th>
            <th>Ref. oficial</th>
            <th>Exigências</th>
            <th>Prazo (dias)</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((alert) => (
            <tr key={alert.alertId} className={SEVERITY_CLASS[alert.severity]}>
              <td>{alert.severity}</td>
              <td>{alert.ncmCode}</td>
              <td>{alert.source}</td>
              <td>{alert.officialRef}</td>
              <td>{alert.matchedTags.join(', ')}</td>
              <td className={alert.daysToDeadline <= 15 ? 'wl-deadline-critical' : undefined}>
                {alert.daysToDeadline}
              </td>
              <td>
                <button type="button" onClick={() => onSelectAlert?.(alert.alertId)}>
                  Abrir
                </button>
              </td>
            </tr>
          ))}
          {alerts.length === 0 && (
            <tr>
              <td colSpan={7}>Sem alertas no horizonte atual.</td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

import { useMemo } from 'react';
import { fmtBRL } from '../../lib/money';
import type { LedgerEvent } from '../../types/api';

const LEGS = [
  { key: 'liquidoCents', label: 'LIQUIDO', cls: 'bg-neon-cyan', text: 'text-neon-cyan' },
  { key: 'retencaoCents', label: 'RETENCAO', cls: 'bg-neon-yellow', text: 'text-neon-yellow' },
  { key: 'escrowCents', label: 'ESCROW', cls: 'bg-neon-green', text: 'text-neon-green' },
  { key: 'taxCents', label: 'TAXA', cls: 'bg-amber', text: 'text-amber' }
] as const;

export function DistributionBar({ items }: { items: LedgerEvent[] }) {
  const totals = useMemo(() => {
    const acc: Record<string, number> = { liquidoCents: 0, retencaoCents: 0, escrowCents: 0, taxCents: 0 };
    for (const l of items) {
      for (const leg of LEGS) acc[leg.key] += l[leg.key];
    }
    return acc;
  }, [items]);

  const grand = Object.values(totals).reduce((s, v) => s + v, 0);

  return (
    <div>
      <div
        role="img"
        aria-label={'Distribuicao acumulada do ledger: ' + LEGS.map((l) => l.label + ' ' + fmtBRL(totals[l.key])).join(', ')}
        className="flex h-6 w-full overflow-hidden border border-grid bg-void transition-all duration-700"
      >
        {LEGS.map((leg) => {
          const pct = grand > 0 ? (totals[leg.key] / grand) * 100 : 0;
          return (
            <div
              key={leg.key}
              className={leg.cls + ' transition-all duration-700'}
              style={{ flexBasis: pct + '%' }}
              title={leg.label + ' ' + fmtBRL(totals[leg.key])}
            />
          );
        })}
      </div>
      <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {LEGS.map((leg) => (
          <li key={leg.key}>
            <span aria-hidden="true" className={'mr-1.5 inline-block h-2.5 w-2.5 ' + leg.cls} />
            <span className={'hud-label ' + leg.text}>{leg.label}</span>
            <br />
            <span className="hud-value text-xs text-primary">{fmtBRL(totals[leg.key])}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

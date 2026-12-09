import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { truncHash } from '../../lib/money';
import type { AuditEntry } from '../../types/api';

const ACTION_COLOR: Record<string, string> = {
  CREATE_DRAFT: 'text-neon-cyan',
  EDIT: 'text-neon-yellow',
  SUBMIT: 'text-neon-cyan',
  APPROVE: 'text-neon-green',
  PUBLISH: 'text-neon-green',
  REJECT: 'text-amber',
  DENY: 'text-neon-magenta'
};

export function AuditTimeline({ configId }: { configId?: string | null }) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEntries(await api.audit(configId ?? undefined));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [configId]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div aria-live="polite" className="max-h-[420px] overflow-y-auto">
      <button type="button" onClick={() => void load()} className="hud-label mb-2 text-neon-cyan">
        RECARREGAR
      </button>
      {error ? <p className="text-xs text-neon-magenta">{error}</p> : null}
      <ol className="flex flex-col gap-2">
        {entries.map((e) => (
          <li key={e.id} className="border-l-2 border-grid pl-3">
            <div className="flex items-center justify-between gap-2">
              <span className={'hud-label ' + (ACTION_COLOR[e.action] ?? 'text-primary')}>
                {e.action}
                {e.action === 'DENY' ? ' (BLOQUEADO)' : ''}
              </span>
              <span className="hud-value text-xs text-dim">{new Date(e.at).toLocaleTimeString('pt-BR')}</span>
            </div>
            <p className="hud-value text-xs text-dim">
              {e.actorId}
              {e.field ? ' / ' + e.field : ''}
              {e.fromValue !== null || e.toValue !== null ? ': ' + (e.fromValue ?? '-') + ' -> ' + (e.toValue ?? '-') : ''}
            </p>
            <p className="hud-value text-xs text-neon-cyan">{truncHash(e.hash, 6)}</p>
          </li>
        ))}
        {entries.length === 0 ? <li className="hud-label text-dim">Sem eventos de auditoria</li> : null}
      </ol>
    </div>
  );
}

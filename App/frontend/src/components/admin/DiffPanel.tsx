import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { fmtBp } from '../../lib/money';
import type { DiffResponse } from '../../types/api';

const KIND: Record<string, { cls: string; mark: string }> = {
  added: { cls: 'text-neon-green', mark: '+ ' },
  removed: { cls: 'text-neon-magenta', mark: '- ' },
  changed: { cls: 'text-neon-yellow', mark: '\u0394 ' }
};

export function DiffPanel({ configId }: { configId: string | null }) {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!configId) return;
    try {
      setDiff(await api.diff(configId));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [configId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="hud-label text-dim">{diff ? diff.fromVersion + ' -> ' + diff.toVersion : '-'}</span>
        <button type="button" onClick={() => void load()} disabled={!configId} className="hud-label text-neon-cyan disabled:opacity-40">
          RECARREGAR
        </button>
      </div>
      {error ? (
        <p className="text-xs text-neon-magenta">{error}</p>
      ) : !diff ? (
        <p className="hud-label text-dim">Sem diff disponivel</p>
      ) : diff.changes.length === 0 ? (
        <p className="hud-label text-neon-green">[OK] nenhuma alteracao vs versao publicada</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {diff.changes.map((c, i) => {
            const k = KIND[c.kind] ?? KIND.changed;
            return (
              <li key={i} className={'text-xs ' + k.cls}>
                <span aria-hidden="true" className="mr-1">
                  {k.mark}
                </span>
                {c.field}: {c.from} -&gt; {c.to} ({fmtBp(c.deltaBp)})
                <span className="sr-only"> {c.kind === 'added' ? 'adicionado' : c.kind === 'removed' ? 'removido' : 'alterado'}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

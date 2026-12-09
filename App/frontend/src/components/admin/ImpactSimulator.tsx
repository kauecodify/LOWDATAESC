import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { fmtBRL, parseBRL } from '../../lib/money';
import type { SplitConfig, SimulateResponse } from '../../types/api';

interface Props {
  config: SplitConfig | null;
}

export function ImpactSimulator({ config }: Props) {
  const [valor, setValor] = useState('1.000.000,00');
  const [result, setResult] = useState<SimulateResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async () => {
    if (!config) return;
    try {
      setResult(await api.simulate(config.id, parseBRL(valor)));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [config, valor]);

  useEffect(() => {
    setResult(null);
  }, [config?.id]);

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="sim-valor" className="hud-label">
        Valor hipotetico (BRL)
      </label>
      <div className="flex gap-2">
        <input
          id="sim-valor"
          type="text"
          inputMode="decimal"
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          className="hud-value w-full border border-grid bg-void px-2 py-1 text-sm text-neon-yellow"
        />
        <button
          type="button"
          onClick={() => void run()}
          disabled={!config}
          className="hud-label border border-neon-cyan/60 px-3 py-1 text-neon-cyan disabled:opacity-40"
        >
          SIMULAR
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-neon-magenta">
          {error}
        </p>
      ) : null}
      {result ? (
        <div aria-live="polite">
          <table className="w-full text-left">
            <caption className="sr-only">Impacto simulado por deputado</caption>
            <thead>
              <tr className="hud-label border-b border-grid text-dim">
                <th scope="col" className="py-1 pr-2">
                  Deputado
                </th>
                <th scope="col" className="py-1 pr-2 text-right">
                  Valor
                </th>
                <th scope="col" className="py-1 text-right">
                  Delta vs publicado
                </th>
              </tr>
            </thead>
            <tbody>
              {result.porDeputado.map((p) => (
                <tr key={p.deputadoId} className="border-b border-grid/50">
                  <td className="py-1 pr-2 text-xs text-primary">{p.deputadoId.slice(0, 8)}</td>
                  <td className="hud-value py-1 pr-2 text-right text-xs text-neon-yellow">{fmtBRL(p.valorCents)}</td>
                  <td
                    className={
                      'hud-value py-1 text-right text-xs ' + (p.deltaCents > 0 ? 'text-neon-green' : p.deltaCents < 0 ? 'text-neon-magenta' : 'text-dim')
                    }
                  >
                    {p.deltaCents > 0 ? '+' : ''}
                    {fmtBRL(p.deltaCents)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="hud-label text-dim">{config ? 'Defina o valor e clique em SIMULAR' : 'Crie um rascunho para simular'}</p>
      )}
    </div>
  );
}

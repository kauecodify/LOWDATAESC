import { useEffect, useRef, useState } from 'react';
import { fmtBRL } from '../../lib/money';
import type { Deputado } from '../../types/api';
import { StatusLed } from '../hud/StatusLed';

interface Props {
  data: Deputado[];
  selected: Set<string>;
  onToggle: (id: string) => void;
}

export function DeputadosTable({ data, selected, onToggle }: Props) {
  const [flash, setFlash] = useState<Record<string, boolean>>({});
  const prev = useRef<Record<string, number>>({});

  useEffect(() => {
    const next: Record<string, boolean> = {};
    for (const d of data) {
      if (prev.current[d.id] !== undefined && prev.current[d.id] !== d.saldoCents) next[d.id] = true;
      prev.current[d.id] = d.saldoCents;
    }
    if (Object.keys(next).length > 0) {
      setFlash(next);
      const t = setTimeout(() => setFlash({}), 900);
      return () => clearTimeout(t);
    }
  }, [data]);

  return (
    <div className="overflow-y-auto max-h-[420px]">
      <table className="w-full text-left">
        <caption className="sr-only">Deputados com saldo e status de auditoria</caption>
        <thead>
          <tr className="hud-label border-b border-grid text-dim">
            <th scope="col" className="py-1 pr-2">
              Sel
            </th>
            <th scope="col" className="py-1 pr-2">
              Deputado
            </th>
            <th scope="col" className="py-1 pr-2 text-right">
              Saldo
            </th>
            <th scope="col" className="py-1 text-right">
              Auditoria
            </th>
          </tr>
        </thead>
        <tbody>
          {data.map((d) => (
            <tr key={d.id} className={'border-b border-grid/50 ' + (flash[d.id] ? 'bg-neon-green/10' : '')}>
              <td className="py-1.5 pr-2">
                <input
                  type="checkbox"
                  checked={selected.has(d.id)}
                  onChange={() => onToggle(d.id)}
                  aria-label={'Selecionar ' + d.nome}
                  className="h-3.5 w-3.5 cursor-pointer accent-[#00F0FF]"
                />
              </td>
              <td className="py-1.5 pr-2">
                <span className="text-primary">{d.nome}</span>
                <br />
                <span className="hud-label text-dim">
                  {d.partido} &middot; {d.uf}
                </span>
              </td>
              <td className="hud-value py-1.5 pr-2 text-right text-neon-yellow">{fmtBRL(d.saldoCents)}</td>
              <td className="py-1.5 text-right">
                <StatusLed status={d.auditStatus} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

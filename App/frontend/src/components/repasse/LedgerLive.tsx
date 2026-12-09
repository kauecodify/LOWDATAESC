import { fmtBRL, truncHash } from '../../lib/money';
import { GlitchText } from '../hud/GlitchText';
import { StatusLed } from '../hud/StatusLed';
import type { LedgerEvent } from '../../types/api';

export function LedgerLive({ items }: { items: LedgerEvent[] }) {
  return (
    <div aria-live="polite" className="overflow-y-auto max-h-[360px]">
      <table className="w-full text-left">
        <caption className="sr-only">Ledger de repasses em tempo real</caption>
        <thead>
          <tr className="hud-label border-b border-grid text-dim">
            <th scope="col" className="py-1 pr-2">
              Quando
            </th>
            <th scope="col" className="py-1 pr-2">
              Deputado
            </th>
            <th scope="col" className="py-1 pr-2 text-right">
              Liquido
            </th>
            <th scope="col" className="py-1 pr-2">
              Hash
            </th>
            <th scope="col" className="py-1 text-right">
              Status
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((l) => (
            <tr
              key={l.txId + '-' + l.deputadoId + '-' + l.id}
              className={
                'border-b border-grid/50 ' +
                (l.status === 'fail' ? 'glitch bg-neon-magenta/10' : l.id % 2 === 0 ? 'bg-elevated/40' : '')
              }
            >
              <td className="hud-value py-1.5 pr-2 text-xs text-dim">{new Date(l.createdAt).toLocaleTimeString('pt-BR')}</td>
              <td className="py-1.5 pr-2 text-primary">{l.deputadoNome}</td>
              <td className="hud-value py-1.5 pr-2 text-right text-neon-yellow">{fmtBRL(l.liquidoCents)}</td>
              <td className="hud-value py-1.5 pr-2 text-xs text-neon-cyan">{truncHash(l.hash)}</td>
              <td className="py-1.5 text-right">
                <GlitchText active={l.status === 'fail'}>
                  <StatusLed status={l.status} />
                </GlitchText>
              </td>
            </tr>
          ))}
          {items.length === 0 ? (
            <tr>
              <td colSpan={5} className="hud-label py-6 text-center text-dim">
                Aguardando eventos...
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

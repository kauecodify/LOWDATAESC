import { parseBRL } from '../../lib/money';
import { GlitchText } from '../hud/GlitchText';
import { NeonButton } from '../hud/NeonButton';

const SPLIT_DEFAULT = [
  { label: '75% liquido', bp: 7500, color: 'text-neon-cyan' },
  { label: '17% retencao', bp: 1700, color: 'text-neon-yellow' },
  { label: '7.5% escrow', bp: 750, color: 'text-neon-green' },
  { label: '0.5% taxa', bp: 50, color: 'text-amber' }
];

export type SplitMode = 'equal' | 'percentual' | 'custom';

interface Props {
  valor: string;
  setValor: (v: string) => void;
  mode: SplitMode;
  setMode: (m: SplitMode) => void;
  selectedCount: number;
  executing: boolean;
  error: string | null;
  onExecute: () => void;
}

export function SplitEngine({ valor, setValor, mode, setMode, selectedCount, executing, error, onExecute }: Props) {
  const cents = parseBRL(valor);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <label htmlFor="valor-total" className="hud-label mb-1 block">
          Valor total do repasse (BRL)
        </label>
        <input
          id="valor-total"
          type="text"
          inputMode="decimal"
          value={valor}
          onChange={(e) => setValor(e.target.value)}
          className="hud-value w-full border border-neon-yellow/50 bg-void px-3 py-2 text-2xl text-neon-yellow focus:border-neon-yellow focus:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan"
          aria-describedby="valor-centavos"
        />
        <p id="valor-centavos" className="hud-value mt-1 text-xs text-dim">
          = {cents.toLocaleString('pt-BR')} centavos
        </p>
      </div>

      <fieldset>
        <legend className="hud-label mb-1">Modo de divisao</legend>
        <div className="flex gap-2">
          {(['equal', 'percentual', 'custom'] as const).map((m) => (
            <label
              key={m}
              className={
                'hud-label cursor-pointer border px-3 py-1 ' +
                (mode === m ? 'border-neon-cyan text-neon-cyan' : 'border-grid text-dim')
              }
            >
              <input
                type="radio"
                name="split-mode"
                value={m}
                checked={mode === m}
                onChange={() => setMode(m)}
                className="sr-only"
              />
              {m.toUpperCase()}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <p className="hud-label mb-1">Split default por perna</p>
        <ul className="flex flex-wrap gap-2">
          {SPLIT_DEFAULT.map((s) => (
            <li key={s.label} className={'hud-label border border-grid bg-elevated px-2 py-1 ' + s.color}>
              {s.label}
            </li>
          ))}
        </ul>
      </div>

      <div className="flex items-center gap-3">
        <NeonButton variant="primary" onClick={onExecute} disabled={executing || cents <= 0 || selectedCount === 0}>
          <GlitchText active={executing}>{executing ? 'EXECUTANDO...' : '\u25B2 EXECUTAR REPASSE'}</GlitchText>
        </NeonButton>
        <span className="hud-label text-dim">{selectedCount} deputado(s) selecionado(s)</span>
      </div>

      {error ? (
        <p role="alert" className="glitch border border-neon-magenta bg-neon-magenta/10 px-3 py-2 text-xs text-neon-magenta">
          {error}
        </p>
      ) : null}
    </div>
  );
}

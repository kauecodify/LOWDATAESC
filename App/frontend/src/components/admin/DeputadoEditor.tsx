import { fmtBp } from '../../lib/money';
import type { DeputadoSplit } from '../../types/api';
import { CarteiraEditor } from './CarteiraEditor';

const CART_SWATCH: Record<string, string> = {
  LIQUIDA: 'bg-neon-cyan',
  RETENCAO: 'bg-neon-yellow',
  ESCROW: 'bg-neon-green',
  FUNDO_PARTIDARIO: 'bg-amber',
  TAXA: 'bg-neon-magenta',
  CUSTOM: 'bg-dim'
};

interface Props {
  data: DeputadoSplit;
  nome: string;
  readOnly: boolean;
  selfLock: boolean;
  onBp: (bp: number) => void;
  onCarteira: (tipo: string, bp: number) => void;
}

export function DeputadoEditor({ data, nome, readOnly, selfLock, onBp, onCarteira }: Props) {
  const carteiraSum = data.carteiras.reduce((s, c) => s + c.percentualBp, 0);
  const carteiraOk = carteiraSum === data.percentualBp;
  return (
    <article className="border border-grid bg-elevated/60 p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-sm text-primary">{nome}</span>
        <span className="hud-value text-xs text-dim">carteiras: {fmtBp(carteiraSum)}</span>
      </div>
      <div className="flex items-center gap-3">
        <input
          type="range"
          min={0}
          max={10000}
          step={1}
          value={data.percentualBp}
          disabled={readOnly || selfLock}
          onChange={(e) => onBp(Number(e.target.value))}
          aria-label={'Percentual de ' + nome}
          className="h-1.5 flex-1 accent-[#FCEE0A]"
        />
        <input
          type="number"
          min={0}
          max={10000}
          value={data.percentualBp}
          disabled={readOnly || selfLock}
          onChange={(e) => onBp(Math.max(0, Math.min(10000, Number(e.target.value))))}
          aria-label={'Percentual em basis points de ' + nome}
          className="hud-value w-20 border border-neon-yellow/40 bg-void px-2 py-1 text-right text-xs text-neon-yellow"
        />
        <span className="hud-value w-14 text-right text-xs text-primary">{fmtBp(data.percentualBp)}</span>
      </div>
      {selfLock ? (
        <p className="hud-label mt-1 text-amber">[LOCK] edicao do proprio percentual exige 2a assinatura</p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {data.carteiras.map((c) => (
          <CarteiraEditor
            key={c.tipo}
            tipo={c.tipo}
            swatch={CART_SWATCH[c.tipo] ?? 'bg-dim'}
            percentualBp={c.percentualBp}
            minBp={c.minBp}
            readOnly={readOnly}
            onChange={(bp) => onCarteira(c.tipo, bp)}
          />
        ))}
      </div>
      {!carteiraOk ? (
        <p className="hud-label mt-2 text-neon-magenta">[FAIL] soma das carteiras != percentual do deputado</p>
      ) : null}
    </article>
  );
}

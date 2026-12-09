import { fmtBp } from '../../lib/money';

interface Props {
  tipo: string;
  swatch: string;
  percentualBp: number;
  minBp: number;
  readOnly: boolean;
  onChange: (bp: number) => void;
}

export function CarteiraEditor({ tipo, swatch, percentualBp, minBp, readOnly, onChange }: Props) {
  const locked = readOnly || (minBp > 0 && percentualBp <= minBp);
  return (
    <label className="flex items-center gap-1.5 border border-grid bg-void px-2 py-1">
      <span aria-hidden="true" className={'inline-block h-2.5 w-2.5 ' + swatch} />
      <span className="hud-label text-dim">{tipo}</span>
      <input
        type="number"
        min={minBp}
        max={10000}
        value={percentualBp}
        disabled={locked}
        onChange={(e) => onChange(Math.max(0, Math.min(10000, Number(e.target.value))))}
        aria-label={'Carteira ' + tipo + ' em basis points' + (minBp > 0 ? ', minimo ' + minBp : '')}
        className="hud-value w-16 border border-grid bg-panel px-1 py-0.5 text-right text-xs text-primary disabled:opacity-50"
      />
      <span className="hud-value text-xs text-dim">{fmtBp(percentualBp)}</span>
    </label>
  );
}

import { useEffect, useRef, useState } from 'react';
import { fmtBRL } from '../../lib/money';

export function ConsolidatedBalance({ total }: { total: number }) {
  const [display, setDisplay] = useState(total);
  const raf = useRef(0);

  useEffect(() => {
    const start = performance.now();
    const from = display;
    const dur = 600;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(Math.round(from + (total - from) * eased));
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [total]);

  return (
    <div className="text-center">
      <p className="hud-label mb-1">Saldo consolidado da casa</p>
      <p className="hud-value text-3xl text-neon-cyan [text-shadow:0_0_24px_rgba(0,240,255,.4)]" aria-live="polite">
        {fmtBRL(display)}
      </p>
      <p className="hud-label mt-1 text-dim">{total.toLocaleString('pt-BR')} centavos</p>
    </div>
  );
}

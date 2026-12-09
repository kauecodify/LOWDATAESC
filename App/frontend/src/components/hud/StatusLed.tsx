export type LedStatus = 'ok' | 'pending' | 'fail';

const LED: Record<LedStatus, { color: string; glyph: string; label: string }> = {
  ok: { color: 'text-neon-green', glyph: '[OK]', label: 'auditado' },
  pending: { color: 'text-amber', glyph: '[PEND]', label: 'pendente' },
  fail: { color: 'text-neon-magenta', glyph: '[FAIL]', label: 'falha' }
};

export function StatusLed({ status }: { status: LedStatus }) {
  const cfg = LED[status];
  return (
    <span className={'hud-label ' + cfg.color}>
      <span aria-hidden="true" className="mr-1">
        &#9679;
      </span>
      {cfg.glyph}
      <span className="sr-only"> {cfg.label}</span>
    </span>
  );
}

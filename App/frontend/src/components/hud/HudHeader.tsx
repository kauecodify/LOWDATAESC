import type { WsState } from '../../hooks/useWebSocket';

export interface TabDef {
  id: string;
  label: string;
}

interface Props {
  tabs: TabDef[];
  active: string;
  onChange: (id: string) => void;
  wsState: WsState;
}

export function HudHeader({ tabs, active, onChange, wsState }: Props) {
  const now = new Date();
  return (
    <header className="sticky top-0 z-40 border-b border-neon-cyan/30 bg-void/95 backdrop-blur">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-4 px-4 py-3">
        <h1 className="hud-title text-lg text-neon-yellow [text-shadow:0_0_18px_rgba(252,238,10,.4)]">
          <span aria-hidden="true">&#9668;</span> LOWDATAESC // SPLIT REPASSE <span aria-hidden="true">&#9658;</span>
        </h1>
        <nav aria-label="Paineis" className="flex gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => onChange(t.id)}
              aria-current={active === t.id ? 'page' : undefined}
              className={
                'hud-label px-3 py-1.5 border transition-colors ' +
                (active === t.id
                  ? 'border-neon-cyan text-neon-cyan shadow-glow-cyan bg-elevated'
                  : 'border-grid text-dim hover:text-primary hover:border-neon-cyan/50')
              }
            >
              <span aria-hidden="true">&#9656;</span> {t.label}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-4">
          <span className="hud-label flex items-center gap-2" role="status" aria-live="polite">
            <span
              aria-hidden="true"
              className={
                'inline-block h-2 w-2 rounded-full ' +
                (wsState === 'online' ? 'bg-neon-green shadow-[0_0_8px_rgba(57,255,20,.8)]' : wsState === 'reconnecting' ? 'bg-amber' : 'bg-neon-magenta')
              }
            />
            {wsState === 'online' ? '[ONLINE]' : wsState === 'reconnecting' ? '[RECON]' : '[OFFLINE]'}
          </span>
          <span className="hud-value text-xs text-dim">{now.toISOString().slice(0, 10)}</span>
        </div>
      </div>
    </header>
  );
}

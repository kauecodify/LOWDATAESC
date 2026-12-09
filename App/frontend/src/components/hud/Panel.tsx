import type { ReactNode } from 'react';

type Glow = 'cyan' | 'yellow' | 'magenta' | 'green' | 'none';

const GLOWS: Record<Glow, string> = {
  cyan: 'border-neon-cyan/40 shadow-glow-cyan',
  yellow: 'border-neon-yellow/40 shadow-glow-yellow',
  magenta: 'border-neon-magenta/50 shadow-glow-magenta',
  green: 'border-neon-green/40',
  none: 'border-grid'
};

interface Props {
  title?: string;
  glow?: Glow;
  children: ReactNode;
  className?: string;
}

export function Panel({ title, glow = 'none', children, className = '' }: Props) {
  return (
    <section className={'panel-clip bg-panel/90 p-4 ' + GLOWS[glow] + ' ' + className}>
      {title ? (
        <h2 className="hud-title mb-3 flex items-center gap-2 border-b border-grid pb-2 text-sm text-primary">
          <span aria-hidden="true" className="text-neon-cyan">
            &#9646;
          </span>
          {title}
        </h2>
      ) : null}
      {children}
    </section>
  );
}

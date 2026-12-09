import type { ReactNode } from 'react';

export function GlitchText({ active, children }: { active: boolean; children: ReactNode }) {
  return <span className={active ? 'glitch' : ''}>{children}</span>;
}

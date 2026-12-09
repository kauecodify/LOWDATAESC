import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'border-neon-yellow text-neon-yellow hover:bg-neon-yellow/10 shadow-glow-yellow',
  ghost: 'border-neon-cyan/60 text-neon-cyan hover:bg-neon-cyan/10',
  danger: 'border-neon-magenta text-neon-magenta hover:bg-neon-magenta/10'
};

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  children: ReactNode;
}

export function NeonButton({ variant = 'ghost', className = '', children, ...rest }: Props) {
  return (
    <button
      type="button"
      {...rest}
      className={
        'hud-label cursor-pointer border px-4 py-2 uppercase transition-all disabled:cursor-not-allowed disabled:opacity-40 ' +
        VARIANTS[variant] +
        ' ' +
        className
      }
    >
      {children}
    </button>
  );
}

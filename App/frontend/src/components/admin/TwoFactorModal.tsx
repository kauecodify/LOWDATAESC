import { useEffect, useRef, useState } from 'react';

interface Props {
  version: string;
  onConfirm: (totp: string) => Promise<void>;
  onCancel: () => void;
}

export function TwoFactorModal({ version, onConfirm, onCancel }: Props) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const confirm = async () => {
    if (!/^\d{6}$/.test(code)) {
      setError('Codigo deve ter 6 digitos');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(code);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={'Confirmacao 2FA para publicar versao ' + version}
      className="fixed inset-0 z-50 flex items-center justify-center bg-void/80"
    >
      <div className="panel-clip w-[360px] border border-neon-yellow/60 bg-panel p-6 shadow-glow-yellow">
        <h2 className="hud-title mb-1 text-sm text-neon-yellow">CONFIRMACAO 2FA</h2>
        <p className="hud-label mb-4 text-dim">
          Publicar versao {version} em producao. Informe o codigo TOTP (6 digitos).
        </p>
        <input
          ref={inputRef}
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void confirm();
            if (e.key === 'Escape') onCancel();
          }}
          disabled={busy}
          aria-label="Codigo TOTP"
          aria-describedby={error ? 'totp-error' : undefined}
          className="hud-value w-full border border-neon-yellow/50 bg-void px-3 py-2 text-center text-2xl tracking-[0.5em] text-neon-yellow"
        />
        {error ? (
          <p id="totp-error" role="alert" className="glitch mt-2 text-xs text-neon-magenta">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="hud-label border border-grid px-4 py-2 text-dim">
            CANCELAR
          </button>
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || code.length !== 6}
            className="hud-label border border-neon-yellow px-4 py-2 text-neon-yellow shadow-glow-yellow disabled:opacity-40"
          >
            CONFIRMAR
          </button>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { DeputadoSplit, SplitConfig } from '../types/api';

export function useSplitConfig() {
  const [current, setCurrent] = useState<SplitConfig | null>(null);
  const [draft, setDraft] = useState<SplitConfig | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reloadCurrent = useCallback(async () => {
    try {
      setCurrent(await api.currentConfig());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void reloadCurrent();
  }, [reloadCurrent]);

  const newDraft = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const d = await api.createDraft();
      setDraft(d);
      setDirty(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);

  const editBp = useCallback((deputadoId: string, percentualBp: number) => {
    setDraft((prev) =>
      prev
        ? { ...prev, deputados: prev.deputados.map((d) => (d.deputadoId === deputadoId ? { ...d, percentualBp } : d)) }
        : prev
    );
    setDirty(true);
  }, []);

  const editCarteira = useCallback((deputadoId: string, tipo: string, percentualBp: number) => {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            deputados: prev.deputados.map((d): DeputadoSplit => {
              if (d.deputadoId !== deputadoId) return d;
              const maxBp = d.percentualBp;
              const carteiras = d.carteiras.map((c) =>
                c.tipo === tipo ? { ...c, percentualBp: Math.min(percentualBp, maxBp) } : c
              );
              return { ...d, carteiras };
            })
          }
        : prev
    );
    setDirty(true);
  }, []);

  const save = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      let saved = draft;
      for (const d of draft.deputados) {
        saved = await api.patchDraft(draft.id, { deputadoId: d.deputadoId, percentualBp: d.percentualBp });
        for (const c of d.carteiras) {
          saved = await api.patchDraft(draft.id, {
            deputadoId: d.deputadoId,
            carteiraTipo: c.tipo,
            percentualBp: c.percentualBp
          });
        }
      }
      setDraft(saved);
      setDirty(false);
      return saved;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, [draft]);

  const submit = useCallback(async () => {
    if (!draft) return null;
    setBusy(true);
    setError(null);
    try {
      const s = await api.submitDraft(draft.id);
      setDraft(s);
      return s;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, [draft]);

  const approve = useCallback(async () => {
    if (!draft) return null;
    setBusy(true);
    setError(null);
    try {
      const s = await api.approveDraft(draft.id);
      setDraft(s);
      return s;
    } catch (e) {
      setError((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }, [draft]);

  const publish = useCallback(
    async (totp: string) => {
      if (!draft) return null;
      setBusy(true);
      setError(null);
      try {
        const s = await api.publishConfig(draft.id, totp);
        setDraft(null);
        await reloadCurrent();
        return s;
      } catch (e) {
        setError((e as Error).message);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [draft, reloadCurrent]
  );

  return { current, draft, dirty, error, busy, newDraft, editBp, editCarteira, save, submit, approve, publish, reloadCurrent };
}

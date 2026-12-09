import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { Deputado } from '../types/api';

export function useDeputados() {
  const [deputados, setDeputados] = useState<Deputado[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      setDeputados(await api.deputados());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const patchSaldo = useCallback((deputadoId: string, saldoCents: number) => {
    setDeputados((prev) =>
      prev.map((d) =>
        d.id === deputadoId ? { ...d, saldoCents, ultimoRepasse: { valorCents: saldoCents, at: new Date().toISOString() } } : d
      )
    );
  }, []);

  const markFail = useCallback((deputadoId: string) => {
    setDeputados((prev) => prev.map((d) => (d.id === deputadoId ? { ...d, auditStatus: 'fail' } : d)));
  }, []);

  return { deputados, loading, error, reload, patchSaldo, markFail };
}

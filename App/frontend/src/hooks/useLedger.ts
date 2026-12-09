import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { LedgerEvent } from '../types/api';

export function useLedger() {
  const [ledger, setLedger] = useState<LedgerEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      setLedger(await api.ledger(50));
    } catch {
      return;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const pushMany = useCallback((events: LedgerEvent[]) => {
    setLedger((prev) => [...events, ...prev].slice(0, 80));
  }, []);

  const setStatus = useCallback((txId: string, status: 'ok' | 'fail') => {
    setLedger((prev) => prev.map((l) => (l.txId === txId ? { ...l, status } : l)));
  }, []);

  return { ledger, loading, reload, pushMany, setStatus };
}

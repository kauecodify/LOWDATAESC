import { useCallback, useEffect, useState } from 'react';
import { AdminPanelPresidente } from '../components/admin/AdminPanelPresidente';
import { HudHeader } from '../components/hud/HudHeader';
import { RepasseHUD } from '../components/repasse/RepasseHUD';
import { useLedger } from '../hooks/useLedger';
import { useWebSocket, type WsState } from '../hooks/useWebSocket';
import { emitWsEvent, type WsEvent } from '../lib/ws-events';
import { readTabFromHash, writeTabToHash, type Tab } from './routes';

const WS_PROTOCOL = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

export function App() {
  const [tab, setTab] = useState<Tab>(readTabFromHash);
  const { reload: reloadLedger } = useLedger();

  const handleEvent = useCallback(
    (e: WsEvent) => {
      emitWsEvent(e);
      if (e.type === 'split_executed') void reloadLedger();
      if (e.type === 'read_only_entered' || e.type === 'read_only_exited') {
        window.dispatchEvent(new CustomEvent('lowdataesc:read-only', { detail: e.type === 'read_only_entered' }));
      }
    },
    [reloadLedger]
  );

  const { state } = useWebSocket<WsEvent>(
    WS_PROTOCOL + '//' + window.location.host + '/v2/ws',
    ['public', 'admin'],
    handleEvent,
    { onReconnect: () => void reloadLedger(), maxAttempts: 5 }
  );

  useEffect(() => {
    const onHash = () => setTab(readTabFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const changeTab = (id: string) => {
    const t = id === 'admin' ? 'admin' : 'repasse';
    setTab(t);
    writeTabToHash(t);
  };

  return (
    <div className="min-h-screen">
      <HudHeader
        tabs={[
          { id: 'repasse', label: 'Repasse' },
          { id: 'admin', label: 'Admin / Presidente' }
        ]}
        active={tab}
        onChange={changeTab}
        wsState={state as WsState}
      />
      <main className="mx-auto max-w-[1600px] px-4 py-4">{tab === 'admin' ? <AdminPanelPresidente /> : <RepasseHUD />}</main>
      <footer className="mx-auto max-w-[1600px] px-4 pb-6">
        <p className="hud-label text-muted">
          LOWDATAESC &middot; SPLIT REPASSE &middot; MATRIX 2077 &middot; aritmetica em centavos inteiros + basis points &middot; auditoria SHA-256 encadeada
        </p>
      </footer>
    </div>
  );
}

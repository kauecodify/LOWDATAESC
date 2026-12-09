import { useMemo, useState } from 'react';
import { useDeputados } from '../../hooks/useDeputados';
import { useLedger } from '../../hooks/useLedger';
import { useWsEvent } from '../../hooks/useWsEvent';
import { api } from '../../lib/api';
import { ledgerFromAllocation } from '../../lib/ws-events';
import { parseBRL } from '../../lib/money';
import type { SplitMode } from './SplitEngine';
import { ConsolidatedBalance } from './ConsolidatedBalance';
import { DeputadosTable } from './DeputadosTable';
import { DistributionBar } from './DistributionBar';
import { LedgerLive } from './LedgerLive';
import { SplitEngine } from './SplitEngine';
import { Panel } from '../hud/Panel';

export function RepasseHUD() {
  const { deputados, patchSaldo, markFail, reload } = useDeputados();
  const { ledger, pushMany, setStatus, reload: reloadLedger } = useLedger();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [valor, setValor] = useState('1.000.000,00');
  const [mode, setMode] = useState<SplitMode>('percentual');
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useWsEvent('balance_updated', (p) => patchSaldo(p.deputadoId, p.saldoCents));
  useWsEvent('audit_failed', (p) => {
    markFail(p.deputadoId);
    setStatus(p.txId, 'fail');
  });
  useWsEvent('split_executed', (p) => {
    const nomes = new Map(deputados.map((d) => [d.id, d.nome]));
    pushMany(p.allocations.map((a) => ledgerFromAllocation(a, p.txId, nomes.get(a.deputadoId) ?? a.deputadoId)));
    setTimeout(() => setStatus(p.txId, 'ok'), 1500);
  });

  const total = useMemo(() => deputados.reduce((s, d) => s + d.saldoCents, 0), [deputados]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const execute = async () => {
    setExecuting(true);
    setError(null);
    try {
      await api.splitExecute({ valorTotalCents: parseBRL(valor), deputadosIds: [...selected], splitMode: mode });
      await Promise.all([reload(), reloadLedger()]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[420px_1fr]">
      <div className="flex flex-col gap-4">
        <Panel title="DEPUTADOS" glow="cyan">
          <DeputadosTable data={deputados} selected={selected} onToggle={toggle} />
        </Panel>
        <Panel glow="green">
          <ConsolidatedBalance total={total} />
        </Panel>
      </div>
      <div className="flex flex-col gap-4">
        <Panel title="MOTOR DE SPLIT" glow="yellow">
          <SplitEngine
            valor={valor}
            setValor={setValor}
            mode={mode}
            setMode={setMode}
            selectedCount={selected.size}
            executing={executing}
            error={error}
            onExecute={() => void execute()}
          />
        </Panel>
        <Panel title="LEDGER EM TEMPO REAL">
          <LedgerLive items={ledger} />
        </Panel>
        <Panel title="DISTRIBUICAO ACUMULADA">
          <DistributionBar items={ledger} />
        </Panel>
      </div>
    </div>
  );
}

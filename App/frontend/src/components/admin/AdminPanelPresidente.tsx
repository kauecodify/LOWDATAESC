import { useMemo, useState } from 'react';
import { fmtBp } from '../../lib/money';
import { useReadOnlyFlag } from '../../hooks/useReadOnly';
import { useSplitConfig } from '../../hooks/useSplitConfig';
import { NeonButton } from '../hud/NeonButton';
import { Panel } from '../hud/Panel';
import { AuditTimeline } from './AuditTimeline';
import { DeputadoEditor } from './DeputadoEditor';
import { DiffPanel } from './DiffPanel';
import { ImpactSimulator } from './ImpactSimulator';
import { TwoFactorModal } from './TwoFactorModal';

const PRESIDENT_ACTOR_ID = 'presidente-001';

export function AdminPanelPresidente() {
  const cfg = useSplitConfig();
  const readOnly = useReadOnlyFlag();
  const [totpOpen, setTotpOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const { current, draft } = cfg;
  const totalBp = draft?.deputados.reduce((s, d) => s + d.percentualBp, 0) ?? 0;
  const totalOk = totalBp === 10000;

  const needsSecondSig = useMemo(() => {
    if (!draft) return false;
    return draft.deputados.some((d) => {
      const pub = current?.deputados.find((p) => p.deputadoId === d.deputadoId);
      if (!pub) return false;
      if (Math.abs(d.percentualBp - pub.percentualBp) > 500) return true;
      return d.deputadoId === PRESIDENT_ACTOR_ID && draft.selfEditedBp && d.percentualBp !== pub.percentualBp;
    });
  }, [draft, current]);

  const draftEditable = draft?.status === 'DRAFT';

  const act = async (fn: () => Promise<unknown>, msg: string) => {
    const r = await fn();
    if (r) setNotice(msg);
  };

  return (
    <div className="flex flex-col gap-4">
      {cfg.error ? (
        <p role="alert" className="border border-neon-magenta bg-neon-magenta/10 px-3 py-2 text-xs text-neon-magenta">
          {cfg.error}
        </p>
      ) : null}
      {readOnly ? (
        <p role="status" className="glitch border border-amber bg-amber/10 px-3 py-2 text-xs text-amber">
          [LOCK] READ_ONLY ativo: repasse em andamento. Edicoes bloqueadas.
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="border border-neon-green bg-neon-green/10 px-3 py-2 text-xs text-neon-green">
          [OK] {notice}
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[300px_1fr_340px]">
        <Panel title="DEPUTADOS NA CONFIG">
          {draft ? (
            <ul className="flex flex-col gap-1">
              {draft.deputados.map((d) => (
                <li key={d.deputadoId} className="flex justify-between text-xs">
                  <span className="text-primary">{d.deputadoId.slice(0, 8)}</span>
                  <span className="hud-value text-neon-yellow">{fmtBp(d.percentualBp)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hud-label text-dim">Nenhum rascunho ativo</p>
          )}
        </Panel>

        <Panel title={'DRAFT ' + (draft ? 'v' + draft.version + ' (' + draft.status + ')' : '-')} glow="yellow">
          <div className="overflow-y-auto max-h-[520px]">
            {draft && draftEditable ? (
              <div className="flex flex-col gap-3">
                {draft.deputados.map((d) => (
                  <DeputadoEditor
                    key={d.deputadoId}
                    data={d}
                    nome={d.deputadoId.slice(0, 8)}
                    readOnly={readOnly}
                    selfLock={d.deputadoId === PRESIDENT_ACTOR_ID && draft.selfEditedBp}
                    onBp={(bp) => cfg.editBp(d.deputadoId, bp)}
                    onCarteira={(tipo, bp) => cfg.editCarteira(d.deputadoId, tipo, bp)}
                  />
                ))}
              </div>
            ) : draft ? (
              <p className="hud-label text-amber">Rascunho em status {draft.status} - edicao bloqueada</p>
            ) : (
              <p className="hud-label text-dim">Crie um rascunho a partir da config publicada</p>
            )}
          </div>

          <div className="mt-3 border-t border-grid pt-3">
            <p
              role={totalOk ? 'status' : 'alert'}
              className={
                'hud-label mb-3 border px-3 py-2 ' +
                (totalOk ? 'border-neon-green text-neon-green' : 'border-neon-magenta text-neon-magenta')
              }
            >
              {totalOk ? '[OK] SOMA = 100.00%' : '[FAIL] SOMA = ' + fmtBp(totalBp) + ' (exige 100.00%)'}
            </p>
            {needsSecondSig ? (
              <p role="alert" className="hud-label mb-3 border border-amber px-3 py-2 text-amber">
                [PEND] variacao &plusmn;5 p.p. detectada - segunda assinatura obrigatoria
              </p>
            ) : null}

            <div className="flex flex-wrap gap-2">
              <NeonButton onClick={() => void act(cfg.newDraft, 'rascunho criado')} disabled={readOnly || cfg.busy}>
                NOVO RASCUNHO
              </NeonButton>
              <NeonButton
                onClick={() => void act(cfg.save, 'rascunho salvo')}
                disabled={!draft || !draftEditable || !totalOk || readOnly || cfg.busy || !cfg.dirty}
              >
                SALVAR RASCUNHO
              </NeonButton>
              <NeonButton
                variant="ghost"
                onClick={() => void act(cfg.submit, 'enviado para aprovacao (24h)')}
                disabled={!draft || draft.status !== 'DRAFT' || !totalOk || readOnly || cfg.busy}
              >
                ENVIAR APROVACAO
              </NeonButton>
              <NeonButton
                onClick={() => void act(cfg.approve, 'segunda assinatura registrada')}
                disabled={!draft || draft.status !== 'PENDING_APPROVAL' || cfg.busy}
              >
                APROVAR (2a ASSINATURA)
              </NeonButton>
              <NeonButton
                variant="primary"
                onClick={() => setTotpOpen(true)}
                disabled={!draft || draft.status !== 'PENDING_APPROVAL' || !totalOk || readOnly || cfg.busy}
              >
                PUBLICAR (2FA)
              </NeonButton>
            </div>
          </div>
        </Panel>

        <div className="flex flex-col gap-4">
          <Panel title="SIMULADOR DE IMPACTO">
            <ImpactSimulator config={draft} />
          </Panel>
          <Panel title="DIFF VS PUBLICADA">
            <DiffPanel configId={draft?.id ?? null} />
          </Panel>
          <Panel title="TRILHA DE AUDITORIA">
            <AuditTimeline configId={draft?.id} />
          </Panel>
        </div>
      </div>

      {totpOpen && draft ? (
        <TwoFactorModal
          version={draft.version}
          onConfirm={async (totp) => {
            await cfg.publish(totp);
            setTotpOpen(false);
            setNotice('versao publicada em producao');
          }}
          onCancel={() => setTotpOpen(false)}
        />
      ) : null}
    </div>
  );
}

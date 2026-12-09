import { InMemoryStore } from '../src/store/store';
import { AppService } from '../src/app/app-service';
import { SEED_DEPUTADOS, PRESIDENT_ACTOR_ID, COMITE_ACTOR_ID } from '../src/seed';
import { validateConfig, needsSecondSignature, diffConfigs, defaultCarteiras } from '../src/domain/policy';
import type { DeputadoSplit } from '../src/domain/types';
import { totpNow } from '../src/domain/totp';
import { check, checkEq, finish, throwsGuardrail } from './harness';

const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

function makeService(): { service: AppService; events: any[] } {
  const events: any[] = [];
  const store = new InMemoryStore();
  store.seedDeputados(SEED_DEPUTADOS);
  const service = new AppService({
    store,
    ws: { broadcast: (e) => events.push(e) },
    totpSecret: TOTP_SECRET,
    adminToken: null,
    presidentActorId: PRESIDENT_ACTOR_ID
  });
  return { service, events };
}

async function setDepBp(service: AppService, draftId: string, actorId: string, depId: string, bp: number): Promise<void> {
  await service.patchDraft(draftId, actorId, { deputadoId: depId, percentualBp: bp });
  for (const c of defaultCarteiras(bp)) {
    await service.patchDraft(draftId, actorId, { deputadoId: depId, carteiraTipo: c.tipo, carteiraPercentualBp: c.percentualBp });
  }
}

async function main(): Promise<void> {
  const { service, events } = makeService();
  const deps = SEED_DEPUTADOS;

  const draft = await service.createDraft(PRESIDENT_ACTOR_ID);
  checkEq('CREATE_DRAFT auditado', (await service.listAudit())[0].action, 'CREATE_DRAFT');
  check('rascunho inicial soma 10000 bp', draft.deputados.reduce((s, d) => s + d.percentualBp, 0) === 10000);

  await throwsGuardrail(() => service.submitDraft(draft.id + 'x', PRESIDENT_ACTOR_ID), 'NOT_FOUND');

  const n = draft.deputados.length;
  const even = Math.floor(10000 / n);
  for (let i = 0; i < n; i++) {
    const bp = i === 0 ? 10000 - even * (n - 1) : even;
    await setDepBp(service, draft.id, PRESIDENT_ACTOR_ID, draft.deputados[i].deputadoId, bp);
  }
  const afterDistrib = await service.getConfig(draft.id);
  checkEq('soma = 10000 bp apos distribuicao', afterDistrib!.deputados.reduce((s, d) => s + d.percentualBp, 0), 10000);
  check('soma(carteiras) = percentual por deputado', afterDistrib!.deputados.every((d) => d.carteiras.reduce((s, c) => s + c.percentualBp, 0) === d.percentualBp));

  const dep0 = afterDistrib!.deputados[0];
  const escrow = dep0.carteiras.find((c) => c.tipo === 'ESCROW')!;
  check('ESCROW presente com no minimo 50 bp', escrow.percentualBp >= 50);
  check('remover ESCROW negado (422)',
    await throwsGuardrail(() => service.patchDraft(draft.id, PRESIDENT_ACTOR_ID, { deputadoId: dep0.deputadoId, carteiraTipo: 'ESCROW', carteiraPercentualBp: 0 }), 'ESCROW_MINIMO'));
  check('RETENCAO abaixo do minimo negado',
    await throwsGuardrail(() => service.patchDraft(draft.id, PRESIDENT_ACTOR_ID, { deputadoId: dep0.deputadoId, carteiraTipo: 'RETENCAO', carteiraPercentualBp: 0 }), 'RETENCAO_MINIMA'));

  const audit = await service.listAudit(draft.id);
  check('tentativas negadas geram audit DENY', audit.some((a) => a.action === 'DENY'));
  check('audit encadeada: prev_hash do registro mais antigo = genesis', audit[audit.length - 1].prevHash === '0'.repeat(64));

  const presidenteDep = afterDistrib!.deputados[1];
  await service.patchDraft(draft.id, PRESIDENT_ACTOR_ID, { deputadoId: presidenteDep.deputadoId, percentualBp: presidenteDep.percentualBp + 5 });
  await service.patchDraft(draft.id, PRESIDENT_ACTOR_ID, { deputadoId: presidenteDep.deputadoId, percentualBp: presidenteDep.percentualBp });
  await setDepBp(service, draft.id, PRESIDENT_ACTOR_ID, presidenteDep.deputadoId, presidenteDep.percentualBp);
  const afterSelfEdit = await service.getConfig(draft.id);
  check('auto-edicao de percentual pelo presidente marca segunda assinatura', afterSelfEdit!.selfEditedBp === true);

  await service.submitDraft(draft.id, PRESIDENT_ACTOR_ID);
  checkEq('status PENDING_APPROVAL', (await service.getConfig(draft.id))!.status, 'PENDING_APPROVAL');
  check('publish sem TOTP negado',
    await throwsGuardrail(() => service.publishConfig(draft.id, PRESIDENT_ACTOR_ID, '000000'), 'TOTP_INVALIDO'));
  check('publish com TOTP porem sem segunda assinatura negado',
    await throwsGuardrail(() => service.publishConfig(draft.id, PRESIDENT_ACTOR_ID, totpNow(TOTP_SECRET)), 'SEGUNDA_ASSINATURA'));

  await service.approveDraft(draft.id, COMITE_ACTOR_ID);
  const published = await service.publishConfig(draft.id, PRESIDENT_ACTOR_ID, totpNow(TOTP_SECRET));
  checkEq('publicado com approve + TOTP', published.status, 'PUBLISHED');
  check('evento split_config_updated emitido', events.some((e: any) => e.type === 'split_config_updated'));

  const current = await service.currentConfig();
  checkEq('config publicada e a atual', current?.id, published.id);

  const draft2 = await service.createDraft(COMITE_ACTOR_ID);
  const target = draft2.deputados[2];
  const helper = draft2.deputados[3];
  const before = target.percentualBp;
  const beforeHelper = helper.percentualBp;
  await setDepBp(service, draft2.id, COMITE_ACTOR_ID, target.deputadoId, before + 600);
  await setDepBp(service, draft2.id, COMITE_ACTOR_ID, helper.deputadoId, beforeHelper - 600);
  const afterShift = await service.getConfig(draft2.id);
  checkEq('soma continua 10000 bp apos transferencia', afterShift!.deputados.reduce((s, d) => s + d.percentualBp, 0), 10000);
  check('+5 p.p. (60 bp) detectado exige segunda assinatura', needsSecondSignature(afterShift!, published) === true);
  await service.submitDraft(draft2.id, COMITE_ACTOR_ID);
  check('publish ±5 p.p. sem segunda assinatura negado',
    await throwsGuardrail(() => service.publishConfig(draft2.id, COMITE_ACTOR_ID, totpNow(TOTP_SECRET)), 'SEGUNDA_ASSINATURA'));

  check('rascunho bloqueado para edicao fora de DRAFT',
    await throwsGuardrail(() => service.patchDraft(draft2.id, COMITE_ACTOR_ID, { deputadoId: target.deputadoId, percentualBp: before }), 'STATUS_INVALID'));

  const draft3 = await service.createDraft(COMITE_ACTOR_ID);
  await service.submitDraft(draft3.id, COMITE_ACTOR_ID);
  check('publish dentro da tolerancia aprovado',
    (await service.publishConfig(draft3.id, COMITE_ACTOR_ID, totpNow(TOTP_SECRET))).status === 'PUBLISHED');

  const diff = await service.diffConfig(draft3.id);
  check('diff calculado', Array.isArray(diff.changes));

  const sim = await service.simulate(draft3.id, 1_000_000_00);
  checkEq('simulador: soma por deputado = total', sim.porDeputado.reduce((s, p) => s + p.valorCents, 0), 1_000_000_00);
  const carteiraSum = new Map<string, number>();
  for (const c of sim.porCarteira) carteiraSum.set(c.deputadoId, (carteiraSum.get(c.deputadoId) ?? 0) + c.valorCents);
  check('simulador: soma por carteira = valor do deputado', sim.porDeputado.every((p) => carteiraSum.get(p.deputadoId) === p.valorCents));

  const timeoutDraft = await service.createDraft(PRESIDENT_ACTOR_ID);
  await service.submitDraft(timeoutDraft.id, PRESIDENT_ACTOR_ID);
  const stored = await service.getConfig(timeoutDraft.id);
  stored!.submittedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  await service['store'].saveConfig(stored!);
  const rejected = await service.enforceApprovalTimeout();
  checkEq('timeout 24h rejeita PENDING_APPROVAL', rejected, 1);
  checkEq('status REJECTED apos timeout', (await service.getConfig(timeoutDraft.id))!.status, 'REJECTED');

  const tx = await service.executeSplitRequest({ valorTotalCents: 1_000_00, deputadosIds: [deps[0].id, deps[1].id], splitMode: 'equal' });
  checkEq('soma das alocacoes = valorTotalCents', tx.allocations.reduce((s, a) => s + a.brutoCents, 0), 1_000_00);
  check('pernas liquido+retencao+escrow+taxa = bruto', tx.allocations.every((a) => a.liquidoCents + a.retencaoCents + a.escrowCents + a.taxCents === a.brutoCents));
  checkEq('ledger events para o tx', tx.ledger.length, tx.allocations.length);
  check('ledger do tx marcado ok', tx.ledger.every((e) => e.status === 'ok'));
  check('evento split_executed emitido', events.some((e: any) => e.type === 'split_executed'));
  check('evento balance_updated emitido', events.some((e: any) => e.type === 'balance_updated'));
  check('read_only liberado apos tx', service.readOnly === false);
  check('hash por perna com 64 hex', tx.allocations.every((a) => /^[0-9a-f]{64}$/.test(a.hash)));

  validateConfig(afterDistrib!.deputados);
  const empty: DeputadoSplit[] = [];
  check('config vazia viola soma', ((): boolean => { try { validateConfig(empty); return false; } catch { return true; } })());

  const changed: DeputadoSplit[] = afterDistrib!.deputados.map((d, i) => (i === 0 ? { ...d, percentualBp: d.percentualBp + 100 } : d));
  const dc = diffConfigs(afterDistrib!, { ...afterDistrib!, deputados: changed });
  check('diff marca changed com deltaBp', dc.some((c) => c.kind === 'changed' && c.deltaBp === 100));

  check('defaultCarteiras(0) zera tudo', defaultCarteiras(0).every((c) => c.percentualBp === 0));

  finish('guardrails');
}

void main();

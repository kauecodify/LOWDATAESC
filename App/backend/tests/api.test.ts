import { WebSocket } from 'ws';
import { InMemoryStore } from '../src/store/store';
import { AppService } from '../src/app/app-service';
import { WsHub } from '../src/ws/ws-hub';
import { createHttpServer } from '../src/http/server';
import { SEED_DEPUTADOS, PRESIDENT_ACTOR_ID, COMITE_ACTOR_ID } from '../src/seed';
import { totpNow } from '../src/domain/totp';
import { check, checkEq, finish } from './harness';

const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';

async function main(): Promise<void> {
  const store = new InMemoryStore();
  store.seedDeputados(SEED_DEPUTADOS);
  const ws = new WsHub();
  const service = new AppService({ store, ws, totpSecret: TOTP_SECRET, adminToken: null, presidentActorId: PRESIDENT_ACTOR_ID });
  const server = createHttpServer({ service, ws, adminToken: null, staticDir: '' });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  const base = 'http://127.0.0.1:' + (typeof addr === 'object' && addr ? addr.port : 0);
  const wsUrl = base.replace('http', 'ws') + '/v2/ws';

  const deputados: any[] = (await (await fetch(base + '/v2/deputados')).json()) as any[];
  check('GET /v2/deputados retorna 12 deputados', deputados.length === 12);
  check('saldo em centavos inteiros', deputados.every((d) => Number.isInteger(d.saldoCents)));

  const ids = deputados.slice(0, 3).map((d) => d.id);
  const execRes = await fetch(base + '/v2/split/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ valorTotalCents: 999_99, deputadosIds: ids, splitMode: 'equal' })
  });
  checkEq('POST /split/execute status 200', execRes.status, 200);
  const exec: any = await execRes.json();
  check('soma das alocacoes = valorTotalCents', exec.allocations.reduce((s: number, a: any) => s + a.brutoCents, 0) === 999_99);
  check('hash por perna presente', exec.allocations.every((a: any) => typeof a.hash === 'string' && a.hash.length === 64));

  const badRes = await fetch(base + '/v2/split/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ valorTotalCents: 100, deputadosIds: [] })
  });
  checkEq('POST /split/execute sem deputados = 422', badRes.status, 422);

  const ledger: any[] = (await (await fetch(base + '/v2/ledger?limit=50')).json()) as any[];
  check('ledger contem eventos do tx', ledger.some((e) => e.txId === exec.txId && e.status === 'ok'));

  const draft: any = await (await fetch(base + '/v2/admin/split-config/draft', { method: 'POST' })).json();
  checkEq('POST draft 201', draft.status, 'DRAFT');

  const patchRes = await fetch(base + '/v2/admin/split-config/draft/' + draft.id, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-actor-id': COMITE_ACTOR_ID },
    body: JSON.stringify({ deputadoId: deputados[0].id, carteiraTipo: 'ESCROW', carteiraPercentualBp: 0 })
  });
  checkEq('PATCH removendo ESCROW = 422', patchRes.status, 422);
  const patchErr: any = await patchRes.json();
  checkEq('codigo do guardrail ESCROW_MINIMO', patchErr.error, 'ESCROW_MINIMO');

  const n = draft.deputados.length;
  const even = Math.floor(10000 / n);
  for (let i = 0; i < n; i++) {
    const bp = i === 0 ? 10000 - even * (n - 1) : even;
    await fetch(base + '/v2/admin/split-config/draft/' + draft.id, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deputadoId: draft.deputados[i].deputadoId, percentualBp: bp })
    });
    const carteiras: Record<string, number> = { LIQUIDA: 0, RETENCAO: 0, ESCROW: 0, TAXA: 0 };
    const escrowBp = Math.max(50, Math.round(bp * 0.075));
    const taxaBp = Math.min(Math.round(bp * 0.005), bp - escrowBp);
    const retencaoBp = Math.min(bp - escrowBp - taxaBp, Math.round(bp * 0.17));
    carteiras.ESCROW = escrowBp;
    carteiras.TAXA = taxaBp;
    carteiras.RETENCAO = retencaoBp;
    carteiras.LIQUIDA = bp - escrowBp - taxaBp - retencaoBp;
    for (const [tipo, bpCarteira] of Object.entries(carteiras)) {
      await fetch(base + '/v2/admin/split-config/draft/' + draft.id, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ deputadoId: draft.deputados[i].deputadoId, carteiraTipo: tipo, carteiraPercentualBp: bpCarteira })
      });
    }
  }

  await fetch(base + '/v2/admin/split-config/' + draft.id + '/submit', { method: 'POST' });

  const wsEvents: any[] = [];
  const client = new WebSocket(wsUrl);
  client.on('message', (data) => wsEvents.push(JSON.parse(String(data))));
  await new Promise((resolve) => client.on('open', resolve));
  client.send(JSON.stringify({ type: 'subscribe', channels: ['public', 'admin'] }));

  const noTotp = await fetch(base + '/v2/admin/split-config/' + draft.id + '/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ totp: '000000' })
  });
  checkEq('publish sem TOTP = 403', noTotp.status, 403);

  await fetch(base + '/v2/admin/split-config/' + draft.id + '/approve', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ approverId: COMITE_ACTOR_ID })
  });
  const pubRes = await fetch(base + '/v2/admin/split-config/' + draft.id + '/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ totp: totpNow(TOTP_SECRET) })
  });
  checkEq('publish com approve + TOTP = 200', pubRes.status, 200);
  const published: any = await pubRes.json();
  checkEq('status PUBLISHED', published.status, 'PUBLISHED');

  const sim: any = await (await fetch(base + '/v2/admin/split-config/' + draft.id + '/simulate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ valorTotalCents: 500_000_00 })
  })).json();
  check('simulacao soma = total', sim.porDeputado.reduce((s: number, p: any) => s + p.valorCents, 0) === 500_000_00);

  const diff: any = await (await fetch(base + '/v2/admin/split-config/' + draft.id + '/diff')).json();
  check('diff retorna versoes', typeof diff.fromVersion === 'string' && typeof diff.toVersion === 'string');

  const audit: any[] = (await (await fetch(base + '/v2/admin/split-audit?configId=' + draft.id)).json()) as any[];
  check('timeline de auditoria com hashes encadeados', audit.length > 0 && audit.every((a) => /^[0-9a-f]{64}$/.test(a.hash)));

  await new Promise((r) => setTimeout(r, 300));
  check('WS recebeu split_config_updated', wsEvents.some((e) => e.type === 'split_config_updated'));

  const exec2Res = await fetch(base + '/v2/split/execute', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ valorTotalCents: 100_00, deputadosIds: ids, splitMode: 'percentual' })
  });
  checkEq('segundo split com config publicada = 200', exec2Res.status, 200);
  const exec2: any = await exec2Res.json();
  check('soma = total com modo percentual', exec2.allocations.reduce((s: number, a: any) => s + a.brutoCents, 0) === 100_00);

  await new Promise((r) => setTimeout(r, 300));
  check('WS recebeu split_executed', wsEvents.some((e) => e.type === 'split_executed'));
  check('WS recebeu balance_updated', wsEvents.some((e) => e.type === 'balance_updated'));
  check('WS recebeu connection_state online', wsEvents.some((e) => e.type === 'connection_state'));

  const health: any = await (await fetch(base + '/v2/health')).json();
  checkEq('health ok', health.status, 'ok');

  client.close();
  server.close();
  finish('api');
}

void main();

import * as assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import {
  ComplianceInterceptor,
  EngineEvent,
  regrasPadrao
} from '../src/compliance-interceptor';

let passed = 0;
const failures: string[] = [];

function step(name: string, run: () => void): void {
  try {
    run();
    passed++;
    console.log('  [OK] ' + name);
  } catch (err) {
    failures.push(name + ' -> ' + (err instanceof Error ? err.message : String(err)));
    console.log('  [FALHA] ' + name);
  }
}

const FUNDO = 'FIDC-XYZ';
const ORIGINADOR_OK = '12.345.678/0001-99';
const ESCROW_FUNDO = 'ESCROW:FIDC-XYZ:CAPITAL';
const CONTA_OPERACIONAL_ORIGINADORA = 'AGENCIA:ORIGINADORA:OPERACIONAL';
const CONTA_DESTINO_APROVADA = 'ESCROW:FIDC-XYZ:LIQUIDACAO';

function novoInterceptor(): ComplianceInterceptor {
  return new ComplianceInterceptor(regrasPadrao(), {
    registradoraStatus: new Map<string, 'registrado' | 'disponivel' | 'nao_encontrado' | 'ja_cedido'>([
      ['ATIVO-OK-1', 'registrado'],
      ['ATIVO-OK-2', 'disponivel'],
      ['ATIVO-INEXISTENTE', 'nao_encontrado'],
      ['ATIVO-JA-CEDIDO', 'ja_cedido']
    ]),
    approvedDestinations: new Set<string>([CONTA_DESTINO_APROVADA])
  });
}

function eventoCessao(interceptor: ComplianceInterceptor, ativoId: string, cnpj: string, retencaoBps: number, dias: number): EngineEvent {
  interceptor.registerRetencao(cnpj, { retencaoBps, diasRetencao: dias, forma: 'COTA_SUBORDINADA' });
  return {
    eventId: 'EVT-' + randomUUID(),
    idempotencyKey: 'IDEM-' + randomUUID(),
    fundId: FUNDO,
    originadorCnpj: cnpj,
    type: 'CREDITO_CEDIDO',
    amountCents: 100_000_000_00,
    escrowAccount: ESCROW_FUNDO,
    ativoId,
    ocorreuEmMs: Date.now()
  };
}

console.log('=== LOWDATAESC governmentaudit - validacao E2E das travas de compliance (anti-Ponzi, retencao BCB, segregacao) ===');
console.log('');

console.log('FONTE DE VERDADE - regras machine-readable');

step('regras_circuit_breaker.json carregado com valores baseline (15% / 90 dias / falha max 1%)', () => {
  const rules = regrasPadrao();
  assert.strictEqual(rules.retention.minRetentionBps, 1500);
  assert.strictEqual(rules.retention.minHoldingDays, 90);
  assert.strictEqual(rules.retention.formaObrigatoria, 'COTA_SUBORDINADA');
  assert.strictEqual(rules.lastro.dueDiligence.falhaMaximaPct, 1.0);
  assert.strictEqual(rules.antiponzi.novosAportesParaRendimentoCents, 0);
});

console.log('');
console.log('CB2 - TRAVA DE LASTRO INEXISTENTE');

step('cessao com lastro nao_encontrado na registradora e rejeitada (Hard Stop)', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate(eventoCessao(interceptor, 'ATIVO-INEXISTENTE', ORIGINADOR_OK, 1500, 90));
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB2');
});

step('cessao com lastro ja_cedido e rejeitada (ativo nao pode entrar duas vezes)', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate(eventoCessao(interceptor, 'ATIVO-JA-CEDIDO', ORIGINADOR_OK, 1500, 90));
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB2');
});

step('due diligence com 2% de falha abre CB2 e devolve a carteira inteira ao originador', () => {
  const interceptor = novoInterceptor();
  const resultado = interceptor.submitDueDiligence({ totalAmostrados: 100, falhas: 2 });
  assert.strictEqual(resultado.blocked, true);
  assert.strictEqual(interceptor.breakerState('CB2'), 'OPEN');
});

step('due diligence com 0.5% de falha dentro do limite nao bloqueia', () => {
  const interceptor = novoInterceptor();
  const resultado = interceptor.submitDueDiligence({ totalAmostrados: 200, falhas: 1 });
  assert.strictEqual(resultado.blocked, false);
  assert.strictEqual(interceptor.breakerState('CB2'), 'CLOSED');
});

console.log('');
console.log('CB4 - TRAVA DE RETENCAO DE RISCO (BCB)');

step('cessao com retencao de 10% (abaixo do minimo 15%) e travada', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate(eventoCessao(interceptor, 'ATIVO-OK-1', ORIGINADOR_OK, 1000, 90));
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB4');
  assert.match(verdict.motivo, /1000bps/);
});

step('cessao com retencao de 15% mas prazo de 30 dias (< 90) e travada', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate(eventoCessao(interceptor, 'ATIVO-OK-1', ORIGINADOR_OK, 1500, 30));
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB4');
  assert.match(verdict.motivo, /prazo/);
});

step('cessao conforme (15% subordinada + 90 dias + lastro ok) e aprovada', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate(eventoCessao(interceptor, 'ATIVO-OK-1', ORIGINADOR_OK, 1500, 90));
  assert.strictEqual(verdict.approved, true);
  assert.strictEqual(verdict.breakerId, null);
  assert.match(verdict.trilhaHash, /^0x[0-9a-f]{64}$/);
});

console.log('');
console.log('CB3 - TRAVA DE MISTURA DE CAIXA (COMMINGLING)');

step('transferencia da conta do fundo para conta operacional da originadora e bloqueada', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate({
    eventId: 'EVT-' + randomUUID(),
    idempotencyKey: 'IDEM-' + randomUUID(),
    fundId: FUNDO,
    originadorCnpj: ORIGINADOR_OK,
    type: 'TRANSFERENCIA_ESCROW',
    amountCents: 500_000_00,
    escrowAccount: ESCROW_FUNDO,
    destinoConta: CONTA_OPERACIONAL_ORIGINADORA,
    ocorreuEmMs: Date.now()
  });
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB3');
  assert.strictEqual(interceptor.breakerState('CB3'), 'OPEN');
});

step('transferencia para destino aprovado da escrow passa', () => {
  const interceptor = novoInterceptor();
  const verdict = interceptor.validate({
    eventId: 'EVT-' + randomUUID(),
    idempotencyKey: 'IDEM-' + randomUUID(),
    fundId: FUNDO,
    originadorCnpj: ORIGINADOR_OK,
    type: 'TRANSFERENCIA_ESCROW',
    amountCents: 500_000_00,
    escrowAccount: ESCROW_FUNDO,
    destinoConta: CONTA_DESTINO_APROVADA,
    ocorreuEmMs: Date.now()
  });
  assert.strictEqual(verdict.approved, true);
});

console.log('');
console.log('CB5 - TRAVA DE RENTABILIDADE FIXA PROMETIDA');

step('termo de adesao com "rendimento assegurado" e bloqueado', () => {
  const interceptor = novoInterceptor();
  const resultado = interceptor.validateTermo('Invista no pool e receba rendimento assegurado de 50% ao mes');
  assert.strictEqual(resultado.approved, false);
  assert.notStrictEqual(resultado.termoEncontrado, null);
  assert.strictEqual(interceptor.breakerState('CB5'), 'OPEN');
});

step('termo de adesao conforme (aviso de risco) e aceito', () => {
  const interceptor = novoInterceptor();
  const resultado = interceptor.validateTermo('Rentabilidade passada nao garante rentabilidade futura; rendimentos derivam exclusivamente da performance do lastro de creditos');
  assert.strictEqual(resultado.approved, true);
});

console.log('');
console.log('CB6 + CB1 - MOTOR ANTI-PONZI (origem do rendimento)');

step('rendimento com origem em APORTE e rejeitado com contribuição de aporte R$ 0,00', () => {
  const interceptor = novoInterceptor();
  interceptor.registerAporte(FUNDO, 400_000_00);
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 100_000_00, 'APORTE');
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB6');
  assert.strictEqual(interceptor.breakerState('CB6'), 'OPEN');
});

step('payout coberto por inflow real do lastro e liberado', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 15_000_000_00);
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 5_000_000_00, 'LASTRO');
  assert.strictEqual(verdict.approved, true);
  assert.strictEqual(verdict.breakerId, null);
});

step('1 ciclo com outflow > inflow real: aviso, payout bloqueado, breaker ainda nao congelado', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 15_000_000);
  interceptor.registerAporte(FUNDO, 40_000_000);
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO');
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB1');
  assert.strictEqual(verdict.siscoafPayload, null, 'alerta SISCOAF so no 2o ciclo consecutivo');
  assert.strictEqual(interceptor.breakerState('CB1'), 'OPEN');
});

step('2 ciclos consecutivos com outflow > inflow real: CB1 congela operacao e gera payload SISCOAF', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 15_000_000);
  interceptor.registerAporte(FUNDO, 40_000_000);
  interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-10-31');
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-11-30');
  assert.strictEqual(verdict.approved, false);
  assert.strictEqual(verdict.breakerId, 'CB1');
  assert.notStrictEqual(verdict.siscoafPayload, null);
  const alerta = verdict.siscoafPayload as NonNullable<typeof verdict.siscoafPayload>;
  assert.strictEqual(alerta.operacao, 'ALERTA_ANOMALIA_POOL');
  assert.strictEqual(alerta.fundo_cnpj, ORIGINADOR_OK);
  assert.strictEqual(alerta.inflow_lastro, 150000.00);
  assert.strictEqual(alerta.outflow_investidores, 500000.00);
  assert.strictEqual(alerta.novos_aportes, 400000.00);
  assert.strictEqual(alerta.status_motor, 'BLOQUEADO_POR_CIRCUIT_BREAKER');
  assert.strictEqual(alerta.acao_requerida, 'AUDITORIA_URGENTE_E_COMUNICACAO_COAF');
});

step('payload SISCOAF serializado corresponde ao contrato regulatório', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 15_000_000);
  interceptor.registerAporte(FUNDO, 40_000_000);
  interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-10-31');
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-11-30');
  const json = JSON.stringify(verdict.siscoafPayload, null, 2);
  assert.match(json, /"operacao": "ALERTA_ANOMALIA_POOL"/);
  assert.match(json, /"status_motor": "BLOQUEADO_POR_CIRCUIT_BREAKER"/);
  assert.match(json, /retroalimentação com novos aportes/);
});

step('payout parcialmente coberto pelo lastro e liberado no limite exato do inflow', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 45_000_000_00);
  const verdict = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 45_000_000_00, 'LASTRO');
  assert.strictEqual(verdict.approved, true);
});

step('payout acima do inflow real em ciclo unico com cobertura posterior reinicia contador', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 10_000_000_00);
  const bloqueado = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 12_000_000_00, 'LASTRO');
  assert.strictEqual(bloqueado.approved, false);
  interceptor.registerInflowReal(FUNDO, 20_000_000_00);
  const liberado = interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 5_000_000_00, 'LASTRO');
  assert.strictEqual(liberado.approved, true, 'novo ciclo conforme nao deve herdar o contador');
});

console.log('');
console.log('IDEMPOTENCIA, GOVERNANCA E LATENCIA');

step('mesmo evento (idempotencyKey) retorna o mesmo veredito sem reprocessar', () => {
  const interceptor = novoInterceptor();
  const event = eventoCessao(interceptor, 'ATIVO-OK-2', ORIGINADOR_OK, 1500, 90);
  const primeiro = interceptor.validate(event);
  const segundo = interceptor.validate(event);
  assert.strictEqual(primeiro.trilhaHash, segundo.trilhaHash);
  assert.strictEqual(primeiro.approved, segundo.approved);
});

step('retomada de breaker sem ata do comite e rejeitada (GOVERNANCE_VIOLATION)', () => {
  const interceptor = novoInterceptor();
  interceptor.submitDueDiligence({ totalAmostrados: 100, falhas: 5 });
  assert.throws(() => {
    interceptor.unfreezeComAprovacaoComite('CB2', '');
  }, /GOVERNANCE_VIOLATION/);
  const estado = interceptor.unfreezeComAprovacaoComite('CB2', 'ATA-2026-041');
  assert.strictEqual(estado, 'HALF_OPEN');
});

step('aritmetica monetaria estritamente inteira em centavos', () => {
  const interceptor = novoInterceptor();
  assert.throws(() => {
    interceptor.registerInflowReal(FUNDO, 1500.50);
  }, /NON_INTEGER_CENTS/);
  assert.throws(() => {
    interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, -100, 'LASTRO');
  }, /NON_INTEGER_CENTS/);
});

step('latencia do interceptor no caminho critico < 10ms por validacao', () => {
  const interceptor = novoInterceptor();
  interceptor.registerRetencao(ORIGINADOR_OK, { retencaoBps: 1500, diasRetencao: 90, forma: 'COTA_SUBORDINADA' });
  for (let i = 0; i < 100; i++) {
    interceptor.validate({
      eventId: 'EVT-' + String(i),
      idempotencyKey: 'IDEM-' + String(i),
      fundId: FUNDO,
      originadorCnpj: ORIGINADOR_OK,
      type: 'PAGAMENTO_PARCELA_LASTRO',
      amountCents: 1_000_00,
      escrowAccount: ESCROW_FUNDO,
      ocorreuEmMs: Date.now()
    });
  }
  const snap = interceptor.metricsSnapshot();
  assert.ok(snap.p99ValidacaoMs < 10, 'p99 de validacao deve ser < 10ms, medido ' + snap.p99ValidacaoMs.toFixed(3) + 'ms');
});

step('snapshot Prometheus do modulo de governanca', () => {
  const interceptor = novoInterceptor();
  interceptor.registerInflowReal(FUNDO, 15_000_000);
  interceptor.registerAporte(FUNDO, 40_000_000);
  interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-10-31');
  interceptor.liquidarRendimento(FUNDO, ORIGINADOR_OK, 50_000_000, 'LASTRO', '2026-11-30');
  const texto = interceptor.toPrometheusText();
  assert.match(texto, /compliance_breaker_state\{id="CB1"\} 2/);
  assert.match(texto, /compliance_block_total\{id="CB1"\} 2/);
  assert.match(texto, /compliance_check_latency_ms /);
  assert.match(texto, /compliance_inflow_real_cents\{fund="FIDC-XYZ"\} 15000000/);
});

console.log('');
const resumo = novoInterceptor();
console.log('Resumo das travas (CB1-CB6) instanciadas a partir de rules/regras_circuit_breaker.json:');
for (const b of resumo.metricsSnapshot().breakers) {
  console.log('  ' + b.id + ': ' + b.state);
}
console.log('');

if (failures.length > 0) {
  console.error('=== FALHAS (' + String(failures.length) + ') ===');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('=== ' + String(passed) + ' verificacoes OK: governanca, retencao BCB e travas anti-Ponzi validadas ===');
